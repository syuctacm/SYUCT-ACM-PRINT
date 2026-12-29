import re
from typing import Annotated, Literal
from unicodedata import normalize

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator

from .config import Failure, require
from .models import Input

MAX_FILE = 20 * 1024 * 1024
MAX_HEADER = 8192
MAX_ID = 2**53 - 1
Key = Annotated[int, Field(gt=0, le=MAX_ID)]
ProposalId = Annotated[int, Field(ge=0, le=MAX_ID)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
CategoryName = Annotated[str, StringConstraints(min_length=1, max_length=30)]


def plain(value: str, multiline: bool = False) -> str:
    # 禁止不可见的方向控制字符，以免审核时显示的名称与实际分类混淆。
    text = value.replace('\r\n', '\n')
    check = text.replace('\n', '').replace('\t', '') if multiline else text
    if re.search(r'[\x00-\x1f\x7f-\x9f<>\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]', check):
        raise ValueError('Invalid text')
    return text


class Filters(BaseModel):
    model_config = ConfigDict(extra='forbid')
    scope: Literal['mine', 'published', 'review'] = 'published'
    status: Literal['all', 'pending', 'published', 'rejected', 'hidden'] | None = None
    category: int = Field(ge=0, le=MAX_ID, default=0)
    q: str = Field(max_length=120, default='')
    page: int = Field(ge=1, le=2147483647, default=1)


class Account(Input):
    uid: Key


class Category(Account):
    name: CategoryName

    @field_validator('name', mode='before')
    @classmethod
    def normalize_name(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError('Invalid name')
        return ' '.join(plain(normalize('NFKC', value)).split())


class ExistingCategory(Account):
    expectedName: CategoryName


class RenameCategory(Category, ExistingCategory):
    pass


class Submission(Account):
    title: Title
    description: Description
    categoryId: Key

    @field_validator('title')
    @classmethod
    def clean_title(cls, value: str) -> str:
        return plain(value)

    @field_validator('description')
    @classmethod
    def clean_description(cls, value: str) -> str:
        return plain(value, multiline=True)


class Revision(Account):
    version: Key


class Amendment(Submission, Revision):
    pass


class Withdrawal(Revision):
    proposalId: Key


class Publication(Amendment):
    categoryName: CategoryName
    proposalId: ProposalId = 0


class Decision(Revision):
    reason: str = Field(min_length=1, max_length=300)
    proposalId: ProposalId = 0

    @field_validator('reason', mode='before')
    @classmethod
    def clean_reason(cls, value: object) -> str:
        if not isinstance(value, str):
            raise ValueError('Invalid reason')
        return plain(value.strip(), multiline=True)


def unpack(data: bytes, replacing: bool) -> tuple[Submission, bytes]:
    length = int.from_bytes(data[:4], 'big')
    end = 4 + length
    require(0 < length <= MAX_HEADER and end <= len(data), '资料信息不完整。', 422)
    try:
        header = (Amendment if replacing else Submission).model_validate_json(data[4:end])
    except ValidationError as exc:
        raise Failure(422, '请检查标题、说明和课程分类。') from exc
    require(len(data) - end <= MAX_FILE, '资料不能超过 20 MiB。', 413)
    require(end < len(data) or replacing, '请选择 PDF 资料。', 422)
    return header, data[end:]

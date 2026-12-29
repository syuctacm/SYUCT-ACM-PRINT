import io
import json
from struct import pack, unpack_from

from PIL import Image
from pydantic import ValidationError

from .config import Failure, require
from .models import MAX_FRAME, MAX_UPLOAD, Submission


def part(data: bytes, offset: int, limit: int) -> tuple[bytes,int]:
    require(offset+4 <= len(data),'纸面文件不完整。')
    size, = unpack_from('>I',data,offset)
    start = offset+4
    require(0 < size <= limit and start+size <= len(data),'纸面文件长度无效。')
    return data[start:start+size],start+size


def metadata(data: bytes, sheet_limit: int) -> tuple[Submission,int]:
    header,pos = part(data,0,8192)
    try:
        spec = Submission.model_validate_json(header)
    except ValidationError as exc:
        raise Failure(422,'打印参数无效，请重置设置后重试。') from exc
    require(spec.sheets <= sheet_limit,f'每次最多提交 {sheet_limit} 张纸，请分批打印。',413)
    return spec,pos


def normalize(raw: bytes, dimensions: tuple[int,int]) -> bytes:
    try:
        with Image.open(io.BytesIO(raw),formats=['JPEG']) as img:
            require(all(abs(a-b)<=1 for a,b in zip(img.size,dimensions)),'纸面尺寸与所选纸张不一致。')
            # 重编码消除原文件附件、元数据和编辑信息，打印端只需解码单张灰度纸面。
            gray = img.convert('L')
            out = io.BytesIO()
            gray.save(out,'JPEG',quality=95,dpi=(300,300))
            return out.getvalue()
    except (OSError,ValueError,Image.DecompressionBombError) as exc:
        raise Failure(422,'无法读取打印纸面，请重新选择文件。') from exc


def prepare(data: bytes, spec: Submission, offset: int) -> list[bytes]:
    frames = []
    total = 0
    for _ in range(spec.faces):
        raw,offset = part(data,offset,MAX_FRAME)
        frame = normalize(raw,spec.settings.dimensions())
        total += len(frame)
        require(total<=MAX_UPLOAD,'排版后的文件过大，请分批提交。',413)
        frames.append(frame)
    require(offset==len(data),'页数与纸面数量不一致。')
    return frames


def chunk(data: bytes) -> bytes:
    return pack('>I',len(data))+data


def encode(header: dict, frames: list[bytes]) -> bytes:
    meta = json.dumps(header,ensure_ascii=False,separators=(',',':')).encode()
    return b''.join([chunk(meta),*(chunk(frame) for frame in frames)])

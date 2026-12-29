"""Use a single, locale-independent order in every course picker."""
import re
from functools import lru_cache
from unicodedata import normalize

from pypinyin import lazy_pinyin


@lru_cache(maxsize=1024)
def course_key(name: str) -> tuple[str, str]:
    normalized = normalize('NFKC', name).casefold()
    # 保留音节边界，让“计”排在“竞”之前。分类名上限 30 字，补零后自然排序。
    parts = lazy_pinyin(normalized, errors='default')
    spelling = ' '.join(' '.join(parts).split())
    natural = re.sub(r'[0-9]+', lambda m: m.group().zfill(30), spelling)
    return natural, normalized

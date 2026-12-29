"""Rebuild printable pages outside the web process. No original PDF is retained."""
import io
import math
import os
import subprocess
import sys

from .config import Failure, require
from .library_models import MAX_FILE

PAGE_KEYS = frozenset(('/Type', '/Parent', '/Resources', '/Contents', '/MediaBox', '/CropBox',
                       '/ArtBox', '/BleedBox', '/TrimBox', '/Rotate', '/UserUnit', '/Group'))
INVALID = '无法处理这份 PDF，请检查文件是否完整、未加密，或重新导出 PDF。'
LIMIT = '每份资料应为 1 至 500 页，处理后不超过 20 MiB。'


def rebuild(raw: bytes) -> tuple[bytes, int]:
    import pikepdf

    with pikepdf.open(io.BytesIO(raw), attempt_recovery=False) as src, pikepdf.new() as dst:
        require(not src.is_encrypted, INVALID, 422)
        pages = len(src.pages)
        require(1 <= pages <= 500, LIMIT, 413)
        # 仅保留可打印的标注外观；文档脚本、外链、附件和原作者元数据不随目录复制。
        src.flatten_annotations('print')
        for page in src.pages:
            x0, y0, x1, y1 = map(float, page.mediabox)
            unit = float(page.obj.get('/UserUnit', 1))
            sides = ((x1 - x0) * unit, (y1 - y0) * unit)
            require(unit > 0 and all(math.isfinite(s) and 0 < s <= 14400 for s in sides), INVALID, 422)
            for name in set(page.obj.keys()) - PAGE_KEYS:
                del page.obj[name]
        dst.pages.extend(src.pages)
        output = io.BytesIO()
        dst.save(output)
        require(0 < output.tell() <= MAX_FILE, LIMIT, 413)
        return output.getvalue(), pages


def process() -> int:
    if os.name == 'posix':
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (384 * 1024**2,) * 2)
        resource.setrlimit(resource.RLIMIT_CPU, (12, 14))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    try:
        pdf, pages = rebuild(sys.stdin.buffer.read(MAX_FILE + 1))
        sys.stdout.buffer.write(pages.to_bytes(2, 'big') + pdf)
        return 0
    except Failure as exc:
        return 2 if exc.code == 413 else 1
    except Exception:
        # 解析器有多种异常类型，避免将原文、内部路径等带回 HTTP 响应。
        return 1


def clean_pdf(raw: bytes) -> tuple[bytes, int]:
    require(len(raw) <= MAX_FILE, LIMIT, 413)
    require(raw.startswith(b'%PDF-') and raw.rstrip().endswith(b'%%EOF'), INVALID, 422)
    try:
        result = subprocess.run(
            [sys.executable, '-B', '-m', 'server.library_pdf'], input=raw,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=25, check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Failure(503, 'PDF 处理超时或暂不可用，请稍后再试。') from exc
    require(result.returncode != 2, LIMIT, 413)
    require(result.returncode == 0 and result.stdout[2:7] == b'%PDF-', INVALID, 422)
    return result.stdout[2:], int.from_bytes(result.stdout[:2], 'big')


if __name__ == '__main__':
    sys.exit(process())

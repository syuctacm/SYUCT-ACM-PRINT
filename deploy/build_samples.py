"""导入已核对的三份 Office 文档，保留原文，清除作者和自定义文档属性。"""
import hashlib
import io
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
SAMPLES = (
    ('实验指导书——实验二.docx', 'stacks.docx', 'c48a7c2937d90490b80bafe16b314f212ef70d8c9c323c1922aa3c8f1d931e2e'),
    ('2026SYUCTACM新生训练.xlsx', 'training.xlsx', 'f96d7b5f2a894331d56a875ce9c8604a071663384772e74ee71ccc226f0842f9'),
    ('floyd最短路.pptx', 'floyd.pptx', '6c6c853ec447efcbf543a3d90e362457e3c5c4e7648f2f5fc06be3f573a24248'),
)
PROPERTIES = {
    'docProps/core.xml': b'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"/>',
    'docProps/custom.xml': b'<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>',
}


def reviewed_copy(path: Path, expected: str) -> bytes:
    content = path.read_bytes()
    if hashlib.sha256(content).hexdigest() != expected:
        raise ValueError(f'{path.name} 内容已变化，导入前请重新核对授权范围')
    result = io.BytesIO()
    with ZipFile(io.BytesIO(content)) as source, ZipFile(result, 'w', ZIP_DEFLATED) as output:
        for name in source.namelist():
            if not name.endswith('/'):
                output.writestr(name, PROPERTIES[name] if name in PROPERTIES else source.read(name))
    return result.getvalue()


def prepare(folder: Path) -> None:
    documents = [(target, reviewed_copy(folder / name, digest)) for name, target, digest in SAMPLES]
    private = ROOT / 'dist' / 'samples'
    private.mkdir(exist_ok=True, parents=True, mode=0o750)
    for target, content in documents:
        (private / target).write_bytes(content)
    print('已生成 3 份需登录访问的转换示例。')


if __name__ == '__main__':
    try:
        prepare(Path(sys.argv[1]) if len(sys.argv) == 2 else Path.home() / 'Downloads')
    except (OSError, ValueError) as exc:
        sys.exit(str(exc))

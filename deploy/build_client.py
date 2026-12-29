"""Build a Windows client without activating a virtual environment or changing user settings."""
import subprocess
import sys
from importlib.metadata import distribution
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT=Path(__file__).resolve().parents[1]
DIST=ROOT/'dist'/'printer'
NAME='SYUCT-ACM-Printer'
sys.path.insert(0,str(ROOT))
from deploy.publisher import release


def notices(path: Path) -> None:
    prefix=Path(sys.base_prefix)
    parts=['SYUCT-ACM Printing Companion\nThird-party software licenses\n']
    for raw in [prefix/'LICENSE.txt',*(prefix/'tcl').glob('*/license.terms')]:
        parts.append(str(raw.relative_to(prefix))+'\n\n'+raw.read_text(encoding='utf8',errors='replace'))
    for package in ['pywin32','segno','pillow','pyinstaller','pywin32-ctypes','cryptography','cffi','packaging']:
        info=distribution(package)
        for item in info.files or []:
            name=str(item).lower()
            if '.dist-info/' in name and ('licens' in name or 'copying' in name):
                license_file=Path(info.locate_file(item))
                parts.append(str(item)+'\n\n'+license_file.read_text(encoding='utf8',errors='replace'))
    path.write_text('\n\n'.join(parts),encoding='utf8')


def build() -> None:
    if sys.platform!='win32':
        raise SystemExit('Build with Windows x64 Python.')
    icon=ROOT/'printer'/'brand.ico'
    with TemporaryDirectory(prefix='syuct-printer-') as folder:
        output=Path(folder)
        terms=output/'THIRD-PARTY.txt'
        notices(terms)
        command=[sys.executable,'-m','PyInstaller','--noconfirm','--onefile','--windowed',
                 '--name',NAME,'--specpath',folder,'--workpath',str(output/'obj'),
                 '--distpath',str(DIST),'--add-data',str(icon)+':printer','--add-data',str(terms)+':printer',
                 '--icon',str(icon),'--paths',str(ROOT),str(ROOT/'printer'/'wizard.py')]
        subprocess.run(command,cwd=ROOT,check=True)
        exe=DIST/(NAME+'.exe')
        subprocess.run([str(exe),'--self-test'],check=True,timeout=60,cwd=ROOT)
        release(exe)


if __name__=='__main__':
    try:
        build()
    except (OSError,ValueError,subprocess.SubprocessError) as exc:
        raise SystemExit('Windows build or self-test failed. '+str(exc)) from exc

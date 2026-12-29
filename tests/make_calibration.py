"""Rebuild the non-printing calibration download with project fonts."""
import gzip
from io import BytesIO
from pathlib import Path

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

ROOT=Path(__file__).resolve().parents[1]
W,H=A4


def text(doc: Canvas, x: float, y: float, content: str, size: float,
         font: str = 'Regular', gray: float = .16, align: str = 'left') -> None:
    doc.setFont(font,size)
    doc.setFillGray(gray)
    writer={'left':doc.drawString,'center':doc.drawCentredString,'right':doc.drawRightString}[align]
    writer(x*mm,H-y*mm,content)


def line(doc: Canvas, x: float, y: float, xx: float, yy: float, width: float = .7,
         gray: float = .25) -> None:
    doc.setLineWidth(width)
    doc.setStrokeGray(gray)
    doc.line(x*mm,H-y*mm,xx*mm,H-yy*mm)


def registration(doc: Canvas) -> None:
    for x in [10,200]:
        for y in [10,287]:
            line(doc,x-3,y,x+3,y)
            line(doc,x,y-3,x,y+3)
            doc.circle(x*mm,H-y*mm,1.8*mm,stroke=1,fill=0)
    line(doc,19,26,191,26,1.1)
    line(doc,19,266,191,266,.7,.7)
    text(doc,19,20,'SYUCT-ACM    /    PRINT CHECK',10,'Helvetica-Bold')
    text(doc,191,20,'集训队打印站     ·     A4 校准页',10,'Bold',align='right')
    text(doc,19,275,'print.syuctacm.cn',10,'Helvetica',.36)
    text(doc,191,275,'A4   /   210 × 297 mm',10,'Helvetica',.36,'right')


def ruler(doc: Canvas) -> None:
    text(doc,19,116,'01    比例与边距',14,'Bold')
    text(doc,19,126,'选择「原始大小」时，下面两端刻线之间应为 100 毫米。四角标记的中心距纸边 10 毫米。',10)
    line(doc,55,146,155,146,1)
    for i in range(101):
        length=5 if i%10==0 else 3.5 if i%5==0 else 2
        line(doc,55+i,146,55+i,146-length,.85 if i%10==0 else .4)
        if i%10==0:
            text(doc,55+i,152,str(i),9,'Helvetica',align='center')
    text(doc,161,152,'mm',9,'Helvetica')


def density(doc: Canvas) -> None:
    text(doc,19,174,'02    线条与灰阶',14,'Bold')
    text(doc,19,184,'检查细线是否断开、相邻灰阶是否可分辨。需要对照时，请关闭省墨。',10)
    for i in range(6):
        gray=i/5
        x=20+i*19
        doc.setFillGray(1-gray)
        doc.setStrokeGray(.65)
        doc.rect(x*mm,H-204*mm,17*mm,10*mm,stroke=1,fill=1)
        text(doc,x+8.5,211,str(i*20)+'%',9,'Helvetica',align='center')
    for i,size in enumerate([.25,.5,.75,1,1.5]):
        line(doc,146,194+i*3,189,194+i*3,size)


def side(doc: Canvas, index: int) -> None:
    letter='A' if index<3 else 'B'
    face='正面' if index%2 else '背面'
    other=index+1 if index%2 else index-1
    registration(doc)
    text(doc,19,45,'第 '+str(1 if letter=='A' else 2)+' 张    /    '+face,16,'Bold')
    text(doc,19,85,letter+str(index),107,'Helvetica-Bold')
    text(doc,20,97,'另一面应为 '+letter+str(other),13,'Bold')
    line(doc,166,48,166,81,4)
    line(doc,154,60,166,48,4)
    line(doc,166,48,178,60,4)
    text(doc,166,94,'纸张上方',13,'Bold',align='center')
    line(doc,19,105,191,105,.6,.72)
    ruler(doc)
    density(doc)
    text(doc,19,231,'03    手动双面',14,'Bold')
    text(doc,19,242,'打印全部四页，选择纵向、长边翻转、每面一页。沿左边翻开时，两面箭头应同时朝上。',10)
    text(doc,19,251,'检查 A1 与 A2、B3 与 B4 是否分别印在同一张纸上。若顺序错位，请调整打印端的背面顺序。',10)
    doc.showPage()


def build(path: Path) -> None:
    for name in ['Regular','Bold']:
        data=gzip.decompress((ROOT/'src'/'fonts'/(name+'.ttf.gz')).read_bytes())
        pdfmetrics.registerFont(TTFont(name,BytesIO(data)))
    doc=Canvas(str(path),pagesize=A4,invariant=True,pageCompression=1)
    doc.setTitle('SYUCT-ACM · 打印校准页')
    doc.setAuthor('SYUCT-ACM')
    for i in range(1,5):
        side(doc,i)
    doc.save()


if __name__=='__main__':
    build(ROOT/'src'/'calibration.pdf')

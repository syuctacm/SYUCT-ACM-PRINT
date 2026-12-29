"""Build small, original files for offline demos and integration tests."""
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile
from docx import Document
from docx.shared import Mm, Pt, RGBColor
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from pptx import Presentation
from pptx.util import Inches
import xlsxwriter

ROOT = Path(__file__).resolve().parent.parent / "src" / "samples"
ACCENT = "2857C8"
NAVY = "142647"
FIXED_DATE = datetime(2026, 12, 28, 12)
ROWS = [
    ("01", "图的存储", "邻接表适合稀疏图，邻接矩阵适合稠密图"),
    ("02", "广度优先搜索", "用队列分层访问，适合无权图最短路"),
    ("03", "最短路", "单源非负权图可以使用 Dijkstra 算法"),
    ("04", "最小生成树", "将边排序，用并查集判断是否形成环"),
]


def set_font(run, size: int, color: str = NAVY, bold: bool = False) -> None:
    run.bold = bold
    run.font.name = "Noto Sans SC"
    run.font.size = Pt(size)
    run.font.color.rgb = RGBColor.from_string(color)
    run._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), "Noto Sans SC")


def word() -> None:
    doc = Document()
    doc.core_properties.author = "SYUCT-ACM"
    doc.core_properties.title = "图论知识清单"
    doc.core_properties.created = doc.core_properties.modified = FIXED_DATE
    section = doc.sections[0]
    section.page_width, section.page_height = Mm(210), Mm(297)
    section.left_margin, section.right_margin = Mm(23), Mm(23)
    section.top_margin = Mm(22)
    title = lambda text, size, color=NAVY: set_font(doc.add_paragraph().add_run(text), size, color, True)
    title("SYUCT-ACM     /     GRAPH THEORY", 11, ACCENT)
    title("图论知识清单", 25)
    set_font(doc.add_paragraph().add_run("基础篇    ·    图的存储与常见算法"), 12, "647896")
    title("算法选择", 15, ACCENT)
    table = doc.add_table(rows=0, cols=3)
    table.autofit = False
    for column, w in zip(table.columns, [27,43,94]):
        column.width = Mm(w)
    for i, row in enumerate([("编号", "知识点", "要点"), *ROWS]):
        for cell, value, w in zip(table.add_row().cells, row, [27,43,94]):
            cell.width = Mm(w)
            bg = OxmlElement("w:shd")
            bg.set(qn("w:fill"), ACCENT if not i else ["EAF1FD","F5F8FE"][i % 2])
            cell._tc.get_or_add_tcPr().append(bg)
            par = cell.paragraphs[0]
            par.paragraph_format.space_after = Pt(8)
            par.paragraph_format.space_before = Pt(8)
            set_font(par.add_run(value), 11, "FFFFFF" if i == 0 else NAVY, not i)
    doc.add_paragraph()
    title("检查边界", 15, ACCENT)
    for item in ["01    检查孤立点、重边和自环。","02    注意路径长度的上界和整数溢出。"]:
        set_font(doc.add_paragraph().add_run(item),12)
    doc.save(ROOT / "training.docx")


def excel() -> None:
    with xlsxwriter.Workbook(ROOT / "scores.xlsx") as book:
        book.set_properties({"title":"模拟赛成绩","author":"SYUCT-ACM","created":FIXED_DATE})
        def fmt(bg: str, color: str, size: int = 11, bold: bool = False):
            return book.add_format({"font_name":"Noto Sans SC","font_size":size,"bold":bold,
                                    "font_color":"#"+color, "bg_color":"#"+bg,
                                    "valign":"vcenter", "align":"center"})
        title = fmt("163767", "FFFFFF", 17, True)
        head = fmt(ACCENT, "FFFFFF", 11, True)
        rows = [fmt("EFF5FF", NAVY),fmt("FFFFFF",NAVY)]
        for day in [1,2]:
            sheet = book.add_worksheet(f"第{day}场")
            sheet.set_paper(9)
            sheet.set_portrait()
            sheet.fit_to_pages(1,1)
            sheet.set_margins(0.55,0.55,0.65,0.65)
            sheet.set_column(0,0,22)
            sheet.set_column(1,5,10)
            sheet.set_column(6,6,13)
            sheet.set_row(0,43)
            sheet.merge_range(0,0,0,6, f"SYUCT-ACM   /   模拟赛成绩   ·   第 {day} 场",title)
            sheet.set_row(1,29)
            sheet.write_row(1,0,["队伍","A","B","C","D","E","总分"],head)
            for i, name in enumerate(["星河队", "白杨队", "青松队", "长风队", "明月队", "追光队"]):
                sheet.set_row(i+2,30)
                points=[100,100-10*i,90-5*day,100-10*day-i*4,80-i*10]
                sheet.write_row(i+2,0,[name,*points],rows[i%2])
                sheet.write_formula(i+2,6,f"=SUM(B{i+3}:F{i+3})",rows[i%2],sum(points))
            sheet.set_row(8,32)
            sheet.merge_range(8,0,8,6,"训练数据仅供演示，各题满分 100 分。",rows[0])
            sheet.print_area(0,0,8,6)


def slides() -> None:
    from pptx.dml.color import RGBColor as SlideColor
    deck = Presentation()
    deck.slide_width = Inches(12.8)
    deck.slide_height = Inches(7.2)
    deck.core_properties.author = "SYUCT-ACM"
    deck.core_properties.created = deck.core_properties.modified = FIXED_DATE
    for i, (heading, detail) in enumerate([
        ("图论专题训练", "最短路  /  最小生成树  /  连通性"),
        ("今日练习", "完成题单 A 至 D 题，记录每题的时间复杂度。"),
    ]):
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        bg = slide.background.fill
        bg.solid()
        bg.fore_color.rgb = SlideColor.from_string("EDF4FF")
        for y, text, size, color in [
            (0.7, "SYUCT-ACM     /     WINTER TRAINING", 15, ACCENT),
            (2.2, heading, 46, NAVY), (3.65, detail, 22, NAVY), (6.1, f"0{i+1}   /   02", 14, ACCENT)
        ]:
            box = slide.shapes.add_textbox(Inches(0.85), Inches(y), Inches(11), Inches(1))
            run = box.text_frame.paragraphs[0].add_run()
            run.text = text
            run.font.name = "Noto Sans SC"
            run.font.size = Inches(size/72)
            run.font.bold = size > 28
            run.font.color.rgb = SlideColor.from_string(color)
    deck.save(ROOT / "topic.pptx")


if __name__ == "__main__":
    try:
        ROOT.mkdir(parents=True,exist_ok=True)
        for generate in [word, excel, slides]:
            generate()
        for file in ROOT.iterdir():
            with ZipFile(file) as archive:
                if archive.testzip() is not None:
                    raise ValueError("Invalid archive")
    except (ValueError, OSError) as exc:
        raise SystemExit(f"Cannot create fixtures: {exc}") from exc

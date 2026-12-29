"""Regenerate the optional offline sample on Windows with ReportLab and DengXian."""
from pathlib import Path
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

PROBLEMS = [
    ("最短的取件路线", "每个训练室都有一个编号，训练室之间有若干条双向走廊。你从 1 号训练室出发，"
     "想用最短的时间到达位于 n 号训练室的打印机。求到达打印机所需的最少秒数。",
     "第一行给出 n 和 m。接下来 m 行，每行三个整数 u、v、w，表示一条连接 u 与 v、耗时 w 秒的走廊。",
     "输出一个整数，表示最短时间。如果不存在可行路线，则输出 -1。",
     "2 ≤ n ≤ 100000，1 ≤ m ≤ 200000，1 ≤ w ≤ 10000。",
     "4 4\n1 2 3\n1 3 2\n3 4 5\n2 4 2", "5", "从 1 号出发，经 2 号到达 4 号，需要 3 + 2 = 5 秒。"),
    ("相邻的座位", "集训室的一排座位用由 0 和 1 组成的字符串表示。0 表示空位，1 表示有人。"
     "队员想坐在一段连续的空位上，求最多可以同时坐下多少人。",
     "第一行给出整数 n。第二行给出一个长度为 n 的字符串，只包含字符 0 与 1。",
     "输出连续空位的最大数量。如果所有座位都有人，输出 0。",
     "1 ≤ n ≤ 200000。", "10\n0010001010", "3", "第 4 至 6 个座位均为空位，且不存在更长的连续空位。"),
    ("训练日历", "记录中包含 n 天的通过题数。教练想查看若干段日期内一共通过了多少道题。"
     "每天的记录固定不变，对每次询问分别回答。",
     "第一行给出 n 和 q。第二行给出 n 个非负整数。接下来 q 行，每行两个整数 l 和 r，代表从第 l 天到第 r 天，包含两端。",
     "对每次询问，单独一行输出区间内的通过题数之和。",
     "1 ≤ n, q ≤ 200000，1 ≤ l ≤ r ≤ n，每天通过题数不超过 100。",
     "5 3\n2 4 1 3 5\n1 3\n2 4\n4 5", "7\n8\n8", "第一次询问包含前三天，答案为 2 + 4 + 1 = 7。"),
    ("同一支队伍", "有 n 名队员。已知 m 对关系，每对中的两名队员属于同一支队伍。"
     "队伍关系有传递性。只考虑给出的信息，问最多可能有多少支队伍。",
     "第一行给出 n 和 m。接下来 m 行，每行两个整数 a 和 b，表示编号为 a 和 b 的队员属于同一队。",
     "输出一个整数，表示所有可能划分中最大的队伍数量。允许单人组成一队。",
     "1 ≤ n ≤ 100000，0 ≤ m ≤ 200000，1 ≤ a, b ≤ n。",
     "6 3\n1 2\n2 3\n4 5", "3", "编号 1、2、3 在同一队，4、5 在另一队，6 可以单独组队。"),
    ("装订训练资料", "有 n 份材料，第 i 份有若干页。每个文件夹至多装入两份材料，且总页数不能超过容量 k。"
     "不能拆开一份材料，求装好全部材料最少需要多少个文件夹。",
     "第一行给出整数 n 和 k。第二行给出 n 个正整数，表示每份材料的页数。",
     "输出一个整数，表示最少需要使用的文件夹数量。",
     "1 ≤ n ≤ 200000，1 ≤ k ≤ 1000000，所有材料的页数都不超过 k。",
     "5 10\n4 2 8 5 9", "3", "将 2 页和 8 页、4 页和 5 页分别放在一起，9 页的材料单独放置。")
]

INK, MUTED, LIGHT = "#182237", "#515e73", "#d8dee8"


def put(c: Canvas, x: float, y: float, text: str, font: str = "Reg",
        size: float = 12, color: str = INK) -> None:
    c.setFillColor(HexColor(color))
    c.setFont(font, size)
    c.drawString(x, y, text)


def wrap(c: Canvas, y: float, value: str) -> None:
    current = ""
    for char in value:
        if pdfmetrics.stringWidth(current + char, "Reg", 12) > 463 and char not in "。，、":
            put(c, 56, y, current)
            current = ""
            y -= 20
        current += char
    put(c, 56, y, current)


def page(c: Canvas, index: int, task: tuple[str, ...]) -> None:
    title, desc, inp, out, limits, sample_in, sample_out, hint = task
    c.setStrokeColor(HexColor(LIGHT))
    put(c, 55, 788, "SYUCT-ACM   /   WINTER TRAINING", "Helvetica-Bold", 10)
    put(c, 463, 788, "算法集训题单", "Bold", 12)
    c.line(55, 775, 540, 775)
    put(c, 55, 726, f"{chr(65 + index)}.  {title}", "Bold", 24)
    put(c, 56, 700, "时间限制  1 秒      /      内存限制  256 MB      /      标准输入输出", "Reg", 11, MUTED)
    for label, text, y in [("题目描述", desc, 652), ("输入格式", inp, 546),
                           ("输出格式", out, 453), ("数据范围", limits, 377)]:
        put(c, 55, y, label, "Bold", 15)
        wrap(c, y - 26, text)
    for x, label, text in [(55, "样例输入", sample_in), (304, "样例输出", sample_out)]:
        c.setFillColor(HexColor("#f3f5f8"))
        c.roundRect(x, 159, 236, 133, 7, fill=1, stroke=0)
        put(c, x + 14, 268, label, "Bold", 12)
        for line_num, line in enumerate(text.splitlines()):
            put(c, x + 14, 246 - line_num * 17, line, "Courier", 12)
    put(c, 55, 126, "样例说明", "Bold", 13)
    wrap(c, 102, hint)
    c.line(55, 69, 540, 69)
    put(c, 55, 46, "SYUCT-ACM   /   集训队打印站示例文件", "Reg", 10, MUTED)
    put(c, 502, 46, f"0{index + 1} / 05", "Helvetica-Bold", 10)
    c.showPage()


def main() -> None:
    try:
        for name, filename in [("Reg", "Deng.ttf"), ("Bold", "Dengb.ttf")]:
            pdfmetrics.registerFont(TTFont(name, str(Path("C:/Windows/Fonts") / filename)))
        target = Path(__file__).resolve().parents[1] / "src" / "sample.pdf"
        c = Canvas(str(target), pagesize=A4, invariant=True, pageCompression=1)
        c.setTitle("SYUCT-ACM 冬季集训题单")
        c.setAuthor("SYUCT-ACM")
        for i, task in enumerate(PROBLEMS):
            page(c, i, task)
        c.save()
    except (ValueError, OSError) as exc:
        raise SystemExit(f"Unable to create the training PDF: {exc}") from exc


if __name__ == "__main__":
    main()

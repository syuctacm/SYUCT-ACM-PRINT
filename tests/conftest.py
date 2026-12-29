"""Fixtures shared by the printer wizard tests and its upgrade tests."""
from __future__ import annotations

from collections.abc import Iterator
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    import tkinter as tk


@pytest.fixture(scope='session')
def ui_host() -> Iterator[tk.Tk]:
    # 服务端无需加载 Tk。Windows 测试进程只初始化一次 Tcl/Tk，各用例各建子窗口。
    import tkinter as tk

    app = tk.Tk()
    try:
        app.withdraw()
        yield app
    finally:
        app.destroy()

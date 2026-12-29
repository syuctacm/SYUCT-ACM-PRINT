import pywintypes
import json
import os
from dataclasses import asdict
from pathlib import Path

import win32con as con
import win32crypt
import win32gui
import win32print
import win32ui
from PIL import ImageWin

from .workflow import Profile, Work, check

PAPER = {'A4':con.DMPAPER_A4,'A5':con.DMPAPER_A5,'B5':con.DMPAPER_B5,'Letter':con.DMPAPER_LETTER}
STORE = Path(os.environ.get('LOCALAPPDATA',Path.home()))/'SYUCT-ACM'/'printer.dat'



def profiles() -> list[Profile]:
    if not STORE.is_file():
        return []
    try:
        _,data=win32crypt.CryptUnprotectData(STORE.read_bytes(),None,None,None,1)
        raw=json.loads(data)
        items=raw if isinstance(raw,list) else [raw]
        return [Profile(**item) for item in items]
    except (OSError,ValueError,TypeError,pywintypes.error):
        return []


def load() -> Profile | None:
    return next(iter(profiles()),None)


def persist(items: list[Profile]) -> None:
    STORE.parent.mkdir(parents=True,exist_ok=True)
    data=json.dumps([asdict(item) for item in items],ensure_ascii=False).encode()
    protected=win32crypt.CryptProtectData(data,'SYUCT-ACM print pairing',None,None,None,1)
    temp=STORE.with_suffix('.new')
    temp.write_bytes(protected)
    temp.replace(STORE)


def save(profile: Profile) -> None:
    # 同一网卡上可保留多个本地队列，最近成功的设备下次自动连接。
    others=[p for p in profiles() if p.binding()!=profile.binding() and p.key!=profile.key]
    persist([profile,*others])


def forget(profile: Profile) -> None:
    persist([p for p in profiles() if p.key!=profile.key])


def printers() -> list[str]:
    flags=win32print.PRINTER_ENUM_LOCAL
    rows=win32print.EnumPrinters(flags,None,2)
    virtual={'PORTPROMPT:','FILE:','FAX:','NUL:','SHRFAX:'}
    selection=[row['pPrinterName'] for row in rows
               if str(row['pPortName']).upper() not in virtual and not row.get('Attributes',0)&0x10
               and not any(x in row['pPrinterName'].lower() for x in ['onenote','microsoft xps','pdf','打印到文件'])]
    return sorted(selection,key=lambda name:('hp laser' not in name.lower(),name.lower()))


def queue_idle(queue: str) -> bool:
    # 打印站收到回执后，Windows 队列仍可能在向 USB 设备传输页面。
    try:
        handle=win32print.OpenPrinter(queue)
        try:
            return win32print.GetPrinter(handle,2).get('cJobs')==0
        finally:
            win32print.ClosePrinter(handle)
    except (OSError,pywintypes.error):
        return False


def status(queue: str) -> str:
    try:
        handle=win32print.OpenPrinter(queue)
    except pywintypes.error:
        return 'no_queue'
    try:
        data=win32print.GetPrinter(handle,2)
        flags=data['Status']
        if flags & win32print.PRINTER_STATUS_OFFLINE or data['Attributes'] & 0x400:
            return 'offline'
        if flags & win32print.PRINTER_STATUS_PAUSED:
            return 'paused'
        problems=(win32print.PRINTER_STATUS_ERROR | win32print.PRINTER_STATUS_NO_TONER |
                  win32print.PRINTER_STATUS_PAPER_OUT | win32print.PRINTER_STATUS_PAPER_JAM |
                  win32print.PRINTER_STATUS_USER_INTERVENTION | win32print.PRINTER_STATUS_DOOR_OPEN)
        return 'error' if flags & problems else 'ready'
    finally:
        win32print.ClosePrinter(handle)


def mode_for(queue: str, work: Work):
    handle=win32print.OpenPrinter(queue)
    try:
        row=win32print.GetPrinter(handle,2)
        check(queue in printers(),'只允许使用选定的本地物理打印机。')
        mode=row['pDevMode']
        check(mode is not None,'打印机未提供 DEVMODE，请核对驱动。')
        # 只调整这个文档的 DEVMODE，绝不更改打印机默认属性。
        mode.Fields |= (con.DM_ORIENTATION | con.DM_PAPERSIZE | con.DM_COPIES | con.DM_DUPLEX |
                        con.DM_COLOR | con.DM_PRINTQUALITY | con.DM_YRESOLUTION)
        mode.Fields &= ~(con.DM_PAPERLENGTH | con.DM_PAPERWIDTH)
        mode.Orientation=con.DMORIENT_LANDSCAPE if work.landscape else con.DMORIENT_PORTRAIT
        mode.PaperSize=PAPER[work.paper]
        mode.Duplex=con.DMDUP_SIMPLEX
        mode.Copies=1
        mode.Color=con.DMCOLOR_MONOCHROME
        mode.PrintQuality=work.quality
        mode.YResolution=work.quality
        result=win32print.DocumentProperties(0,handle,queue,mode,mode,con.DM_IN_BUFFER|con.DM_OUT_BUFFER)
        check(result==1,'打印驱动不支持当前纸张或设置。')
        check(mode.Copies==1 and mode.Duplex in (0,con.DMDUP_SIMPLEX),'请检查驱动的双面或份数设置。')
        return mode
    finally:
        win32print.ClosePrinter(handle)


def bounds(dc, work: Work) -> tuple[int,int,int,int]:
    x=dc.GetDeviceCaps(con.PHYSICALOFFSETX)
    y=dc.GetDeviceCaps(con.PHYSICALOFFSETY)
    w=dc.GetDeviceCaps(con.PHYSICALWIDTH)
    h=dc.GetDeviceCaps(con.PHYSICALHEIGHT)
    mw,mh=work.dims()
    expected=(mw*dc.GetDeviceCaps(con.LOGPIXELSX)/25.4,mh*dc.GetDeviceCaps(con.LOGPIXELSY)/25.4)
    check(w>0 and h>0 and all(abs(a-b)<max(3,b*.02) for a,b in zip((w,h),expected)),
          'Windows 纸张大小或方向不匹配，已停止任务。')
    return -x,-y,w-x,h-y


def print_work(profile: Profile, work: Work) -> None:
    mode=mode_for(profile.queue,work)
    handle=win32gui.CreateDC('WINSPOOL',profile.queue,mode)
    dc=win32ui.CreateDCFromHandle(handle)
    started=False
    try:
        rect=bounds(dc,work)
        dc.StartDoc('SYUCT-ACM #'+str(work.job))
        started=True
        for n in work.order(profile.reverse):
            with work.read_image(n) as page:
                dc.StartPage()
                ImageWin.Dib(page).draw(dc.GetHandleOutput(),rect)
                dc.EndPage()
        dc.EndDoc()
        started=False
    finally:
        try:
            if started:
                dc.AbortDoc()
        finally:
            dc.DeleteDC()

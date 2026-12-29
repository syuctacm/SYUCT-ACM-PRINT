import base64
import ctypes
import io
import queue
import re
import socket
import sys
import threading
import time
import tkinter as tk
import webbrowser
from dataclasses import replace
from pathlib import Path
from tkinter import messagebox, ttk

import segno
import win32api
import win32event
import winerror

from server.channel import CURRENT
from printer import updater, windows
from printer.client import Client
from printer.workflow import ORIGIN, Profile, interfaces, owns as workflow_owns

WHITE, NAVY, BLUE, GRAY, LIGHT = '#ffffff','#122549','#2e60ee','#617390','#f2f6fe'
FONT='Microsoft YaHei UI'
TEXT={
    'ready':'在线，等待打印任务', 'standby':'已登记，当前为备用设备', 'offline':'打印机离线，请检查连接',
    'no_queue':'未找到指定队列，请重新选择', 'paused':'Windows 队列已暂停',
    'error':'打印机异常，请检查纸张与耗材','busy':'正在处理任务'
}


def label(parent, text: str, size: int = 10, color: str = NAVY, bold: bool = False, **kw) -> tk.Label:
    return tk.Label(parent,text=text,bg=parent['bg'],fg=color,font=(FONT,size,'bold' if bold else 'normal'),
                    justify='left',anchor='w',**kw)


def button(parent, title: str, command, primary: bool = False) -> tk.Button:
    return tk.Button(parent,text=title,command=command,font=(FONT,10,'bold' if primary else 'normal'),
                     bg=BLUE if primary else LIGHT,fg=WHITE if primary else BLUE,relief='flat',
                     activeforeground=WHITE if primary else BLUE,activebackground='#2551cd' if primary else '#dfeaff',
                     padx=16,pady=7,bd=0,highlightthickness=0,cursor='hand2')


def pairing_qr(code: str, scale: float) -> bytes:
    if not re.fullmatch(r'[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}',code):
        raise ValueError('配对码无效。')
    data=io.BytesIO()
    # 仅编码一次性授权页，设备凭据始终留在本机。
    segno.make_qr(ORIGIN+'/#bind/'+code,error='M').save(
        data,kind='png',scale=max(3,round(scale*3)),border=4,dark=NAVY)
    return data.getvalue()


class Wizard:
    def __init__(self, root: tk.Tk, test: bool = False):
        self.root=root
        self.test=test
        root.title('SYUCT-ACM · 打印端')
        root.configure(bg=WHITE)
        icon=Path(__file__).with_name('brand.ico')
        if icon.exists():
            root.iconbitmap(str(icon))
        self.scale=max(1.0,root.winfo_fpixels('1i')/96)
        root.minsize(int(520*self.scale),int(490*self.scale))
        self.events=queue.SimpleQueue()
        self.abort=threading.Event()
        self.thread: threading.Thread | None = None
        self.profile=None if test else windows.load()
        self.rev=tk.BooleanVar(value=self.profile.reverse if self.profile else True)
        self.message=tk.StringVar()
        self.status=tk.StringVar(value='正在建立安全连接…')
        self.storage_warning=tk.StringVar()
        self.update_message=tk.StringVar()
        self.revoked: set[str]=set()
        self.restart_pending=threading.Event()
        self.committed=False
        self.stopping=False
        self.step=0
        self.header=tk.Frame(root,bg=LIGHT,padx=26,pady=17)
        self.header.pack(fill='x')
        self.main=tk.Frame(root,bg=WHITE,padx=28,pady=19)
        self.main.pack(fill='both',expand=True)
        self.footer=tk.Frame(root,bg=WHITE,padx=28,pady=19)
        self.footer.pack(fill='x',side='bottom')
        root.protocol('WM_DELETE_WINDOW',self.close)
        ttk.Style().configure('TCombobox',padding=6)
        root.option_add('*TCombobox*Listbox.font','{Microsoft YaHei UI} 10')
        if self.profile:
            self.finish()
            self.launch(False)
        else:
            self.choose()
        root.after(160,self.flush)

    def screen(self, step: int, title: str, sub: str) -> None:
        self.step=step
        for section in (self.header,self.main,self.footer):
            for widget in section.winfo_children():
                widget.destroy()
        label(self.header,'SYUCT-ACM',14,BLUE,True).pack(side='left')
        label(self.header,'  /  打印端  v'+CURRENT,10,GRAY).pack(side='left')
        line=tk.Frame(self.header,bg=LIGHT)
        line.pack(side='right',anchor='center')
        for i,item in enumerate(('选设备','信任','就绪'),1):
            label(line,f'{i}  {item}',9,BLUE if i<=step else GRAY,i==step).pack(side='left',padx=5)
        label(self.main,title,17,NAVY,True).pack(fill='x')
        label(self.main,sub,10,GRAY,wraplength=int(455*self.scale)).pack(fill='x',pady=(5,12))
        self.message.set('')
        label(self.main,'',9,'#b45309',textvariable=self.message,wraplength=int(456*self.scale)).pack(side='bottom',fill='x',pady=(8,0))

    def field(self, title: str, values: list[str], default: str, editable: bool = False):
        label(self.main,title,10,NAVY,True).pack(fill='x',pady=(7,3))
        widget=ttk.Combobox(self.main,values=values,width=40,state='normal' if editable else 'readonly',font=(FONT,10))
        widget.set(default)
        widget.pack(fill='x')
        return widget

    def choose(self) -> None:
        previous=self.profile
        self.screen(1,'选择打印设备','首次连接需要管理员配对。使用原 Windows 账户再次连接时自动沿用本机信任。')
        ips=interfaces() if not self.test else ['10.10.31.81']
        try:
            printers=windows.printers() if not self.test else ['HP Laser 101-105']
        except Exception:
            printers=[]
        name=previous.label if previous else socket.gethostname()[:64]
        self.name=self.field('设备名称（可改成教室或工位名）',[name],name,True)
        default_ip=previous.ip if previous and previous.ip in ips else next(iter(ips),'')
        self.ip=self.field('本机内网 IP',ips,default_ip,True)
        default_q=previous.queue if previous and previous.queue in printers else next(iter(printers),'')
        self.queue=self.field('Windows 打印队列',printers,default_q)
        tk.Checkbutton(self.main,text='手动双面时按倒序打印背面',variable=self.rev,bg=WHITE,fg=GRAY,
                       activebackground=WHITE,font=(FONT,9),padx=0).pack(anchor='w',pady=(10,0))
        if not printers:
            self.message.set('未找到实体打印队列。请确认驱动、USB 连接和 Windows 打印服务后刷新。')
        elif not ips:
            self.message.set('未识别内网地址，请连接校内网或填写本机网卡地址。')
        button(self.footer,'重新检测',self.choose).pack(side='left')
        if not self.test and windows.profiles():
            button(self.footer,'可信设备',self.saved).pack(side='left',padx=8)
        button(self.footer,'连接打印站',self.next,True).pack(side='right')

    def saved(self) -> None:
        items=windows.profiles()
        if not items:
            self.choose()
            return
        self.screen(1,'本机可信设备','选择已保存的队列即可重新连接。打印站管理员决定当前使用哪台设备。')
        names=[f'{p.label}  ·  {p.ip}  ·  {p.queue}' for p in items]
        choices=self.field('打印设备',names,names[0])
        choices.current(0)
        info=tk.StringVar()
        backwards=tk.BooleanVar()
        def show(_event=None) -> None:
            p=items[choices.current()]
            backwards.set(p.reverse)
            info.set(f'{p.label}   {p.ip}\n{p.queue}')
        choices.bind('<<ComboboxSelected>>',show)
        show()
        label(self.main,'',10,GRAY,textvariable=info,wraplength=int(440*self.scale)).pack(fill='x',pady=17)
        tk.Checkbutton(self.main,text='手动双面时按倒序打印背面',variable=backwards,bg=WHITE,
                       fg=GRAY,activebackground=WHITE,font=(FONT,9),padx=0).pack(anchor='w')
        label(self.main,'更改翻纸顺序后连接即可生效，无需重新配对。',9,GRAY).pack(fill='x',pady=5)
        def connect() -> None:
            self.profile=replace(items[choices.current()],reverse=backwards.get())
            self.rev.set(self.profile.reverse)
            if self.profile.key in self.revoked or (not self.test and not workflow_owns(self.profile.ip)):
                self.choose()
                return
            self.status.set('正在重新连接…')
            self.finish()
            self.launch(False)
        def forget() -> None:
            if not messagebox.askokcancel('移除本地记录','再次使用该设备需要重新配对。后台解绑仍需管理员操作。'):
                return
            try:
                windows.forget(items[choices.current()])
                self.saved()
            except Exception:
                self.message.set('未能移除本地记录，请检查当前账户的文件权限。')
        button(self.footer,'返回',self.choose).pack(side='left')
        button(self.footer,'移除本地记录',forget).pack(side='left',padx=8)
        button(self.footer,'连接所选设备',connect,True).pack(side='right')

    def trusted(self, chosen: Profile) -> Profile | None:
        stored=[] if self.test else windows.profiles()
        items=[p for p in stored if p.key not in self.revoked]
        # 首选当前网卡和队列完全一致的记录，修改既有设备前仍须在本机确认。
        exact=next((p for p in items if p.binding()==chosen.binding()),None)
        if exact:
            return exact
        if any(p.binding()==chosen.binding() for p in stored):
            return None
        matches=[p for p in items if p.queue==chosen.queue]
        if len(matches)==1:
            return matches[0]
        if self.profile:
            return next((p for p in items if p.key==self.profile.key),None)
        return items[0] if len(items)==1 else None

    def confirm_change(self, known: Profile, chosen: Profile) -> bool | None:
        if known.binding()==chosen.binding():
            # 同一队列只有一份本机凭据，改名不能创建会覆盖它的新配对。
            rename=messagebox.askokcancel('修改可信设备名称',
                f'将「{known.label}」改为「{chosen.label}」？\nIP 和队列保持不变，继续使用原设备凭据。')
            return True if rename else None
        return messagebox.askyesnocancel('沿用这台电脑的信任？',
            f'原设备  {known.label} · {known.ip} · {known.queue}\n新设置  {chosen.label} · {chosen.ip} · {chosen.queue}\n\n'
            '选「是」更新原设备，免配对码。\n选「否」保留原设备，单独配对新设备。')

    def next(self) -> None:
        if self.thread and self.thread.is_alive():
            self.message.set('正在结束上一条连接，请稍后再试。')
            return
        try:
            chosen=Profile.new(self.name.get(),self.ip.get(),self.queue.get(),self.rev.get())
        except ValueError as exc:
            self.message.set(str(exc))
            return
        known=self.trusted(chosen)
        changed=known and (known.binding()!=chosen.binding() or chosen.label!=known.label)
        if known and changed:
            answer=self.confirm_change(known,chosen)
            if answer is None:
                return
            if not answer:
                known=None
        if known:
            self.profile=replace(chosen,key=known.key)
            self.status.set('正在验证本机信任…')
            self.finish()
            self.launch(False,known if changed else None)
        else:
            self.profile=chosen
            self.waiting('')
            self.launch(True)

    def launch(self, new: bool, previous: Profile | None = None) -> None:
        self.abort=threading.Event()
        closed=self.abort
        def notify(kind: str, text: str) -> None:
            if kind=='restart':
                self.restart_pending.set()
            self.events.put((closed,kind,text))
        agent=Client(self.profile,closed,notify)
        agent.previous=previous
        self.thread=threading.Thread(target=agent.run,args=(new,),daemon=False)
        self.thread.start()

    def waiting(self, code: str) -> None:
        self.screen(2,'让管理员确认这台电脑','管理员用手机扫码，或在打印站「管理后台 → 绑定新设备」输入配对码。')
        block=tk.Frame(self.main,bg=LIGHT,padx=13,pady=13)
        block.pack(fill='x',pady=5)
        button(self.footer,'返回',self.back).pack(side='left')
        if not code:
            label(block,'正在连接打印站…',13,BLUE,True).pack(pady=25)
            return
        self.qr=tk.PhotoImage(data=base64.b64encode(pairing_qr(code,self.scale)))
        tk.Label(block,image=self.qr,bg=LIGHT).pack(side='left')
        countdown=label(block,'一次性配对码',9,GRAY)
        countdown.pack(pady=(10,0))
        tk.Label(block,text=code,bg=LIGHT,fg=BLUE,font=('Consolas',17,'bold')).pack(pady=5)
        label(block,'print.syuctacm.cn',10,GRAY).pack()
        self.countdown(countdown,time.monotonic()+300)
        label(self.main,self.profile.label+'  ·  '+self.profile.ip,10,NAVY,True,
              wraplength=int(440*self.scale)).pack(fill='x',pady=(11,4))
        label(self.main,self.profile.queue,10,GRAY,wraplength=int(440*self.scale)).pack(fill='x')
        self.message.set('确认设备名称、IP 和队列后再授权。无需在本机输入管理员密码。')
        button(self.footer,'打开授权页',lambda:webbrowser.open(ORIGIN+'/#bind/'+code),True).pack(side='right')
        button(self.footer,'复制配对码',lambda:self.copy(code)).pack(side='right',padx=9)

    def countdown(self, row: tk.Label, until: float) -> None:
        if not row.winfo_exists():
            return
        left=max(0,round(until-time.monotonic()))
        if left:
            row.configure(text=f'一次性配对码  ·  {left//60:02d}:{left%60:02d} 后过期')
            self.root.after(1000,self.countdown,row,until)
        else:
            row.configure(text='已过期，请返回后重新获取',fg='#b45309')

    def copy(self, code: str) -> None:
        self.root.clipboard_clear()
        self.root.clipboard_append(code)
        self.message.set('配对码已复制。请仅提供给打印站管理员。')

    def finish(self) -> None:
        self.storage_warning.set('')
        self.update_message.set('')
        self.screen(3,'打印端','请保持程序运行。受信任的设备会自动重连，管理员分发的新版将在队列空闲后安装。')
        block=tk.Frame(self.main,bg=LIGHT,padx=17,pady=20)
        block.pack(fill='x',pady=9)
        label(block,'',13,BLUE,True,textvariable=self.status,wraplength=int(410*self.scale)).pack(fill='x')
        p=self.profile
        for k,v in [('设备名称',p.label),('内网地址',p.ip),('系统队列',p.queue),('背面顺序','倒序' if p.reverse else '正序')]:
            row=tk.Frame(self.main,bg=WHITE)
            row.pack(fill='x',pady=6)
            label(row,k,10,GRAY).pack(side='left')
            label(row,v,10,NAVY,True,wraplength=int(333*self.scale)).pack(side='right')
        label(self.main,'',9,'#b45309',textvariable=self.storage_warning,
              wraplength=int(450*self.scale)).pack(fill='x',pady=3)
        label(self.main,'',9,BLUE,textvariable=self.update_message,
              wraplength=int(450*self.scale)).pack(fill='x',pady=2)
        button(self.footer,'更换设备',self.back).pack(side='left')
        button(self.footer,'最小化',self.root.iconify,True).pack(side='right')

    def flush(self) -> None:
        while not self.events.empty():
            closed,kind,text=self.events.get()
            if kind=='restart' and closed is self.abort:
                self.stop(True)
                return
            if closed.is_set() or closed is not self.abort:
                continue
            if kind=='code':
                self.waiting(text)
            elif kind=='paired':
                self.status.set('设备已受信任，已连接打印站')
                self.finish()
                if not self.committed:
                    self.committed=updater.confirm_installed()
                    if not self.committed:
                        self.update_message.set('新版本已连接，但未能更新启动记录。请联系管理员检查本机存储。')
            elif kind=='status':
                if self.message.get().endswith('正在重试…'):
                    self.message.set('')
                self.status.set(TEXT.get(text,'等待设备就绪'))
            elif kind=='update':
                self.update_message.set(text)
            elif kind=='revoked':
                self.revoked.add(self.profile.key)
                self.status.set('信任已撤销')
                self.message.set('请点「更换设备」重新连接，并让管理员确认新配对码。')
            elif kind=='error':
                self.status.set('连接已停止')
                self.message.set(text+' 请返回设备选择页重试。')
            elif kind=='save-error':
                self.storage_warning.set(text)
            elif kind=='printing':
                self.status.set(text)
            else:
                self.message.set(text)
        self.root.after(160,self.flush)

    def stop(self, exit_app: bool) -> None:
        if self.stopping:
            return
        self.stopping=True
        self.abort.set()
        for widget in self.footer.winfo_children():
            widget.configure(state='disabled')
        self.message.set('正在断开连接，已领取的任务会先完成提交和回执。')
        self.wait_for_stop(exit_app)

    def wait_for_stop(self, exit_app: bool) -> None:
        if self.thread and self.thread.is_alive():
            self.root.after(100,self.wait_for_stop,exit_app)
            return
        self.stopping=False
        if exit_app or self.restart_pending.is_set():
            self.root.destroy()
        else:
            self.choose()

    def back(self) -> None:
        self.stop(False)

    def close(self) -> None:
        if self.stopping:
            return
        if self.step==3 and not messagebox.askokcancel('退出打印端','退出后这台电脑将不能接收新任务，确定退出吗？'):
            return
        self.stop(True)


def acquire_lock(restarting: bool) -> object | None:
    for attempt in range(121 if restarting else 1):
        if attempt:
            time.sleep(0.25)
        lock=win32event.CreateMutex(None,False,r'Local\SYUCT-ACM-Printer')
        if win32api.GetLastError()!=winerror.ERROR_ALREADY_EXISTS:
            return lock
        win32api.CloseHandle(lock)
    return None


def main() -> None:
    check_only='--self-test' in sys.argv
    if not check_only and updater.start_installed():
        return
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except (OSError,AttributeError):
        pass
    root=tk.Tk()
    root.withdraw()
    if not check_only:
        lock=acquire_lock('--after-update' in sys.argv)
        if not lock:
            messagebox.showinfo('SYUCT-ACM','打印端已启动，请从任务栏打开已有窗口。')
            root.destroy()
            return
        root.deiconify()
    view=Wizard(root,check_only)
    if check_only:
        view.profile=Profile('打印端自检','10.10.31.81','HP Laser 101-105','')
        view.waiting('TEST-TEST-TEST')
        view.finish()
        root.update_idletasks()
        root.destroy()
        return
    try:
        root.mainloop()
    finally:
        win32api.CloseHandle(lock)


if __name__=='__main__':
    main()

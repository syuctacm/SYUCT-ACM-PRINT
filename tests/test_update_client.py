"""Windows companion updates. Never contact a real server or print queue."""
import hashlib
import json
import subprocess
import sys
import threading
import tkinter as tk
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, call, patch

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from printer import client, updater, windows, wizard, workflow
from printer.client import Client, StationError
from printer.updater import Updater
from server import channel
from server.channel import CURRENT, MANIFEST, PRODUCT, Release
from test_client import P, P2, agent, hidden, ui_host

NEXT = '1.3.1'
PACKAGE = b'non-executable fixture'


@pytest.fixture
def release(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> bytes:
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(channel, 'PUBLIC_KEY', key.public_key().public_bytes_raw())
    monkeypatch.setattr(updater, 'ROOT', tmp_path)
    monkeypatch.setattr(updater.subprocess, 'run', Mock())
    monkeypatch.setattr(updater.subprocess, 'Popen', Mock())
    manifest = Release(NEXT, len(PACKAGE), hashlib.sha256(PACKAGE).hexdigest())
    return manifest.signed(key.sign(manifest.canonical()))


def test_transfer_and_commit(release: bytes, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fetch = Mock(side_effect=[release, PACKAGE])
    begin = Mock(side_effect=[False, True])
    notify = Mock()
    u = Updater(fetch, begin, notify)
    try:
        assert not u.tick(NEXT, True, True) and u.stage == 'downloading'
        u.transfer.result(timeout=3)
        assert not u.tick(NEXT, True, True) and u.stage == 'ready'
        assert not u.tick(NEXT, False, True)
        begin.assert_not_called()
        assert not u.tick(NEXT, True, True)
        assert u.tick(NEXT, True, True)
        notify.assert_called_with('restart', NEXT)
        assert fetch.call_args_list == [call('manifest', NEXT), call('package', NEXT)]
        target = tmp_path / NEXT / PRODUCT
        assert target.read_bytes() == PACKAGE and not (tmp_path/MANIFEST).exists()
        assert subprocess.run.call_args.args[0][1:] == ['--self-test']
        assert subprocess.Popen.call_args.args[0] == [str(target), '--after-update']
        assert subprocess.Popen.call_args.kwargs['env']['PYINSTALLER_RESET_ENVIRONMENT'] == '1'
        assert updater.confirm_installed()
        monkeypatch.setattr(sys, 'frozen', True, raising=False)
        monkeypatch.setattr(sys, 'argv', [str(target), '--after-update'])
        assert not updater.confirm_installed()
        monkeypatch.setattr(updater, 'CURRENT', NEXT)
        assert not updater.confirm_installed()
        monkeypatch.setattr(sys, 'executable', str(target))
        assert updater.confirm_installed()
        assert (tmp_path/MANIFEST).read_bytes() == release
        assert not updater.confirm_installed() and not updater.start_installed()
        monkeypatch.setattr(updater, 'CURRENT', CURRENT)
        assert not updater.start_installed()
        monkeypatch.setattr(sys, 'executable', str(tmp_path/'old.exe'))
        assert updater.start_installed()
        assert subprocess.Popen.call_args.args[0] == [str(target)]
        target.write_bytes(b'broken')
        assert not updater.start_installed()
    finally:
        u.close()


def test_no_commit_on_failed_start(release: bytes, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert not updater.start_installed()
    previous = tmp_path/MANIFEST
    previous.write_bytes(b'last-known')
    updater.prepare(Mock(side_effect=[release, PACKAGE]), NEXT, threading.Event())
    subprocess.Popen.side_effect = OSError()
    with pytest.raises(OSError):
        updater.activate(release, NEXT)
    assert previous.read_bytes() == b'last-known'
    assert not (tmp_path/updater.PENDING).exists()
    subprocess.Popen.side_effect = None
    updater.activate(release, NEXT)
    # 新进程取得互斥锁或完成首次心跳前崩溃，原入口仍然指向上一版。
    assert previous.read_bytes() == b'last-known'
    monkeypatch.setattr(sys, 'frozen', True, raising=False)
    assert not updater.start_installed()
    monkeypatch.setattr(sys, 'argv', [PRODUCT, '--after-update'])
    (tmp_path/updater.PENDING).write_bytes(b'incomplete')
    assert not updater.confirm_installed() and previous.read_bytes() == b'last-known'


@pytest.mark.parametrize('point', [0, 1, 2, 3])
def test_cancel_during_prepare(release: bytes, point: int, tmp_path: Path) -> None:
    flag = Mock()
    flag.is_set.side_effect = [False]*point + [True]
    with pytest.raises((InterruptedError, ValueError)):
        updater.prepare(Mock(side_effect=[release, PACKAGE]), NEXT, flag)
    assert not (tmp_path/NEXT/PRODUCT).exists()
    subprocess.Popen.assert_not_called()


def test_wrong_versions_and_corrupt_package(release: bytes, tmp_path: Path) -> None:
    for desired in ('1.0.0', CURRENT, '3.0.1', 'other'):
        with pytest.raises(ValueError):
            updater.checked_version(release, desired)
    for data in (b'', b'X'*len(PACKAGE)):
        with pytest.raises(ValueError):
            updater.prepare(Mock(side_effect=[release, data]), NEXT, threading.Event())
    for data in (release + b' ', release.replace(NEXT.encode(), b'9.0.3'), b'{}'):
        with pytest.raises(ValueError):
            updater.prepare(Mock(side_effect=[data, PACKAGE]), NEXT, threading.Event())
    subprocess.run.assert_not_called()
    with patch.object(Path, 'resolve', side_effect=[tmp_path/'wrong', tmp_path]), pytest.raises(ValueError):
        updater.product_path(Release.read(release))


def test_reject_failed_selftest_and_cancel(release: bytes, tmp_path: Path) -> None:
    fetch = Mock(side_effect=[release, PACKAGE, release, PACKAGE])
    notify = Mock()
    u = Updater(fetch, Mock(), notify)
    try:
        assert not u.tick(CURRENT, True, True) and u.stage == 'failed'
        assert not u.tick(NEXT, True, False) and '未保存' in notify.call_args.args[1]
        fetch.assert_not_called()
        subprocess.run.side_effect = subprocess.TimeoutExpired('test', 1)
        assert not u.tick(NEXT, True, True)
        with pytest.raises(subprocess.TimeoutExpired):
            u.transfer.result(timeout=3)
        assert not u.tick(NEXT, True, True) and u.stage == 'failed'
        assert not u.tick('', True, True) and u.stage == 'idle'
        subprocess.run.side_effect = None
        assert not u.tick(NEXT, True, True)
        u.transfer.result(timeout=3)
        assert not u.tick('', True, True) and '取消' in notify.call_args.args[1]
        assert not (tmp_path / MANIFEST).exists()
        subprocess.Popen.assert_not_called()
    finally:
        u.close()


def test_update_headers(agent: Client) -> None:
    with patch.object(client.http.client, 'HTTPSConnection') as connection:
        con = connection.return_value
        reply = con.getresponse.return_value
        reply.status = 204
        reply.read.return_value = b''
        reply.getheader.side_effect = lambda key: NEXT if key=='X-Print-Update' else '1'
        assert agent.poll('ready') == (204, b'', True)
        assert agent.offer == NEXT
        payload = json.loads(con.request.call_args.args[2])
        assert payload['version'] == CURRENT and payload['updateStage'] == 'idle'
        reply.status = 200
        reply.read.return_value = b'release'
        assert agent.fetch_update('manifest', NEXT) == b'release'
        assert con.request.call_args.args[1] == '/api/device/update/manifest'
        assert con.request.call_args.args[-1]['Authorization'] == 'Bearer '+P.key
        reply.read.return_value = b'x'*2049
        with pytest.raises(ValueError):
            agent.fetch_update('manifest', NEXT)
        with pytest.raises(ValueError):
            agent.fetch_update('invalid', NEXT)
        reply.status = 409
        with pytest.raises(StationError, match='无法更改设备'):
            agent.reconnect(P)
        reply.status = 302
        with pytest.raises(StationError):
            agent.fetch_update('package', NEXT)


def test_begin_checks_idle_and_authorization(agent: Client) -> None:
    agent.post = Mock(side_effect=[StationError(409, 'busy'), StationError(401, 'revoked'), (204, b'', True)])
    with patch.object(windows, 'queue_idle', side_effect=[False, True, True, True]):
        assert not agent.begin_update(NEXT)
        agent.post.assert_not_called()
        assert not agent.begin_update(NEXT)
        with pytest.raises(StationError):
            agent.begin_update(NEXT)
        assert agent.begin_update(NEXT)
        agent.stop.set()
        assert not agent.begin_update(NEXT)
    assert agent.post.call_count == 3


def test_spool_queue_check() -> None:
    spool = windows.win32print
    with patch.object(spool, 'OpenPrinter', return_value=123) as opened, patch.object(spool, 'ClosePrinter') as closed:
        for count in (0, 1, 8, None):
            with patch.object(spool, 'GetPrinter', return_value={'cJobs': count}):
                assert windows.queue_idle(P.queue) == (count == 0)
        assert closed.call_count == 4
        opened.side_effect = OSError()
        assert not windows.queue_idle(P.queue)


def test_reconnect_offline_and_restart(agent: Client) -> None:
    agent.previous = replace(P, ip='10.0.0.90')
    agent.post = Mock(side_effect=[(200,b'{}',True), (204,b'',True)])
    agent.updater.tick = Mock(return_value=True)
    agent.offer = NEXT
    with patch.object(client, 'owns', return_value=False):
        assert agent.once()
        agent.post.assert_not_called()
    old = agent.previous
    agent.run(False)
    assert [c.args[0] for c in agent.post.call_args_list] == ['reconnect','poll']
    assert agent.post.call_args_list[0].args[1]['previous'] == old.binding()
    assert agent.saved and agent.confirmed and agent.restarting and agent.previous is None
    agent.updater.tick.assert_called_once_with(NEXT, True, True)
    windows.save.assert_called_once_with(P)


@pytest.fixture
def trusted_ui(ui_host: tk.Tk, monkeypatch: pytest.MonkeyPatch) -> Iterator[wizard.Wizard]:
    monkeypatch.setattr(windows, 'profiles', Mock(return_value=[P, P2]))
    monkeypatch.setattr(windows, 'printers', Mock(return_value=[P.queue, P2.queue]))
    monkeypatch.setattr(workflow, 'owns', lambda _: True)
    monkeypatch.setattr(wizard, 'interfaces', lambda: [P.ip, '10.0.0.90'])
    monkeypatch.setattr(wizard.messagebox, 'askokcancel', Mock(return_value=True))
    monkeypatch.setattr(wizard.messagebox, 'askyesnocancel', Mock(return_value=True))
    with hidden(ui_host) as ui:
        ui.launch = Mock()
        ui.test = False
        ui.profile = P
        ui.choose()
        yield ui


def test_same_queue_and_rename(trusted_ui: wizard.Wizard) -> None:
    ui = trusted_ui
    ui.next()
    ui.launch.assert_called_once_with(False, None)
    assert ui.profile.key == P.key
    ui.choose()
    ui.launch.reset_mock()
    ui.name.set('新的打印室')
    wizard.messagebox.askokcancel.return_value = False
    ui.next()
    ui.launch.assert_not_called()
    assert ui.profile == P
    wizard.messagebox.askokcancel.return_value = True
    ui.next()
    ui.launch.assert_called_once_with(False, P)
    assert ui.profile.key == P.key and ui.profile.label == '新的打印室'
    wizard.messagebox.askyesnocancel.assert_not_called()


@pytest.mark.parametrize('choice', [True, False, None])
def test_network_change(trusted_ui: wizard.Wizard, choice: bool | None) -> None:
    ui = trusted_ui
    wizard.messagebox.askyesnocancel.return_value = choice
    ui.ip.set('10.0.0.90')
    ui.next()
    if choice is True:
        ui.launch.assert_called_once_with(False, P)
        assert ui.profile.key == P.key and ui.profile.ip == '10.0.0.90'
    elif choice is False:
        ui.launch.assert_called_once_with(True)
        assert ui.profile.key != P.key
    else:
        ui.launch.assert_not_called()
        assert ui.profile == P


def test_multiple_queues_and_revocation(trusted_ui: wizard.Wizard) -> None:
    ui = trusted_ui
    assert ui.trusted(replace(P, queue='换个队列')) == P
    ui.profile = None
    assert ui.trusted(replace(P, queue='新队列')) is None
    windows.profiles.return_value = [P]
    assert ui.trusted(replace(P, queue='新队列')) == P
    windows.profiles.return_value = [P, P2]
    ui.profile = P
    ui.events.put((ui.abort, 'revoked', '信任已撤销'))
    ui.flush()
    assert '撤销' in ui.status.get()
    assert ui.trusted(P) is None and ui.trusted(P2) == P2
    ui.next()
    ui.launch.assert_called_once_with(True)


def test_restart_event(trusted_ui: wizard.Wizard) -> None:
    ui = trusted_ui
    ui.stop = Mock()
    ui.events.put((ui.abort, 'update', '已校验'))
    ui.flush()
    assert ui.update_message.get() == '已校验'
    ui.abort.set()
    ui.events.put((ui.abort, 'restart', NEXT))
    ui.flush()
    ui.stop.assert_called_once_with(True)


def test_mutex_waits_for_prior_process() -> None:
    with (patch.object(wizard.win32event, 'CreateMutex', side_effect=[1,2,3]),
          patch.object(wizard.win32api, 'GetLastError', side_effect=[183,183,0]),
          patch.object(wizard.win32api, 'CloseHandle') as closed,
          patch.object(wizard.time, 'sleep') as sleep):
        assert wizard.acquire_lock(False) is None
        assert wizard.acquire_lock(True) == 3
        assert closed.call_args_list == [call(1), call(2)]
        sleep.assert_called_once_with(0.25)


def test_stored_trust_survives_rebind(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(windows, 'STORE', tmp_path/'printer.dat')
    windows.save(P)
    windows.save(P2)
    changed = replace(P, ip='10.0.0.90', label='改名', reverse=False)
    windows.save(changed)
    assert windows.load() == changed and windows.profiles() == [changed, P2]
    assert P.key.encode() not in windows.STORE.read_bytes()


def test_auto_start_and_handover(ui_host: tk.Tk, monkeypatch: pytest.MonkeyPatch) -> None:
    with hidden(ui_host) as ui:
        ui.profile = P
        ui.stop = Mock()
        with patch.object(wizard, 'Client') as factory:
            ui.launch(False)
            ui.thread.join(timeout=2)
            send = factory.call_args.args[2]
            ui.events.put((threading.Event(), 'revoked', 'old'))
            with patch.object(updater, 'confirm_installed', side_effect=[False, True]) as commit:
                send('paired', P.label)
                ui.flush()
                assert '未能更新' in ui.update_message.get() and not ui.revoked
                send('paired', P.label)
                send('paired', P.label)
                send('warning', '正在重试…')
                send('status', 'ready')
                ui.flush()
                assert not ui.message.get() and ui.committed and commit.call_count == 2
            send('restart', NEXT)
            ui.flush()
            ui.stop.assert_called_once_with(True)
            assert ui.restart_pending.is_set()


def test_launcher_paths(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wizard, 'ctypes', Mock())
    with (patch.object(updater, 'start_installed', side_effect=[True,False,False]) as installed,
          patch.object(wizard, 'acquire_lock', side_effect=[None,12]) as acquire,
          patch.object(wizard.win32api, 'CloseHandle') as close,
          patch.object(wizard, 'Wizard') as app, patch.object(wizard.tk, 'Tk') as root,
          patch.object(wizard.messagebox, 'showinfo') as info):
        monkeypatch.setattr(sys, 'argv', [PRODUCT])
        wizard.main()
        root.assert_not_called()
        wizard.main()
        info.assert_called_once()
        monkeypatch.setattr(sys, 'argv', [PRODUCT, '--after-update'])
        wizard.main()
        acquire.assert_called_with(True)
        close.assert_called_once_with(12)
        root.return_value.mainloop.assert_called_once()
        monkeypatch.setattr(sys, 'argv', [PRODUCT, '--self-test'])
        wizard.main()
        assert installed.call_count == 3
        app.return_value.waiting.assert_called_once()

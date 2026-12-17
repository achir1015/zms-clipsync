"""資料助秘跨裝置同步剪貼簿多機互傳 — 電腦版程式進入點。

桌面版：python main.py（開一個視窗；縮小時繼續記錄與互傳；關閉視窗時資料庫、監看、互傳一起停止）
網頁測試：python main.py --web 8990（只開本機伺服器，用瀏覽器開 http://127.0.0.1:8990/?k=dev）
"""
import os
import sys
import threading

if not os.environ.get("SSL_CERT_FILE"):
    try:
        import certifi
        os.environ["SSL_CERT_FILE"] = certifi.where()
    except Exception:
        pass

# 視窗縮小或被擋住時，WebView 預設會把網頁的計時器放慢（每分鐘才跑一次），互傳會變得很慢 → 關掉
os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                      "--disable-background-timer-throttling --disable-renderer-backgrounding "
                      "--disable-backgrounding-occluded-windows")


def _log_to_file():
    """打包版沒有主控台：錯誤寫到資料夾裡的 app.log。"""
    if getattr(sys, "frozen", False):
        from cs.settings import data_dir
        p = os.path.join(data_dir(), "app.log")
        try:
            if os.path.getsize(p) > 5 * 1024 * 1024:
                os.replace(p, p + ".old")
        except OSError:
            pass
        f = open(p, "a", encoding="utf-8", buffering=1)
        sys.stdout = sys.stderr = f


FILE_TYPES = {
    "any": ("所有檔案 (*.*)",),
    "backup": ("資料庫備份 (*.sql.gz;*.sql)", "所有檔案 (*.*)"),
    "image": ("圖片 (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp)", "所有檔案 (*.*)"),
}


class NativeApi:
    """電腦功能（選檔、在檔案總管顯示、開網頁、視窗控制）。由伺服器呼叫，不直接給網頁。"""

    def __init__(self):
        self._window = None

    def pick_files(self, kind="any", multiple=True):
        import webview
        r = self._window.create_file_dialog(webview.FileDialog.OPEN, allow_multiple=multiple,
                                            file_types=FILE_TYPES.get(kind, FILE_TYPES["any"]))
        return list(r or [])

    def pick_folder(self, start=""):
        import webview
        r = self._window.create_file_dialog(webview.FileDialog.FOLDER, directory=start or "")
        return r[0] if r else ""

    def reveal(self, path):
        import subprocess
        if os.name == "nt":
            if os.path.isfile(path):
                subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
            elif os.path.isdir(path):
                os.startfile(path)
        elif os.path.exists(path):
            subprocess.Popen(["open", "-R", path])
        return True

    def open_url(self, url):
        import webbrowser
        if str(url).startswith(("https://", "http://")):
            webbrowser.open(url)
        return True

    def set_fullscreen(self, on):
        w = self._window
        if bool(getattr(w, "fullscreen", False)) != bool(on):
            w.toggle_fullscreen()
        return True

    def minimize(self):
        try:
            self._window.minimize()
        except Exception:
            pass
        return True

    def on_top(self, on):
        try:
            self._window.on_top = bool(on)
        except Exception:
            pass
        return True

    def bring_front(self):
        """快速鍵叫出：等快速鍵放開（避免殘留的 Alt 打開視窗系統選單）→ 最小化才還原（保留最大化）→ 搶到最前面 → 鍵盤焦點放進網頁。"""
        try:
            if os.name != "nt":
                self._window.restore()
                self._window.show()
                if sys.platform == "darwin":
                    from PyObjCTools import AppHelper

                    def act():
                        from AppKit import NSApplication
                        NSApplication.sharedApplication().activateIgnoringOtherApps_(True)
                    AppHelper.callAfter(act)
                return
            _wait_keys_released()
            _force_foreground(self._window.title)
            form = getattr(self._window, "native", None)
            if form is not None:
                from System import Func, Type

                def _focus():
                    form.Activate()
                    if getattr(form, "browser", None) is not None:
                        form.browser.webview.Focus()
                form.Invoke(Func[Type](_focus))
        except Exception as e:
            print("bring_front:", e, flush=True)


def _wait_keys_released(timeout=1.5):
    import ctypes
    import time
    gk = ctypes.windll.user32.GetAsyncKeyState
    end = time.time() + timeout
    while time.time() < end and any(gk(k) & 0x8000 for k in (0x10, 0x11, 0x12, 0x5B, 0x5C)):
        time.sleep(0.02)


def _force_foreground(title):
    """把視窗搶到最前面：Windows 不讓背景程式直接搶焦點，暫時把輸入佇列接到前景視窗的執行緒再切換。"""
    import ctypes
    user32, kernel32 = ctypes.windll.user32, ctypes.windll.kernel32
    hwnd = user32.FindWindowW(None, title)
    if not hwnd:
        return
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)                 # SW_RESTORE：回到最小化前的狀態（原本最大化就維持最大化）
    else:
        user32.ShowWindow(hwnd, 5)                 # SW_SHOW
    fg = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    me = kernel32.GetCurrentThreadId()
    attached = bool(fg_tid and fg_tid != me and user32.AttachThreadInput(fg_tid, me, True))
    try:
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
    finally:
        if attached:
            user32.AttachThreadInput(fg_tid, me, False)


def run_web(port):
    os.environ.setdefault("CS_KEY", "dev")
    from cs import server
    server.KEY = os.environ["CS_KEY"]
    threading.Thread(target=server.start_database, kwargs=dict(watch=bool(os.environ.get("CS_WATCH"))),
                     daemon=True).start()
    srv = server.serve(port)
    print("http://127.0.0.1:%d/?k=%s" % (srv.server_address[1], server.KEY), flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        server.stop_database()


def run_desktop():
    from cs import APP_NAME, single
    if not single.acquire(wait=10.0):
        single.activate_existing()
        sys.exit(0)
    _log_to_file()
    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("ZMS.ClipSync")
        except Exception:
            pass
    import webview
    from cs import server
    from cs.settings import data_dir
    api = NativeApi()

    def on_hotkey():
        api.bring_front()
        try:
            win.evaluate_js("window.App && App.quickPaste && App.quickPaste()")
        except Exception:
            pass

    threading.Thread(target=server.start_database, kwargs=dict(on_hotkey=on_hotkey), daemon=True).start()
    srv = server.serve(None)
    url = "http://127.0.0.1:%d/?k=%s" % (srv.server_address[1], server.KEY)
    win = webview.create_window(APP_NAME, url, width=1360, height=860, min_size=(960, 620),
                                background_color="#f4f8fd", text_select=True)
    api._window = win
    server.STATE["native"] = api
    server.STATE["quit"] = lambda: win.destroy()

    def on_closed():
        srv.shutdown()
        server.stop_database()

    win.events.closed += on_closed
    webview.start(gui="edgechromium" if os.name == "nt" else None, private_mode=False,
                  storage_path=os.path.join(data_dir(), "webview"), debug=bool(os.environ.get("CS_DEBUG")))
    server.stop_database()
    os._exit(0)


if __name__ == "__main__":
    if "--web" in sys.argv:
        i = sys.argv.index("--web")
        run_web(int(sys.argv[i + 1]) if len(sys.argv) > i + 1 else 8990)
    else:
        run_desktop()

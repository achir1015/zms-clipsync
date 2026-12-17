"""Windows 全域快速鍵（預設 Alt＋Shift＋V）與「貼到剛才的程式」。

按快速鍵 → 記住目前在用的視窗 → 叫出本程式的「快速貼上」→ 點一筆 → 寫進剪貼簿、
本程式縮小、切回剛才的視窗並送出 Ctrl＋V。文書、剪輯、修圖軟體裡都能直接貼。
"""
import ctypes
import threading
import time
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

MOD = {"ALT": 0x1, "CTRL": 0x2, "SHIFT": 0x4, "WIN": 0x8}
MOD_NOREPEAT = 0x4000
WM_HOTKEY = 0x0312
WM_QUIT = 0x0012
CHOICES = ["Alt+Shift+V", "Ctrl+Shift+V", "Ctrl+Alt+V", "Ctrl+Shift+Space", "Ctrl+`", "（不使用）"]

user32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
user32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
user32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
user32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.GetForegroundWindow.restype = wintypes.HWND
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.IsWindow.argtypes = [wintypes.HWND]


def parse(combo):
    mods, vk = 0, 0
    for part in (combo or "").upper().replace(" ", "").split("+"):
        if part in MOD:
            mods |= MOD[part]
        elif part == "SPACE":
            vk = 0x20
        elif part == "`":
            vk = 0xC0
        elif len(part) == 1 and part.isalnum():
            vk = ord(part)
    return mods, vk


class Hotkey:
    def __init__(self, on_press):
        self.on_press = on_press
        self.combo = ""
        self.ok = False
        self.error = ""
        self._tid = 0
        self._t = None
        self.prev_hwnd = None          # 按快速鍵當下的前景視窗（貼上時切回去）

    def set(self, combo):
        """換快速鍵（重開監聽執行緒）。回傳是否註冊成功。"""
        self.stop()
        self.combo = combo or ""
        mods, vk = parse(self.combo)
        if not vk:
            self.ok, self.error = False, ""
            return False
        ready = threading.Event()

        def run():
            self._tid = kernel32.GetCurrentThreadId()
            self.ok = bool(user32.RegisterHotKey(None, 1, mods | MOD_NOREPEAT, vk))
            self.error = "" if self.ok else "快速鍵 %s 已被其他程式使用，請換一組" % self.combo
            ready.set()
            if not self.ok:
                return
            msg = wintypes.MSG()
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY:
                    self.prev_hwnd = user32.GetForegroundWindow()
                    try:
                        self.on_press()
                    except Exception as e:
                        print("hotkey handler error:", e, flush=True)
            user32.UnregisterHotKey(None, 1)

        self._t = threading.Thread(target=run, daemon=True, name="hotkey")
        self._t.start()
        ready.wait(3)
        return self.ok

    def stop(self):
        if self._t and self._tid:
            user32.PostThreadMessageW(self._tid, WM_QUIT, 0, 0)
            self._t.join(2)
        self._t, self._tid, self.ok = None, 0, False


# ------------------------------------------------------------------ 送出 Ctrl＋V
class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("dwExtraInfo", ctypes.c_size_t)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("pad", ctypes.c_byte * 32)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


user32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]


def _key(vk, up=False):
    i = INPUT()
    i.type = 1
    i.u.ki = KEYBDINPUT(vk, 0, 0x2 if up else 0, 0, 0)
    return i


def paste_into(hwnd):
    """切回 hwnd 並送出 Ctrl＋V。先放開可能還按著的 Alt／Shift，避免變成別的組合鍵。"""
    if hwnd and user32.IsWindow(hwnd):
        user32.SetForegroundWindow(hwnd)
        time.sleep(0.18)
    seq = [_key(0x12, True), _key(0x10, True), _key(0x11), _key(0x56), _key(0x56, True), _key(0x11, True)]
    arr = (INPUT * len(seq))(*seq)
    user32.SendInput(len(seq), arr, ctypes.sizeof(INPUT))

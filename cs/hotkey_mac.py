"""macOS 全域快速鍵＋貼回剛才的程式。介面和 hotkey_win.py 相同。

- 快速鍵用 Carbon 的 RegisterEventHotKey（不需要任何權限；必須在主執行緒註冊，用 AppHelper.callAfter 排進主迴圈）。
- 貼回：切回按快速鍵前的程式，送出 ⌘V（CGEvent）。這一步需要「系統設定 → 隱私權與安全性 → 輔助使用」打開本程式；
  還沒打開時會跳出系統提示，內容仍然已經放進剪貼簿，使用者自己按 ⌘V 也可以。
"""
import ctypes
import threading
import time
from ctypes import CFUNCTYPE, POINTER, Structure, byref, c_int32, c_uint32, c_void_p

MOD = {"CMD": 0x100, "SHIFT": 0x200, "ALT": 0x800, "OPTION": 0x800, "CTRL": 0x1000}
KEY = {"V": 9, "SPACE": 49, "`": 50, "C": 8, "B": 11, "P": 35}
CHOICES = ["Alt+Shift+V", "Cmd+Shift+V", "Ctrl+Cmd+V", "Ctrl+Alt+V", "Cmd+Shift+Space", "（不使用）"]
DISPLAY = {"ALT": "⌥", "OPTION": "⌥", "SHIFT": "⇧", "CMD": "⌘", "CTRL": "⌃"}

_carbon = ctypes.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")
_ax = ctypes.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")


class EventTypeSpec(Structure):
    _fields_ = [("eventClass", c_uint32), ("eventKind", c_uint32)]


class EventHotKeyID(Structure):
    _fields_ = [("signature", c_uint32), ("id", c_uint32)]


HANDLER = CFUNCTYPE(c_int32, c_void_p, c_void_p, c_void_p)
_carbon.GetApplicationEventTarget.restype = c_void_p
_carbon.InstallEventHandler.argtypes = [c_void_p, HANDLER, c_uint32, POINTER(EventTypeSpec), c_void_p, POINTER(c_void_p)]
_carbon.InstallEventHandler.restype = c_int32
_carbon.RegisterEventHotKey.argtypes = [c_uint32, c_uint32, EventHotKeyID, c_void_p, c_uint32, POINTER(c_void_p)]
_carbon.RegisterEventHotKey.restype = c_int32
_carbon.UnregisterEventHotKey.argtypes = [c_void_p]
_ax.AXIsProcessTrusted.restype = ctypes.c_bool
_ax.AXIsProcessTrustedWithOptions.argtypes = [c_void_p]
_ax.AXIsProcessTrustedWithOptions.restype = ctypes.c_bool

_kEventClassKeyboard = int.from_bytes(b"keyb", "big")
_kEventHotKeyPressed = 5
_SIG = int.from_bytes(b"ZMSC", "big")


def parse(combo):
    mods, key = 0, None
    for part in (combo or "").upper().replace(" ", "").split("+"):
        if part in MOD:
            mods |= MOD[part]
        elif part in KEY:
            key = KEY[part]
    return mods, key


def display(combo):
    """Alt+Shift+V → ⌥⇧V（Mac 慣用寫法，給畫面顯示）。"""
    out = ""
    for part in (combo or "").split("+"):
        p = part.strip().upper()
        out += DISPLAY.get(p, part.strip())
    return out


def _on_main(fn, timeout=4):
    """在主執行緒執行 fn 並等結果（Carbon 快速鍵要在主執行緒註冊）。"""
    if threading.current_thread() is threading.main_thread():
        return fn()
    from PyObjCTools import AppHelper
    box, done = {}, threading.Event()

    def run():
        try:
            box["v"] = fn()
        except Exception as e:
            box["e"] = e
        done.set()
    AppHelper.callAfter(run)
    if not done.wait(timeout):
        raise RuntimeError("主程式還沒準備好")
    if "e" in box:
        raise box["e"]
    return box.get("v")


class Hotkey:
    _handler_installed = False
    _instances = []

    def __init__(self, on_press):
        self.on_press = on_press
        self.combo = ""
        self.ok = False
        self.error = ""
        self._ref = None
        self.prev_hwnd = None          # 按快速鍵當下最前面的程式（NSRunningApplication），貼上時切回去
        Hotkey._instances.append(self)

    @classmethod
    def _install(cls):
        if cls._handler_installed:
            return

        def handler(_call, _event, _user):
            for hk in cls._instances:
                if hk._ref:
                    try:
                        from AppKit import NSWorkspace
                        front = NSWorkspace.sharedWorkspace().frontmostApplication()
                        from Foundation import NSBundle
                        me = NSBundle.mainBundle().bundleIdentifier()
                        if front is not None and front.bundleIdentifier() != me:
                            hk.prev_hwnd = front
                    except Exception:
                        pass
                    threading.Thread(target=hk._fire, daemon=True).start()
            return 0
        cls._cb = HANDLER(handler)                 # 保留參照，不然會被回收
        spec = EventTypeSpec(_kEventClassKeyboard, _kEventHotKeyPressed)
        ref = c_void_p()
        err = _carbon.InstallEventHandler(_carbon.GetApplicationEventTarget(), cls._cb, 1, byref(spec), None, byref(ref))
        if err:
            raise RuntimeError("無法安裝快速鍵處理（%d）" % err)
        cls._handler_installed = True

    def _fire(self):
        try:
            self.on_press()
        except Exception as e:
            print("hotkey handler error:", e, flush=True)

    def set(self, combo):
        self.stop()
        self.combo = combo or ""
        mods, key = parse(self.combo)
        if key is None:
            self.ok, self.error = False, ""
            return False

        def reg():
            Hotkey._install()
            ref = c_void_p()
            err = _carbon.RegisterEventHotKey(key, mods, EventHotKeyID(_SIG, 1), _carbon.GetApplicationEventTarget(), 0, byref(ref))
            return err, ref
        try:
            err, ref = _on_main(reg)
        except Exception as e:
            self.ok, self.error = False, "快速鍵無法註冊：%s" % e
            return False
        self.ok = err == 0
        self._ref = ref if self.ok else None
        self.error = "" if self.ok else "快速鍵 %s 已被其他程式使用，請換一組" % display(self.combo)
        return self.ok

    def stop(self):
        if self._ref:
            ref, self._ref = self._ref, None
            try:
                _on_main(lambda: _carbon.UnregisterEventHotKey(ref))
            except Exception:
                pass
        self.ok = False


# ------------------------------------------------------------------ 貼回（⌘V）
def trusted(prompt=False):
    """本程式是否已在「輔助使用」打開（才能替使用者按 ⌘V）；prompt＝True 時跳出系統的設定提示。"""
    if not prompt:
        return bool(_ax.AXIsProcessTrusted())
    import objc
    from Foundation import NSDictionary
    opts = NSDictionary.dictionaryWithObject_forKey_(True, "AXTrustedCheckOptionPrompt")
    return bool(_ax.AXIsProcessTrustedWithOptions(c_void_p(objc.pyobjc_id(opts))))


def paste_into(app):
    """切回 app（NSRunningApplication）並送出 ⌘V；沒有輔助使用權限時回傳 False（內容已在剪貼簿）。"""
    if app is not None:
        try:
            app.activateWithOptions_(1 << 1)        # NSApplicationActivateIgnoringOtherApps
        except Exception:
            pass
        time.sleep(0.25)
    if not trusted():
        trusted(prompt=True)
        return False
    import Quartz
    src = Quartz.CGEventSourceCreate(Quartz.kCGEventSourceStateHIDSystemState)
    for down in (True, False):
        ev = Quartz.CGEventCreateKeyboardEvent(src, KEY["V"], down)
        Quartz.CGEventSetFlags(ev, Quartz.kCGEventFlagMaskCommand)
        Quartz.CGEventPost(Quartz.kCGHIDEventTap, ev)
        time.sleep(0.02)
    return True

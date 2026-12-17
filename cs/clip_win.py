"""Windows 剪貼簿：監看（序號輪詢）、讀取文字／圖片／檔案、寫入、取得複製來源程式。

* 監看：GetClipboardSequenceNumber 每 0.35 秒看一次，有變才讀；不用掛勾子，不會影響其他程式。
* 尊重其他程式的「請勿記錄」標記：密碼管理程式複製密碼時會放
  ExcludeClipboardContentFromMonitorProcessing、CanIncludeInClipboardHistory=0、Clipboard Viewer Ignore，
  看到就略過（和 Windows 內建剪貼簿歷程記錄同一套規則）。
* 自己寫進剪貼簿的內容會記下雜湊，監看到時不再重複記錄（避免互傳時兩台來回打轉）。
"""
import ctypes
import hashlib
import io
import os
import struct
import threading
import time
from ctypes import wintypes

user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
shell32 = ctypes.WinDLL("shell32", use_last_error=True)

CF_UNICODETEXT = 13
CF_HDROP = 15
CF_DIB = 8
CF_DIBV5 = 17
GMEM_MOVEABLE = 0x0002

user32.GetClipboardSequenceNumber.restype = wintypes.DWORD
user32.OpenClipboard.argtypes = [wintypes.HWND]
user32.OpenClipboard.restype = wintypes.BOOL
user32.CloseClipboard.restype = wintypes.BOOL
user32.EmptyClipboard.restype = wintypes.BOOL
user32.IsClipboardFormatAvailable.argtypes = [wintypes.UINT]
user32.IsClipboardFormatAvailable.restype = wintypes.BOOL
user32.GetClipboardData.argtypes = [wintypes.UINT]
user32.GetClipboardData.restype = wintypes.HANDLE
user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
user32.SetClipboardData.restype = wintypes.HANDLE
user32.RegisterClipboardFormatW.argtypes = [wintypes.LPCWSTR]
user32.RegisterClipboardFormatW.restype = wintypes.UINT
user32.GetClipboardOwner.restype = wintypes.HWND
user32.GetForegroundWindow.restype = wintypes.HWND
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalSize.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalSize.restype = ctypes.c_size_t
kernel32.GlobalFree.argtypes = [wintypes.HGLOBAL]
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
                                                ctypes.POINTER(wintypes.DWORD)]
shell32.DragQueryFileW.argtypes = [wintypes.HANDLE, wintypes.UINT, wintypes.LPWSTR, wintypes.UINT]
shell32.DragQueryFileW.restype = wintypes.UINT

_FMT_EXCLUDE = user32.RegisterClipboardFormatW("ExcludeClipboardContentFromMonitorProcessing")
_FMT_HISTORY = user32.RegisterClipboardFormatW("CanIncludeInClipboardHistory")
_FMT_IGNORE = user32.RegisterClipboardFormatW("Clipboard Viewer Ignore")


def _open(tries=20):
    for _ in range(tries):
        if user32.OpenClipboard(None):
            return True
        time.sleep(0.03)              # 別的程式正在用剪貼簿，稍等再試
    return False


def seq():
    return int(user32.GetClipboardSequenceNumber())


def _global_bytes(h):
    p = kernel32.GlobalLock(h)
    if not p:
        return b""
    try:
        return ctypes.string_at(p, kernel32.GlobalSize(h))
    finally:
        kernel32.GlobalUnlock(h)


def _owner_app():
    """複製來源的程式名稱（剪貼簿擁有者 → 前景視窗）。"""
    for hwnd in (user32.GetClipboardOwner(), user32.GetForegroundWindow()):
        if not hwnd:
            continue
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not pid.value:
            continue
        h = kernel32.OpenProcess(0x1000, False, pid.value)    # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            continue
        try:
            buf = ctypes.create_unicode_buffer(600)
            n = wintypes.DWORD(600)
            if kernel32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(n)):
                return os.path.basename(buf.value)
        finally:
            kernel32.CloseHandle(h)
    return ""


def read():
    """讀目前剪貼簿 → dict(kind, text|image(PNG bytes)|files, app, skip_reason) 或 None。"""
    if not _open():
        return None
    try:
        if user32.IsClipboardFormatAvailable(_FMT_EXCLUDE) or user32.IsClipboardFormatAvailable(_FMT_IGNORE):
            return dict(kind="", skip="程式要求不要記錄（例如密碼管理程式）")
        if user32.IsClipboardFormatAvailable(_FMT_HISTORY):
            h = user32.GetClipboardData(_FMT_HISTORY)
            b = _global_bytes(h) if h else b""
            if len(b) >= 4 and struct.unpack("<I", b[:4])[0] == 0:
                return dict(kind="", skip="程式要求不要記錄（例如密碼管理程式）")
        app = _owner_app()
        if user32.IsClipboardFormatAvailable(CF_HDROP):
            h = user32.GetClipboardData(CF_HDROP)
            files = []
            if h:
                n = shell32.DragQueryFileW(h, 0xFFFFFFFF, None, 0)
                for i in range(n):
                    ln = shell32.DragQueryFileW(h, i, None, 0)
                    buf = ctypes.create_unicode_buffer(ln + 1)
                    shell32.DragQueryFileW(h, i, buf, ln + 1)
                    files.append(buf.value)
            if files:
                return dict(kind="file", files=files, app=app)
        if user32.IsClipboardFormatAvailable(CF_UNICODETEXT):
            h = user32.GetClipboardData(CF_UNICODETEXT)
            if h:
                p = kernel32.GlobalLock(h)
                try:
                    text = ctypes.wstring_at(p) if p else ""
                finally:
                    kernel32.GlobalUnlock(h)
                if text.strip():
                    return dict(kind="text", text=text, app=app)
        fmt = CF_DIBV5 if user32.IsClipboardFormatAvailable(CF_DIBV5) else (
            CF_DIB if user32.IsClipboardFormatAvailable(CF_DIB) else 0)
        if fmt:
            h = user32.GetClipboardData(fmt)
            dib = _global_bytes(h) if h else b""
            png = _dib_to_png(dib)
            if png:
                return dict(kind="image", image=png, app=app)
        return None
    finally:
        user32.CloseClipboard()


def _dib_to_png(dib):
    """CF_DIB／CF_DIBV5 → PNG（在前面補上 BMP 檔頭交給 Pillow 解）。"""
    if len(dib) < 40:
        return b""
    from PIL import Image
    hsize, w, hgt, planes, bpp, comp = struct.unpack("<IiiHHI", dib[:20])
    ncolors = struct.unpack("<I", dib[32:36])[0]
    if bpp <= 8:
        ncolors = ncolors or (1 << bpp)
    extra = 12 if comp == 3 and hsize == 40 else 0          # BI_BITFIELDS：三個顏色遮罩
    off = 14 + hsize + extra + ncolors * 4
    bmp = b"BM" + struct.pack("<IHHI", 14 + len(dib), 0, 0, off) + dib
    try:
        im = Image.open(io.BytesIO(bmp))
        im.load()
        if bpp == 32 and comp in (3, 6) and hsize >= 108:
            im = im.convert("RGBA")
        elif bpp == 32:
            # 一般 32 位元 DIB 的透明度通常全是 0 → 當作不透明
            im = im.convert("RGB")
        out = io.BytesIO()
        im.save(out, "PNG", optimize=False)
        return out.getvalue()
    except Exception:
        return b""


# ------------------------------------------------------------------ 寫入
_last_written = {"hash": "", "at": 0.0}


def content_hash(kind, data):
    hs = hashlib.sha1()
    hs.update(kind.encode())
    if kind == "text":
        hs.update(data.encode("utf-8"))
    elif kind == "image":
        hs.update(data)
    else:
        hs.update("\n".join(data).encode("utf-8"))
    return hs.hexdigest()


def is_own_echo(h):
    """剛剛是自己寫進去的（10 秒內）→ 監看時不要再記一次。"""
    return h and h == _last_written["hash"] and time.time() - _last_written["at"] < 10


def _alloc(data: bytes):
    hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
    if not hmem:
        raise OSError("記憶體不足")
    p = kernel32.GlobalLock(hmem)
    ctypes.memmove(p, data, len(data))
    kernel32.GlobalUnlock(hmem)
    return hmem


def _set(items, h):
    if not _open(40):
        raise OSError("剪貼簿正被其他程式使用，請稍後再試")
    try:
        user32.EmptyClipboard()
        for fmt, data in items:
            hmem = _alloc(data)
            if not user32.SetClipboardData(fmt, hmem):
                kernel32.GlobalFree(hmem)
                raise OSError("寫入剪貼簿失敗")
        _last_written.update(hash=h, at=time.time())
    finally:
        user32.CloseClipboard()


def write_text(text):
    _set([(CF_UNICODETEXT, (text or "").encode("utf-16-le") + b"\0\0")], content_hash("text", text or ""))


def write_image(png: bytes):
    from PIL import Image
    im = Image.open(io.BytesIO(png))
    if im.mode not in ("RGB", "RGBA"):
        im = im.convert("RGBA" if "A" in im.mode or im.mode == "P" else "RGB")
    out = io.BytesIO()
    im.convert("RGB").save(out, "BMP")
    dib = out.getvalue()[14:]                                  # 去掉 BMP 檔頭 → CF_DIB
    items = [(CF_DIB, dib)]
    fmt_png = user32.RegisterClipboardFormatW("PNG")            # 也放一份 PNG（Office、瀏覽器、繪圖軟體讀得到透明度）
    items.append((fmt_png, png))
    _set(items, content_hash("image", png))


def write_files(paths):
    """複製檔案（CF_HDROP）：在檔案總管按「貼上」就會複製這些檔案。"""
    paths = [os.path.abspath(p) for p in paths if os.path.exists(p)]
    if not paths:
        raise OSError("找不到檔案")
    body = ("\0".join(paths) + "\0\0").encode("utf-16-le")
    header = struct.pack("<IiiII", 20, 0, 0, 0, 1)              # DROPFILES：pFiles=20、fWide=1
    _set([(CF_HDROP, header + body)], content_hash("file", paths))


# ------------------------------------------------------------------ 監看
class Watcher:
    """背景執行緒：剪貼簿有變就呼叫 on_change(dict)。"""

    def __init__(self, on_change, interval=0.35):
        self.on_change = on_change
        self.interval = interval
        self.paused = False
        self._stop = threading.Event()
        self._t = None

    def start(self):
        if self._t:
            return
        self._t = threading.Thread(target=self._run, daemon=True, name="clip-watch")
        self._t.start()

    def stop(self):
        self._stop.set()

    def _run(self):
        last = seq()
        while not self._stop.wait(self.interval):
            s = seq()
            if s == last:
                continue
            last = s
            if self.paused:
                continue
            time.sleep(0.12)              # 有些程式分幾次寫入剪貼簿，等一下再讀才完整
            last = seq()
            try:
                r = read()
            except Exception as e:      # 讀取失敗不要讓監看停掉
                print("clipboard read error:", e, flush=True)
                continue
            if r:
                try:
                    self.on_change(r)
                except Exception as e:
                    import traceback
                    traceback.print_exc()
                    print("clipboard handler error:", e, flush=True)

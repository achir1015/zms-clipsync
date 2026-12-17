"""依作業系統選剪貼簿與快速鍵模組：Windows → clip_win／hotkey_win；macOS → clip_mac／hotkey_mac。"""
import os
import sys

SUPPORTED = os.name == "nt" or sys.platform == "darwin"


def clip():
    if os.name == "nt":
        from . import clip_win as m
    elif sys.platform == "darwin":
        from . import clip_mac as m
    else:
        raise RuntimeError("這個作業系統還不支援直接讀寫剪貼簿")
    return m


def hotkey():
    if os.name == "nt":
        from . import hotkey_win as m
    elif sys.platform == "darwin":
        from . import hotkey_mac as m
    else:
        raise RuntimeError("這個作業系統還不支援快速鍵")
    return m

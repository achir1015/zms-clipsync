"""機密資料加密保存（配對群組金鑰、Claude API 金鑰）。

以 Fernet（AES-128-CBC＋HMAC）加密存進資料庫，金鑰在這台電腦的資料夾 vault.key；
資料庫備份檔外流也看不到。換電腦後解不開 → 重新配對、重新填金鑰即可。
"""
import os

from cryptography.fernet import Fernet, InvalidToken

_fernet = None


def _key_file():
    from .settings import data_dir
    return os.path.join(data_dir(), "vault.key")


def fernet():
    global _fernet
    if _fernet is None:
        p = _key_file()
        if not os.path.isfile(p):
            with open(p, "wb") as f:
                f.write(Fernet.generate_key())
        with open(p, "rb") as f:
            _fernet = Fernet(f.read().strip())
    return _fernet


def enc(text):
    return fernet().encrypt((text or "").encode("utf-8")).decode("ascii")


def dec(token):
    try:
        return fernet().decrypt((token or "").encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError):
        return None

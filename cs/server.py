"""本機網頁伺服器：程式畫面（和線上版同一份網頁）＋ JSON API＋剪貼簿事件。

只聽 127.0.0.1；每次開程式產生一組金鑰（KEY），API 要帶（網址 ?k= 或標頭 X-Key），
避免電腦上其他網頁偷連。登入後另有工作階段代號（X-Session）。

剪貼簿監看在背景執行緒；有新的一筆 → 存進資料庫 → 放進事件佇列，
畫面用「長輪詢」/api/clip_wait 拿到（不靠計時器，視窗縮小也照樣即時）→ 交給互傳模組送到其他裝置。
"""
import datetime
import json
import mimetypes
import os
import secrets
import sys
import threading
import time
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import APP_NAME, APP_VERSION, CREDIT, maintenance
from .core import Base, BizError, safe_name
from .seed import FUNCS, ROLES
from .settings import data_dir, program_dir, resource_dir

KEY = os.environ.get("CS_KEY") or secrets.token_urlsafe(18)
STATE = {"db": None, "st": None, "ready": False, "error": "", "native": None, "watcher": None, "hotkey": None,
         "active_uid": ""}
SESSIONS = {}
SITE = os.path.join(resource_dir(), "site")
if not os.path.isdir(SITE):
    SITE = program_dir()
SITE_ALLOW = ("index.html", "manifest.webmanifest", "favicon.ico", "version.json", "css/", "js/", "vendor/", "icons/",
              "assets/")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("image/svg+xml", ".svg")

# ---------------------------------------------------------------- 剪貼簿事件（長輪詢）
EVENTS = []                 # [(seq, uid, dict)]
EV_COND = threading.Condition()
EV_SEQ = [0]


def push_event(uid, ev):
    with EV_COND:
        EV_SEQ[0] += 1
        EVENTS.append((EV_SEQ[0], uid, ev))
        del EVENTS[:-300]
        EV_COND.notify_all()


class ApiError(Exception):
    def __init__(self, msg, code=400):
        super().__init__(msg)
        self.code = code


def _sess(h, q):
    sid = h.headers.get("X-Session") or q.get("s", "")
    a = SESSIONS.get(sid)
    if not a or not a.user:
        raise ApiError("請先登入", 401)
    return a


def _need_ready():
    if not STATE["ready"]:
        raise ApiError(STATE["error"] or "資料庫啟動中，請稍候…", 503)


def _user_info(a):
    return dict(uid=a.uid, name=a.user["name"], role=a.user["role"], dept=a.user["dept"], is_admin=bool(a.user["is_admin"]),
                perms={f[0]: a.level(f[0]) for f in FUNCS})


def _new_session(a):
    sid = secrets.token_urlsafe(18)
    SESSIONS[sid] = a
    STATE["active_uid"] = a.uid                 # 之後監看到的剪貼簿記在這位使用者名下
    st = STATE["st"]
    if st:
        st.last_user = a.uid
        st.save()
    return sid


def _iso(v):
    return v.strftime("%Y-%m-%d %H:%M:%S") if isinstance(v, datetime.datetime) else v


# ==================================================================== 登入與帳號
def api_state(h, q, body):
    a = SESSIONS.get(h.headers.get("X-Session") or "")
    out = dict(ready=STATE["ready"], error=STATE["error"], app=APP_NAME, version=APP_VERSION, credit=CREDIT,
               native=bool(STATE["native"]), funcs=[dict(id=f[0], name=f[1], desc=f[2]) for f in FUNCS],
               roles=ROLES, last_user=STATE["st"].last_user if STATE["st"] else "", os=os.name, mac=sys.platform == "darwin")
    if STATE["ready"]:
        b = Base(STATE["db"])
        out["has_users"] = b.has_users()
        out["company"] = dict(name=b.company().get("name", ""))
        out["remember_user"] = _remember_read()[0]
    if a and a.user:
        out["user"] = _user_info(a)
        hk = STATE.get("hotkey")
        out["hotkey"] = dict(combo=hk.combo if hk else "", ok=bool(hk and hk.ok), error=hk.error if hk else "")
        w = STATE.get("watcher")
        out["watching"] = bool(w and not w.paused)
    return out


def _remember_file():
    return os.path.join(data_dir(), "remember.json")


def _remember_read():
    try:
        with open(_remember_file(), encoding="utf-8") as f:
            o = json.load(f)
        return o.get("uid", ""), o.get("token", "")
    except Exception:
        return "", ""


def api_setup(h, q, body):
    _need_ready()
    Base(STATE["db"]).create_first_admin(body.get("uid"), body.get("name"), body.get("pw"))
    return api_login(h, q, body)


def api_login(h, q, body):
    _need_ready()
    a = Base(STATE["db"])
    a.login(body.get("uid"), body.get("pw"))
    if body.get("remember"):
        with open(_remember_file(), "w", encoding="utf-8") as f:
            json.dump(dict(uid=a.uid, token=a.remember_token()), f)
    return dict(session=_new_session(a), user=_user_info(a))


def api_login_auto(h, q, body):
    _need_ready()
    uid, tok = _remember_read()
    if not uid:
        raise BizError("沒有記住的帳號")
    a = Base(STATE["db"])
    try:
        a.login_token(uid, tok)
    except BizError:
        try:
            os.remove(_remember_file())
        except OSError:
            pass
        raise
    return dict(session=_new_session(a), user=_user_info(a))


def api_logout(h, q, body):
    a = SESSIONS.pop(h.headers.get("X-Session") or "", None)
    if a:
        if body.get("forget"):
            a.forget_token()
            try:
                os.remove(_remember_file())
            except OSError:
                pass
        if STATE["active_uid"] == a.uid:
            STATE["active_uid"] = ""
        a.logout()
    return {}


def api_password(h, q, body):
    _sess(h, q).change_password(body.get("old"), body.get("new"))
    return {}


def api_users(h, q, body):
    a = _sess(h, q)
    a.need("SYS", 1)
    rows = a.users()
    for r in rows:
        r["last_login"] = r["last_login"].strftime("%Y-%m-%d %H:%M") if r["last_login"] else ""
    return rows


def api_user_save(h, q, body):
    _sess(h, q).save_user(body.get("uid"), body.get("name"), body.get("role", ""), body.get("is_admin"),
                          body.get("active", 1), body.get("perms") or {}, pw=body.get("pw") or None,
                          is_new=body.get("is_new"), dept=body.get("dept", ""))
    return {}


def api_user_delete(h, q, body):
    _sess(h, q).delete_user(body.get("uid"))
    return {}


def api_audit(h, q, body):
    a = _sess(h, q)
    a.need("SYS", 1)
    rows = a.audit(400)
    for r in rows:
        r["at"] = r["at"].strftime("%Y-%m-%d %H:%M:%S")
    return rows


def api_company(h, q, body):
    a = _sess(h, q)
    if body:
        a.save_company(body.get("name"), body.get("options"))
        _apply_options(a.options())
    c = a.company()
    from . import clipsys
    CHOICES = clipsys.hotkey().CHOICES if clipsys.SUPPORTED else []
    return dict(name=c.get("name", ""), options=a.options(), hotkeys=CHOICES, has_ai_key=bool(a.ai_key()),
                data_dir=data_dir())


def _apply_options(o):
    hk = STATE.get("hotkey")
    if hk and (o.get("hotkey") or "") != hk.combo:
        hk.set(o.get("hotkey") or "")


def api_pref(h, q, body):
    return _sess(h, q).pref(body or None)


def api_stats(h, q, body):
    return _sess(h, q).stats()


# ==================================================================== 剪貼簿歷史
def api_clips(h, q, body):
    a = _sess(h, q)
    p = dict(q, **(body or {}))
    rows, total = a.clips(p.get("q", ""), p.get("kind", ""), p.get("category", ""), p.get("flag", ""), p.get("source", ""),
                          int(p.get("limit") or 200), int(p.get("offset") or 0), with_text=bool(p.get("text")))
    return dict(items=rows, total=total)


def api_clip_get(h, q, body):
    a = _sess(h, q)
    r = a.clip(body.get("id") or q.get("id"))
    if r["kind"] == "file":
        r["files"] = [dict(name=n, size=os.path.getsize(p) if os.path.isfile(p) else 0, exists=os.path.exists(p))
                      for n, p in a.clip_files(r)]
        r["can_send"] = bool(a.clip_path(r))
    r.pop("paths", None)
    return r


def api_clip_update(h, q, body):
    a = _sess(h, q)
    return a.clip_update(body.get("id"), **{k: body.get(k) for k in ("pinned", "fav", "sensitive", "category", "tags",
                                                                       "note", "text", "shared")})


def api_clip_delete(h, q, body):
    return dict(n=_sess(h, q).clip_delete(body.get("ids") or []))


def api_clip_clear(h, q, body):
    return dict(n=_sess(h, q).clip_clear(keep_pinned=True))


def _write_os_clipboard(a, r):
    """把一筆歷史放回系統剪貼簿。"""
    from . import clipsys
    if not clipsys.SUPPORTED:
        raise BizError("這個作業系統還不能直接寫入剪貼簿")
    clip_win = clipsys.clip()
    if r["kind"] == "text":
        clip_win.write_text(r.get("text") or "")
    elif r["kind"] == "image":
        p = a.clip_path(r)
        if not p:
            raise BizError("圖片檔不見了")
        with open(p, "rb") as f:
            clip_win.write_image(f.read())
    else:
        files = [p for _, p in a.clip_files(r)]
        if not files:
            raise BizError("檔案已不在原來的位置，無法複製")
        clip_win.write_files(files)


def api_clip_copy(h, q, body):
    """放回系統剪貼簿；paste＝True 時縮小本程式、切回剛才的視窗並貼上（快速貼上）。"""
    a = _sess(h, q)
    r = a.clip(body.get("id"))
    if body.get("text") is not None and r["kind"] == "text":
        r["text"] = body["text"]                     # 例如只複製純文字、去除格式後的版本
    _write_os_clipboard(a, r)
    a.clip_used(r["id"])
    if body.get("paste") and not _paste_back():
        return dict(need_ax=True)
    return {}


def api_text_copy(h, q, body):
    """把一段文字（AI 結果、範本）放進剪貼簿；save＝True 也存成一筆歷史。"""
    a = _sess(h, q)
    text = body.get("text") or ""
    if not text.strip():
        raise BizError("沒有內容")
    cid = 0
    if body.get("save"):
        r = a.clip_save("text", text=text, source=body.get("source") or "AI 助秘", app=body.get("app") or "",
                        category=body.get("category") or "")
        cid = r[0] if r else 0
    from . import clipsys
    if clipsys.SUPPORTED and body.get("copy", True):
        clipsys.clip().write_text(text)
    if body.get("paste") and not _paste_back():
        return dict(id=cid, need_ax=True)
    return dict(id=cid)


def _paste_back():
    """快速貼上：縮小本程式、切回剛才的程式並按「貼上」。Mac 沒有輔助使用權限時回傳 False（內容已在剪貼簿）。"""
    nat, hk = STATE.get("native"), STATE.get("hotkey")
    from . import clipsys
    if not nat or not clipsys.SUPPORTED:
        return True
    prev = hk.prev_hwnd if hk else None
    mod = clipsys.hotkey()
    if sys.platform == "darwin" and not mod.trusted():
        mod.trusted(prompt=True)
        nat.minimize()
        return False

    def go():
        nat.minimize()
        time.sleep(0.15)
        mod.paste_into(prev)
    threading.Thread(target=go, daemon=True).start()
    return True


def api_clip_wait(h, q, body):
    """長輪詢：等到有比 after 新的剪貼簿事件（最多 25 秒）。after＝-1 只回目前序號。"""
    a = _sess(h, q)
    after = int(q.get("after") or body.get("after") or 0)
    if after < 0:
        return dict(seq=EV_SEQ[0], events=[])
    deadline = time.time() + 25
    with EV_COND:
        while True:
            evs = [dict(e, seq=s) for s, u, e in EVENTS if s > after and u in (a.uid, "*")]
            if evs or time.time() >= deadline:
                return dict(seq=EV_SEQ[0], events=evs)
            EV_COND.wait(max(0.1, deadline - time.time()))


def api_clip_add(h, q, body):
    """新增文字（手動輸入、從網頁貼上）。"""
    a = _sess(h, q)
    a.need("CLIP", 1)
    r = a.clip_save("text", text=body.get("text") or "", source=body.get("source") or "手動新增",
                    category=body.get("category") or "", tags=body.get("tags") or "")
    if not r:
        raise BizError("內容是空白或被敏感資訊規則略過")
    push_event(a.uid, dict(type="clip", id=r[0], new=r[1], kind="text", local=True, manual=True))
    return dict(id=r[0])


def api_text_convert(h, q, body):
    """簡繁轉換（OpenCC，台灣用語）。"""
    import opencc
    mode = {"s2t": "s2twp", "t2s": "tw2sp"}.get(body.get("mode"), "s2twp")
    return dict(text=opencc.OpenCC(mode + ".json").convert(body.get("text") or ""))


# ==================================================================== 分類、範本
def api_categories(h, q, body):
    return _sess(h, q).categories()


def api_category_save(h, q, body):
    return _sess(h, q).category_save(body.get("name"), body.get("old") or "")


def api_category_delete(h, q, body):
    return _sess(h, q).category_delete(body.get("name"))


def api_templates(h, q, body):
    return _sess(h, q).templates()


def api_template_save(h, q, body):
    a = _sess(h, q)
    return dict(id=a.template_save(body.get("id"), body.get("name"), body.get("body"), body.get("category"),
                                   body.get("shared")))


def api_template_delete(h, q, body):
    _sess(h, q).template_delete(body.get("id"))
    return {}


def api_template_use(h, q, body):
    a = _sess(h, q)
    text = a.template_render(body.get("id"))
    from . import clipsys
    if body.get("copy", True) and clipsys.SUPPORTED:
        clipsys.clip().write_text(text)
    if body.get("paste"):
        _paste_back()
    return dict(text=text)


# ==================================================================== 多機互傳
def api_group(h, q, body):
    a = _sess(h, q)
    return dict(group=a.group(), devices=a.devices())


def api_group_save(h, q, body):
    a = _sess(h, q)
    return dict(group=a.group_save(body.get("gid"), body.get("name"), body.get("mode"), body.get("secret")))


def api_group_leave(h, q, body):
    _sess(h, q).group_leave()
    return {}


def api_device_seen(h, q, body):
    a = _sess(h, q)
    a.device_seen(body.get("device_id"), body.get("name"), body.get("platform"))
    return dict(blocked=a.blocked(body.get("device_id")))


def api_device_update(h, q, body):
    return _sess(h, q).device_update(body.get("device_id"), body.get("blocked"), bool(body.get("remove")))


def api_transfers(h, q, body):
    return _sess(h, q).transfers()


def api_transfer_log(h, q, body):
    a = _sess(h, q)
    a.transfer_log(body.get("dir") or "out", body.get("peer") or "", body.get("kind") or "text", body.get("preview") or "",
                   body.get("size") or 0, body.get("clip_id") or 0)
    return {}


def api_clip_receive(h, q, body):
    """別台傳來的文字（圖片、檔案走 POST /clip-in）。"""
    a = _sess(h, q)
    return _receive(a, body, None)


def _receive(a, meta, payload):
    a.need("SYNC", 1)
    dev = str(meta.get("device_id") or "")
    if dev and a.blocked(dev):
        raise BizError("這台裝置已被封鎖")
    kind = meta.get("kind") or "text"
    o = a.options()
    allowed = [x.strip() for x in str(o.get("sync_kinds") or "").split(",")]
    if kind not in allowed:
        raise BizError("公司設定不接收這一類（%s）" % kind)
    src = str(meta.get("from") or "其他裝置")[:60]
    if kind == "text":
        r = a.clip_save("text", text=meta.get("text") or "", source=src, device_id=dev, app=meta.get("app") or "",
                        category=meta.get("category") or "", tags=meta.get("tags") or "")
    elif kind == "image":
        r = a.clip_save("image", image=payload or b"", source=src, device_id=dev, app=meta.get("app") or "",
                        category=meta.get("category") or "")
    else:
        parts, off = [], 0
        for f in meta.get("files") or []:
            n = int(f.get("size") or 0)
            parts.append((f.get("name") or "檔案", (payload or b"")[off:off + n]))
            off += n
        if not parts:
            raise BizError("沒有檔案")
        r = a.clip_save("file", names_data=parts, source=src, device_id=dev, app=meta.get("app") or "",
                        category=meta.get("category") or "")
    if not r:
        raise BizError("內容是空白")
    cid = r[0]
    a.transfer_log("in", src, kind, (meta.get("text") or meta.get("preview") or "")[:200], len(payload or b"") or
                   len((meta.get("text") or "").encode("utf-8")), cid)
    applied = False
    from . import clipsys
    if meta.get("apply") and clipsys.SUPPORTED:
        try:
            _write_os_clipboard(a, a.clip(cid))
            applied = True
        except Exception as e:
            print("apply clipboard failed:", e, flush=True)
    push_event(a.uid, dict(type="clip", id=cid, new=r[1], kind=kind, local=False, source=src, applied=applied))
    return dict(id=cid, applied=applied)


# ==================================================================== AI 助秘
def api_ai_settings(h, q, body):
    a = _sess(h, q)
    a.need("AI", 1)
    if body:
        a.need("AI", 2)
        if "key" in body:
            a.ai_key_set(body.get("key") or "")
        opts = {k: body[k] for k in ("ai_provider", "ai_model", "ollama_url", "ollama_model") if k in body}
        if opts:
            a.save_ai_options(opts)
    o = a.options()
    from . import ai
    return dict(provider=o.get("ai_provider"), model=o.get("ai_model"), ollama_url=o.get("ollama_url"),
                ollama_model=o.get("ollama_model"), has_key=bool(a.ai_key()),
                ollama_models=ai.ollama_models(o.get("ollama_url")))


def api_ai_run(h, q, body):
    """body：{action, provider?, req:{system, messages, effort, max_tokens}, images:[clip id]}"""
    from . import ai
    a = _sess(h, q)
    a.need("AI", 1)
    o = a.options()
    req = dict(body.get("req") or {})
    imgs = [int(x) for x in body.get("images") or []]
    if imgs:
        blocks = []
        for cid in imgs[:5]:
            r = a.clip(cid, text=False)
            p = a.clip_path(r)
            if r["kind"] == "image" and p:
                with open(p, "rb") as f:
                    blocks.append(ai.image_block(f.read()))
        msgs = list(req.get("messages") or [])
        if msgs and blocks:
            last = msgs[-1]
            c = last.get("content")
            last = dict(last, content=blocks + ([{"type": "text", "text": c}] if isinstance(c, str) else list(c or [])))
            msgs[-1] = last
            req["messages"] = msgs
    provider = body.get("provider") or o.get("ai_provider") or "claude"
    try:
        if provider == "ollama":
            res = ai.call_ollama(o.get("ollama_url"), o.get("ollama_model"), req)
        else:
            res = ai.call_claude(a.ai_key(), o.get("ai_model"), req)
    except ai.AIError as e:
        raise BizError(str(e))
    inp = json.dumps(req.get("messages") or [], ensure_ascii=False)[:20000]
    a.ai_log(body.get("action") or "", provider, res.get("model") or "", inp, res["text"], res["usage"]["in"],
             res["usage"]["out"])
    return dict(res, provider=provider)


def api_ai_history(h, q, body):
    return _sess(h, q).ai_history()


# ==================================================================== 檔案、備份、範例
def api_save_file(h, q, body):
    a = _sess(h, q)
    name = safe_name(body.get("name"), "匯出.txt")
    path = os.path.join(a.export_dir(), name)
    base, ext = os.path.splitext(path)
    i = 2
    while os.path.exists(path):
        path = "%s (%d)%s" % (base, i, ext)
        i += 1
    if body.get("b64"):
        import base64
        with open(path, "wb") as f:
            f.write(base64.b64decode(body["b64"]))
    else:
        with open(path, "w", encoding="utf-8-sig" if name.lower().endswith(".csv") else "utf-8", newline="") as f:
            f.write(body.get("text") or "")
    a.log("save_file", os.path.basename(path))
    if body.get("reveal", True) and STATE["native"]:
        STATE["native"].reveal(path)
    return dict(path=path)


def api_clip_export(h, q, body):
    """把一筆圖片／檔案另存到「文件\\資料助秘跨裝置同步剪貼簿」並在檔案總管顯示。"""
    import shutil
    a = _sess(h, q)
    r = a.clip(body.get("id"))
    out = []
    if r["kind"] == "image":
        p = a.clip_path(r)
        if p:
            dst = os.path.join(a.export_dir(), "圖片-%s.png" % r["created_at"].replace(":", "").replace(" ", "-"))
            shutil.copy2(p, dst)
            out.append(dst)
    elif r["kind"] == "file":
        d = os.path.join(a.export_dir(), "檔案-%d" % r["id"])
        os.makedirs(d, exist_ok=True)
        for n, p in a.clip_files(r):
            if os.path.isfile(p):
                shutil.copy2(p, os.path.join(d, n))
        out.append(d)
    else:
        dst = os.path.join(a.export_dir(), "文字-%d.txt" % r["id"])
        with open(dst, "w", encoding="utf-8") as f:
            f.write(r.get("text") or "")
        out.append(dst)
    if out and STATE["native"]:
        STATE["native"].reveal(out[0])
    return dict(paths=out)


def api_backup(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    folder = body.get("folder") or a.export_dir()
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M")
    path = os.path.join(folder, "剪貼簿備份-%s.sql.gz" % stamp)
    maintenance.backup(STATE["st"], path)
    a.log("backup", "", path)
    if STATE["native"]:
        STATE["native"].reveal(path)
    return dict(paths=[path], note="圖片與檔案副本在資料夾 %s\\clips，請一併備份" % data_dir())


def api_restore(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    p = body.get("path") or ""
    if not os.path.isfile(p):
        raise BizError("找不到備份檔")
    maintenance.restore(STATE["st"], p)
    a.log("restore", STATE["st"].database, p)
    return dict(target="跨裝置同步剪貼簿資料庫")


def api_shortcut(h, q, body):
    try:
        maintenance.create_desktop_shortcut()
    except RuntimeError as e:
        raise BizError(str(e))
    return {}


def api_demo_make(h, q, body):
    from . import demo
    a = _sess(h, q)
    a.need("SYS")
    r = demo.make(a)
    push_event(a.uid, dict(type="reload"))
    return r


def api_demo_clear(h, q, body):
    from . import demo
    a = _sess(h, q)
    a.need("SYS")
    r = demo.clear(a)
    push_event(a.uid, dict(type="reload"))
    return r


def api_watch(h, q, body):
    """暫停／繼續記錄剪貼簿（例如要複製密碼時先暫停）。"""
    _sess(h, q)
    w = STATE.get("watcher")
    if w:
        w.paused = not bool(body.get("on", True))
    return dict(watching=bool(w and not w.paused))


GET_OK = {"state", "users", "audit", "company", "pref", "stats", "clips", "clip_wait", "categories", "templates",
          "group", "transfers", "ai_settings", "ai_history", "update_check"}


def api_native(h, q, body):
    what = body.get("what")
    if what not in ("open_url", "fullscreen"):
        _sess(h, q)
    nat = STATE["native"]
    if not nat:
        raise BizError("這個功能只有電腦版才有")
    if what == "pick_file":
        return nat.pick_files(body.get("kind") or "any", bool(body.get("multiple", True)))
    if what == "pick_folder":
        return nat.pick_folder(body.get("start") or "")
    if what == "reveal":
        return nat.reveal(body.get("path") or "")
    if what == "open_path":
        p = body.get("path") or ""
        if os.path.isdir(p):
            if os.name == "nt":
                os.startfile(p)
            else:
                import subprocess
                subprocess.Popen(["open", p])
            return True
        return nat.reveal(p)
    if what == "open_url":
        return nat.open_url(body.get("url") or "")
    if what == "fullscreen":
        return nat.set_fullscreen(bool(body.get("on")))
    if what == "minimize":
        return nat.minimize()
    if what == "on_top":
        return nat.on_top(bool(body.get("on")))
    raise BizError("沒有這個功能")


# ==================================================================== 系統
def api_update_check(h, q, body):
    import urllib.error
    try:
        info = maintenance.check_update()
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return dict(latest=True, info=None, current=APP_VERSION,
                        note="目前還沒有發佈到網路上的新版本，您使用的就是最新版。")
        raise ApiError("無法連到更新伺服器：%s" % e)
    except Exception as e:
        raise ApiError("無法連到更新伺服器：%s" % e)
    return dict(latest=info is None, info=info, current=APP_VERSION)


def api_update_install(h, q, body):
    a = _sess(h, q)
    a.need("SYS")
    info = maintenance.check_update()
    if not info or not info.get("name"):
        raise ApiError("找不到可以自動安裝的新版本，請到發佈頁下載")
    path = maintenance.download(info["url"])
    maintenance.launch_installer(path)
    threading.Timer(1.5, lambda: STATE.get("quit") and STATE["quit"]()).start()
    return dict(ok=True)


# ==================================================================== 剪貼簿監看
def on_clipboard(r):
    """背景執行緒：本機剪貼簿有新內容。"""
    if not STATE["ready"] or not r or not r.get("kind"):
        return
    from . import clipsys
    clip_win = clipsys.clip()
    data = r.get("text") if r["kind"] == "text" else (r.get("image") if r["kind"] == "image" else r.get("files"))
    if clip_win.is_own_echo(clip_win.content_hash(r["kind"], data)):
        return
    uid = STATE["active_uid"] or (STATE["st"].last_user if STATE["st"] else "")
    if not uid:
        return
    db = STATE["db"]
    a = Base(db)
    u = db.row("SELECT * FROM sys_user WHERE uid=%s AND active=1", (uid,))
    if not u:
        return
    a.user = u
    o = a.options()
    if not o.get("capture_" + r["kind"], True):
        return
    skip = {x.strip().lower() for x in str(o.get("skip_apps") or "").split(",") if x.strip()}
    if (r.get("app") or "").lower() in skip:
        return
    try:
        res = a.clip_save(r["kind"], text=r.get("text") or "", image=r.get("image"), files=r.get("files"),
                          source="本機", app=r.get("app") or "", opts=o)
    finally:
        db.close()
    if res:
        push_event(uid, dict(type="clip", id=res[0], new=res[1], kind=r["kind"], local=True, sensitive=res[2]))
        if res[1] and res[0] % 50 == 0:
            try:
                a.cleanup()
            except Exception:
                traceback.print_exc()


# ==================================================================== HTTP
ROUTES = {n[4:]: f for n, f in globals().items() if n.startswith("api_") and callable(f)}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "ZMSClipSync"

    def log_message(self, *a):
        pass

    def _q(self):
        u = urllib.parse.urlsplit(self.path)
        return u.path, {k: v[-1] for k, v in urllib.parse.parse_qs(u.query).items()}

    def _send(self, code, data, ctype="application/json; charset=utf-8"):
        if not isinstance(data, (bytes, bytearray)):
            data = json.dumps(data, ensure_ascii=False, default=_iso).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def _key_ok(self, q):
        return (self.headers.get("X-Key") or q.get("k")) == KEY

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path, q = self._q()
        if path.startswith("/api/"):
            return self._api(path[5:], q, None)
        if path.startswith("/clip-media/"):
            return self._clip_media(path, q)
        return self._static(path)

    def _clip_media(self, path, q):
        """圖片（PNG）或檔案內容（?f=檔名）。互傳時網頁用這個讀出來再送到其他裝置。"""
        if not self._key_ok(q):
            return self._send(403, b"forbidden", "text/plain")
        try:
            a = _sess(self, q)
            r = a.clip(int(path.rsplit("/", 1)[-1]), text=False)
            if r["kind"] == "image":
                fp = a.clip_path(r)
            elif r["kind"] == "file":
                fp = dict(a.clip_files(r)).get(q.get("f") or "")
            else:
                fp = ""
            if STATE["db"]:
                STATE["db"].close()
        except (ApiError, BizError, ValueError):
            return self._send(404, b"not found", "text/plain")
        if not fp or not os.path.isfile(fp):
            return self._send(404, b"not found", "text/plain")
        size = os.path.getsize(fp)
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(fp)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "private, max-age=3600")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(fp, "rb") as f:
            try:
                while True:
                    buf = f.read(65536)
                    if not buf:
                        break
                    self.wfile.write(buf)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def do_POST(self):
        path, q = self._q()
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        if path == "/clip-in":
            return self._clip_in(q, raw)
        if not path.startswith("/api/"):
            return self._send(404, {"error": "not found"})
        return self._api(path[5:], q, raw, post=True)

    def _clip_in(self, q, raw):
        """收到別台傳來的圖片／檔案：中繼資料放標頭 X-Meta（網址編碼的 JSON），內容是本文。"""
        if not self._key_ok(q):
            return self._send(403, {"ok": False, "error": "金鑰不正確"})
        try:
            a = _sess(self, q)
            meta = json.loads(urllib.parse.unquote(self.headers.get("X-Meta") or "{}"))
            res = _receive(a, meta, raw)
            if STATE["db"]:
                STATE["db"].close()
            return self._send(200, {"ok": True, "data": res})
        except ApiError as e:
            return self._send(e.code, {"ok": False, "error": str(e)})
        except BizError as e:
            return self._send(400, {"ok": False, "error": str(e)})
        except Exception as e:
            traceback.print_exc()
            return self._send(500, {"ok": False, "error": "程式錯誤：%s" % e})

    def _api(self, name, q, raw, post=False):
        if not self._key_ok(q):
            return self._send(403, {"ok": False, "error": "金鑰不正確"})
        f = ROUTES.get(name)
        if not f or (not post and name not in GET_OK):
            return self._send(404, {"ok": False, "error": "沒有這個功能：" + name})
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
            res = f(self, q, body)
            if STATE["db"]:
                STATE["db"].close()
            return self._send(200, {"ok": True, "data": res})
        except ApiError as e:
            return self._send(e.code, {"ok": False, "error": str(e)})
        except BizError as e:
            return self._send(400, {"ok": False, "error": str(e)})
        except Exception as e:
            traceback.print_exc()
            return self._send(500, {"ok": False, "error": "程式錯誤：%s" % e})

    def _static(self, path):
        rel = urllib.parse.unquote(path).lstrip("/") or "index.html"
        if not (rel in SITE_ALLOW or any(rel.startswith(p) for p in SITE_ALLOW if p.endswith("/"))):
            return self._send(404, b"not found", "text/plain")
        fp = os.path.normpath(os.path.join(SITE, rel))
        if not fp.startswith(os.path.normpath(SITE)) or not os.path.isfile(fp):
            return self._send(404, b"not found", "text/plain")
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
            ctype += "; charset=utf-8"
        with open(fp, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def handle_error(self, request, client_address):
        import sys
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


DESKTOP_PORT = 47991     # 固定連接埠：網址不變，視窗內的設定（裝置代號、教學看過）才會保留


def serve(port=0):
    if port is None:
        try:
            srv = Server(("127.0.0.1", DESKTOP_PORT), Handler)
        except OSError:
            srv = Server(("127.0.0.1", 0), Handler)
    else:
        srv = Server(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_database(st=None, watch=True, on_hotkey=None):
    """啟動內建資料庫並建表；Windows 版接著開始監看剪貼簿、註冊快速鍵（在背景執行緒呼叫）。"""
    from .database import DB
    from .dbserver import LocalDatabaseServer
    from .settings import Settings
    try:
        st = st or Settings.load()
        STATE["st"] = st
        if st.mode == "embedded":
            srv = LocalDatabaseServer(st)
            STATE["dbserver"] = srv
            srv.start()
            st.save()
        db = DB(st)
        db.prepare()
        db.close()
        STATE["db"], STATE["ready"] = db, True
        o = Base(db).options()
        try:
            Base(db).cleanup()
        except Exception:
            traceback.print_exc()
        db.close()
        from . import clipsys
        if watch and clipsys.SUPPORTED and not os.environ.get("CS_NO_WATCH"):
            w = clipsys.clip().Watcher(on_clipboard)
            w.start()
            STATE["watcher"] = w
            if on_hotkey:
                hk = clipsys.hotkey().Hotkey(on_hotkey)
                hk.set(o.get("hotkey") or "")
                STATE["hotkey"] = hk
    except Exception as e:
        traceback.print_exc()
        STATE["error"] = "資料庫啟動失敗：%s" % e


def stop_database():
    w = STATE.get("watcher")
    if w:
        w.stop()
    hk = STATE.get("hotkey")
    if hk:
        try:
            hk.stop()
        except Exception:
            pass
    srv = STATE.get("dbserver")
    if srv:
        srv.stop()

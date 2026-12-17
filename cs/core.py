"""服務層：登入與權限、使用者、操作紀錄、公司設定、剪貼簿歷史、分類、範本、配對群組、裝置、互傳紀錄。

所有規則都在服務層檢查（畫面只負責顯示），剪貼簿監看、互傳也共用同一套。
"""
import datetime
import json

from . import passwords, vault
from .seed import FUNC_NAMES, FUNCS, LEVEL_NAMES, ROLES


class BizError(Exception):
    """可以直接顯示給使用者看的錯誤。"""


class Base:
    def __init__(self, db):
        self.db = db
        self.user = None
        self.perms = {}

    # ================================================================ 登入、權限、紀錄
    @property
    def uid(self):
        return self.user["uid"] if self.user else ""

    def has_users(self) -> bool:
        return bool(self.db.value("SELECT COUNT(*) FROM sys_user"))

    def login(self, uid, pw):
        u = self.db.row("SELECT * FROM sys_user WHERE uid=%s", ((uid or "").strip(),))
        if not u or not passwords.verify(pw, u["pw_hash"]):
            self.db.exec("INSERT INTO sys_audit_log (uid, action, detail) VALUES (%s, 'login_fail', '')", (uid or "",))
            raise BizError("帳號或密碼錯誤")
        if not u["active"]:
            raise BizError("此帳號已停用，請洽系統管理員")
        self.user = u
        self.perms = {r["func"]: r["lvl"] for r in self.db.rows("SELECT func, lvl FROM sys_user_perm WHERE uid=%s",
                                                                 (u["uid"],))}
        self.db.exec("UPDATE sys_user SET last_login=NOW() WHERE uid=%s", (u["uid"],))
        self.log("login", u["uid"])
        return u

    def logout(self):
        if self.user:
            self.log("logout", self.uid)
        self.user, self.perms = None, {}

    def level(self, func) -> int:
        if not self.user:
            return 0
        if self.user["is_admin"]:
            return 2
        return int(self.perms.get(func, 0))

    def can(self, func, lvl=1) -> bool:
        return self.level(func) >= lvl

    def need(self, func, lvl=2):
        if not self.can(func, lvl):
            raise BizError("您沒有「%s」的%s權限" % (FUNC_NAMES.get(func, func), LEVEL_NAMES.get(lvl, "")))

    def log(self, action, target="", detail=""):
        try:
            self.db.exec("INSERT INTO sys_audit_log (uid, action, target, detail) VALUES (%s, %s, %s, %s)",
                         (self.uid, action, str(target)[:80], str(detail)[:1000]))
        except Exception:
            pass

    # ================================================================ 使用者
    def users(self):
        rows = self.db.rows("SELECT uid, name, role, dept, is_admin, active, demo, last_login FROM sys_user ORDER BY demo, uid")
        perms = self.db.rows("SELECT uid, func, lvl FROM sys_user_perm")
        for u in rows:
            u["perms"] = {p["func"]: p["lvl"] for p in perms if p["uid"] == u["uid"]}
        return rows

    def user_options(self):
        return [(r["uid"], r["name"]) for r in
                self.db.rows("SELECT uid, name FROM sys_user WHERE active=1 ORDER BY uid")]

    def create_first_admin(self, uid, name, pw):
        if self.has_users():
            raise BizError("系統已有使用者")
        self._check_new_password(pw)
        self._insert_user(uid, name, pw, "系統管理員", True)

    def save_user(self, uid, name, role, is_admin, active, perms, pw=None, is_new=False, dept=""):
        self.need("SYS")
        uid = (uid or "").strip()
        if not uid or not (name or "").strip():
            raise BizError("帳號與姓名必填")
        if is_new:
            if self.db.value("SELECT 1 FROM sys_user WHERE uid=%s", (uid,)):
                raise BizError("帳號 %s 已存在" % uid)
            self._check_new_password(pw)
            self._insert_user(uid, name, pw, role, is_admin, perms, dept)
        else:
            if uid == self.uid and (not is_admin or not active) and self.user["is_admin"]:
                raise BizError("不能取消自己的管理員身分或停用自己")
            if (not is_admin or not active) and not self.db.value(
                    "SELECT COUNT(*) FROM sys_user WHERE is_admin=1 AND active=1 AND uid<>%s", (uid,)):
                raise BizError("至少要保留一位啟用中的系統管理員")
            self.db.exec("UPDATE sys_user SET name=%s, role=%s, dept=%s, is_admin=%s, active=%s WHERE uid=%s",
                         (name.strip(), role, dept or "", int(bool(is_admin)), int(bool(active)), uid))
            self._write_perms(uid, perms)
            if pw:
                self._check_new_password(pw)
                self.db.exec("UPDATE sys_user SET pw_hash=%s WHERE uid=%s", (passwords.make(pw), uid))
        self.log("user_save", uid, json.dumps({"role": role, "admin": bool(is_admin), "perms": perms},
                                               ensure_ascii=False))

    def _insert_user(self, uid, name, pw, role, is_admin, perms=None, dept=""):
        uid = (uid or "").strip()
        if not uid:
            raise BizError("請輸入帳號")
        self.db.exec("INSERT INTO sys_user (uid, name, pw_hash, role, dept, is_admin) VALUES (%s, %s, %s, %s, %s, %s)",
                     (uid, (name or uid).strip(), passwords.make(pw), role, dept or "", int(bool(is_admin))))
        self._write_perms(uid, perms if perms is not None else ROLES.get(role, {}))

    def _write_perms(self, uid, perms):
        self.db.exec("DELETE FROM sys_user_perm WHERE uid=%s", (uid,))
        self.db.exec_many("INSERT INTO sys_user_perm (uid, func, lvl) VALUES (%s, %s, %s)",
                          [(uid, f, int((perms or {}).get(f, 0))) for f, _, _ in FUNCS])

    @staticmethod
    def _check_new_password(pw):
        if len(pw or "") < 6:
            raise BizError("密碼至少 6 個字")

    def change_password(self, old, new):
        if not passwords.verify(old, self.db.value("SELECT pw_hash FROM sys_user WHERE uid=%s", (self.uid,))):
            raise BizError("舊密碼不正確")
        self._check_new_password(new)
        self.db.exec("UPDATE sys_user SET pw_hash=%s WHERE uid=%s", (passwords.make(new), self.uid))
        self.log("password", self.uid)

    def delete_user(self, uid):
        self.need("SYS")
        if uid == self.uid:
            raise BizError("不能刪除自己")
        if self.db.value("SELECT 1 FROM sys_audit_log WHERE uid=%s AND action NOT IN ('login','logout','login_fail') "
                         "LIMIT 1", (uid,)):
            raise BizError("此帳號已有操作紀錄，請改為「停用」以保留稽核軌跡")
        self.db.exec("DELETE FROM sys_user_perm WHERE uid=%s", (uid,))
        self.db.exec("DELETE FROM sys_user WHERE uid=%s", (uid,))
        self.log("user_delete", uid)

    def audit(self, limit=500, uid="", target=""):
        where, args = [], []
        if uid:
            where.append("uid=%s")
            args.append(uid)
        if target:
            where.append("target LIKE %s")
            args.append("%" + target + "%")
        sql = "SELECT * FROM sys_audit_log%s ORDER BY id DESC LIMIT %%s" % (
            (" WHERE " + " AND ".join(where)) if where else "")
        return self.db.rows(sql, tuple(args) + (limit,))



    # ================================================================ 公司設定、個人偏好
    def company(self):
        return self.db.row("SELECT * FROM sys_company WHERE id=1") or {}

    def options(self):
        from .seed import DEFAULT_OPTIONS
        c = self.company()
        try:
            o = json.loads(c.get("options") or "{}")
        except ValueError:
            o = {}
        return dict(DEFAULT_OPTIONS, **o)

    def save_company(self, name=None, options=None):
        self.need("SYS")
        vals = {}
        if name is not None:
            vals["name"] = (name or "").strip()[:120]
        if options is not None:
            o = self.options()
            o.update({k: v for k, v in options.items() if k in o})
            vals["options"] = json.dumps(o, ensure_ascii=False)
        if vals:
            self.db.exec("UPDATE sys_company SET %s WHERE id=1" % ", ".join("%s=%%s" % k for k in vals),
                         tuple(vals.values()))
        self.log("company", "", json.dumps({k: v for k, v in vals.items()}, ensure_ascii=False)[:900])


    def export_dir(self):
        """匯出、備份的資料夾：文件\\資料助秘跨裝置同步剪貼簿。"""
        import os
        docs = os.path.join(os.path.expanduser("~"), "Documents")
        od = os.path.join(os.path.expanduser("~"), "OneDrive", "Documents")
        if os.path.isdir(od) and not os.path.isdir(docs):
            docs = od
        d = os.path.join(docs, "資料助秘跨裝置同步剪貼簿")
        os.makedirs(d, exist_ok=True)
        return d

    def pref(self, patch=None):
        r = self.db.row("SELECT data FROM cs_pref WHERE uid=%s", (self.uid,))
        cur = json.loads(r["data"]) if r and r["data"] else {}
        if patch:
            cur.update(patch)
            self.db.exec("REPLACE INTO cs_pref (uid, data) VALUES (%s, %s)", (self.uid, json.dumps(cur, ensure_ascii=False)))
        return cur

    # ================================================================ 這台電腦記住我
    def remember_token(self):
        import hashlib
        import secrets
        tok = secrets.token_urlsafe(24)
        self.db.exec("UPDATE sys_user SET remember=%s WHERE uid=%s", (hashlib.sha256(tok.encode()).hexdigest(), self.uid))
        return tok

    def login_token(self, uid, tok):
        import hashlib
        u = self.db.row("SELECT * FROM sys_user WHERE uid=%s", (uid or "",))
        if not u or not tok or not u["active"] or u["remember"] != hashlib.sha256(tok.encode()).hexdigest():
            raise BizError("自動登入已失效，請重新登入")
        self.user = u
        self.perms = {r["func"]: r["lvl"] for r in self.db.rows("SELECT func, lvl FROM sys_user_perm WHERE uid=%s",
                                                                 (u["uid"],))}
        self.db.exec("UPDATE sys_user SET last_login=NOW() WHERE uid=%s", (u["uid"],))
        self.log("login_auto", u["uid"])
        return u

    def forget_token(self):
        self.db.exec("UPDATE sys_user SET remember='' WHERE uid=%s", (self.uid,))

    # ================================================================ 剪貼簿歷史
    CLIP_COLS = ("id, uid, kind, preview, blob_path, size, width, height, source, device_id, app, category, tags, note, "
                 "pinned, fav, sens AS `sensitive`, sent, use_count, created_at, used_at, demo")

    def clips(self, q="", kind="", category="", flag="", source="", limit=200, offset=0, with_text=False):
        """看得到的：自己的＋全公司共用素材（uid 空白）。flag：pinned／fav／sensitive；source：local／remote。"""
        self.need("CLIP", 1)
        where, args = ["(uid=%s OR uid='')"], [self.uid]
        if kind:
            where.append("kind=%s")
            args.append(kind)
        if category == "（未分類）":
            where.append("category=''")
        elif category:
            where.append("category=%s")
            args.append(category)
        if flag in ("pinned", "fav", "sensitive"):
            where.append("%s=1" % {"sensitive": "sens"}.get(flag, flag))
        elif flag == "shared":
            where.append("uid=''")
        if source == "local":
            where.append("device_id=''")
        elif source == "remote":
            where.append("device_id<>''")
        if q:
            for w in str(q).split():
                where.append("(text LIKE %s OR preview LIKE %s OR tags LIKE %s OR note LIKE %s OR app LIKE %s OR source LIKE %s)")
                args += ["%" + w + "%"] * 6
        cols = self.CLIP_COLS + (", text" if with_text else "")
        rows = self.db.rows("SELECT %s FROM cs_clip WHERE %s ORDER BY pinned DESC, created_at DESC, id DESC LIMIT %%s OFFSET %%s"
                            % (cols, " AND ".join(where)), tuple(args) + (int(limit), int(offset)))
        total = self.db.value("SELECT COUNT(*) FROM cs_clip WHERE %s" % " AND ".join(where), tuple(args))
        return [self._clip_out(r) for r in rows], int(total or 0)

    @staticmethod
    def _clip_out(r):
        for k in ("created_at", "used_at"):
            if r.get(k):
                r[k] = r[k].strftime("%Y-%m-%d %H:%M:%S")
        r["shared"] = r.get("uid") == ""
        if r.get("sensitive") and "text" in r:
            r["masked"] = mask(r["text"] or "")
        return r

    def clip(self, cid, text=True):
        self.need("CLIP", 1)
        r = self.db.row("SELECT %s%s, paths, hash FROM cs_clip WHERE id=%%s AND (uid=%%s OR uid='')"
                        % (self.CLIP_COLS, ", text" if text else ""), (int(cid), self.uid))
        if not r:
            raise BizError("找不到這筆剪貼簿（可能已被刪除）")
        return self._clip_out(r)

    def clip_path(self, r):
        """圖片 PNG 或檔案副本資料夾的實際路徑（沒有則空字串）。"""
        import os
        from .settings import data_dir
        if not r.get("blob_path"):
            return ""
        p = os.path.normpath(os.path.join(data_dir(), "clips", r["blob_path"]))
        return p if os.path.exists(p) else ""

    def clip_files(self, r):
        """檔案種類：[(名稱, 實際路徑)]；有副本用副本，沒有就用原始路徑。"""
        import os
        d = self.clip_path(r)
        if d and os.path.isdir(d):
            return [(n, os.path.join(d, n)) for n in sorted(os.listdir(d))]
        try:
            paths = json.loads(r.get("paths") or "[]")
        except ValueError:
            paths = []
        return [(os.path.basename(p), p) for p in paths if os.path.exists(p)]

    def clip_save(self, kind, text="", image=None, files=None, source="", device_id="", app="", opts=None,
                  uid=None, category="", tags="", note="", demo=0, created_at=None, names_data=None):
        """存一筆剪貼簿（本機監看到的或別台傳來的）。回傳 (id, 是否新的, sensitive) 或 None（被規則略過）。

        names_data：別台傳來的檔案 [(檔名, 位元組)]。"""
        import os
        from .settings import data_dir
        opts = opts or self.options()
        uid = self.uid if uid is None else uid
        text = text or ""
        sens = 0
        if kind == "text":
            if not text.strip():
                return None
            if opts.get("sensitive") != "off" and is_sensitive(text):
                if opts.get("sensitive") == "skip" and not device_id:
                    return None
                sens = 1
            data_hash = _sha1("text", text.encode("utf-8"))
        elif kind == "image":
            data_hash = _sha1("image", image or b"")
        else:
            names = [n for n, _ in names_data] if names_data else [os.path.basename(p) for p in files or []]
            text = "\n".join(names)
            data_hash = _sha1("file", ("\n".join(files or []) if not names_data else
                                       "|".join("%s:%d" % (n, len(b)) for n, b in names_data)).encode("utf-8"))
        old = self.db.row("SELECT id FROM cs_clip WHERE hash=%s AND uid=%s ORDER BY id DESC LIMIT 1", (data_hash, uid))
        if old:
            # 同樣的內容再複製一次：移到最上面，保留原本的釘選、分類、標籤
            self.db.exec("UPDATE cs_clip SET created_at=NOW(), use_count=use_count+1, source=IF(%s<>'', %s, source), "
                         "device_id=IF(%s<>'', %s, device_id) WHERE id=%s",
                         (source, source, device_id, device_id, old["id"]))
            return old["id"], False, sens
        month = datetime.datetime.now().strftime("%Y%m")
        base = os.path.join(data_dir(), "clips", month)
        os.makedirs(base, exist_ok=True)
        blob_path, size, w, h, paths = "", 0, 0, 0, None
        if kind == "text":
            size = len(text.encode("utf-8"))
            preview = " ".join(text.split())[:200]
        elif kind == "image":
            from PIL import Image
            import io
            im = Image.open(io.BytesIO(image))
            w, h = im.size
            name = data_hash[:16] + ".png"
            with open(os.path.join(base, name), "wb") as f:
                f.write(image)
            blob_path, size = month + "/" + name, len(image)
            preview = "圖片 %d×%d" % (w, h)
        else:
            folder = "f_" + data_hash[:16]
            dst = os.path.join(base, folder)
            if names_data:
                os.makedirs(dst, exist_ok=True)
                for n, b in names_data:
                    n = safe_name(n)
                    with open(os.path.join(dst, n), "wb") as f:
                        f.write(b)
                    size += len(b)
                blob_path = month + "/" + folder
            else:
                paths = [p for p in files or [] if os.path.exists(p)]
                size = sum(_tree_size(p) for p in paths)
                only_files = all(os.path.isfile(p) for p in paths)
                if paths and only_files and size <= float(opts.get("file_copy_mb") or 0) * 1024 * 1024:
                    os.makedirs(dst, exist_ok=True)
                    import shutil
                    for p in paths:
                        shutil.copy2(p, os.path.join(dst, safe_name(os.path.basename(p))))
                    blob_path = month + "/" + folder
            n = len(text.splitlines())
            preview = ("%d 個檔案：" % n if n > 1 else "檔案：") + "、".join(text.splitlines()[:4])
            preview = preview[:200]
        if sens:
            preview = mask(preview)[:200]
        if not category:
            category = guess_category(kind, text, app)
        cid = self.db.exec(
            "INSERT INTO cs_clip (uid, kind, text, preview, blob_path, paths, size, width, height, hash, source, device_id, app, "
            "category, tags, note, sens, demo%s) VALUES (%s)" % (
                ", created_at" if created_at else "", ", ".join(["%s"] * (18 + (1 if created_at else 0)))),
            (uid, kind, text, preview, blob_path, json.dumps(paths, ensure_ascii=False) if paths else None, size, w, h,
             data_hash, source, device_id, app[:80], category, tags, note, sens, demo) + ((created_at,) if created_at else ()))
        return cid, True, sens

    def clip_update(self, cid, **kw):
        r = self.clip(cid, text=False)
        if r["shared"] and not self.can("CLIP", 2):
            raise BizError("全公司共用素材只有「剪貼簿歷史」維護權限的人可以修改")
        vals = {}
        for k in ("pinned", "fav", "sensitive"):
            if k in kw and kw[k] is not None:
                vals[{"sensitive": "sens"}.get(k, k)] = int(bool(kw[k]))
        for k, n in (("category", 30), ("tags", 200), ("note", 5000)):
            if k in kw and kw[k] is not None:
                vals[k] = str(kw[k]).strip()[:n]
        if kw.get("text") is not None and r["kind"] == "text":
            t = str(kw["text"])
            vals["text"] = t
            vals["preview"] = " ".join(t.split())[:200]
            vals["size"] = len(t.encode("utf-8"))
            vals["hash"] = _sha1("text", t.encode("utf-8"))
        if kw.get("shared") is not None:
            self.need("CLIP", 2)
            vals["uid"] = "" if kw["shared"] else self.uid
        if vals:
            self.db.exec("UPDATE cs_clip SET %s WHERE id=%%s" % ", ".join("%s=%%s" % k for k in vals),
                         tuple(vals.values()) + (int(cid),))
        return self.clip(cid, text=False)

    def clip_used(self, cid):
        self.db.exec("UPDATE cs_clip SET use_count=use_count+1, used_at=NOW() WHERE id=%s", (int(cid),))

    def clip_delete(self, ids):
        import os
        import shutil
        n = 0
        for cid in ids or []:
            r = self.db.row("SELECT id, uid, blob_path FROM cs_clip WHERE id=%s AND (uid=%s OR uid='')", (int(cid), self.uid))
            if not r:
                continue
            if r["uid"] == "" and not self.can("CLIP", 2):
                continue
            p = self.clip_path(r)
            self.db.exec("DELETE FROM cs_clip WHERE id=%s", (r["id"],))
            if p and not self.db.value("SELECT 1 FROM cs_clip WHERE blob_path=%s LIMIT 1", (r["blob_path"],)):
                shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)
            n += 1
        if n:
            self.log("clip_delete", "", "%d 筆" % n)
        return n

    def clip_clear(self, keep_pinned=True):
        """清除自己的歷史（釘選、我的最愛保留）。"""
        ids = [r["id"] for r in self.db.rows(
            "SELECT id FROM cs_clip WHERE uid=%s" + (" AND pinned=0 AND fav=0" if keep_pinned else ""), (self.uid,))]
        return self.clip_delete(ids)

    def cleanup(self):
        """依公司設定自動清除太舊、太多的歷史（釘選、我的最愛、共用素材不刪）。"""
        o = self.options()
        days = int(o.get("keep_days") or 0)
        mx = int(o.get("keep_max") or 0)
        ids = []
        if days > 0:
            ids += [r["id"] for r in self.db.rows("SELECT id FROM cs_clip WHERE uid<>'' AND pinned=0 AND fav=0 AND "
                                                  "created_at < NOW() - INTERVAL %s DAY", (days,))]
        if mx > 0:
            for u in self.db.rows("SELECT uid, COUNT(*) n FROM cs_clip WHERE uid<>'' AND pinned=0 AND fav=0 GROUP BY uid"):
                if u["n"] > mx:
                    ids += [r["id"] for r in self.db.rows(
                        "SELECT id FROM cs_clip WHERE uid=%s AND pinned=0 AND fav=0 ORDER BY created_at ASC LIMIT %s",
                        (u["uid"], u["n"] - mx))]
        if not ids:
            return 0
        for cid in ids:
            r = self.db.row("SELECT id, blob_path FROM cs_clip WHERE id=%s", (cid,))
            if r:
                p = self.clip_path(r)
                self.db.exec("DELETE FROM cs_clip WHERE id=%s", (cid,))
                if p and not self.db.value("SELECT 1 FROM cs_clip WHERE blob_path=%s LIMIT 1", (r["blob_path"],)):
                    import os
                    import shutil
                    shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)
        return len(ids)

    # ================================================================ 分類
    def categories(self):
        rows = self.db.rows("SELECT id, name, sort, demo FROM cs_category ORDER BY sort, id")
        cnt = {r["category"]: r["n"] for r in self.db.rows(
            "SELECT category, COUNT(*) n FROM cs_clip WHERE uid=%s OR uid='' GROUP BY category", (self.uid,))}
        for r in rows:
            r["n"] = cnt.get(r["name"], 0)
        return dict(items=rows, none=cnt.get("", 0))

    def category_save(self, name, old=""):
        self.need("CLIP", 1)
        name = (name or "").strip()[:30]
        if not name:
            raise BizError("請輸入分類名稱")
        if old:
            self.db.exec("UPDATE cs_category SET name=%s WHERE name=%s", (name, old))
            self.db.exec("UPDATE cs_clip SET category=%s WHERE category=%s", (name, old))
            self.db.exec("UPDATE cs_template SET category=%s WHERE category=%s", (name, old))
        else:
            self.db.exec("INSERT IGNORE INTO cs_category (name, sort) VALUES (%s, %s)",
                         (name, int(self.db.value("SELECT COALESCE(MAX(sort),0)+1 FROM cs_category") or 0)))
        return self.categories()

    def category_delete(self, name):
        self.need("CLIP", 2)
        self.db.exec("DELETE FROM cs_category WHERE name=%s", (name,))
        self.db.exec("UPDATE cs_clip SET category='' WHERE category=%s", (name,))
        return self.categories()

    # ================================================================ 範本
    def templates(self):
        self.need("CLIP", 1)
        rows = self.db.rows("SELECT * FROM cs_template WHERE uid=%s OR shared=1 OR uid='' ORDER BY sort, id", (self.uid,))
        for r in rows:
            r["created_at"] = r["created_at"].strftime("%Y-%m-%d")
            r["mine"] = r["uid"] == self.uid
            r["can_edit"] = r["mine"] or self.can("CLIP", 2)
        return rows

    def template_save(self, tid, name, body, category="", shared=False):
        self.need("CLIP", 1)
        name = (name or "").strip()[:60]
        if not name:
            raise BizError("請輸入範本名稱")
        if shared and not self.can("CLIP", 2):
            shared = False
        if tid:
            r = self.db.row("SELECT uid FROM cs_template WHERE id=%s", (int(tid),))
            if not r or (r["uid"] != self.uid and not self.can("CLIP", 2)):
                raise BizError("只能修改自己的範本")
            self.db.exec("UPDATE cs_template SET name=%s, body=%s, category=%s, shared=%s WHERE id=%s",
                         (name, body or "", category or "", int(bool(shared)), int(tid)))
            return int(tid)
        return self.db.exec("INSERT INTO cs_template (uid, name, body, category, shared, sort) VALUES (%s,%s,%s,%s,%s,%s)",
                            (self.uid, name, body or "", category or "", int(bool(shared)),
                             int(self.db.value("SELECT COALESCE(MAX(sort),0)+1 FROM cs_template") or 0)))

    def template_delete(self, tid):
        r = self.db.row("SELECT uid FROM cs_template WHERE id=%s", (int(tid),))
        if not r:
            return
        if r["uid"] != self.uid and not self.can("CLIP", 2):
            raise BizError("只能刪除自己的範本")
        self.db.exec("DELETE FROM cs_template WHERE id=%s", (int(tid),))

    def template_render(self, tid):
        r = self.db.row("SELECT body FROM cs_template WHERE id=%s", (int(tid),))
        if not r:
            raise BizError("找不到範本")
        self.db.exec("UPDATE cs_template SET use_count=use_count+1 WHERE id=%s", (int(tid),))
        now = datetime.datetime.now()
        rep = {"{日期}": now.strftime("%Y-%m-%d"),
               "{民國日期}": "%d 年 %d 月 %d 日" % (now.year - 1911, now.month, now.day),
               "{時間}": now.strftime("%H:%M"), "{公司}": self.company().get("name") or "（公司名稱）",
               "{姓名}": (self.user or {}).get("name") or ""}
        body = r["body"] or ""
        for k, v in rep.items():
            body = body.replace(k, v)
        return body

    # ================================================================ 配對群組、裝置、互傳紀錄
    def group(self):
        self.need("SYNC", 1)
        r = self.db.row("SELECT gid, name, mode, secret, created_at FROM cs_group WHERE uid=%s", (self.uid,))
        if not r:
            return None
        r["secret"] = vault.dec(r["secret"]) or ""
        r["created_at"] = r["created_at"].strftime("%Y-%m-%d %H:%M")
        return r if r["secret"] else None

    def group_save(self, gid, name, mode, secret):
        self.need("SYNC", 1)
        if not gid or not secret:
            raise BizError("配對資料不完整")
        self.db.exec("REPLACE INTO cs_group (uid, gid, name, mode, secret) VALUES (%s,%s,%s,%s,%s)",
                     (self.uid, str(gid)[:40], str(name or "")[:60], "fixed" if mode == "fixed" else "random",
                      vault.enc(secret)))
        self.log("pair", str(gid)[:12], mode)
        return self.group()

    def group_leave(self):
        self.need("SYNC", 1)
        self.db.exec("DELETE FROM cs_group WHERE uid=%s", (self.uid,))
        self.db.exec("DELETE FROM cs_device WHERE uid=%s AND demo=0", (self.uid,))
        self.log("unpair")

    def devices(self):
        self.need("SYNC", 1)
        rows = self.db.rows("SELECT * FROM cs_device WHERE uid=%s ORDER BY last_seen DESC, id", (self.uid,))
        for r in rows:
            for k in ("first_seen", "last_seen"):
                r[k] = r[k].strftime("%Y-%m-%d %H:%M") if r[k] else ""
        return rows

    def device_seen(self, device_id, name, platform):
        self.need("SYNC", 1)
        self.db.exec("INSERT INTO cs_device (uid, device_id, name, platform, last_seen) VALUES (%s,%s,%s,%s,NOW()) "
                     "ON DUPLICATE KEY UPDATE name=VALUES(name), platform=VALUES(platform), last_seen=NOW()",
                     (self.uid, str(device_id)[:40], str(name or "")[:60], str(platform or "")[:20]))

    def device_update(self, device_id, blocked=None, remove=False):
        self.need("SYNC", 1)
        if remove:
            self.db.exec("DELETE FROM cs_device WHERE uid=%s AND device_id=%s", (self.uid, device_id))
        elif blocked is not None:
            self.db.exec("UPDATE cs_device SET blocked=%s WHERE uid=%s AND device_id=%s",
                         (int(bool(blocked)), self.uid, device_id))
        return self.devices()

    def blocked(self, device_id):
        return bool(self.db.value("SELECT blocked FROM cs_device WHERE uid=%s AND device_id=%s", (self.uid, device_id)))

    def transfer_log(self, direction, peer, kind, preview, size, clip_id=0):
        self.db.exec("INSERT INTO cs_transfer (uid, dir, peer, kind, preview, size, clip_id) VALUES (%s,%s,%s,%s,%s,%s,%s)",
                     (self.uid, direction, str(peer)[:60], kind, str(preview)[:200], int(size or 0), int(clip_id or 0)))
        if direction == "out" and clip_id:
            self.db.exec("UPDATE cs_clip SET sent=sent+1 WHERE id=%s", (int(clip_id),))

    def transfers(self, limit=200):
        self.need("SYNC", 1)
        rows = self.db.rows("SELECT * FROM cs_transfer WHERE uid=%s ORDER BY id DESC LIMIT %s", (self.uid, int(limit)))
        for r in rows:
            r["at"] = r["at"].strftime("%Y-%m-%d %H:%M:%S")
        return rows

    # ================================================================ AI 設定
    def ai_key(self):
        r = self.company()
        return vault.dec(r.get("ai_key") or "") or ""

    def ai_key_set(self, key):
        self.need("AI", 2)
        self.db.exec("UPDATE sys_company SET ai_key=%s WHERE id=1", (vault.enc(key.strip()) if key else "",))
        self.log("ai_key", "", "清除" if not key else "設定")

    def save_ai_options(self, opts):
        """AI 設定（AI 維護權限即可，不需要系統管理）。"""
        self.need("AI", 2)
        o = self.options()
        o.update({k: str(v)[:200] for k, v in opts.items() if k in ("ai_provider", "ai_model", "ollama_url", "ollama_model")})
        self.db.exec("UPDATE sys_company SET options=%s WHERE id=1", (json.dumps(o, ensure_ascii=False),))
        self.log("ai_settings", "", json.dumps(opts, ensure_ascii=False)[:300])

    def ai_log(self, action, provider, model, inp, out, tin=0, tout=0):
        self.db.exec("INSERT INTO cs_ai_log (uid, action, provider, model, input, output, tokens_in, tokens_out) "
                     "VALUES (%s,%s,%s,%s,%s,%s,%s,%s)", (self.uid, action[:30], provider, model[:60], inp[:60000],
                                                          out[:60000], int(tin), int(tout)))

    def ai_history(self, limit=50):
        rows = self.db.rows("SELECT id, action, provider, model, LEFT(input, 300) input, output, at FROM cs_ai_log "
                            "WHERE uid=%s ORDER BY id DESC LIMIT %s", (self.uid, int(limit)))
        for r in rows:
            r["at"] = r["at"].strftime("%Y-%m-%d %H:%M")
        return rows

    # ================================================================ 首頁統計
    def stats(self):
        u = self.uid
        one = lambda sql, *a: int(self.db.value(sql, a) or 0)  # noqa: E731
        return dict(
            total=one("SELECT COUNT(*) FROM cs_clip WHERE uid=%s OR uid=''", u),
            today=one("SELECT COUNT(*) FROM cs_clip WHERE (uid=%s OR uid='') AND created_at >= CURDATE()", u),
            pinned=one("SELECT COUNT(*) FROM cs_clip WHERE (uid=%s OR uid='') AND pinned=1", u),
            images=one("SELECT COUNT(*) FROM cs_clip WHERE (uid=%s OR uid='') AND kind='image'", u),
            files=one("SELECT COUNT(*) FROM cs_clip WHERE (uid=%s OR uid='') AND kind='file'", u),
            sent=one("SELECT COUNT(*) FROM cs_transfer WHERE uid=%s AND dir='out'", u),
            received=one("SELECT COUNT(*) FROM cs_transfer WHERE uid=%s AND dir='in'", u),
            devices=one("SELECT COUNT(*) FROM cs_device WHERE uid=%s", u),
            ai=one("SELECT COUNT(*) FROM cs_ai_log WHERE uid=%s", u))


# ==================================================================== 工具函式
def _sha1(kind, data):
    import hashlib
    h = hashlib.sha1()
    h.update(kind.encode())
    h.update(data)
    return h.hexdigest()


def _tree_size(p):
    import os
    if os.path.isfile(p):
        return os.path.getsize(p)
    n = 0
    for root, _, files in os.walk(p):
        for f in files:
            try:
                n += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return n


def safe_name(name, default="檔案"):
    import os
    name = os.path.basename(str(name or "").replace("\\", "/")).strip() or default
    for ch in '<>:"/\\|?*\0':
        name = name.replace(ch, "_")
    return name[:150]


_SENS = None


def _luhn(digits):
    s, alt = 0, False
    for ch in reversed(digits):
        d = int(ch)
        if alt:
            d *= 2
            if d > 9:
                d -= 9
        s += d
        alt = not alt
    return s % 10 == 0


def is_sensitive(text):
    """疑似敏感資訊：信用卡號（Luhn 檢查）、身分證字號、API 金鑰、「密碼：」後面接一串字。"""
    import re
    global _SENS
    if _SENS is None:
        _SENS = dict(
            card=re.compile(r"(?<!\d)(?:\d[ -]?){13,19}(?!\d)"),
            twid=re.compile(r"(?<![A-Za-z0-9])[A-Z][12]\d{8}(?!\d)"),
            key=re.compile(r"\b(?:sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|"
                           r"AIza[0-9A-Za-z_-]{35}|hf_[A-Za-z0-9]{30,})"),
            pw=re.compile(r"(?:密碼|password|passwd|pwd)\s*[:：=]\s*\S{4,}", re.I))
    t = text[:20000]
    if _SENS["key"].search(t) or _SENS["pw"].search(t) or _SENS["twid"].search(t):
        return True
    for m in _SENS["card"].finditer(t):
        d = re.sub(r"\D", "", m.group())
        if 13 <= len(d) <= 19 and _luhn(d):
            return True
    return False


def mask(text):
    """遮住敏感內容：只留前 2 與後 2 個字。"""
    t = " ".join((text or "").split())
    if len(t) <= 6:
        return "•" * len(t)
    return t[:2] + "•" * min(16, len(t) - 4) + t[-2:]


def guess_category(kind, text, app):
    """自動分類（使用者可以再改）。"""
    import re
    a = (app or "").lower()
    if kind == "image":
        return "圖像素材"
    if kind == "file":
        low = (text or "").lower()
        if re.search(r"\.(mp4|mov|mkv|avi|wav|mp3|m4a|srt|ass|prproj|aep|drp)\b", low):
            return "影音剪輯"
        if re.search(r"\.(png|jpe?g|gif|webp|psd|ai|svg|heic)\b", low):
            return "圖像素材"
        return "文書"
    t = (text or "").strip()
    if re.fullmatch(r"https?://\S+", t):
        return "網址"
    if any(x in a for x in ("code", "devenv", "pycharm", "idea", "notepad++", "sublime", "windowsterminal", "powershell")) or \
            re.search(r"(def |function |class |import |#include|=>|\{\s*\n|;\s*\n)", t):
        return "程式碼"
    if any(x in a for x in ("premiere", "afterfx", "resolve", "capcut", "vegas", "audition", "aegisub")) or \
            re.search(r"\d\d:\d\d:\d\d[,.]\d{3}\s*-->", t):
        return "影音剪輯"
    if any(x in a for x in ("photoshop", "illustrator", "gimp", "krita", "clipstudio", "figma")):
        return "圖像素材"
    if any(x in a for x in ("winword", "excel", "powerpnt", "wps", "onenote", "acrobat", "outlook")):
        return "文書"
    return ""

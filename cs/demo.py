"""虛擬範例：一鍵建立練習用的帳號、剪貼簿歷史（文字、程式碼、網址、圖片、檔案）、範本、配對裝置與互傳紀錄。

全部標記 demo=1，可以一鍵清除，不會動到真的資料。
真正的「模擬裝置互傳」在網頁（js/sync.js 的虛擬裝置），不用網路就能練習配對與收發。
"""
import datetime
import io
import os

from . import passwords
from .seed import ROLES

DEMO_USERS = [("demo_user", "示範使用者（小美）", "一般使用者", "企劃部"),
              ("demo_boss", "示範主管（陳經理）", "主管", "管理部")]
DEMO_PW = "demo123"

TEXTS = [
    ("文書", "本公司 115 年度員工旅遊訂於 5 月 16 日（星期六）舉行，地點為花蓮太魯閣，請各部門於 4 月 30 日前回報參加人數。", "Word"),
    ("文書", "會議記錄\n1. 第二季營收目標 1,200 萬元，業務部負責追蹤。\n2. 新進人員教育訓練改為線上課程。\n3. 下次會議：6 月 3 日下午 2 點。", "WINWORD.EXE"),
    ("影音剪輯", "1\n00:00:01,000 --> 00:00:04,200\n歡迎收看資料助秘教學影片\n\n2\n00:00:04,300 --> 00:00:08,000\n今天要介紹跨裝置同步剪貼簿", "Aegisub.exe"),
    ("影音剪輯", "片頭 0:00～0:05 Logo 動畫｜0:05～0:30 主持人開場｜0:30 進入第一段：如何配對裝置｜B-roll：手機與筆電並排", "Adobe Premiere Pro.exe"),
    ("圖像素材", "封面配色：主色 #1E5BB8（資料助秘藍）、輔色 #F7B500（亮黃）、背景 #F4F8FD；字體思源黑體 Bold 72pt", "Photoshop.exe"),
    ("程式碼", "def greet(name):\n    \"\"\"打招呼\"\"\"\n    return f\"你好，{name}！\"\n\nprint(greet(\"小柯\"))", "Code.exe"),
    ("網址", "https://github.com/achir1015/zms-clipsync", "chrome.exe"),
    ("創意靈感", "影片點子：用「一天的剪貼簿」說故事——早上在手機複製的地址，中午在電腦貼到出差單，下午傳到 iPad 給客戶簽名。", "OneNote.exe"),
    ("創意靈感", "標語草稿：複製一次，到處都能貼。／你的剪貼簿，跟著你走。／資料助秘，幫你記住每一個靈感。", "Notepad.exe"),
    ("", "Taipei 101, No. 7, Section 5, Xinyi Road, Xinyi District, Taipei City 110", "LINE.exe"),
    ("", "AI 摘要練習：資料助秘跨裝置同步剪貼簿可以在 Windows、Mac、iPhone、iPad、Android 與線上版之間互傳文字、圖片與檔案，配對時使用六碼隨機或固定碼認證，資料在裝置之間直接傳送並以 AES-GCM 加密，不經過雲端伺服器保存。歷史紀錄可以分類、釘選、加標籤，敏感資訊會自動遮住，也可以請 AI 助秘摘要、翻譯、潤飾或把多段素材彙整成企劃大綱。", "chrome.exe"),
    ("", "信用卡號：4111 1111 1111 1111（測試用卡號，示範敏感資訊會被自動遮住）", "Notepad.exe"),
]

DEVICES = [("demo-iphone-01", "小美的 iPhone 15", "iPhone"), ("demo-mac-01", "設計部 MacBook Pro", "Mac"),
           ("demo-ipad-01", "會議室 iPad", "iPad"), ("demo-android-01", "業務 Android 手機", "Android")]


def _image(title, color, w=640, h=360):
    from PIL import Image, ImageDraw, ImageFont
    im = Image.new("RGB", (w, h), color)
    d = ImageDraw.Draw(im)
    for i in range(0, w, 40):
        d.line([(i, 0), (i - 200, h)], fill=tuple(min(255, c + 18) for c in color), width=14)
    font = None
    for p in (os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tools", "fonts", "NotoSansTC-VF.ttf"),
              r"C:\Windows\Fonts\msjhbd.ttc", "/System/Library/Fonts/PingFang.ttc"):
        try:
            font = ImageFont.truetype(p, 44)
            break
        except Exception:
            continue
    d.rounded_rectangle([30, h - 120, w - 30, h - 30], radius=20, fill=(255, 255, 255))
    d.text((w / 2, h - 75), title, fill=color, font=font, anchor="mm")
    out = io.BytesIO()
    im.save(out, "PNG")
    return out.getvalue()


def make(a):
    db = a.db
    for uid, name, role, dept in DEMO_USERS:
        if not db.value("SELECT 1 FROM sys_user WHERE uid=%s", (uid,)):
            db.exec("INSERT INTO sys_user (uid, name, pw_hash, role, dept, demo) VALUES (%s,%s,%s,%s,%s,1)",
                    (uid, name, passwords.make(DEMO_PW), role, dept))
            a._write_perms(uid, ROLES[role])
    for c in ("示範專案",):
        db.exec("INSERT IGNORE INTO cs_category (name, sort, demo) VALUES (%s, 99, 1)", (c,))
    now = datetime.datetime.now()
    n = 0
    owners = [a.uid, "demo_user"]
    for owner in owners:
        for i, (cat, text, app) in enumerate(TEXTS):
            src, dev = ("本機", "")
            if i % 4 == 1:
                src, dev = DEVICES[i % len(DEVICES)][1], DEVICES[i % len(DEVICES)][0]
            r = a.clip_save("text", text=text, source=src, device_id=dev, app=app, uid=owner, category=cat, demo=1,
                            created_at=now - datetime.timedelta(minutes=13 * (len(TEXTS) - i) + (0 if owner == a.uid else 3)))
            if r and r[1]:
                n += 1
        for i, (title, color, dev) in enumerate((("資料助秘 封面草稿", (30, 91, 184), DEVICES[1]),
                                                ("手機拍的白板", (46, 139, 87), DEVICES[0]),
                                                ("影片縮圖 A 版", (200, 80, 40), None))):
            r = a.clip_save("image", image=_image(title, color), source=dev[1] if dev else "本機",
                            device_id=dev[0] if dev else "", app="SnippingTool.exe" if not dev else "", uid=owner,
                            category="圖像素材", demo=1, created_at=now - datetime.timedelta(minutes=7 + i * 20))
            if r and r[1]:
                n += 1
        files = [("企劃大綱.txt", "一、目的\n二、時程\n三、預算\n".encode("utf-8")),
                 ("字幕-第1集.srt", TEXTS[2][1].encode("utf-8"))]
        r = a.clip_save("file", names_data=files, source=DEVICES[2][1], device_id=DEVICES[2][0], uid=owner,
                        category="文書", demo=1, created_at=now - datetime.timedelta(minutes=3))
        if r and r[1]:
            n += 1
    # 釘選、我的最愛、標籤
    db.exec("UPDATE cs_clip SET pinned=1, tags='常用' WHERE demo=1 AND text LIKE '本公司 115 年度%%'")
    db.exec("UPDATE cs_clip SET fav=1, tags='靈感,標語' WHERE demo=1 AND text LIKE '標語草稿%%'")
    # 全公司共用素材
    a.clip_save("text", text="資料助秘股份有限公司｜統一編號 12345678｜地址：台北市信義區市府路 1 號｜電話 (02) 2345-6789",
                source="系統範例", uid="", category="文書", tags="公司資料", demo=1)
    for uid in owners:
        for dev_id, name, plat in DEVICES:
            db.exec("INSERT IGNORE INTO cs_device (uid, device_id, name, platform, last_seen, demo) VALUES (%s,%s,%s,%s,%s,1)",
                    (uid, dev_id, name, plat, now - datetime.timedelta(minutes=5)))
        for i, (dev_id, name, plat) in enumerate(DEVICES):
            db.exec("INSERT INTO cs_transfer (uid, dir, peer, kind, preview, size, at, demo) VALUES (%s,%s,%s,%s,%s,%s,%s,1)",
                    (uid, "in" if i % 2 else "out", name, "text", TEXTS[i][1][:80], len(TEXTS[i][1].encode()),
                     now - datetime.timedelta(minutes=30 + i * 9)))
    db.exec("INSERT INTO cs_template (uid, name, category, body, shared, demo) VALUES (%s,%s,%s,%s,0,1)",
            (a.uid, "示範：客戶回信", "文書", "{姓名} 您好：\n\n感謝您的來信，相關資料已整理如附件，如有問題歡迎隨時聯繫。\n\n{公司} 敬上 {日期}"))
    db.exec("INSERT INTO cs_ai_log (uid, action, provider, model, input, output, demo) VALUES (%s,'摘要','demo','虛擬範例',%s,%s,1)",
            (a.uid, TEXTS[10][1], "• 六個平台互傳文字、圖片、檔案\n• 六碼隨機或固定碼認證、點對點加密\n• 歷史可分類釘選、敏感資訊遮住\n• AI 摘要、翻譯、潤飾、彙整"))
    a.log("demo_make", "", "%d 筆" % n)
    return dict(clips=n, users=[u[0] for u in DEMO_USERS], password=DEMO_PW, devices=len(DEVICES))


def clear(a):
    db = a.db
    ids = [r["id"] for r in db.rows("SELECT id FROM cs_clip WHERE demo=1")]
    save = a.user
    a.user = dict(save, is_admin=1)
    try:
        for cid in ids:                       # 逐筆刪（連同圖片、檔案副本）
            r = db.row("SELECT id, blob_path FROM cs_clip WHERE id=%s", (cid,))
            p = a.clip_path(r) if r else ""
            db.exec("DELETE FROM cs_clip WHERE id=%s", (cid,))
            if p and not db.value("SELECT 1 FROM cs_clip WHERE blob_path=%s LIMIT 1", (r["blob_path"],)):
                import shutil
                shutil.rmtree(p, ignore_errors=True) if os.path.isdir(p) else os.remove(p)
    finally:
        a.user = save
    for t in ("cs_device", "cs_transfer", "cs_template", "cs_ai_log", "cs_category"):
        db.exec("DELETE FROM %s WHERE demo=1" % t)
    users = [r["uid"] for r in db.rows("SELECT uid FROM sys_user WHERE demo=1")]
    for uid in users:
        db.exec("DELETE FROM sys_user_perm WHERE uid=%s", (uid,))
        db.exec("DELETE FROM cs_pref WHERE uid=%s", (uid,))
        db.exec("DELETE FROM cs_group WHERE uid=%s", (uid,))
    db.exec("DELETE FROM sys_user WHERE demo=1")
    a.log("demo_clear", "", "%d 筆" % len(ids))
    return dict(clips=len(ids), users=len(users))

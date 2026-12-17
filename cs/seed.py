"""權限功能、角色範本、公司預設值、預設分類與範本。"""

# 權限功能：(代號, 名稱, 說明)；等級 0 無、1 使用、2 維護
FUNCS = [
    ("CLIP", "剪貼簿歷史", "等級 1 可以看、搜尋、複製、釘選自己的剪貼簿歷史；等級 2 可以看全公司共用的素材與範本並維護"),
    ("SYNC", "多機互傳", "等級 1 可以配對裝置、互傳剪貼簿與歷史；等級 2 可以設定全公司的同步規則（檔案大小上限、可傳種類）"),
    ("AI", "AI 助秘", "等級 1 可以用 AI 摘要、翻譯、潤飾、彙整；等級 2 可以設定 AI 金鑰與模型"),
    ("SYS", "系統管理", "使用者與權限、公司設定、虛擬範例、備份還原、版本更新、操作紀錄"),
]
FUNC_NAMES = {f[0]: f[1] for f in FUNCS}
LEVEL_NAMES = {0: "無", 1: "使用", 2: "維護"}


def _r(**kw):
    return {f[0]: kw.get(f[0], 0) for f in FUNCS}


ROLES = {
    "系統管理員": {f[0]: 2 for f in FUNCS},
    "主管": _r(CLIP=2, SYNC=2, AI=2),
    "一般使用者": _r(CLIP=1, SYNC=1, AI=1),
    "只用剪貼簿（不互傳）": _r(CLIP=1, AI=1),
}

# 全公司預設設定（存在 sys_company.options）
DEFAULT_OPTIONS = {
    "keep_days": 90,                 # 歷史保留天數（釘選、我的最愛不會刪）
    "keep_max": 5000,                # 最多保留幾筆（超過刪最舊的，釘選不算）
    "capture_text": True,            # 記錄文字
    "capture_image": True,           # 記錄圖片
    "capture_file": True,            # 記錄檔案（複製檔案時）
    "file_copy_mb": 30,              # 複製檔案時，總大小在幾 MB 以內就存一份（之後才能互傳）
    "sensitive": "mark",             # 敏感資訊：mark＝標記並遮住、不自動互傳；skip＝完全不記錄；off＝不檢查
    "skip_apps": "KeePass.exe,KeePassXC.exe,1Password.exe,Bitwarden.exe,LastPass.exe",  # 這些程式複製的內容不記錄
    "sync_max_mb": 30,               # 互傳單筆上限（MB）
    "sync_kinds": "text,image,file",  # 可以互傳的種類
    "hotkey": "Alt+Shift+V",         # 叫出快速貼上視窗的快速鍵
    "ai_provider": "claude",         # claude＝Claude API（自備金鑰）；ollama＝本機免費模型
    "ai_model": "claude-opus-5-5",
    "ollama_url": "http://127.0.0.1:11434",
    "ollama_model": "qwen2.5:3b",
}

DEFAULT_CATEGORIES = ["文書", "影音剪輯", "圖像素材", "程式碼", "網址", "創意靈感"]

# 預設範本（片語）：PasteBar 式的常用文字，按一下就複製
DEFAULT_TEMPLATES = [
    ("公文結尾", "文書", "敬請  查照。\n\n此致\n○○○ 先生／女士\n\n{公司}\n{日期}"),
    ("會議通知", "文書", "主旨：{主題} 會議通知\n時間：{日期} 上午 10:00\n地點：第一會議室\n請準時出席，謝謝。"),
    ("影片描述範本", "影音剪輯", "【{主題}】\n本集重點：\n1. \n2. \n3. \n\n#資料助秘 #教學"),
    ("SRT 字幕一句", "影音剪輯", "1\n00:00:01,000 --> 00:00:03,500\n字幕內容\n"),
    ("圖片授權註記", "圖像素材", "圖片來源：{來源}／授權：CC BY 4.0／使用日期：{日期}"),
    ("簽名檔", "文書", "{姓名}\n{公司}\n電話：(02) 0000-0000"),
]


def seed_all(db, first=False):
    """每次開啟都會補上缺的參考資料（INSERT IGNORE，不覆蓋使用者修改過的內容）。"""
    import json
    db.exec("INSERT IGNORE INTO sys_company (id, name, options) VALUES (1, '', %s)",
            (json.dumps(DEFAULT_OPTIONS, ensure_ascii=False),))
    if first:
        for i, c in enumerate(DEFAULT_CATEGORIES):
            db.exec("INSERT IGNORE INTO cs_category (name, sort) VALUES (%s, %s)", (c, i))
        for i, (name, cat, body) in enumerate(DEFAULT_TEMPLATES):
            db.exec("INSERT INTO cs_template (uid, name, category, body, shared, sort) VALUES ('', %s, %s, %s, 1, %s)",
                    (name, cat, body, i))

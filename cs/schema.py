"""資料表定義（唯一來源）：建表 SQL 與欄位中文說明。

資料庫 zms_clipsync：使用者、權限、操作紀錄、公司設定、剪貼簿歷史、分類、範本、配對群組、裝置、互傳紀錄、AI 紀錄、個人偏好。
"""

# (表名, 中文名稱, [(欄位, SQL 型別與屬性, 中文說明)], 其他限制)
TABLES = [
    ("sys_meta", "系統參數", [
        ("k", "VARCHAR(40) NOT NULL PRIMARY KEY", "參數代號"),
        ("v", "TEXT", "參數值")], []),
    ("sys_company", "公司設定（單一公司）", [
        ("id", "INT NOT NULL PRIMARY KEY", "固定 1"),
        ("name", "VARCHAR(120) NOT NULL DEFAULT ''", "公司名稱"),
        ("options", "TEXT", "全公司設定（JSON：保留天數、敏感資訊、互傳上限、快速鍵、AI…）"),
        ("ai_key", "TEXT", "Claude API 金鑰（加密）")], []),
    ("sys_user", "使用者", [
        ("uid", "VARCHAR(30) NOT NULL PRIMARY KEY", "帳號"),
        ("name", "VARCHAR(60) NOT NULL", "姓名"),
        ("pw_hash", "VARCHAR(200) NOT NULL", "密碼雜湊（PBKDF2）"),
        ("role", "VARCHAR(30) NOT NULL DEFAULT ''", "角色範本"),
        ("dept", "VARCHAR(30) NOT NULL DEFAULT ''", "部門"),
        ("is_admin", "TINYINT NOT NULL DEFAULT 0", "系統管理員"),
        ("active", "TINYINT NOT NULL DEFAULT 1", "啟用"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例帳號（可一鍵清除）"),
        ("remember", "VARCHAR(80) NOT NULL DEFAULT ''", "「這台電腦記住我」的權杖雜湊"),
        ("last_login", "DATETIME NULL", "最近登入"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "建立時間")], []),
    ("sys_user_perm", "使用者權限", [
        ("uid", "VARCHAR(30) NOT NULL", "帳號"),
        ("func", "VARCHAR(10) NOT NULL", "功能代號"),
        ("lvl", "TINYINT NOT NULL DEFAULT 0", "等級 0 無、1 使用、2 維護")], ["PRIMARY KEY (uid, func)"]),
    ("sys_audit_log", "操作紀錄", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "時間"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "使用者"),
        ("action", "VARCHAR(30) NOT NULL", "動作"),
        ("target", "VARCHAR(200) NOT NULL DEFAULT ''", "對象"),
        ("detail", "TEXT", "內容")], ["KEY ix_at (at)"]),
    ("cs_clip", "剪貼簿歷史", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "擁有者（複製當下登入的使用者；空白＝全公司共用素材）"),
        ("kind", "VARCHAR(8) NOT NULL DEFAULT 'text'", "text 文字、image 圖片、file 檔案"),
        ("text", "MEDIUMTEXT", "文字內容（檔案＝檔名清單，一行一個）"),
        ("preview", "VARCHAR(300) NOT NULL DEFAULT ''", "清單上顯示的摘要"),
        ("blob_path", "VARCHAR(600) NOT NULL DEFAULT ''", "圖片 PNG 或檔案副本資料夾（相對於資料夾 clips/）"),
        ("paths", "TEXT", "檔案：原始路徑（JSON）"),
        ("size", "BIGINT NOT NULL DEFAULT 0", "大小（位元組）"),
        ("width", "INT NOT NULL DEFAULT 0", "圖片寬"),
        ("height", "INT NOT NULL DEFAULT 0", "圖片高"),
        ("hash", "CHAR(40) NOT NULL DEFAULT ''", "內容雜湊（避免重複）"),
        ("source", "VARCHAR(60) NOT NULL DEFAULT ''", "來源：本機或傳來的裝置名稱"),
        ("device_id", "VARCHAR(40) NOT NULL DEFAULT ''", "來源裝置代號（本機＝空白）"),
        ("app", "VARCHAR(80) NOT NULL DEFAULT ''", "複製時所在的程式"),
        ("category", "VARCHAR(30) NOT NULL DEFAULT ''", "分類"),
        ("tags", "VARCHAR(200) NOT NULL DEFAULT ''", "標籤（逗號分隔）"),
        ("note", "TEXT", "備註"),
        ("pinned", "TINYINT NOT NULL DEFAULT 0", "釘選（不會被自動清除）"),
        ("fav", "TINYINT NOT NULL DEFAULT 0", "我的最愛"),
        ("sens", "TINYINT NOT NULL DEFAULT 0", "疑似敏感資訊（遮住、不自動互傳）"),
        ("sent", "INT NOT NULL DEFAULT 0", "傳送給其他裝置的次數"),
        ("use_count", "INT NOT NULL DEFAULT 0", "再次使用次數"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "複製時間"),
        ("used_at", "DATETIME NULL", "最近使用"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")],
     ["KEY ix_uid (uid, id)", "KEY ix_hash (hash)", "KEY ix_cat (category)"]),
    ("cs_category", "分類", [
        ("id", "INT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("name", "VARCHAR(30) NOT NULL", "分類名稱"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")], ["UNIQUE KEY ux_name (name)"]),
    ("cs_template", "範本（常用片語）", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "建立者（空白＝系統預設）"),
        ("name", "VARCHAR(60) NOT NULL", "範本名稱"),
        ("category", "VARCHAR(30) NOT NULL DEFAULT ''", "分類"),
        ("body", "MEDIUMTEXT", "內容（{日期}{公司}{姓名} 會自動帶入）"),
        ("shared", "TINYINT NOT NULL DEFAULT 0", "全公司共用"),
        ("sort", "INT NOT NULL DEFAULT 0", "排序"),
        ("use_count", "INT NOT NULL DEFAULT 0", "使用次數"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "建立時間"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")], []),
    ("cs_group", "配對群組（同一組的裝置互相同步）", [
        ("uid", "VARCHAR(30) NOT NULL PRIMARY KEY", "使用者（每人一個群組）"),
        ("gid", "VARCHAR(40) NOT NULL", "群組代號"),
        ("name", "VARCHAR(60) NOT NULL DEFAULT ''", "群組名稱"),
        ("mode", "VARCHAR(8) NOT NULL DEFAULT 'random'", "random 隨機六碼配對、fixed 固定碼"),
        ("secret", "TEXT", "群組金鑰（加密保存）"),
        ("created_at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "建立時間")], []),
    ("cs_device", "已配對裝置", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "使用者"),
        ("device_id", "VARCHAR(40) NOT NULL", "裝置代號"),
        ("name", "VARCHAR(60) NOT NULL DEFAULT ''", "裝置名稱"),
        ("platform", "VARCHAR(20) NOT NULL DEFAULT ''", "平台 Windows／Mac／iPhone／iPad／Android／線上版"),
        ("first_seen", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "第一次配對"),
        ("last_seen", "DATETIME NULL", "最近連線"),
        ("blocked", "TINYINT NOT NULL DEFAULT 0", "封鎖（不收它的東西）"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")], ["UNIQUE KEY ux_dev (uid, device_id)"]),
    ("cs_transfer", "互傳紀錄", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "使用者"),
        ("dir", "VARCHAR(4) NOT NULL DEFAULT 'out'", "out 傳出、in 收到"),
        ("peer", "VARCHAR(60) NOT NULL DEFAULT ''", "對方裝置"),
        ("kind", "VARCHAR(8) NOT NULL DEFAULT 'text'", "種類"),
        ("preview", "VARCHAR(200) NOT NULL DEFAULT ''", "摘要"),
        ("size", "BIGINT NOT NULL DEFAULT 0", "大小"),
        ("clip_id", "BIGINT NOT NULL DEFAULT 0", "對應的剪貼簿歷史"),
        ("at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "時間"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")], ["KEY ix_uid (uid, id)"]),
    ("cs_ai_log", "AI 助秘紀錄", [
        ("id", "BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY", "流水號"),
        ("uid", "VARCHAR(30) NOT NULL DEFAULT ''", "使用者"),
        ("action", "VARCHAR(30) NOT NULL DEFAULT ''", "動作（摘要、翻譯…）"),
        ("provider", "VARCHAR(12) NOT NULL DEFAULT ''", "claude／ollama"),
        ("model", "VARCHAR(60) NOT NULL DEFAULT ''", "模型"),
        ("input", "MEDIUMTEXT", "輸入"),
        ("output", "MEDIUMTEXT", "結果"),
        ("tokens_in", "INT NOT NULL DEFAULT 0", "輸入詞元"),
        ("tokens_out", "INT NOT NULL DEFAULT 0", "輸出詞元"),
        ("at", "DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP", "時間"),
        ("demo", "TINYINT NOT NULL DEFAULT 0", "虛擬範例資料")], ["KEY ix_uid (uid, id)"]),
    ("cs_pref", "個人偏好（同步選項、教學是否看過等）", [
        ("uid", "VARCHAR(30) NOT NULL PRIMARY KEY", "帳號"),
        ("data", "TEXT", "設定（JSON）")], []),
]


def ddl():
    out = []
    for name, title, cols, extra in TABLES:
        body = ["  `%s` %s COMMENT '%s'" % (c, t, d.replace("'", "''")) for c, t, d in cols]
        body += ["  " + x for x in extra]
        out.append("CREATE TABLE IF NOT EXISTS `%s` (\n%s\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 "
                   "COLLATE=utf8mb4_unicode_ci COMMENT='%s'" % (name, ",\n".join(body), title.replace("'", "''")))
    return out

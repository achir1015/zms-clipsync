# 資料助秘跨裝置同步剪貼簿 https://achir1015.github.io/zms-clipsync/
<img width="800" height="600" alt="image" src="https://github.com/user-attachments/assets/d05ebb7f-0432-4179-9ede-5dbf69d4a1bb" />
<img width="480" height="365" alt="image" src="https://github.com/user-attachments/assets/3120e2a1-d6c1-435a-8c8a-d3d5fdca2531" />

說明


https://github.com/user-attachments/assets/e42d226d-4349-4569-b79d-0410572379fa


複製一次，各平台都能貼：Windows、Mac、iPhone、iPad、Android 與線上版之間互傳文字、圖片與檔案，連歷史紀錄也能互相調閱。

## 功能

- **自動記錄剪貼簿**（電腦版）：文字、圖片、檔案；搜尋、分類、釘選、我的最愛、標籤、備註
- **快速貼上**：在任何程式按 `Alt+Shift+V` 叫出最近複製的清單，Enter 直接貼回剛才的程式
- **多機互傳**：六碼隨機配對（10 分鐘、單次、錯 5 次作廢）或固定碼；裝置之間 WebRTC 直接傳送、AES-GCM 加密，配對伺服器看不到內容
- **看對方歷史**：列出另一台的剪貼簿歷史，勾選後拿過來
- **敏感資訊過濾**：信用卡號、身分證字號、API 金鑰、密碼自動遮住且不自動同步；尊重密碼管理程式的「不要記錄」標記
- **AI 助秘**：摘要、條列、潤飾、公文語氣、修錯字、翻譯、創意彙整、影片腳本、看圖說明（Claude API 或本機 Ollama）；另有免費小工具（簡繁轉換、全半形…）
- **範本**：常用片語一鍵複製，`{日期}{民國日期}{時間}{公司}{姓名}` 自動帶入
- **使用者權限**（電腦版，單一公司）：系統管理員、主管、一般使用者、只用剪貼簿
- **虛擬範例**：練習用資料與虛擬 iPhone，不用第二台裝置也能練習互傳
- **語音動態教學**：IndexTTS 依真人聲音樣本產生
- 版本更新、備份還原、建立桌面捷徑

## 平台

| 平台 | 下載／安裝 |
|---|---|
| Windows 11 | [Releases](https://github.com/achir1015/zms-clipsync/releases/latest) 的 `ZMSClipSync-Setup-*.exe` |
| macOS（Apple 公證） | Releases 的 `ZMSClipSync-*-mac.dmg`；自動貼回要開「輔助使用」 |
| 線上版 | https://achir1015.github.io/zms-clipsync/ |
| iPhone／iPad | Safari 開 https://achir1015.github.io/zms-clipsync/ios/ 按「安裝」 |
| Android | Releases 的 `ZMSClipSync-*-android.apk`；複製後切回 App 自動記錄，也可從「分享」送進來 |

## 開發

```powershell
python -m venv .venv
.venv\Scripts\pip install -r requirements.txt
.venv\Scripts\python tools\dev_server.py 8990   # 瀏覽器開 http://127.0.0.1:8990/?k=dev
.venv\Scripts\python tools\build_windows.py     # 打包 Windows 安裝檔
.venv\Scripts\python apps\android\build.py      # 打包 Android APK（金鑰 apps/android/zmsclipsync.jks 不放 git）
bash tools/mac_in_terminal.sh                   # 在 Mac 上：簽章＋公證 dmg
```

功能設計參考 SyncClipboard、UniClipboard、CrossPaste、EcoPaste、CopyQ、PasteBar 等開源剪貼簿工具的概念，全部重新撰寫。

開發：吳玉柱 先生 與 Claude AI Opus 5.5　｜　授權：MIT

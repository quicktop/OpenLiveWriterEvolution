# Open Live Writer Evolution Rust · 0.4.0-alpha.77

[完整功能介紹與清單](https://github.com/quicktop/OpenLiveWriterEvolution/blob/master/writer-rust/FEATURES.md) · [Feature guide and checklist](https://github.com/quicktop/OpenLiveWriterEvolution/blob/master/writer-rust/FEATURES.en.md) · [下載 / Download](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-alpha.77)

[Code signing policy／程式碼簽章政策](https://github.com/quicktop/OpenLiveWriterEvolution/blob/master/writer-rust/SIGNING.md) · [Privacy／隱私權](https://github.com/quicktop/OpenLiveWriterEvolution/blob/master/writer-rust/PRIVACY.md)

[繁體中文更新紀錄](CHANGELOG.md) · [English changelog](CHANGELOG.en.md) · [開發路線圖](ROADMAP.md)

離線查看歷次版本請開啟「設定 → 關於」。草稿的版本歷史仍在「設定 → 資料」。
Read release notes offline in Settings → About. Draft history is under Settings → Data.

## Windows x64 公開測試版 · Public preview

需要 Microsoft Edge WebView2 Runtime。安裝版與一般 ZIP 使用相同的預設資料位置。可攜版請解壓到有寫入權限的獨立資料夾，保留 portable.flag。測試前請先備份文庫，在測試網站驗證舊文排版與圖片上傳。程式尚未數位簽章。

Requires WebView2. Setup and the regular ZIP share the default library. Extract the portable ZIP to a separate writable directory and keep portable.flag. Back up your library first. Check imported HTML, images and publishing on a staging site. These builds are unsigned.

下載後以 PowerShell 執行 `Get-FileHash .\WriterRust-*.zip, .\WriterRust-*-setup.exe -Algorithm SHA256`，比對同一版本的 SHA256SUMS.txt。雜湊可確認檔案與清單一致，無法驗證發行者身分。
Compare each download with the SHA-256 manifest for that release. The checksums verify file integrity, not publisher identity.

### 復原與離線文庫 / Recovery and offline storage

自動儲存紀錄暫時讀取失敗時，Writer 會保留快照供稍後復原。排定資料庫復原後若草稿有變動，會取消替換。復原期間若無法重新取得文庫鎖，請關閉所有 Writer 視窗再啟動。

原磁碟未連接、已更換、無法驗證或可攜資料夾唯讀時，Writer 會開啟獨立的本機離線文庫。離線草稿不會自動合併。請先另存離線工作，接回原磁碟或排除唯讀狀態，再關閉所有視窗並重新啟動。

Temporary autosave read failures leave snapshots available for later recovery. Draft changes after scheduling database recovery cancel the replacement. If Writer cannot reacquire the library lock during recovery, close all Writer windows and restart.

If the drive is missing, replaced or unverified, or the portable folder is read-only, Writer opens a separate local offline library. Offline drafts do not merge automatically. Save offline work separately, reconnect the original drive or restore write access, close all windows and restart.

## 資料儲存位置與可攜模式

- 一般版預設沿用 Windows 使用者資料。開啟「設定 → 資料儲存位置」，點目前位置可開啟資料夾。自訂草稿與帳號、圖片附件、備份三個路徑時，請選用專用的本機資料夾。設定視窗下方的「套用」用於一般偏好，資料位置須另外按「安排切換 → 確認切換」。
- 想帶走既有資料，請先使用一般版，選「可攜模式」，保留「複製現有資料」，確認後儲存工作、關閉所有 Writer 視窗，再從同一位置啟動。新位置要空白。請等到確認文章和圖片正常後再搬動。切換前可取消。取消複製會直接使用目的地內容，適合重新接回原資料，兩邊不會自動合併。
- 名稱含 portable 的 ZIP 解壓後直接使用執行檔旁的 Data。搬移時請關閉程式並複製整個目錄，包含 portable.flag、使用後產生的 portable-library.json、Data 及程式。回到本機模式會重新開啟這台電腦原有資料，可攜版新增內容仍留在 Data。請勿在唯讀目錄或壓縮檔內執行。
- 可攜版的 Data 包含 Drafts、Drafts/attachments、Backups、WebView2 設定及 settings.json。設定匯出只含已套用的主要偏好、工具列、快捷鍵與範本，不含帳密、文章或資料位置。一般版自訂位置保存在 %LOCALAPPDATA%\org.openlivewriter.evolution.rust\storage.json。若自訂磁碟未連接，請接回後再啟動。請勿手動移動正在使用的 SQLite 檔案。
- 切換到可攜版時會複製草稿資料、附件、備份與主要偏好，不複製原 WebView2 快取、未儲存的復原日誌或另行還原的 Restored 目錄。帳號密碼仍受 Windows DPAPI 保護，換機請重新輸入，另行設定金鑰與圖片匯出路徑。草稿和未加密的備份須自行妥善保管。

## Storage and portable mode

Use Settings → Data location to open active folders or choose dedicated local folders for drafts, pictures and backups. Schedule and confirm the change, save work, close all instances and relaunch the same executable. Copying requires empty destinations and leaves originals intact. Turn copying off to use existing data without merging. Reconnect missing custom drives before starting Writer.

For a fresh portable library extract the portable ZIP. To migrate, start the normal build and schedule portable mode with copying enabled. Move the entire folder including portable.flag, portable-library.json (created during use) and Data while Writer is closed. Returning to local mode reopens the previous local library without copying portable edits back. Migration includes drafts, images, backups and selected settings, excluding old WebView caches, recovery journals and Restored folders. Settings export excludes accounts, credentials, drafts and storage roots. On another PC re-enter Windows-protected passwords and review private key and export paths. Protect unencrypted data.


Windows x64 · WebView2 Runtime · Tauri 2 / React / Tiptap / CodeMirror 6

## 繁體中文

解壓縮後執行 WriterRust.exe，可在「設定 → 一般」切換語言。本版獨立運作，不使用 C# 版帳號或設定，僅在你指定時讀取 .wpost。請先用文章副本測試。

**升級前請先關閉所有 Rust 版視窗，備份目前使用的草稿及附件資料夾。** 請在「設定 → 資料儲存位置」核對路徑。預設草稿位置為 `%LOCALAPPDATA%\org.openlivewriter.evolution.rust\Drafts`。 原始 JSON 不會刪除，但新版本只寫入 drafts.sqlite。舊程式看不到之後的變更。請避免交替使用新舊版本。請連同 .remote 和資料庫周邊檔案一起備份，以保留文章關聯與傳送狀態。草稿、歷史、帳號名稱和網址沒有加密。

目前交付 Windows x64。移植 macOS 可共用編輯器、SQLite、圖片處理及 WordPress 邏輯。仍需替換 DPAPI、Windows CNG、螢幕擷取與檔案路徑檢查，並在 WKWebView 驗證輸入法、貼圖和列印。

### 剪貼簿圖片

開啟「設定」的圖片頁，選擇 PNG（預設）、JPG、WebP、AVIF 或自動選擇，按「套用」或「確定」。AVIF 輸出上限為 8,388,608 像素。若取消勾選「網站可顯示 AVIF」，貼上時選用的 AVIF 會改存 WebP。Ctrl+V 貼入圖片時會先在附件資料夾（預設為 `Drafts/attachments`）建立圖檔，原始碼只引用相對路徑。相同檔案會重用，備份時請一併保留。舊文章既有的 Base64 不會自動改寫。單擊圖片調整尺寸，雙擊開啟圖片編輯器。

## 發布與圖片處理

1. 填寫標題，按 Ctrl+S 儲存後選「發布」。輸入 HTTPS WordPress 安裝網址（例如 `https://example.org/blog/`）、使用者名稱及應用程式密碼。網站需支援標準 `wp-json/wp/v2/`。
2. 選擇 WordPress 媒體庫、SFTP、顯式 FTPS（通常為 21 埠）或 FTP。SFTP 須先比對並釘選主機指紋。一般 FTP 不加密。使用檔案伺服器時，填寫主機、埠、登入資料、既有目錄，以及該目錄對應的 HTTPS 圖片網址。請確認對應正確，可選擇上傳後驗證公開網址。
3. 預設儲存為網站草稿。請核對網站與發布方式後勾選確認，寫入網站草稿也須確認。即使只建立網站草稿，已上傳的圖片仍可能公開。若上傳後文章發布失敗，圖片會留在伺服器。
4. 再次發布同一本機草稿會更新原文章。請保留整個 Drafts 目錄。遠端版本比對無法排除比對後瞬間發生的修改。確定未送出或 Writer 辨識出明確拒絕時可重試。結果不明時會阻止重送，若尚無關聯 ID，請先到 WordPress 查找並輸入文章或頁面 ID，再按「核對發布結果（唯讀）」。網站已變更時，請手動比對兩份內容。

## English

Run WriterRust.exe and select English in Settings → General. Before upgrading, close all Rust windows and back up the active drafts and attachments folders, including .remote files and SQLite sidecars. Check Settings → Data location. The default drafts folder is `%LOCALAPPDATA%\org.openlivewriter.evolution.rust\Drafts`. Original JSON files are retained. New changes are written only to SQLite. Avoid alternating between versions. Drafts, history and site names are not encrypted. The C# edition and its .wpost files remain separate.

This build targets Windows x64. A macOS port needs alternate credential storage, backup encryption, screen capture and path checks, plus WKWebView testing for IME, clipboard and printing.

In Settings → Pictures, choose PNG (default), JPG, WebP, AVIF or Automatic and click Apply or OK. AVIF output is limited to 8,388,608 pixels. Clearing “Site can show AVIF” switches AVIF pastes to WebP for that site. Pasted images are saved in the attachments folder (default `Drafts/attachments`). HTML uses relative paths. Keep the folder with your backups. Identical files are reused. Existing Base64 articles remain unchanged. Click to resize or double-click to edit.

Save a titled post, then choose Publish. Use an HTTPS WordPress installation URL with the standard wp-json/wp/v2 route and an application password. Choose WordPress media or use SFTP, explicit FTPS or FTP with an existing folder and matching public HTTPS URL. For SFTP, compare and pin the host fingerprint first. Plain FTP is unencrypted. Uploaded images may be public even for drafts and may remain after a failed post.

Check the site and publishing mode and confirm, even for the default remote draft. Keep .remote files alongside the SQLite database for subsequent updates. Remote checks are not atomic. You can retry confirmed unsent requests or recognized rejections. Writer blocks resubmission when the outcome is unknown. If no ID is linked, look up the post or page ID in WordPress and enter it. Click “Verify publish outcome (read-only)”.

## Build

Use Windows x64, Visual Studio C++ Build Tools, Rust stable with x86_64-pc-windows-msvc and Node 24. Run `powershell -ExecutionPolicy Bypass -File .\build.ps1` from writer-rust. Output is under out. The script uses the isolated developer toolchain when available. Run `node tests/smoke.mjs` for a local WebView2 integration test. Run the integration test only with this build. It uses a temporary data directory and WebView profile.

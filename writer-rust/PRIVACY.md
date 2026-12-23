# Writer Rust 隱私權說明 / Privacy notice

適用 Windows x64 版，自 0.4.0-alpha.60 起。另見[簽章政策](SIGNING.md)。

## 繁體中文

- **本機資料**　Writer 將草稿、歷程、附件、圖片原檔、網站快取、發布紀錄和偏好保存在文庫或 WebView2 設定檔。自動復原副本可能位於 localStorage 或 IndexedDB。請將這些資料視為敏感資料。一般文庫與快取沒有整體加密。可攜模式將資料放在程式旁的 `Data`，複製資料夾也會複製其中的私人內容。
- **帳號與備份**　選擇記住密碼時，使用 Windows 資料保護機制。換電腦後可能需要重新輸入。一般備份排除帳號檔，但文章仍可能含個資。可選加密備份。跨機移轉可選含帳號連線資料，請在新機重新輸入密碼。
- **網站與圖片**　連線測試、同步、讀取分類、主題、媒體、更新和發布等操作會向指定網站傳送相關請求，可能含登入資訊、文章和圖片。程式會附上名稱與版本（User-Agent），不含使用者或網站資料。開啟文章時可自動向所屬網站讀取圖片。允許載入外部圖片、檢查連結或讀取原圖也會讓相關主機收到請求、IP 和路徑。原圖自動讀取依帳號設定，預設關閉。一般 FTP 明文傳輸，建議使用 SFTP 或 FTPS。上傳的圖片可能公開且含 EXIF，即使文章仍是草稿。
- **更新與診斷**　手動檢查或開啟自動檢查後，程式向 GitHub 查詢公開版本資料。自動檢查預設關閉，啟用後啟動時最多每 24 小時一次。診斷匯出在本機產生包含格式版本、程式版本、作業系統系列及架構的 JSON，不會自動上傳。簽章服務只用於建置流程，閱讀或發布文章不需要將文章送給簽章服務。
- **保存與刪除**　請從資料位置設定確認實際路徑，清除不需要的快取。解除安裝會保留文庫。要完整移除資料，請先確認另有可用備份，關閉所有視窗，再檢查文庫、使用者設定檔、自訂位置、備份、移轉包及匯出副本。網站、FTP 和第三方服務上的資料須另行管理。在公開議題中請勿張貼密碼、文章、帳號或私人網址。

## English

Applies to Windows x64 from 0.4.0-alpha.60. See the [code signing policy](SIGNING.md).

- **Local storage.** Drafts, history, attachments, originals, cached site content, publishing records and preferences live in the library or WebView2 profile. Recovery copies can also use localStorage or IndexedDB. Libraries and caches are not encrypted as a whole. Copying portable `Data` beside the executable carries private content with it.
- **Accounts and backups.** Remembered passwords use Windows data protection and may need re-entry on another PC. Regular backups exclude account files but articles may still contain personal information. Backup encryption is optional. Migration can include connection settings by choice and requires re-entering passwords.
- **Sites and images.** Connection tests, sync, taxonomy, theme and media requests, edits and publishing contact configured servers and may transmit credentials, posts and images. Requests identify Writer by name and version (User-Agent), without user or site details. Opening a post can fetch same-site pictures automatically. External image loading, link checks and original retrieval expose requests, IP addresses and paths to the respective hosts. Automatic original retrieval is per account and off by default. Plain FTP exposes credentials and content. Prefer SFTP or FTPS. Uploaded pictures may be publicly accessible and retain EXIF even for drafts.
- **Updates and diagnostics.** Manual checks and optional startup checks request public release metadata from GitHub. Automatic checks default to off and run at most once per 24 hours. Diagnostics export a local JSON with schema version, app version, OS family and architecture. No automatic upload occurs. Signing is a build operation and does not send users’ posts to the signing service.
- **Retention and removal.** Check actual paths in storage settings and clear unwanted caches. Uninstalling leaves the library intact. Before removing data, verify a separate backup, close all windows and review libraries, profiles, custom locations, backups, migration packages and exported copies. Manage server copies separately. Never post secrets, private URLs or draft content in public issues.

第三方服務各有其資料政策 / Relevant third parties include [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), [Microsoft WebView2](https://privacy.microsoft.com/privacystatement) and the hosting providers you configure. [公開問題回報 / Public issues](https://github.com/quicktop/OpenLiveWriterEvolution/issues).

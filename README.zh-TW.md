# Open Live Writer Evolution
Open Live Writer Evolution 讓您可以輕鬆撰寫、預覽並發布文章到您的部落格。
這是 Open Live Writer 的一個社群驅動分支（Fork），專注於現代 WordPress 相容性以及長期維護。

## Writer Rust Beta 2 · Windows x64 公開測試版

Writer Rust 可離線撰寫 WordPress 文章，並排編輯 HTML 與檢視預覽，也能直接調整圖片、表格和版面。需要 WebView2，試用前請先備份文庫，並在測試網站確認舊文排版與圖片上傳。

[下載 0.4.0-beta.2](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-beta.2) · [完整功能介紹與清單](writer-rust/FEATURES.md) · [English feature guide](writer-rust/FEATURES.en.md) · [使用與建置說明](writer-rust/README.md)

[Code signing policy／程式碼簽章政策](writer-rust/SIGNING.md) · [Privacy／隱私權](writer-rust/PRIVACY.md)

[繁中更新紀錄](writer-rust/CHANGELOG.md) · [English changelog](writer-rust/CHANGELOG.en.md) · [開發路線圖](writer-rust/ROADMAP.md)

一般使用可選 `-setup.exe` 或解壓 `-win-x64.zip`。若要隨身攜帶文庫，請將 `-portable.zip` 解壓至可寫入的資料夾，保留 `portable.flag`。換機時可能需要重新輸入密碼。

此公開測試版尚未數位簽章。請依[核對步驟](writer-rust/README.md)比對下載檔與同版的 `SHA256SUMS.txt`。

Beta 2 修正合併段落時遺失錨點的問題。安裝版會建立開始功能表捷徑，並可從 Windows 設定移除指定版本。尚未驗證安裝程式跨版升級、全新 Windows 帳戶安裝或真實 WordPress 發布。

### Writer Rust α75 · 編輯器

![用 Writer Rust α75 編輯週末手沖筆記，左側本機草稿已收合，右側顯示文章大綱與寫作工具](writer-rust/docs/0.4.0-alpha.75/editor.png)

### 更多工具

![更多工具以八個彩色圖示方塊呈現網站、圖片、備份與帳號管理功能](writer-rust/docs/0.4.0-alpha.75/more-tools.png)

<details>
<summary>文章中心</summary>

![文章中心列出五篇本機草稿，提供搜尋、預覽與編輯功能](writer-rust/docs/0.4.0-alpha.75/article-center.png)

</details>

## 經典版 · Windows x86

![繁體中文介面 — Ribbon 工具列與部落格設定](docs/images/SCREENSHOT-2.jpg)

---

## 0.3.25.0 測試版

x86 可攜版附有四個[選用的 Rust 模組](src/rust/README.md)。從 **創作工具** 可開啟圖片中心、比較 HTML 原始碼或管理文章。手動重新整理 WordPress 時，最多讀取 20 頁文章到加密快取。取消後會忽略遲到的回應，已開始寫入的一頁仍會完成。發文沿用 C# 用戶端。

使用 FTPS 或 SFTP 時，請先到 **圖片 → 傳輸協定** 選好協定，再輸入帳密。預設的 WinInet FTP 使用明文連線。若選用的 Rust 傳輸引擎無法載入，上傳會停止。[獨立 x64 Rust 版](writer-rust/README.md) 的版本與設定分開管理。

從 **創作工具** 可複製已儲存的文章、批次處理剪貼簿圖片或檔案、插入文章元件，或由 H2、H3 標題建立目錄。請只匯入可信來源的 HTML 巨集。傳統編輯器插入靜態 WebP 時會切到原始碼。SEO 側欄列出 WordPress REST API 開放編輯的純量欄位，實際寫入權限由網站決定。

在主視窗底部按 **創作工具**，可新增 WordPress REST 帳號、開啟媒體庫、編輯 HTML、預覽或搜尋離線文章。新增自架站台時，請使用 HTTPS 和 WordPress 應用程式密碼。原有帳號不會自動轉換。若新增文章後連線中斷，請先查核站台的草稿與已發布清單。為避免重複建文，Writer 會鎖住結果不明的新增操作。若確認站上沒有該文章，請另開新文章再送出。

**貼圖和 FTP**　請使用主視窗的視覺化編輯模式。WebView2 的格式工具列在標題下方。在內文按 Ctrl+V，點選圖片後可從「圖片格式」調整大小或開啟傳統浮水印工具。帳號的圖片設定決定內文附件要上傳到 FTP 或部落格服務。直接從媒體庫上傳的檔案會送到 WordPress。[圖文發佈指南](docs/Writer-Images.zh-TW.md)

**編輯副本**　CodeMirror 和 ProseMirror 開啟的是文章副本，套用後請在原始碼檢查結果並存檔。即時預覽阻擋外部資源，因此不會載入遠端圖片。離線庫只在手動重新整理時讀取 WordPress 文章，快取由目前的 Windows 使用者帳號加密保護。清除快取不會刪除本機草稿。

## 0.3.13.0 實驗性 WebView2 編輯器

預設仍使用傳統 MSHTML 編輯器。在「選項 → 編輯」勾選「使用 WebView2 編輯器（實驗性功能）」，再開啟新的編輯器視窗。視覺化編輯時，狀態列會顯示 **WebView2**。若執行階段無法啟動，該視窗會自動改用傳統編輯器。

建議先用草稿副本試寫。以下功能依版本累積。

- **0.3.10 常用** 支援剪貼簿、字型與色彩、段落、清單、HTML 樣式、超連結、尋找和字數統計。樣式需點選才會套用。拼字檢查會切換到傳統編輯器。若發佈前自動檢查觸發切換，請在檢查完成後再按一次發佈。
- **0.3.11 插入** 可插入圖片、表格、水平線、清除浮動和繼續閱讀分隔線。影片、地圖、標籤、表情符號和需要傳統編輯器的外掛會將目前視窗切換到傳統模式，插入位置在文末。
- **0.3.12 圖片格式** 點選圖片可調整寬高、鎖定比例、對齊、邊界、連結及替代文字。請用圖片旁的進階工具切換到傳統編輯器，處理旋轉、裁剪、濾鏡與浮水印。部分功能只適用於內嵌圖片。
- **0.3.13 原始碼** 未修改的區塊會盡量保留原始標籤、屬性、註解、換行與縮排。若重建結果與目前內容不符，會改用 Chromium 輸出的 HTML。來源檢視可切換自動換行，單純檢視不會改寫原始檔。

## 與 Open Live Writer 的差異

Open Live Writer Evolution 與上游的 [Open Live Writer](https://github.com/OpenLiveWriter/OpenLiveWriter) 專案有幾個重要的不同之處，皆旨在使編輯器能夠與現代 WordPress 網站和當代網頁佈景主題搭配使用。

### 1. IE11 渲染引擎（支援現代 CSS）

原始的 Open Live Writer 將其內嵌的 MSHTML 編輯器鎖定在 **IE9 模擬模式**（`IE=EmulateIE9`），因為 IE10+ 移除了 *Element Behaviors* —— 這是一個 IE 特有的 COM 擴充功能，在內部用於表格編輯、圖片操作和可編輯區域管理。

Open Live Writer Evolution 在執行時期透過以下方式將 MSHTML 升級為 **IE11 模式**：

- 在任何 MSHTML 元件初始化前（`ApplicationMain.cs`），將 `HKCU\SOFTWARE\Microsoft\Internet Explorer\Main\FeatureControl\FEATURE_BROWSER_EMULATION` 設為 `11001`（IE11 Edge 模式）。
- 將注入至編輯器範本的 `X-UA-Compatible` Meta 標籤從 `IE=EmulateIE9` 修改為 `IE=11`。

**為什麼這很重要：** IE9 完全不支援 `display: flex` 或 `display: grid`。現代的 WordPress 佈景主題（包括基於區塊的 Gutenberg 版面配置，以及 tagDiv/Newspaper 等佈景主題）皆依賴 Flexbox 和 CSS Grid 進行欄位排版。在原始的 OLW 中，任何使用這些屬性的內容在「編輯」和「預覽」分頁中都會崩塌成單一垂直欄位，即便在線上網站能正常渲染。IE11 原生支援 Flexbox 和 Grid，因此現在編輯器能正確反映網頁的實際版面。

### 2. 改進的 WordPress 佈景主題偵測

原始的部落格範本偵測器（`BlogEditingTemplateDetector`）使用 MSHTML DOM 走訪來定位已下載部落格頁面上的文章主體區域。然而，對於微軟不再支援且不再使用舊版 OLW 所預期的 Landmark ID 和 Class 的現代 WordPress REST/Gutenberg 網頁結構，這種方法會宣告失敗。

Open Live Writer Evolution 透過以下方式改進佈景主題偵測：

- 重寫 `BlogPostRegionLocatorStrategy`，使用 **基於字串的 GUID 搜尋** 取代 MSHTML DOM 走訪，使偵測對標記（Markup）的變更更具彈性與韌性。
- 為 WordPress 新增基於永久連結（Permalink）/ID 的目標網址指向，使偵測器抓取真正的單篇文章頁面，而非首頁，以提供更具代表性的範本。
- 透過 `CssFlexGridRewriter` 處理下載的範本 CSS 檔案，以正規化 Flex/Grid 規則，防止其干擾 IE 渲染管線。
- 修正 `HTMLDocumentHelper` 中載入複雜現代網頁時會導致無聲失敗的空值參考（Null-dereference）問題。

### 3. 背景顏色與樣式偵測修正

- 修正了 `PostEditorMainControl` 中的競態條件（Race Condition）——先前編輯器範本 HTML 在從下載的主題讀取背景顏色之前就已指派，導致佈景顏色被白底覆蓋。
- 修正了主題樣式表上的 CSS `media="not all"` 屬性（這是 WordPress 常用於延遲載入非關鍵 CSS 的技巧），使編輯器能載入完整的主題樣式，而非跳過它們。

### 4. 建置系統修正

- 將 `LocEdit.csproj` 的目標框架（Target Framework）從 `v4.7.2` 更新為 `v4.8`，以符合全域的 `writer.build.settings`，解決了多國語系編輯器工具中的 `CS0246` 建置錯誤。

### 5. 完整繁體中文化（Ribbon 工具列與操作介面）

Open Live Writer Evolution 是首個提供完整繁體中文（zh-TW）操作介面的 Open Live Writer 版本，涵蓋 Windows Ribbon 工具列及所有應用程式字串。

**Ribbon 工具列中文化：**

所有索引標籤、群組及命令按鈕均已翻譯為繁體中文，涵蓋：

- 主索引標籤：常用、插入、檢視
- 情境式索引標籤：影片工具（長寬比、寬螢幕/標準、在線上檢視）、表格工具（插入/移動/刪除列欄、儲存格、自訂表格）、地圖工具（自訂地圖、對齊方式）、標籤工具（自訂標籤、標籤提供者管理）

**技術實作：**

Windows Ribbon Framework 以兩種方式儲存標籤文字：`Ribbon.bin` 二進位檔中內嵌的 ASCII 字串，以及 RC 資源檔 `STRINGTABLE` 區塊中的 Unicode 覆寫字串。本專案將繁體中文字串置於 `LANGUAGE LANG_CHINESE, SUBLANG_CHINESE_TRADITIONAL` 語言區塊，使 Windows 在 UI 執行緒為 zh-TW 時自動載入中文標籤，英文使用者則回退使用 `Ribbon.bin` 中內嵌的 ASCII 英文標籤。如此一個 DLL 即可同時服務繁體中文版與英文版。

**語系切換機制（culture.cfg）：**

在執行檔旁放置 `culture.cfg` 文字檔，內容填入語言代碼（如 `zh-TW` 或 `en-US``），即可強制指定介面語言，不受作業系統地區設定影響。預先打包的免安裝版本已包含此檔案，確保語系正確。

---

## 更新日誌

### 開發中，尚未發布

- **剪貼簿修正**　WebView2 一般貼上會優先採用 Office 提供的文字。需要點陣圖時可按工具列的「貼上剪貼簿圖片」。貼入一批檔案時會跳過文件，傳統圖片工具逾時則會提示。

- **0.3.25.0**　文章管理中心可手動啟動 WordPress 背景同步，每次最多讀取 20 頁文章，隨時可取消。僅更新遠端快取，不會發文或覆寫本機草稿。缺少 Rust DLL 時沿用 C# 讀取器。
- **0.3.24.0**　圖片上傳可選 Rust FTP、明確式 FTPS 或 SFTP。預設沿用 WinInet。請先核對 SFTP 主機指紋再儲存。安全連線失敗時不會降級為明文 FTP。
- **0.3.23.0**　創作工具新增「HTML 原始碼整理」，可並排比較再套用。額外換行須自行勾選，遇到不確定的結構時保留原文。
- **0.3.22.0**　圖片中心可使用 Rust 等比縮放、合成浮水印，並輸出 PNG、JPEG 或 WebP。未安裝 DLL 時，沿用原有圖片工具。
- **0.3.21.0**　新增可搜尋的 SEO 與自訂欄位側欄。草稿保留待寫入的變更，更新前會比對遠端原值，只送出修改過的欄位。
- **0.3.20.0**　新增九種內建文章元件、自訂 HTML 巨集、JSON 匯入匯出，以及可更新的文章目錄與標題錨點。
- **0.3.19.0**　圖片處理中心可批次縮圖、命名、套用浮水印範本，輸出 PNG、JPEG 或靜態 WebP。處理後的附件沿用帳號的上傳設定。
- **0.3.18.0**　三欄文章中心支援全文搜尋、篩選與複製成獨立草稿。其他站台的文章僅供瀏覽。

- **0.3.17.0**　WebView2 內文新增可收合的格式工具列。離線文章庫以 SQLite 索引草稿和快取文章。即時預覽另開視窗，離線修改不會自動發布。
- **0.3.16.0**　加入實驗性的 ProseMirror 視覺化編輯器與 CodeMirror 原始碼編輯器。保留原有編輯模式。主視窗支援剪貼簿 PNG、浮水印工具與 FTP 圖片設定。
- **0.3.15.0**　加入 WordPress REST 媒體庫、圖片上傳、精選圖片、摘要、網址代稱、排程與發布。
- **0.3.14.0**　從「創作工具」新增自架 WordPress REST 帳號。透過 HTTPS 和應用程式密碼讀取文章原始碼、分類與標籤，並儲存遠端草稿。原有 XML-RPC 帳號可繼續使用。

### 2026-12-14

- **0.3.10.0～0.3.13.0**　WebView2 接上常用、插入與圖片格式功能區，改善原始碼換行、縮排和註解保留。各版限制見上方編輯器說明。
- **0.3.9 系列**　新增選用的 WebView2 編輯引擎與圖片貼上工具，保留 MSHTML 為預設引擎。
- **0.3.8.0**　修復最近文章標題、圖片格式中文標示和下拉選單閃退。

### 2026-06-15
- **完整繁體中文化：** Ribbon 工具列所有索引標籤、群組及命令按鈕翻譯為繁體中文，透過 RC 資源檔的 `LANG_CHINESE_TRADITIONAL` STRINGTABLE 區塊實作。單一 DLL 同時支援繁中版與英文版，依 UI 執行緒語系自動切換。
- **語系切換（culture.cfg）：** 在執行檔旁放置 `culture.cfg` 可強制指定介面語系，不受作業系統地區設定影響。
- **免安裝版分拆：** 提供獨立打包的繁體中文（zh-TW）及英文（en-US）免安裝版，檔名含版本號，排除 `UserData\` 快取資料夾。
- **HTML 樣式預覽圖修正：** 修正 `HtmlScreenCaptureCore` 中 MSHTML 無法渲染縮圖的問題（將隱藏視窗改為移至螢幕外但保持可見）。

### 2026-06-14
- **IE11 升級：** 透過 `FEATURE_BROWSER_EMULATION` 登錄檔鍵強制將 MSHTML 設為 IE11 模式；將 `X-UA-Compatible` 修改為 `IE=11`。Flexbox 和 CSS Grid 現在能在「編輯」與「預覽」分頁中正確渲染。
- **移除 IE9 CSS 模擬：** 從編輯器範本管線中移除了 `StylePreserver` 行內樣式重寫和 `CssFlexGridRewriter` 注入 —— 升級至 IE11 後已不再需要這些過渡方案。
- **建置修正：** `LocEdit.csproj` 的目標框架變更為 `v4.8`。

### 早期 (2026)
- 修正了 `BlogPostRegionLocatorStrategy` 中使用基於字串的 GUID 搜尋來處理 WordPress 佈景主題偵測的問題。
- 修正了 `PostEditorMainControl` 中的背景顏色偵測順序。
- 修正了下載的部落格範本中 `media="not all"` 樣式表被抑制的問題。
- 改進了 `HTMLDocumentHelper.StringToHTMLDoc` 和 `ResetPath` 的空值安全性。

---

## 螢幕截圖

![文章編輯介面 — 支援 Flexbox 與 CSS Grid 的現代 WordPress 佈景主題](docs/images/SCREENSHOT-1.jpg)

---

## 安裝說明

### 免安裝綠色版（Portable）

從 [Releases](https://github.com/quicktop/OpenLiveWriterEvolution/releases) 頁面下載對應語言版本的 zip：

| 版本 | 檔名 | 說明 |
|------|------|------|
| 繁體中文 | `OpenLiveWriterEvolution-Portable-zh-TW-*.zip` | Ribbon 及全介面顯示繁體中文 |
| 英文 | `OpenLiveWriterEvolution-Portable-en-*.zip` | 介面顯示英文，適用於非中文作業系統 |

解壓縮到任意資料夾後執行 `OpenLiveWriter.exe` 即可。部落格帳號設定儲存於 Windows 登錄檔（`HKCU\SOFTWARE\OpenLiveWriter`），不隨壓縮檔移動，因此更換版本後帳號資料仍自動保留。

### 從原始碼建置

複製（Clone）或下載此儲存庫並從原始碼進行建置。請參閱下方的 **建置方法** 區段。

---

## 參與貢獻

Open Live Writer Evolution 是一個開源專案，歡迎社群參與貢獻。如果您想提供協助，請參閱 [參與貢獻說明](CONTRIBUTING.zh-TW.md)。

本專案已採用 [貢獻者公約 (Contributor Covenant)](http://contributor-covenant.org/) 定義的行為準則，以明確規範社群中的預期行為。

若要查看已知問題或回報 Bug，請前往 [Issues](https://github.com/quicktop/OpenLiveWriterEvolution/issues) 頁面。

---

## 授權條款

Open Live Writer Evolution 採用 [MIT 授權條款](license.txt)。

---

## 歷史背景

後來成為 Live Writer 的這款產品，最初是由 JJ Allaire、Joe Cheng、Charles Teague 和 Spike Washburn 等人組成的一個規模雖小但極具才華的工程師團隊所建立。該團隊於 2006 年被微軟收購，並與 Spaces 團隊合併。Becky Pezely 隨後加入，隨著時間推移，團隊不斷成長並發布了許多廣受歡迎的 Windows Live Writer 版本。

微軟在發布 Windows Live Writer 2012 後終止了主動開發。2015 年 12 月，微軟將程式碼捐贈給了 .NET Foundation，社群隨後將其作為 Open Live Writer 發布。

Open Live Writer Evolution 是 Open Live Writer 的進一步分支，持續開發並專注於現代部落格平台的相容性，特別是 WordPress。

---

## 建置方法

在目前目錄下執行 `build.ps1`（PowerShell）或 `build.cmd` 即可建置 Open Live Writer Evolution。

```powershell
# 偵錯建置 (預設)
.\build.ps1

# 發布建置
$env:OLW_CONFIG = 'Release'; .\build.ps1
```

解決方案為 `src/managed/writer.sln`。如果在 Visual Studio 中看到錯誤，請先從命令提示字元執行 `build.ps1`。
主程式位於 `src/managed/OpenLiveWriter/ApplicationMain.cs`。
要在 Visual Studio 中執行，請將啟動專案設定為 `OpenLiveWriter`。

**二進位輸出路徑：** `src/managed/bin/<Config>/i386/Writer/`

**先決條件：** 安裝 Visual Studio 2017 或更新版本（或 Build Tools for Visual Studio），並包含 .NET Framework 4.6.1 開發人員套件以及「使用 C++ 的桌面開發」工作負載。

---

## .NET 基金會

本專案基於最初由 [.NET Foundation](http://www.dotnetfoundation.org) 支持的程式碼。

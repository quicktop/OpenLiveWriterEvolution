# Writer Rust 與同類寫作、部落格發布工具比較

Writer Rust 資料於 2026-12-30 更新，價格於 2026-12-25 查核 · [新版與經典版詳細對照](Writer-Rust-vs-Classic.zh-TW.md) · [Writer Rust 功能清單](../writer-rust/FEATURES.md)

選購前先確認兩件事。**要在桌面程式裡管理網站舊文，還是只要把新稿送進 WordPress？使用哪個作業系統？** 例如 MarsEdit 可以在 Mac 下載歷年文章，iA Writer 的 Mac 版可建立網站草稿，Windows 版沒有直接送稿功能。

## 1. 平台與費用

金額為官方頁面列出的美元價格，採一般個人授權，不計升級、教育優惠、稅金、主機、網域與網站外掛費。地區商店可能不同，購買前請以結帳頁為準。買斷不代表日後所有大版本免費。

| 產品 | 適用平台 | 費用（美元） | 授權及試用 | 主要用途 |
|---|---|---:|---|---|
| [Writer Rust 0.4.0-beta.1](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-beta.1) | Windows x64 | $0 | 開源，公開測試版 | 離線寫作、圖片加工、WordPress 舊文與多站管理 |
| [Open Live Writer Evolution 經典版](../README.zh-TW.md) | Windows，x86 程式 | $0 | 開源，0.3.25 測試版 | 延續 .wpost、XML-RPC 與傳統外掛流程 |
| [MarsEdit 5](https://redsweater.com/store/) | macOS 10.15.4 以上 | $59.95／人 | 單次購買，可試用。家庭版 $89.95，限同戶最多 5 人 | 在 Mac 撰寫、預覽、管理多種部落格 |
| [Ulysses](https://ulysses.app/pricing/) | Mac、iPad、iPhone | $39.99／年或 $5.99／月 | 訂閱涵蓋三種裝置，支援家庭共享 | 跨裝置寫作、整理長文、發布與電子書輸出 |
| [iA Writer](https://ia.net/writer/pricing) | Windows 10 以上、Mac、iPhone、iPad | Windows $39.99，Mac $49.99，iPhone 與 iPad 合計 [$19.99](https://apps.apple.com/us/app/ia-writer-focused-writing/id775737172) | 分平台買斷，Mac 與 Windows 可試用 7 天 | Markdown 寫作、檔案管理與送稿 |
| [BlogJet](https://www.blogjet.com/order/) | Windows | 暫停訂購，無可購現價 | 官方訂購頁目前不接受訂單，未列歷史價格 | 傳統 Windows 部落格客戶端，供既有使用者比較 |

**預算例子**　Ulysses 連續月繳 12 個月合計 $71.88，年繳省 $31.89。若需同時在 Mac 和 Windows 使用 iA Writer，兩份桌面授權合計 $89.98，Windows 端仍須另行處理發布。以上按列價試算。

## 2. 哪一種工具能完成你的發布流程？

下表依官方功能說明與專案文件整理，其他產品的功能為 2026-12-17 查核。**未確認**表示本次查核的資料不足以判定，不能解讀成不支援。BlogJet 依官網列出的歷史功能整理，未驗證與現行網站或作業系統相容。經典版各項細節見[新舊版比較](Writer-Rust-vs-Classic.zh-TW.md)。

| 工作 | Writer Rust beta.1 | MarsEdit 5 | Ulysses | iA Writer | BlogJet |
|---|---|---|---|---|---|
| WordPress 寫入 | REST API，HTTPS 與應用程式密碼 | 可直接發文，支援自架 WordPress | 可直接送草稿或公開發布 | Mac 可送新草稿並開瀏覽器，Windows 無直接發布 | 官網列有 WordPress 發布 |
| 除 WordPress 外 | 目前僅 WordPress | Micro.blog、Tumblr、Movable Type 等 | Ghost、Micro.blog、Medium | Mac 可送 Ghost、Micro.blog、Micropub，Medium 限已連結帳號 | 官網列有 Blogger、TypePad 等 |
| 修改已發布文章 | 從文章中心開啟，保留連結並更新原文 | 可下載歷史文章、編輯與重新發布 | 可更新先前由 Ulysses 發布的文章 | 官方描述為建立新草稿，勿當作更新舊文 | 快取、搜尋及管理文章 |
| 下載網站歷史 | 分批同步、完整同步、離線快取 | 多數服務可下載歷年文章與頁面 | 未確認整站下載 | 未確認整站下載 | 本機快取可離線搜尋 |
| 網站頁面 | 支援，也可管理開放 REST 的自訂類型 | 可下載網站頁面 | 未確認頁面管理 | 未確認頁面管理 | WordPress 可建立及修改頁面 |
| 草稿與排程 | 本機、網站草稿、排程、私密與密碼保護 | 本機草稿，可指定未來發布時間，需網站支援 | WordPress 可選草稿或發布，排程未確認 | Mac 建立新網站草稿，後續進後台 | 支援草稿、待審、私密等狀態 |
| 分類及標籤 | 可選既有項目、建立分類並指定上層 | 依網站系統提供文章選項 | 可指定分類與標籤，關鍵字可對應既有項目 | 未確認相同欄位 | 官網列有分類與標籤 |
| 精選圖片與摘要 | 支援。從本文選圖及裁切限上傳方式設為 WordPress 媒體庫 | 支援精選圖片、多作者、文章格式 | 支援精選圖片、摘要及代稱 | 未確認同等設定 | 未確認同等設定 |
| 自訂欄位 | 依 REST 權限處理 ACF、Yoast、Rank Math 等 | 可在編輯器加入自訂欄位 | 未確認通用自訂欄位 | 未確認 | 官網列有 WordPress 自訂欄位 |
| 多站工作 | 跨站檢索、複製成獨立草稿、批次修改 | 可管理不同部落格 | 可新增不同發布帳號 | Mac 可選送稿帳號 | 可將文章發往多個部落格 |
| 更新衝突 | 檢查遠端版本、逐段比對合併、結果不明時唯讀核對 | 未確認同等逐段合併 | 未確認同等逐段合併 | 以新增草稿為主 | 未確認同等逐段合併 |

## 3. 寫作、排版與圖片

| 工作 | Writer Rust beta.1 | MarsEdit 5 | Ulysses | iA Writer | BlogJet |
|---|---|---|---|---|---|
| 編輯方式 | 視覺、HTML、預覽、並排 | 富文字、HTML 與純文字，支援 Markdown | 純文字加標記、分篇整理 | Markdown 原文與排版預覽 | 所見即所得、多分頁 |
| Markdown | 轉換預覽及匯出，文章主體為 HTML | 語法上色、即時預覽與轉 HTML | 標記寫作，可匯出 Markdown | 以 Markdown 檔案為核心 | 未確認 |
| 網站外觀 | 手動取得主題樣式後可離線預覽，外部資源受限 | 可從網站下載預覽範本再手動微調 | 匯出預覽，發布後可開瀏覽器確認 | 可預覽文件，送稿後在瀏覽器檢查 | 視覺編輯，未確認主題範本 |
| 表格與版面 | 視覺表格（含巢狀與不規則舊表格）、Excel 貼上、響應式表格、部分 Grid 與 Flex，新增內容可存成 WordPress 區塊 | 可編輯 HTML，未確認同等視覺表格工具 | 文件標記與輸出樣式 | Markdown 表格與預覽 | 未確認同等表格工具 |
| 加入圖片 | 擷取畫面、貼圖、檔案、媒體庫 | Apple 照片、拖放、媒體管理 | 文章插圖、精選圖片 | 文件內引用圖片，發布依目標而異 | 檔案、相機、縮圖 |
| 教學截圖後製 | 裁切、標註圖層、模糊、實色遮蔽、批次浮水印 | 官方重點為媒體管理與上傳 | 官方重點為文章與附件 | 官方重點為寫作與預覽 | 縮放、建立縮圖 |
| 圖片上傳 | WordPress、FTP、FTPS、SFTP，可依規則產生 CDN 網址 | 隨發文上傳圖片 | 透過發布平台處理 | 依平台與送稿方式而異 | 部落格服務或 FTP |
| 遠端原圖 | 可依帳號與公開網址對應讀回原圖，另存編輯副本 | 未確認同等功能 | 未確認同等功能 | 未確認同等功能 | 未確認同等功能 |
| 文件保存與交換 | SQLite 文庫、版本歷史、可攜資料夾、匯入 .wpost、匯出 HTML／Markdown／列印 PDF | Mac 本機文章庫、自動儲存、文章與頁面封存 | iCloud 同步，匯出 DOCX、ePub、PDF、HTML 等 | 本機文字檔，桌面與行動版分開購買 | 本機草稿、自動存稿、文章快取 |

## 4. 按工作需求選擇

| 你的情境 | 優先考慮 | 採用前先測什麼 |
|---|---|---|
| Windows 上常寫教學文，圖片放在獨立主機 | Writer Rust | 用測試站確認 SFTP 主機指紋、上傳路徑、CDN 讀回與舊圖編輯 |
| 有大量 .wpost 或還需要 XML-RPC | Evolution 經典版 | 保留原檔，抽幾篇匯入新版比較，分類和標籤需重新確認 |
| Mac 上需要定期維護歷年文章 | MarsEdit | 用試用版下載代表性舊文，檢查自訂欄位、排程及預覽範本 |
| iPhone 起稿、Mac 完稿，還要輸出電子書 | Ulysses | 確認訂閱成本與 WordPress 欄位能否滿足需求 |
| 偏好 Markdown 檔案，最後由後台排版 | iA Writer | Windows 先測手動貼入後台，Mac 先測送出新草稿 |
| 已有 BlogJet 授權 | 保留現有環境作相容性測試 | 先確認登入與連線安全，新採購不宜依賴尚未恢復的訂購頁 |

> **試用提醒**　Writer Rust 仍是未簽章的公開測試版。用副本測試複雜 HTML，發布前核對網站、文章 ID 和圖片網址。網站草稿中的圖片仍可能公開。任何產品的文章快取都不能取代完整的 WordPress 資料庫和媒體檔備份。

## 5. 官方資料與查價入口

- **Writer Rust**　[功能及限制](../writer-rust/FEATURES.md) · [經典版說明](../README.zh-TW.md)
- **MarsEdit**　[官方功能與系統需求](https://redsweater.com/marsedit/) · [單人及家庭授權](https://redsweater.com/store/) · [WordPress](https://help.redsweater.com/marsedit/wordpress/about/) · [排程](https://help.redsweater.com/marsedit/scheduling-posts/)
- **Ulysses**　[訂閱費用](https://ulysses.app/pricing/) · [平台、發布欄位與更新舊文](https://help.ulysses.app/en_US/export-publishing/publishing) · [匯出格式](https://help.ulysses.app/en_US/getting-started/first-steps-export-more)
- **iA Writer**　[平台價格與授權](https://ia.net/writer/pricing) · [Mac 送稿](https://ia.net/writer/support/preview/blog?platform=mac) · [Windows 限制](https://ia.net/writer/support/preview/blog?platform=windows) · [功能](https://ia.net/writer/support/basics/features)
- **BlogJet**　[歷史功能](https://www.blogjet.com/) · [目前訂購狀態](https://www.blogjet.com/order/)

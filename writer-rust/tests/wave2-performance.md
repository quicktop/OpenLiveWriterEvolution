# Alpha 77 長文模式切換測試

在 Windows 安裝 WebView2 與 Node.js 22.4 以上，於 writer-rust 執行以下指令。使用有內嵌前端的正式組建。請保持測試視窗可見，最小化或背景節流可能讓動畫幀停頓。

```powershell
node tests/wave2-performance.mjs .\out\WriterRust-0.4.0-alpha.77-win-x64\WriterRust.exe
```

每組會在臨時目錄啟動一份新的執行檔複本，使用獨立測試 UUID、文庫、WebView2 profile 及由 Chromium 配發的 loopback 埠。只操作該 profile 的 Tauri 頁面。測試不需登入、外站或全域鍵鼠。結束時只終止自己啟動的 Writer 並等待 WebView2 釋放目錄。

兩組皆為 240 段、85,810 字（含標點與數字）。第二組每十段插入一張本機產生的 640 × 360 純色 PNG，共 24 張。純色圖容易壓縮，無法代表相機照片、遠端下載或大型檔案。每組輸出一行 JSON。

- 每輪依序從視覺切到原始碼、預覽、視覺。ms 是網頁內從按鈕點擊到目標 DOM 就緒再過一個動畫幀的毫秒數。原始碼等到 CodeMirror 行出現，另兩種模式等待段落及圖片元素。計時包含幀排程，排除跨程序呼叫、內容驗證、切換間的 500 ms 等待和初次開稿。未確認螢幕實際呈現、延遲載入圖片全部解碼或閱讀位置復原。
- 每次切換核對所有非空段落文字及圖片 alt 順序，原始碼另核對附件路徑。因 CodeMirror 只顯示部分行，透過內部 cmTile 讀完整文件，升級時可能需要調整。每輪重新讀取草稿，比對原始 CRLF HTML 及 revision。這是未編輯的往返測試，未驗證編輯後存檔或像素一致性。
- baseline、每輪 used 與 afterGC 是 CDP Runtime.getHeapUsage 的 V8 已用 heap 位元組。基準和最後一次採樣前強制回收，四輪之間由 V8 自行決定。deltaBytes 及 retainedDeltaBytes 均相對基準。讀值包含測試與驗證物件，未涵蓋 Rust、GPU 或整個 WebView2 的記憶體。快取及延遲初始化也會影響差值，單次增加不足以判定洩漏。
- 建議在相同視窗大小、WebView2 版本與負載下多次執行，分開看首輪與後三輪中位數。若預覽返回視覺持續偏慢，優先量測編輯器重建、HTML 解析與排版各自耗時。若回收後差值持續增加，再用 heap snapshot 比較保留物件。

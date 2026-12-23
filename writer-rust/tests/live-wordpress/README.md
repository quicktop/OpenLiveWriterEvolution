# 真實 WordPress 測試 · Live WordPress test

`node --test` 與 CI 不會執行這裡的測試。它會啟動指定的 WriterRust.exe，在**可丟棄的測試站**建立、發布並刪除文章與圖片。請勿用於正式網站。

This test is not part of `node --test` or CI. It starts the given WriterRust.exe and creates, publishes and deletes posts and pictures on a **disposable** site. Never use it on a production site.

1. 在測試站建立「編輯」角色的帳號與應用程式密碼。Create an Editor account with an application password.
2. 將 `writer-fault.php` 放進測試站的 `wp-content/mu-plugins/`，用來模擬回應遺失與逾時。測試後移除。Copy `writer-fault.php` to `wp-content/mu-plugins/` to simulate lost replies and timeouts. Remove it afterwards.
3. 執行 Run:

```powershell
$env:WRITER_LIVE_SITE = 'https://test.example/'
$env:WRITER_LIVE_USER = 'writer_editor'
$env:WRITER_LIVE_APP_PASSWORD = '…'   # 請勿寫入檔案或版本庫 · never commit it
node tests/live-wordpress/run.mjs out\WriterRust-<version>-win-x64\WriterRust.exe [截圖資料夾 · screenshot folder]
```

約需 1 至 2 分鐘。結束時會刪除本次建立的文章、圖片、分類與標籤（名稱都含本次的 6 碼代號）。測試後請撤銷應用程式密碼，並刪除 `writer_fault_%` 選項。

Takes one to two minutes. It removes the posts, pictures, categories and tags of that run, all of which carry its 6-character token. Afterwards revoke the application password and delete the `writer_fault_%` options.

選用 Optional: `WRITER_LIVE_BLOCKED` 是同一主機上會由網站伺服器直接回覆 403 的 HTTPS 路徑，用來確認防火牆阻擋的提示。An HTTPS path that the web server itself answers with 403, to check the firewall message.

`WRITER_LIVE_ONLY` 只跑部分項目（逗號分隔），發行前請完整執行。Runs selected parts only (comma separated); run everything before a release: `timeout,statuses,lost,gutenberg,merge,pictures`.

# Code signing policy / 程式碼簽章政策

**準備中，尚未啟用。** [Alpha 79](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-alpha.79) 的主程式與安裝程式均未簽章。α59 公開版與 α60 本機測試檔亦未簽章。尚未取得 SignPath Foundation 核准。請依每個發行頁的實際標示判斷。[隱私權說明](PRIVACY.md)

## 預定流程

只涵蓋本專案 Windows x64 的 `WriterRust.exe` 和由本專案原始碼建置的安裝程式。排除 Classic、第三方工具、外部提供的執行檔與使用者資料。

1. 維護者確認來源、第三方授權與變更審查紀錄。所有成員須在 GitHub 和 SignPath 使用多因素驗證。非授權提交者的變更須經團隊審查。
2. 從受保護的 master 手動啟動[流程](../.github/workflows/rust-sign.yml)。通過測試後，由獲授權的核准人核對提交、工作流程、來源與簽章範圍，逐筆核准主程式及安裝程式的請求。
3. 驗證嵌入式 Authenticode 簽章、時間戳記、憑證 SHA-256、版本及簽署前後的程式內容。一般版和可攜版內含同一份主程式。驗證成功後才計算最終檔案雜湊，再由維護者手動審核發布。任何驗證失敗均停止。
4. 啟用前須公開提交者、審查者及簽章核准人的名單或團隊連結。名單、憑證和服務資格均待確認。如懷疑憑證或流程遭濫用，立即停用簽章權限、聯絡簽章提供者並查核受影響版本。

## English

**Proposed, inactive.** The [Alpha 79](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-alpha.79) app and installer are unsigned, as were the public α59 release and local α60 test builds. SignPath Foundation approval has not been obtained. Check each release for its actual status. [Privacy policy](PRIVACY.md)

Only the Windows x64 Writer Rust app and its source-built installer are in scope. Classic, third-party tools, submitted binaries and user data are excluded.

1. Maintainers check provenance, licenses and review records. All members must use MFA on GitHub and SignPath. Team review is required for changes by non-committers.
2. Manually run the [workflow](../.github/workflows/rust-sign.yml) on protected master. After CI passes, trusted approvers must inspect the commit, workflow, provenance and scope and approve each signing request separately.
3. Verify embedded Authenticode signatures, timestamps, pinned certificate SHA-256, product version and payload integrity. Both ZIPs must contain the same signed app. Calculate final hashes only after verification. Maintainers review publication separately. Stop on any failure.
4. Publish named committers, reviewers and signing approvers or team links before activation. Membership, certificate and eligibility are unconfirmed. For suspected misuse, disable signing access immediately, notify the provider and investigate affected builds.

[申請與操作手冊 / Application and runbook](signing/README.md) · [第三方授權 / License review](signing/LICENSES.md)

## 驗證與移除 / Verification and removal

在解壓縮目錄執行，安裝檔亦可代入相同命令。Run in the extracted folder and repeat with the setup filename.

```powershell
Get-AuthenticodeSignature .\WriterRust.exe | Format-List Status,SignerCertificate,TimeStamperCertificate
Get-FileHash .\WriterRust.exe -Algorithm SHA256
```

核對下載檔時請對 ZIP 或安裝檔計算雜湊。Compare `SHA256SUMS.txt` with the downloaded ZIP or installer, not the extracted app. Hashes alone do not identify the publisher.

關閉 Writer。安裝版只移除 `%LOCALAPPDATA%\Programs\WriterRust\<version>` 內的程式檔。免安裝版請先備份 `Data`。Close Writer and remove only the installed version’s program files or the extracted binaries. Preserve portable `Data` and custom libraries. [Installer details](installer/README.md).

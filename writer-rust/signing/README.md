# SignPath Foundation 申請草稿 / Application draft

**0.4.0-alpha.60 · 尚未送件 / Not submitted.** [申請表](https://signpath.org/apply) · [資格與條款](https://signpath.org/terms) · [GitHub 整合](https://docs.signpath.io/trusted-build-systems/github)

## Project description for review

Open Live Writer Evolution Rust is a Windows x64 offline WordPress editor. It supports local drafts, visual and HTML editing, image processing, backups and publishing through the WordPress REST API. The project lives in a community continuation of Open Live Writer. We request review for the Rust/Tauri application and its small C# setup program only. Neither the Classic client nor separately distributed third-party executables are signing targets.

- [Repository](https://github.com/quicktop/OpenLiveWriterEvolution) · [Rust source](https://github.com/quicktop/OpenLiveWriterEvolution/tree/master/writer-rust) · [published unsigned α59](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-alpha.59)
- [MIT text](../../license.txt) · [Feature guide](../FEATURES.en.md) · [History](../CHANGELOG.en.md) · [Privacy](../PRIVACY.md) · [Code signing policy](../SIGNING.md) · [Licenses](LICENSES.md)
- [Windows CI](../../.github/workflows/rust-ci.yml) builds from locked dependencies on GitHub-hosted Windows runners. The [manual workflow](../../.github/workflows/rust-sign.yml) submits two single-file artifacts from the same run. It verifies and embeds the signed application before requesting a second signature for setup.
- Product name `Open Live Writer Evolution Rust`. Proposed signing targets `WriterRust.exe` and `setup.exe`. The latter is distributed as `WriterRust-<version>-win-x64-setup.exe`.
- Eligibility question for the Foundation — Does the Rust rewrite qualify as a separately maintained project, and what evidence of upstream lineage is required for shared code? GitHub does not mark this repository as a fork. We do not claim authorization to sign upstream releases.

## 送件與啟用前逐項確認

- [ ] 由專案負責人提供聯絡資料、公開網站、實際提交者、審查者與核准人，核實所有成員在兩個服務均啟用 MFA。補上政策中的公開名單與審查規則。由有權代表專案者親自審閱條款。
- [ ] 說明與 [Open Live Writer](https://github.com/OpenLiveWriter/OpenLiveWriter) 的關係。核實上游簽章、分支來源、修改權與名稱使用，向基金會確認衍生專案資格。確認根目錄 MIT 授權對重寫程式碼的適用範圍，GitHub 授權判定為 NOASSERTION。
- [ ] 完成[相依與散布審查](LICENSES.md)，確認所有內含元件與服務符合資格。核對公開政策連結、解除安裝及第三方網路行為揭露。需要時調整安裝介面。
- [ ] 核准後依最新條款在公開政策放入以下署名，並在首頁及每個下載頁加入 Code signing policy 連結。尚未核准時不可宣稱已獲贊助。

```markdown
Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)
```

## 維護者操作 / Operator runbook

1. Protect master, workflow files and tags. Configure GitHub environment `writer-rust-signing` for master only, with required reviewers and no self-approval. Install the SignPath GitHub integration for this repository only. Require verified build origin and independent approval for each request. Restrict both artifact configurations to **one** PE file at the ZIP root, with exact filename and product checks. No general-purpose signing.
2. Store the submitter-only `SIGNPATH_API_TOKEN` as an environment secret. Set environment variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT`, `SIGNPATH_POLICY`, `SIGNPATH_APP_CONFIG`, `SIGNPATH_SETUP_CONFIG` and `WRITER_SIGNER_SHA256`. Obtain the last value independently from the approved certificate (64 hex digits over DER, SHA-256). Review rotations before updating it. Never check in a key, token or PFX.
3. Only after approval, set the **repository** variable `WRITER_RUST_SIGNING=required`. This blocks the unsigned tag publisher in the updated workflow. Older tags and manual uploads are outside this guard. Do not disable it to work around failures.
4. Run **Writer Rust signing candidate** on master. Inspect CI and both signing requests against the same commit. Require a timestamp. Download only `verified-writer-rust-<commit>`. The intermediate `writer-rust-win-x64` artifact is unsigned. The workflow cannot publish. Verify on clean Windows, match both ZIPs and setup against final SHA256SUMS, check both signatures and smoke-test installation and removal before authorizing a release for that commit.
5. If a check fails, withhold publication and investigate. Keep the unsigned publisher blocked. Revoke compromised credentials through GitHub and the signing provider.

本機檢查請在 `writer-rust` 執行。Local checks after an unsigned build and setup packaging, using the configured Rust toolchain and Windows SDK.

```powershell
node signing/Inventory.mjs
./signing/Test.ps1
```

The negative tests simulate certificate-table boundaries only. They do not create a trusted certificate. A real positive test requires the service, approved identity and timestamps.

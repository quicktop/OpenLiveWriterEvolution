# Open Live Writer Evolution
Open Live Writer Evolution makes it easy to write, preview, and post to your blog.
This is a community-driven fork of Open Live Writer, focused on modern WordPress compatibility and long-term maintenance.

## Writer Rust Beta 2 · Windows x64 公開測試版 / Public preview

**[0.4.0-beta.2 下載 / Download](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-beta.2)** · [完整功能介紹與清單](writer-rust/FEATURES.md) · [Feature guide and checklist](writer-rust/FEATURES.en.md)

[Code signing policy／程式碼簽章政策](writer-rust/SIGNING.md) · [Privacy／隱私權](writer-rust/PRIVACY.md)

[使用與建置說明 / Usage and build](writer-rust/README.md) · [繁中更新紀錄](writer-rust/CHANGELOG.md) · [English changelog](writer-rust/CHANGELOG.en.md) · [Roadmap](writer-rust/ROADMAP.md)

在 Windows 上離線撰寫 WordPress 文章，切換視覺、原始碼、並排與預覽模式，並直接編輯圖片、表格與版面區塊。這個版本仍在測試，請先備份文庫，並用測試網站確認舊文排版和圖片上傳。

Write WordPress posts offline, edit images and tables, and switch between visual, HTML, split and preview modes. Back up your library before testing. Check layout and publishing on a staging site before updating live posts.

| 選擇版本 / Edition | Writer Rust (Beta 2) | Classic C# |
| --- | --- | --- |
| Windows | x64 · WebView2 | x86 · .NET Framework · MSHTML |
| WordPress | REST API · Application Passwords | XML-RPC / WordPress REST |
| 草稿 / Drafts | SQLite · 可匯入 / imports .wpost | .wpost |
| 資料位置 / Storage | 預設、自訂、可攜 / Default, custom, portable | Windows profile |

### 下載 / Downloads

在 [GitHub Releases](https://github.com/quicktop/OpenLiveWriterEvolution/releases) 尋找標示 **Writer Rust** 的預發行版。一般使用可選 `-setup.exe`，免安裝可選 `-win-x64.zip`。希望文庫隨身攜帶請選 `-portable.zip`，解壓後保留 `portable.flag`。可攜模式不會讓 Windows 加密的密碼跨電腦通用。此公開測試版尚未數位簽章。請依[核對步驟](writer-rust/README.md)比對下載檔與同版的 `SHA256SUMS.txt`。

Look for **Writer Rust** under pre-releases. Choose Setup, the regular ZIP or the portable ZIP. Extract ZIPs before running. Keep `portable.flag` for portable storage. Windows-protected credentials may need to be entered again on a different PC. The preview is unsigned. Compare your download with `SHA256SUMS.txt` using the [verification instructions](writer-rust/README.md).

Beta 2 修正合併段落時遺失錨點的問題。安裝版會建立開始功能表捷徑，並可從 Windows 設定移除指定版本。尚未驗證安裝程式跨版升級、全新 Windows 帳戶安裝或真實 WordPress 發布。

Beta 2 protects anchors when joining paragraphs. Setup creates a Start menu shortcut for each version and lets you remove it through Windows Settings. Installer upgrades, installation under a fresh Windows account and live WordPress publishing remain unverified for this release.

[回報問題 / Report a bug](https://github.com/quicktop/OpenLiveWriterEvolution/issues/new/choose) · [Release checklist](writer-rust/RELEASING.md)

### Writer Rust α75 · 編輯器 / Editor

![Writer Rust α75 editing a coffee journal with Local drafts collapsed on the left and the Writing sidebar on the right](writer-rust/docs/0.4.0-alpha.75/editor.png)

### 更多工具 / More tools

![More tools with eight colorful tiles for managing sites, images, backups and accounts](writer-rust/docs/0.4.0-alpha.75/more-tools.png)

<details>
<summary>文章中心 / Article Center</summary>

![Article Center showing five local drafts with search, preview and editing controls](writer-rust/docs/0.4.0-alpha.75/article-center.png)

</details>

---

## 0.3.25.0

The x86 portable packages include four optional [Rust modules](src/rust/README.md). Use **Writer tools** for Picture Studio, HTML source comparison and Post Manager. A manual WordPress refresh reads up to 20 pages of posts into the encrypted cache. Cancelling discards late responses, but a page already being saved can finish. Publishing still uses the existing C# client.

For FTPS or SFTP, select **Pictures → Transfer protocol** before entering credentials. The default WinInet FTP connection is unencrypted. If the selected Rust transfer engine is unavailable, Writer stops the upload. The independent x64 Rust app has its own releases and settings.

Use **Writer tools** to copy a saved post, process clipboard images or files in batches, insert HTML components, or generate a table of contents from H2/H3 headings. Import macros only from trusted sources. Static WebP images open in Source when using the classic editor. The SEO sidebar lists scalar fields exposed for editing by the WordPress REST API. Individual write permissions depend on the site.

Open **Writer tools** at the bottom of the main window to add a self-hosted WordPress REST account, browse media, edit HTML, preview or search offline posts. Use HTTPS and an application password. Existing accounts keep their protocol. If a connection drops during creation, check remote drafts and published posts first. Writer blocks another create operation for the same draft when the result is uncertain. If the post is absent, copy the content into a new post.

**Images and FTP** Use the main visual editor. In WebView2 the formatting toolbar appears below the title. Paste an image into the body with Ctrl+V, then use Picture Format to resize it or open the classic watermark tool. The account's picture settings route attachments to FTP or the blog service. Uploads initiated in the media library always go to WordPress. [Illustrated post workflow](docs/Writer-Images.md)

**Editing a copy** CodeMirror and ProseMirror work on copies. Review applied changes in Source before saving. Live preview blocks external resources, including remote images. The offline library fetches WordPress posts on demand and encrypts cached content for the current Windows user. Clearing the cache leaves local drafts intact.

## Experimental WebView2 editing in 0.3.13.0

The classic MSHTML editor remains the default. In **Options → Editing**, enable **Use WebView2 editor (experimental)** and open a new editor window. The status bar shows **WebView2** during visual editing. If the runtime cannot start, Writer switches that window back to the classic editor.

Test on a draft copy first. Changes are cumulative.

- **0.3.10 Home** supports the clipboard, fonts, colors, paragraphs, lists, HTML styles, links, Find and Word Count. Click a style to apply it. Spell checking switches to the classic editor. If a pre-publish spelling check triggers this switch, publish again after the check finishes.
- **0.3.11 Insert** supports pictures, tables, horizontal rules, clear breaks and Read More. Video, maps, tags, emoticons and plugins that need the classic editor switch this window to classic mode and insert at the end of the post.
- **0.3.12 Picture Format** lets you adjust dimensions, aspect lock, alignment, margins, links and alt text. Use the advanced tools next to a picture to switch to the classic editor for rotation, cropping, filters and watermarks. Some tools require an embedded picture.
- **0.3.13 Source** keeps the original tags, attributes, comments, line endings and indentation of unchanged blocks when possible. If the result would change the edited content, Writer uses Chromium's HTML. Source view offers optional word wrap. Viewing source alone preserves the original markup.

## What's Different from Open Live Writer

Open Live Writer Evolution diverges from the upstream [Open Live Writer](https://github.com/OpenLiveWriter/OpenLiveWriter) project in several important ways, all aimed at making the editor usable with modern WordPress sites and contemporary web themes.

### 1. IE11 Rendering Engine (Modern CSS Support)

The original Open Live Writer locks its embedded MSHTML editor to **IE9 emulation mode** (`IE=EmulateIE9`), because IE10+ removed *Element Behaviors* — an IE-specific COM extension used internally for table editing, image manipulation, and editable region management.

Open Live Writer Evolution upgrades MSHTML to **IE11 mode** at runtime by:

- Setting `HKCU\SOFTWARE\Microsoft\Internet Explorer\Main\FeatureControl\FEATURE_BROWSER_EMULATION` to `11001` (IE11 Edge mode) before any MSHTML component initializes (`ApplicationMain.cs`).
- Changing the `X-UA-Compatible` meta tag injected into the editor template from `IE=EmulateIE9` to `IE=11`.

**Why this matters:** IE9 has no support for `display: flex` or `display: grid`. Modern WordPress themes (including block-based Gutenberg layouts and themes such as tagDiv/Newspaper) rely on flexbox and CSS Grid for column layouts. In the original OLW, any content using these properties collapses to a single vertical column in both the Edit and Preview tabs, even though the live website renders it correctly. IE11 supports flexbox and grid natively, so the editor now reflects the actual page layout.

### 2. Improved WordPress Theme Detection

The original blog template detector (`BlogEditingTemplateDetector`) uses MSHTML DOM traversal to locate the post body region on a downloaded blog page. This approach fails with modern WordPress REST/Gutenberg page structures that no longer use the same landmark IDs and classes that older OLW versions expected.

Open Live Writer Evolution improves theme detection by:

- Rewriting `BlogPostRegionLocatorStrategy` to use **string-based GUID searching** instead of MSHTML DOM walking, making detection more resilient to markup changes.
- Adding permalink/ID-based URL targeting for WordPress so that the detector fetches a real single-post page rather than the homepage, which provides a more representative template.
- Processing downloaded template CSS files through `CssFlexGridRewriter` to normalize flex/grid rules that would otherwise confuse the IE rendering pipeline.
- Fixing null-dereference issues in `HTMLDocumentHelper` that caused silent failures when loading complex modern pages.

### 3. Background Color and Style Detection Fixes

- Fixed a race condition in `PostEditorMainControl` where the editor template HTML was assigned before the background color had been read from the downloaded theme, resulting in a white background overriding the theme color.
- Fixed CSS `media="not all"` attributes on theme stylesheets (a common WordPress trick to defer non-critical CSS) so that the editor loads the full theme styles rather than skipping them.

### 4. Build System Fix

- Updated `LocEdit.csproj` target framework from `v4.7.2` to `v4.8` to match the global `writer.build.settings`, resolving a `CS0246` build error in the localization editor tool.

### 5. Full Traditional Chinese (zh-TW) UI Localization

Open Live Writer Evolution is the first Open Live Writer build to ship a complete Traditional Chinese (正體中文) interface, covering both the Windows Ribbon toolbar and all application strings.

**Ribbon toolbar localization:**

All tabs, groups, and command buttons are translated into Traditional Chinese, including:

- Main tabs: Home (常用), Insert (插入), View (檢視)
- Contextual tabs: Video Tools (影片工具 — aspect ratio, widescreen/standard, view online), Table Tools (表格工具 — insert/move/delete rows and columns, cell options, custom table), Map Tools (地圖工具 — custom map, alignment), Tag Tools (標籤工具 — custom tags, provider management)

**Technical implementation:**

The Windows Ribbon Framework stores label strings in two places: ASCII labels compiled into the binary (`Ribbon.bin`), and Unicode overrides in a `STRINGTABLE` resource block inside the DLL. This project places the Traditional Chinese strings under a `LANGUAGE LANG_CHINESE, SUBLANG_CHINESE_TRADITIONAL` block in the RC file. Windows automatically applies the Chinese labels when the UI thread culture is zh-TW; English users fall back to the ASCII labels embedded in `Ribbon.bin`. A single DLL therefore serves both language variants without any runtime branching.

**Locale override (culture.cfg):**

Place a `culture.cfg` text file next to the executable containing a culture code (`zh-TW` or `en-US`) to force a specific UI language regardless of the operating system locale. The pre-built portable packages include this file so the interface language is correct out of the box.

---

## Changelog

### In development (unreleased)

- **Clipboard fixes** WebView2 prefers Office text on normal paste. Use Paste picture from clipboard to choose the bitmap. File drops from the clipboard skip documents. Classic picture tools now report timeouts.

- **0.3.25.0** adds cancellable, read-only background sync for WordPress posts in Post Manager. Start a refresh to cache up to 20 pages. The C# reader remains available when the Rust DLL is absent.
- **0.3.24.0** adds optional FTP, explicit FTPS and SFTP for picture uploads. WinInet remains the default. Verify the SFTP host fingerprint before saving it. A failed secure upload never falls back to plain FTP.
- **0.3.23.0** adds Tidy HTML source in Writer Tools. Compare both versions before applying. Extra line breaks are opt-in and ambiguous markup is left alone.
- **0.3.22.0** adds optional Rust resizing, watermark compositing and PNG, JPEG and WebP encoding in Picture Studio. Without the DLL, Writer uses its existing image tools.
- **0.3.21.0** adds a searchable SEO and custom fields sidebar. Drafts retain pending changes. Writer checks the original values before updating the fields you changed.
- **0.3.20.0** adds nine built-in components, custom HTML macros, JSON import and export, and an editable table of contents with heading anchors.
- **0.3.19.0** adds batch image processing with size, name and watermark presets and PNG, JPEG or static WebP output. Processed attachments use the account's upload settings.
- **0.3.18.0** adds a three-pane post library with full-text search, filters and independent draft copies. Posts from other sites are read-only.

- **0.3.17.0** adds a collapsible WebView2 formatting toolbar and a SQLite index for local drafts and cached posts, plus a separate live preview window. Offline edits are never published automatically.
- **0.3.16.0** adds experimental ProseMirror and CodeMirror editors alongside the existing editing modes. The main editor adds PNG clipboard support, a shortcut to classic watermarking and clearer FTP settings.
- **0.3.15.0** adds the WordPress REST media library, uploads, featured images, excerpts, slugs, scheduling and publishing.
- **0.3.14.0** adds self-hosted WordPress REST accounts under Writer tools. Use HTTPS and an application password to read raw posts, categories and tags and save remote drafts. Existing XML-RPC accounts remain available.

### 2026-12-14

- **0.3.10.0–0.3.13.0** connected the Home, Insert and Picture Format tabs to WebView2 and improved preservation of source line breaks, indentation and comments. See the editor notes above for limitations.
- **0.3.9 series** added opt-in WebView2 editing and image paste tools. MSHTML remains the default.
- **0.3.8.0** restored recent post titles, localized Picture Format and fixed dropdowns closing immediately.

### 2026-06-15
- **Full zh-TW Ribbon localization:** All Ribbon tabs, groups, and buttons translated to Traditional Chinese via `LANG_CHINESE_TRADITIONAL` STRINGTABLE in the Ribbon DLL. Single DLL serves both zh-TW and en-US with Windows resource language fallback.
- **Locale override (culture.cfg):** Added `culture.cfg` startup hook to force UI culture independently of the OS locale.
- **Portable builds split:** Separate zh-TW and English portable zips with version number in filename; `UserData\` cache excluded from packages.
- **HTML style thumbnail fix:** Fixed blank BMP thumbnails in the style gallery (`HtmlScreenCaptureCore`) by keeping the capture window visible but positioned off-screen rather than hidden.

### 2026-06-14
- **IE11 upgrade:** Force MSHTML to IE11 mode via `FEATURE_BROWSER_EMULATION` registry key; change `X-UA-Compatible` to `IE=11`. Flexbox and CSS Grid now render correctly in the Edit and Preview tabs.
- **Removed IE9 CSS emulation:** Removed `StylePreserver` inline-style rewriting and `CssFlexGridRewriter` injection from the editor template pipeline — no longer needed with IE11.
- **Build fix:** `LocEdit.csproj` target framework changed from `v4.7.2` to `v4.8`.

### Earlier (2026)
- Fixed WordPress theme detection using string-based GUID search in `BlogPostRegionLocatorStrategy`.
- Fixed background color detection order in `PostEditorMainControl`.
- Fixed `media="not all"` stylesheet suppression in downloaded blog templates.
- Null-safety improvements in `HTMLDocumentHelper.StringToHTMLDoc` and `ResetPath`.

---

## Installation

### Portable (No Install Required)

Download the appropriate zip from the [Releases](https://github.com/quicktop/OpenLiveWriterEvolution/releases) page:

| Package | Filename | Language |
|---------|----------|----------|
| Traditional Chinese | `OpenLiveWriterEvolution-Portable-zh-TW-*.zip` | Full zh-TW Ribbon and UI |
| English | `OpenLiveWriterEvolution-Portable-en-*.zip` | English UI, for non-Chinese OS |

Extract to any folder and run `OpenLiveWriter.exe`. Blog account settings are stored in the Windows registry (`HKCU\SOFTWARE\OpenLiveWriter`) and are shared across all builds on the same machine — no re-setup needed when switching versions.

### Build from Source

Clone or download this repository and build from source. See the **Building** section below.

---

## Contributing

Open Live Writer Evolution is an open source project and welcomes community contributions.
If you would like to help out then please see the [Contributing](CONTRIBUTING.md) guide.

This project has adopted the code of conduct defined by the [Contributor Covenant](http://contributor-covenant.org/)
to clarify expected behavior in our community.

For a list of known issues or to report bugs, see the [Issues](https://github.com/quicktop/OpenLiveWriterEvolution/issues) page.

---

## License

Open Live Writer Evolution uses the [MIT License](license.txt).

---

## History

The product that became Live Writer was originally created by a small, super-talented team of engineers including
JJ Allaire, Joe Cheng, Charles Teague, and Spike Washburn. The team was acquired by Microsoft
in 2006 and organized with the Spaces team. Becky Pezely joined the team and over time, the team grew and shipped
many popular releases of Windows Live Writer.

Microsoft concluded active development with Windows Live Writer 2012. In December 2015 Microsoft donated the code
to the .NET Foundation, and the community released it as Open Live Writer.

Open Live Writer Evolution is a further fork of Open Live Writer, continuing development with a focus on
modern blog platform compatibility, particularly WordPress.

---

## Building

Open Live Writer Evolution can be built by running `build.ps1` (PowerShell) or `build.cmd` found in this directory.

```powershell
# Debug build (default)
.\build.ps1

# Release build
$env:OLW_CONFIG = 'Release'; .\build.ps1
```

The solution is `src/managed/writer.sln`. If you see errors in Visual Studio, run `build.ps1` from the command prompt first.
The main program is `src/managed/OpenLiveWriter/ApplicationMain.cs`.
To run from Visual Studio, set the startup project to `OpenLiveWriter`.

**Binaries output:** `src/managed/bin/<Config>/i386/Writer/`

**Prerequisites:** Visual Studio 2017 or later (or Build Tools for Visual Studio) with the .NET Framework 4.6.1 Developer Pack and Desktop development with C++ workload.

---

## .NET Foundation

This project is based on code originally supported by the [.NET Foundation](http://www.dotnetfoundation.org).

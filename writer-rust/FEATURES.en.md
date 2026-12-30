# Open Live Writer Evolution · Writer Rust Features

English · [繁體中文](FEATURES.md)

Version covered: **0.4.0-beta.1 · Windows x64 Public Preview**
Download: [writer-rust-v0.4.0-beta.1 release page](https://github.com/quicktop/OpenLiveWriterEvolution/releases/tag/writer-rust-v0.4.0-beta.1)

Writer Rust is a Windows desktop writing tool for WordPress authors. You can write offline, edit visually or directly in HTML, work on pictures, and send the post to your site when it is ready. It is a standalone application and does not use the accounts or settings of the C# edition of Open Live Writer.

Right-click a web link in the visual editor and choose **Open hyperlink**. In Preview and the split editor’s live preview, click an HTTP or HTTPS link to open it in your default browser.

> [!IMPORTANT]
> This is a beta preview, and the installer and executables are **not digitally signed**. Back up your articles first, and check the layout of older posts and picture uploads on a staging site.

## Contents

- [Download and requirements](#download-and-requirements)
- [A typical workflow](#a-typical-workflow)
- [Workspace](#workspace)
- [Editing modes and HTML fidelity](#editing-modes-and-html-fidelity)
- [Text formatting and inserting content](#text-formatting-and-inserting-content)
- [Tables and layout](#tables-and-layout)
- [Pictures](#pictures)
- [File transfers](#file-transfers)
- [Publishing to WordPress](#publishing-to-wordpress)
- [Managing articles](#managing-articles)
- [Settings and shortcuts](#settings-and-shortcuts)
- [Storage, backup and recovery](#storage-backup-and-recovery)
- [Portable mode](#portable-mode)
- [Import, export and diagnostics](#import-export-and-diagnostics)
- [Important limitations](#important-limitations)
- [Complete feature list](#complete-feature-list)

## Download and requirements

| Item | Details |
| --- | --- |
| Operating system | Windows x64 |
| Required component | Microsoft Edge WebView2 Runtime (Setup also needs .NET Framework 4.x) |
| Website | WordPress over HTTPS with the standard `wp-json/wp/v2/` REST API |
| Sign-in | WordPress user name and an application password |
| Interface languages | Traditional Chinese, English |

The release page offers three downloads:

- **Setup** (`-setup.exe`): installs into a version folder under `%LOCALAPPDATA%\Programs\WriterRust`. Setup does not create a Start menu shortcut or install WebView2.
- **Regular ZIP**: extract it and run `WriterRust.exe`. It uses the same default data location as Setup.
- **Portable ZIP** (name contains `portable`): keeps data in the `Data` folder next to the program.

Development builds after beta.1 add a Start menu shortcut for each installed version and let you remove it from **Installed apps** in Windows Settings. Uninstall keeps your library and settings.

After downloading, you can compare the file using PowerShell's `Get-FileHash` with the `SHA256SUMS.txt` from the same release. A checksum confirms the file matches the list. It does not verify who published it.

## A typical workflow

1. Choose your interface language under **Settings… → General**.
2. Add your WordPress site under **Site accounts** and click **Test connection**. The test does not post or upload anything.
3. Click **New post**, then enter a title and text. The draft autosaves after you stop typing, or press `Ctrl+S`.
4. Paste or insert pictures, then crop, annotate or watermark them as needed.
5. Switch to **HTML** or **Preview** to check the result.
6. In the post properties bar below the title, choose the site, categories, tags and schedule. Writer saves these settings locally without publishing the article.
7. Click **Publish…** and review the fields and the upload estimate. Check the site and publishing mode, then tick the confirmation box. This is required even for the default **remote draft**.
8. Publishing the same local draft again updates the original post on the site.

## Workspace

The main window has a ribbon at the top, a draft list on the left, the editor in the middle and a panel on the right.

- **Ribbon**: File, Home, Insert, Picture, Table, WordPress, Tools and Settings tabs. Extra tabs appear when a picture or table is selected.
- **Quick access toolbar**: right-click any command to add or remove it, and reorder the entries.
- **Ribbon customization**: hide or reorder commands, switch between compact and standard height, or collapse it with `Ctrl+F1`.
- **Post tabs**: keep several articles open. Pin them, drag to reorder, move one to a new window, reopen recently closed tabs, close the others or save all.
- The **left panel** includes New post, Article center, More tools, Settings and the publishing log. **Local drafts** starts collapsed and shows a count. Expand it to search or browse 50 drafts per page. Collapsing it clears the search and returns to the first page.
- **More tools** and **Images and transfers** show colorful icon tiles that switch to two columns in narrow windows.
- **Right panel**: word count, character count, estimated reading time and outline. It turns into a properties panel for a selected picture, table or layout block.
- **Layout**: drag to resize side panels, hide them, or zoom the editor.
- **Focus mode**: full-screen writing. Press `Esc` to leave.
- **Theme**: follow the system, light or dark.
- **More tools**: Site library, Image workflows, Download article originals, Website image cache, Import .wpost, Backups and restore, Transfer encrypted account, Diagnostics and updates.

## Editing modes and HTML fidelity

### Four modes

| Mode | Use it for |
| --- | --- |
| Edit | Everyday what-you-see writing |
| HTML | Editing the source directly |
| Preview | Reading the rendered result |
| Split | HTML and preview side by side |

Your reading position is kept when you switch modes.

### Source tools

- Press `Ctrl+F` in Source or Split view to open Find and Replace. Controls wrap to fit the pane.

- Syntax highlighting, folding, jumping between and editing matching tags, multiple cursors, and visible spaces and line ends.
- Long single-line HTML can be laid out on multiple lines for display. Click **Show raw** to switch back. Display indentation is not written to the draft.
- **Source tools** offers syntax checks, re-indenting, find and replace with regular expressions, and HTML ↔ Markdown conversion previews. Changes stay in a working copy until you click **Apply to post**.

### Keeping your original HTML

Older or pasted articles often contain markup a visual editor cannot fully represent. Writer tries to leave what you did not edit as it was:

- Untouched HTML, WordPress Gutenberg blocks and comments are preserved.
- Parts that cannot be converted safely appear as protected blocks. Double-click one to edit its HTML next to an isolated preview, which runs no scripts and makes no network requests.
- Pictures inside older content, captions and blocks can have their details edited, or be edited and saved as a new local attachment.

> [!NOTE]
> Preservation applies mainly to the parts you do not change. Test complex older articles on a copy, and check the source before publishing.

## Text formatting and inserting content

- **Fonts and text**: font, size, line height, bold, italic, underline, strikethrough, subscript, superscript, inline code, text color, highlight and clear formatting.
- **Block styles**: Heading 1–6, paragraph, code block, quote, bulleted and numbered lists, indentation and alignment.
- **Format painter**: click once to apply once, double-click to keep applying (`Alt+Shift+C`).
- **Find and replace** (`Ctrl+H`): match case, whole word, regular expressions, across paragraphs, treat full-width and half-width as the same, or search text only. Available in Edit, HTML and Split modes.
- **Undo and redo**: work across mode switches. The snapshots live in memory only and are cleared when the window closes.
- **Paste options**: when pasting web or Office content, choose cleaned formatting, kept formatting or plain text.
- **Insert…**: custom tag and style, special symbols, horizontal rule, "read more" marker and code block. For a table, choose **Insert → Insert table** on the ribbon.
- **Block templates**: Tip, Warning, Pros and cons, Two columns, Download and Summary, each with a preview before inserting.
- **Article templates**: built-in Software review, Tutorial, Service overview, Download, AI tool review and Unboxing. You can also create, import and export custom templates with `{{name}}` text variables.
- **Tools** above the editor: insert or update a table of contents, define macros and snippets, remove empty paragraphs, and open external links in a new tab.
- **Related posts and snippets**: insert links to published posts on your site. Personal snippets can take `Ctrl+Alt+1` to `9`. In the visual editor heading shortcuts take priority for 1–6, so 7–9 are the safer choice for snippets.

## Tables and layout

### Tables

- **Create**: pick a size from the grid on the ribbon or turn text into a table. You can also turn a table back into plain text.
- **Rows and columns**: insert, delete, merge, split, header rows and columns, move columns, and distribute widths or row heights.
- **Drag to resize**: column widths, row heights and the whole table width.
- **Table properties**: style, cells, borders, table and columns. Set nine-point alignment, background, text color, padding, stripes and text direction, and save your own table styles.
- **Advanced**: table ID and class, inline CSS (`url()`, `expression()` and `!important` are rejected), and editing the whole table HTML.
- **Responsive**: horizontal scrolling on phones or fit to width, sticky first column and header row, with desktop, tablet and phone previews.
- **Excel data**: pasting tab-separated data expands the table as needed.
- **Older tables**: compatible legacy and WordPress tables can be edited directly, even when rows have different numbers of cells. Places without a cell have a hatched dashed frame; a cell is added when you type there.

> [!NOTE]
> Edit nested tables up to eight levels deep. Inner tables must sit directly inside a cell. Writer explains when it needs to protect the original HTML. Double-click the protected block to edit its source. Selecting across header, body or footer sections disables merging and shows the reason.

### Layout blocks

- Edit the text inside DIV, Grid and Flex layouts directly.
- **Block properties** covers direction, alignment, gaps, widths, colors, borders, radius, CSS classes and ID.
- The right-click menu can duplicate, move or delete a block, remove a DIV wrapper or edit the block HTML.

## Pictures

### Adding pictures

- The **Picture** picker lists PNG, JPEG, GIF and WebP. The visual editor also accepts AVIF files supplied by the clipboard. The limit is 12 MiB per file for the picker and direct image pastes.
- Pasted pictures are written to a local `attachments` folder and referenced by relative path. Identical files are reused. Existing Base64 pictures in old articles are not rewritten.
- **Screen capture**: full screen, a region, a chosen window or display, with an optional delay and hiding Writer during capture.
- **WordPress media library**: search, browse and insert pictures from your site.

### Editing and annotation

Click a picture to resize it, or double-click to open the picture editor.

- Crop, trim white edges, flip and rotate freely.
- Brightness, contrast, saturation, blur, sharpen, border, rounded corners and shadow.
- Annotations: arrow, rectangle, highlighter, freehand, text, speech bubble, number, numbered arrow, mosaic, region blur, opaque redaction, spotlight and magnifier.
- Layers: group, reorder, rotate, scale, align, duplicate and delete.
- Text and logo watermarks, saved as presets and assigned per site.
- Output format, quality, maximum width and target file size. Compare output sizes, save a copy, or restore the original kept on your PC.
- The picture right-click menu offers crop, watermark, copy URL, show the local folder, save as, restore original and picture properties (alt text, caption, link).

### Batches and management

- **Batch images and watermarks**: process each picture, apply a bulk watermark, or build a collage or long stitched image. Up to 30 files of 5 MB each, and up to 12 in a collage.
- **Resize or convert article images**: resize or re-encode the pictures in a post, optionally replacing only when the file gets smaller.
- **Image manager**: see every picture in a post, set alt text and titles in bulk, reorder, group into galleries, replace or watermark in batches, export with a filename rule, and review upload records and missing attachments.
- **Clipboard image workflows**: per-site rules for format, width, quality, watermark, keeping the original bytes and export folder.
- **AVIF output** is limited to 8,388,608 pixels (width × height). If you clear **Site can show AVIF** for a site, pasting with AVIF selected saves WebP instead. Restore the original before editing again to avoid repeated compression.
- **Settings**: paste format can be PNG (default), JPG, WebP, AVIF or automatic. You can strip EXIF, link to the original and save named copies.

### Website pictures and originals

- Posts linked to a site automatically load HTTPS pictures that match the configured public image folder or CDN. If the folder ends in `YYYY/MM/`, Writer also loads HTTPS pictures from other year/month folders under the same parent on the same host. The upload location and FTP, FTPS and SFTP access to originals stay unchanged. Other pictures load on demand.
- When image notices are hidden, click **Load web images** in the editor or preview footer. The button shows the batch size and the image host or host count.
- **Website image cache**: set capacity and refresh interval, browse and clear it.
- **Originals**: read original files through a saved FTP, FTPS or SFTP account after enabling it for that account. Edits are saved as local attachments and the website file stays unchanged.

> [!WARNING]
> **Link to original picture** also uploads the original, which may contain EXIF location data. Originals kept on your PC still show what a mosaic or redaction hides, so check the output before sharing. Editing an animated picture may keep only one frame.

## File transfers

Pictures can go to the WordPress media library or to your existing web space.

| Method | Notes |
| --- | --- |
| WordPress media | Uses the site account, least setup |
| SFTP | Requires checking and pinning the host fingerprint; private keys supported |
| FTPS | Explicit TLS (usually port 21) |
| FTP | **Sends credentials and pictures unencrypted**; prefer SFTP or FTPS |

- File uploads need host, port, credentials, an existing folder and the matching HTTPS picture URL. You can have uploads read back from the public URL for comparison.
- Use **Transfer manager** to browse remote folders, create folders inside the account’s upload directory, set an SFTP private key path and configure upload path rules and the CDN base URL.
- **Automatic subfolders and paths**: account folder, year/month, post slug, or a pattern such as `{year}/{month}/{slug}/{seq}.{ext}`.
- An optional CDN base URL. Pictures already uploaded keep their URLs.
- **Stage images**: upload the pictures of a saved draft in advance, with pause, resume, retry and verification.
- You can retry SFTP failures before the remote file is opened. If a write may have occurred, Writer blocks retries. Check the file on the server first.
- For an encrypted SFTP private key, enter the passphrase in the staging window first.

## Publishing to WordPress

### Accounts

- Manage several WordPress and picture-upload profiles.
- Remembered passwords are encrypted with Windows DPAPI, so you will usually need to re-enter them on another PC.
- **Transfer encrypted account**: export one account and its remembered passwords at a time, without SSH private keys. The transfer password needs at least 8 characters.

### Publishing options

- Content type: post, page, or a custom content type with REST support.
- Remote draft or publication; public, private or password protected; scheduling.
- Select **Keep the WordPress publication date** to reuse the original UTC timestamp when updating a post. Writer stops if it cannot read the date. If the server accepts the post without confirming the original time, check the date in WordPress.
- Slug, author, excerpt, categories (including new ones with a parent) and tags.
- Choose a featured image from the WordPress media library. Set the image upload destination to the WordPress media library to also select an image from the article or preview and crop the featured image.
- **SEO**: desktop and mobile search result previews. Yoast or Rank Math fields are written only when the site's REST API exposes them. To check for broken links, open **SEO** in the Publish dialog and allow your PC to contact the external URLs directly.
- **Publish preflight** checks the article and local attachments. It checks external URLs for syntax only.
- **Theme preview**: fetch your site's public styles on request and preview at three device widths.

### Conflicts and uncertain results

- Publishing again updates the same post. Writer cannot revert a published post to a draft or reschedule it. Reviewing a linked post requires a connection to check its version, schedule and visibility. Private posts stay private unless you change visibility. If the status changes before submission, review the post again.
- If the site version changed, use **Compare and merge** to keep local, site or both, paragraph by paragraph.
- You can retry when Writer confirms the request was never sent or recognizes an explicit rejection from WordPress. If the write may have succeeded, Writer blocks resubmission. If no ID is linked, look up the post or page ID in WordPress and enter it. Click **Verify publish outcome (read-only)**.
- If WordPress does not confirm an image upload, Writer pauses retries. Find the image in the site's media library and paste its public HTTPS URL (for pictures over 2560px, the -scaled address shown there works) into **Stage images** for verification. If a cropped featured image is missing from the list, select it again from the media library.
- The last 50 publishing and transfer records are kept per article.

> [!CAUTION]
> Uploaded pictures may be publicly reachable even for a draft, and they stay on the server if the post itself fails. Version checks cannot rule out a change made right after the comparison.

## Managing articles

### Article center

Open **Columns** to choose which columns to show. Drag the sliders to adjust widths. **Reset columns** restores the default layout and sort order.

- Switch between local drafts and each site. On a site you can view posts or pages.
- Sync the last 20, 50, 100 or 200 modified items and load more. Posts also support **Full sync** (up to 100 pages of 100 posts each). Use the offline cache to browse what you downloaded.
- Full-text search with status, category, tag and date filters, or search the site by keyword, ID, slug or title.
- Select an article and click **Preview** to read it. Double-click to edit. For offline site entries and items in the trash, double-click opens a preview. Right-click to copy as a new post or open in the browser.
- **Quick edit** lets you change the title, excerpt, featured image, slug and date. Posts also support categories and tags. Use UTC for dates and numeric IDs for featured media, categories and tags. Confirming updates the site immediately.
- Move items to the WordPress Trash, or restore them from Trash as drafts.
- Compare local and site versions. Your local text is kept in version history before the site version is loaded.
- Download pictures in batches for offline use, after consenting to the connections.

### Site library

**More tools → Site library** browses cached posts and local drafts across sites. Save filters, copy an article into a local draft for another site, reschedule on a calendar, and batch-update authors, categories, tags and schedules after confirmation. Categories and tags are **replaced as a whole set**.

### Organizer

Offline full-text search across sites, stars, local tags, archiving, smart folders, version comparison and a publishing calendar. Site schedule data comes from the cache you sync manually.

### Site manager

Connects only when you ask. Browse content types, import items as local drafts, compare and import revisions, change status, edit ACF fields, and create, edit or delete terms. Deleting asks for confirmation.

## Settings and shortcuts

**Settings…** opens a separate window with search in Chinese or English.

| Area | What it covers |
| --- | --- |
| General, About, Appearance | Language, theme, offline release notes |
| Editing, HTML source, Shortcuts | Editor font size, line wrapping, custom shortcuts |
| Pictures, Watermark | Per-site picture rules, paste processing, watermark presets |
| Site accounts, Publishing, File transfers | Account and transfer settings |
| Save & backup, Version history, Data location | Autosave delay, backup schedule, folders and settings export/import |

Common shortcuts:

| Keys | Action |
| --- | --- |
| `Ctrl+S` | Save draft |
| `Ctrl+H` | Find and replace |
| `Ctrl+K` | Link |
| `Ctrl+Z` / `Ctrl+Y` | Undo / redo |
| `Ctrl+Alt+1` to `6` | Heading 1–6 |
| `Ctrl+Alt+T` | Insert table |
| `Ctrl+F1` | Collapse the ribbon |

New post, Publish, Article center, Preflight, Site manager, Focus mode, Source tools and others can be assigned in the shortcut settings.

## Storage, backup and recovery

### Autosave and history

- Drafts are stored in a local SQLite database and autosave after you stop typing (the delay is adjustable).
- **Version history** lets you view and restore earlier versions. Restoring creates a new revision.
- If another window changed the same draft, you can save a copy, load the newest version or overwrite.
- After an abnormal exit, you can recover unsaved work from available snapshots. If a snapshot, window activity record or draft is temporarily unreadable, Writer keeps the snapshot and defers recovery. Very large picture-heavy articles may exceed the recovery space, so rely on the save result in the status bar.

### Backups

- **Manual backups** include saved articles, history, attachments and publishing status, with optional AES-256 encryption. A forgotten password cannot be recovered.
- **Scheduled backups** are checked when the program starts and are **not encrypted**. Optional rotation moves old ones to a Retired folder.
- **Partial backups** list missing or damaged attachments. Rotation counts them separately. Before moving older copies, Writer verifies at least three backups in that group and keeps the newest verified complete backup. When you keep more than three, older copies may receive only a basic check.
- Preview and verify a backup. Restoring always writes to a **new folder** and does not overwrite your current articles.
- Ordinary backups (`.olwbak`) include organizer labels and maintenance settings. They **exclude site accounts and passwords**, interface preferences, templates, shortcuts, cached site posts and unsaved changes.

### Maintenance and rescue

- Storage usage, database optimization and integrity checks.
- Archive old versions or quarantine unused attachments, with preview, confirmation and restore.
- **Database recovery wizard**: choose a backup or pre-upgrade snapshot, verify it and schedule replacement at the next start. Close all Writer windows first. Draft changes after scheduling cancel the replacement. During replacement, Writer moves the old database to `Damaged`. If Writer cannot reacquire the library lock during recovery, it stops opening the library.
- Use the **Migration wizard** to create a `.olwmig` file and restore it into a new folder on another PC. You can include portable settings and site account settings. Passwords and keys are excluded.
- If the drive is missing, replaced or unverified, or the portable folder is read-only, Writer opens a separate local offline library. Offline drafts are **not merged automatically**. Save offline work separately, reconnect the original drive or restore write access, close all windows and restart. Offline mode only allows returning to Windows defaults without copying. A read-only portable folder prevents any location change.

## Portable mode

- Fresh start: extract the portable ZIP into its own writable folder and keep `portable.flag`.
- Bring existing data: in the regular build open **Settings → Data location**, choose **Portable** and keep **Copy existing data** selected. Confirm, close every window and start again. The destination must be empty.
- To move it, close Writer and copy the whole folder, including the program, `portable.flag`, `Data` and the `portable-library.json` file created during use. This file helps prevent Writer from creating an empty library if the original goes missing.
- The regular build also lets you choose separate folders for drafts and accounts, picture attachments and backups.
- Passwords are protected by Windows and must be re-entered on another PC. Protect drafts and unencrypted backups yourself.
- Returning to local mode reopens that PC's previous data. Changes made in portable mode stay in `Data`.

## Import, export and diagnostics

- **Import**: `.wpost` files from the earlier Open Live Writer. Originals are only read, every import creates a new draft, and categories and tags are for reference only. JSON drafts from early Rust builds are imported into the database and the files are kept.
- **Export**: HTML or Markdown (as a ZIP when the article has local attachments), and PDF through the print dialog.
- **Settings export and import**: preferences, templates and shortcuts, without accounts, passwords, drafts or storage locations.
- **Diagnostics report**: a JSON export containing only the program version, operating system type, processor architecture and report format version.
- **Release check**: off by default. When enabled it reads the public release list from GitHub, and you can also check manually.
- **Release notes**: available offline under **Settings → About**.

## Important limitations

- **Windows x64** only, and WebView2 Runtime is required.
- Publishing targets the **WordPress REST API** (HTTPS and an application password). Other blog platforms are not supported.
- This is an **unsigned** preview.
- Tables with overlapping cells, unsupported nesting and some complex HTML require source editing.
- Drafts, version history, account names and URLs, cached content and scheduled backups are **not encrypted**.
- Plain FTP is unencrypted.
- Uploaded pictures may be reachable before the post is public.
- Previews and offline views may differ from the live site.
- After the database is upgraded, older builds may fail to open it or may not see later changes, so avoid alternating between versions. Before upgrading, save your drafts, close all Writer windows and back up your active library. For custom or portable libraries, check the path in **Settings → Data location**. The default drafts folder is `%LOCALAPPDATA%\org.openlivewriter.evolution.rust\Drafts`.

## Complete feature list

### Workspace

- [x] Ribbon with tabs and contextual picture and table tabs
- [x] Quick access toolbar and ribbon customization
- [x] Multiple post tabs: pin, drag, new window, reopen
- [x] Local draft list and search
- [x] Writing statistics and outline
- [x] Properties panel
- [x] Focus mode, zoom, light and dark themes
- [x] Traditional Chinese and English interface

### Editing

- [x] Edit, HTML, Preview and Split modes
- [x] Text and paragraph formatting, lists, links
- [x] Format painter, find and replace, undo across modes
- [x] Paste cleanup options for Office and web content
- [x] Protected blocks with isolated preview editing
- [x] Source folding, tag matching, multiple cursors, invisible characters
- [x] Syntax checks, re-indenting, Markdown conversion preview
- [x] Right-click menu and custom shortcuts

### Inserting and writing aids

- [x] Symbols, horizontal rule, read more, code blocks, custom tags
- [x] Six block templates
- [x] Article templates with custom import and export
- [x] Table of contents, macros, snippets, cleanup actions
- [x] Related posts and snippet shortcuts

### Tables and layout

- [x] Insert, row and column operations, merge and split
- [x] Text to table and back, Excel data paste
- [x] Drag to resize columns, rows and table width
- [x] Borders, fills, stripes, custom table styles
- [x] Responsive options and device previews
- [x] Legacy and WordPress table editing
- [x] DIV, Grid and Flex text and block properties

### Pictures

- [x] Insert from file, clipboard, screen capture and media library
- [x] Crop, rotate, flip and effects
- [x] Annotations, redaction and layers
- [x] Text and logo watermark presets
- [x] Batch processing, collages and stitched images
- [x] Image manager and local export
- [x] Per-site image workflows
- [x] Website image cache and original retrieval
- [x] PNG, JPEG, WebP and AVIF output

### Transfers and WordPress

- [x] Multiple accounts and read-only connection tests
- [x] Uploads via media library, SFTP, FTPS and FTP
- [x] Host fingerprint pinning, remote folders, CDN URLs
- [x] Image staging queue
- [x] Draft, public, private, password protected and scheduled
- [x] Posts, pages and custom content types
- [x] Categories, tags, author, slug, excerpt, featured image
- [x] SEO preview and writable fields, preflight, theme preview
- [x] Version compare and merge, outcome verification, publishing log

### Article management

- [x] Article center sync, full sync and offline cache
- [x] Site search, quick edit, Trash
- [x] Site library and batch updates
- [x] Organizer and publishing calendar
- [x] Site manager: revisions, status, ACF, terms

### Data and maintenance

- [x] Autosave, version history, conflict handling, crash recovery
- [x] Encrypted manual backups, scheduled backups, rotation
- [x] Verification, restore, recovery and migration wizards
- [x] Maintenance, quarantine, integrity checks
- [x] Portable mode and custom data locations
- [x] `.wpost` import
- [x] HTML, Markdown and print-to-PDF export
- [x] Encrypted account transfer, diagnostics report, release check

---

More: [Changelog](CHANGELOG.en.md) · [Roadmap](ROADMAP.md) (Traditional Chinese) · [README](README.md)

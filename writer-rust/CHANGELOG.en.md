# Open Live Writer Evolution Rust · Changelog

Newest first. Historical features and limitations describe each release at the time.

## 0.4.0-beta.2

### Added

- Setup creates a Start menu shortcut for each version. Remove that version from Installed apps in Windows Settings. Uninstall keeps your library, settings and other versions.

### Fixed

- Writer preserves the original text and shows a notice when joining paragraphs with Backspace or Delete would remove an anchor or WordPress block metadata.

### Improved

- Added regression coverage for older Word, Excel and Gutenberg articles, including nested tables, in-page links and unchanged HTML.
- Fixed Classic CI in the same repository so parallel builds generate the version header before compiling the Ribbon resources.

### Known issues

- Live WordPress publishing, installer upgrades and installation under a fresh Windows account remain unverified for this release.

## 0.4.0-beta.1

### Fixed

- Rejoin a custom paragraph after removing a horizontal rule. Writer now explains and refuses cross-block deletions, typing or pastes that would strip the wrapper or anchor from surviving text.
- When IndexedDB is unreadable, Writer can still convert and resize clipboard files identified as new images and retain their originals in SQLite.
- Distinguish a damaged original from a damaged library or a temporary read failure. If only the original entry is damaged, you can confirm editing the current picture without overwriting that entry.

### Performance

- Reduce repeated scans of custom blocks so Enter responds faster in long articles.

### Known issues

- Backspace at the start of an anchored native paragraph can remove its anchor when joining the preceding paragraph. Undo the join and edit in source mode to preserve the anchor.

## 0.4.0-alpha.79

### Fixed

- Restore Enter to split paragraphs in custom Gutenberg blocks and Backspace and Delete to join them with plain paragraphs. Writer explains when a change would discard block settings.
- Fix undo and redo getting stuck after inserting a horizontal rule and immediately converting a paragraph to a list, quote or code block.
- Enable resizing and other picture settings after the image and saved edits load. If Writer cannot read a retained original, it reports the error and stops before saving a processed copy as the original.

## 0.4.0-alpha.78

### Fixed

- Preserve custom Gutenberg block comments when converting lists, quotes and code blocks. Splitting a list no longer duplicates anchors. Writer cancels a split or merge if it cannot determine which block should keep the settings.
- Pasting table data preserves protected raw content. Writer cancels a rich table paste if it would remove protected content.
- Writer reports failures to save original images and uses the original if automatic paste processing fails. Printing keeps embedded images with spaces around their URLs, and Image Manager recognizes more local attachment paths.

## 0.4.0-alpha.77

### Fixed

- Writer stops opening the library if it cannot reacquire the lock during recovery. Temporary read failures leave autosave snapshots available for retry. Drafts containing only SVG or a self-closing Gutenberg block now autosave.
- Undo after input method composition in source or split view preserves text and HTML tags. Source tools also preserve mixed line endings.
- Cleaning Word and Excel content avoids extra paragraphs, rows and columns. Multiline text stays in one cell when the clipboard HTML identifies a single cell.
- Adding captions to adjacent images keeps their markup separate. Stale responses no longer overwrite results after reopening the featured image picker or switching accounts.
- Retry WordPress posts after a confirmed connection failure before sending or a recognized rejection. SFTP retries handle failures before opening a remote file, and file uploads recognize equivalent host names and default ports. Writer still blocks retries when a write may have reached the server.

## 0.4.0-alpha.76

### Fixed

- Writer cancels a scheduled database replacement if drafts change after scheduling. Autosave recovery handles clock changes more reliably, and temporary read errors no longer count as database corruption.
- FTP uploads can be retried after connection, login or directory failures. Writer still blocks duplicate uploads when the server may have received the file.
- Pasting preserves Word list formatting and respects merged Excel cells. Single-block Gutenberg conversions retain custom wrappers. Article merges, source undo and split preview better preserve spacing, line endings and reading position.
- Cancelling batch image processing no longer saves originals prematurely. Fixed the order of consecutive image insertions and missing images in exports and printouts.
- Article Center ignores stale site responses and keeps version choices tied to the opened article when filters change. Improved localized dates and numbers and kept outline buttons inside narrow sidebars.

### Performance

- Faster search excerpts for long articles preserve the original match order.

## 0.4.0-alpha.75

### Improved

- Article center, More tools and Local drafts now pair icons with labels. Local drafts starts collapsed and shows the draft count. Expand it to search or browse. Collapsing it clears the search and returns to the first page.
- More tools and Images and transfers now use colorful icon tiles in four columns, or two in narrow windows. Publishing log and common Writing sidebar actions also have icons.

## 0.4.0-alpha.74

### Improved

- In WordPress block posts, plain lists, quotes and pictures made in the WordPress editor can be edited directly in the visual editor and keep the WordPress format when saved. Blocks with settings the editor does not know stay protected and unchanged.

### Fixed

- Lists, quotes, code, separators, pictures and tables added or converted in a WordPress block post were saved without block markers. They are now saved as the matching WordPress block. Content without a matching block, such as a new table with column widths or cell colours, is saved as a Custom HTML block.
- Block templates inserted into a WordPress block post now have block markers.
- A code block changed to a heading or paragraph no longer keeps the code style.
- A paragraph that starts with a formatted space, such as a bold one, can be edited in the visual editor after reopening.

### Known issues

- After setting column widths or cell colours in an existing WordPress table block, or inserting another table in one of its cells, the site shows it correctly but the WordPress editor may report unexpected content in that block.

## 0.4.0-alpha.73

### Added

- Existing tables whose rows have different numbers of cells can be edited directly in the visual editor, including tables with empty rows or a colspan wider than the table. Places without a cell in the HTML have a hatched dashed frame. A cell is added only when you type there, and the rest of the original HTML is kept. Tables with overlapping cells remain protected as source.

### Fixed

- Adding or deleting rows or columns in a WordPress table block no longer drops the block markers, which made WordPress stop treating it as a table block.

## 0.4.0-alpha.72

### Performance

- The Organizer is faster with large libraries. Measured with 5,000 drafts, opening went from about 0.8 to 0.3 seconds and searching from about 1.5 to 0.4 seconds.

### Fixed

- When the theme chosen in Writer differs from the Windows light or dark setting, windows such as Backup, Transfers, Maintenance, Restore and Source tools no longer mix in colours of the other theme.
- Fixed nearly invisible text in the dark theme on the find bar buttons, SEO settings, Site manager, Transfers and the table of contents list.
- Field labels, hints, times and input placeholders have more contrast in all windows, the settings and the main window, in both the light and the dark theme.
- Removed the extra backslashes from the example backup file paths.

## 0.4.0-alpha.71

### Fixed

- A whole existing table that is copied or cut keeps its legacy HTML attributes, such as borders, background, caption and column widths, when pasted into another post, the same post or a post in another window. A WordPress table block stays a table block in a block-based post.
- Secondary text and field labels in the Article Center are darker and easier to read in the light theme.

## 0.4.0-alpha.70

### Fixed

- Fixed nearly unreadable dark text on Local drafts, Search and filters, Offline cache and the action buttons of the Article Center in the dark theme.
- When the data disk is removed or replaced by another one, the status bar now says so and asks you to reconnect the original disk. Unsaved text is saved automatically once it is back.
- On a PC without the WebView2 Runtime, Writer now shows a Chinese and English explanation and can open the Microsoft download page, instead of leaving a blank window.
- Lowered the minimum window height. On small or strongly scaled screens, such as 1080p at 200%, a new window no longer extends below the taskbar.

## 0.4.0-alpha.69

### Fixed

- After an unconfirmed upload, pictures wider or taller than 2560px can be verified and recovered with the -scaled address shown in the WordPress media library.
- Recovered pictures can be used as the featured image. If an earlier version saved no media ID, Writer looks it up when publishing.
- An HTTP 403 from the host or a firewall is reported as such instead of as a wrong username or password.
- Requests to WordPress now carry Writer's name and version (User-Agent), so hosts are less likely to block them as an unknown program. No user or site details are included.

## 0.4.0-alpha.68

### Improved

- An earlier save no longer blocks autosave in a newly opened draft. Writer tries to save again if you type while leaving a draft.
- Copying nested tables within a post preserves more formatting. Split view realigns after images load. Export includes more lazy-loaded and responsive images and identifies missing attachments.
- Writer pauses retries after an unconfirmed WordPress image upload. Use Stage images to verify it. A new post rejected with HTTP 401 can be sent to another site.
- Rotation verifies backups before moving older copies. The recovery wizard distinguishes pending, complete, partial and unknown results and lists missing attachments.
- Improved handling of missing, replaced and unwritable drives for portable and custom libraries. Close Writer before moving a portable installation and copy the whole folder, including portable-library.json once created.

## 0.4.0-alpha.67

### Improved

- Edit regular nested tables directly. Writer explains why cells cannot merge across table sections. Full-width merges remain editable after reopening, and protected blocks inside cells retain their original HTML.
- Keep more Word and Excel formatting and Gutenberg settings when editing older posts. Splitting a paragraph saves its anchor on the first part only.
- Conflict resolution asks for confirmation before discarding remote content and checks for local draft changes before saving.
- Backups list missing or damaged attachments. Partial backups have a separate retention count so they cannot displace the newest complete backup.
- Improved batch image replacement, media search and featured image selection. Slow theme previews can be cancelled. SEO previews use the publication slug and site subdirectory.

## 0.4.0-alpha.66

### Fixed

- Inserted table rows stay in the intended section and inherit the correct column styles. Merges across sections are blocked.
- Source tools discard stale search and conversion results to protect newer edits. Chinese and emoji search is improved, and consistently formatted Windows line endings are preserved on apply.
- Article Center reloads pictures as you scroll back to them. Offline previews only read the local cache. Late theme responses no longer replace newer styles.
- After a lost WordPress response, Writer checks categories, tags, slugs and schedules more accurately. Unconfirmed submissions remain pending without an automatic retry.
- Large libraries search and page faster without a database format change. Picture tools have better dark mode contrast and keyboard navigation. Storage settings show long paths and clearer offline options.

## 0.4.0-alpha.65

### Fixed

- Reviewing a linked WordPress post now requires a connection to check its status. Kept schedules appear as scheduled, and private posts stay private unless visibility changes. A status mismatch at send time stops submission for another review.
- Visual text edits preserve more original HTML, character entities and Gutenberg settings. Unsupported markup stays available as source.
- Improved cached image loading across monthly folders and after reconnecting. Editors and previews reload pictures as you scroll. Third-party downloads still require consent.
- Interrupted library recovery protects newer drafts from repeated replacement. Backups report unreadable attachment folders, and legacy import retries temporarily locked drafts.
- Improved Article Center keyboard navigation, dark toolbars, narrow popovers and preference labels. Batch image processing waits for files to load and requires a valid output width.

## 0.4.0-alpha.64

### Fixed

- Fixed wrapping in Article Center → Columns. Labels such as Last updated and WordPress ID now stay on one line, with checkboxes and width sliders aligned across rows.

## 0.4.0-alpha.63

### Fixed

- Cover and inline images from different months now load together. If the public image or CDN folder ends in `YYYY/MM/`, editing, preview and offline downloads can fetch images over HTTPS from other year/month folders under the same parent on the same host.
- FTP, FTPS and SFTP access to originals remains limited to the configured folder. Upload destinations are unchanged, and other external hosts still require confirmation.

## 0.4.0-alpha.62

### Improved

- Load web images from the editor or preview footer even when image notices are hidden. The button shows the batch size and the image host or the number of hosts.

### Fixed

- Find and Replace now fits the available width in Source and Split views. Controls wrap on narrow screens and include Traditional Chinese labels.
- Keep the WordPress publication date now reads and submits the original UTC timestamp. Writer stops before sending if the date is unavailable and warns if the server does not confirm it.

## 0.4.0-alpha.61

### Added

- Right-click a web link in the visual editor and choose Open hyperlink to open it in your default browser.

### Fixed

- Web links now work in Preview and the split editor’s live preview. Click an HTTP or HTTPS link or select it with Tab and press Enter.

## 0.4.0-alpha.60

### Improved

- Added an opt-in Windows code signing workflow with publisher certificate and timestamp checks for the app and installer. Signing is not enabled yet. Check each release page for its signing status.
- Added bilingual privacy and signing policies, a dependency license inventory and uninstall instructions.

## 0.4.0-alpha.59

### Fixed

- Fixed the Edit HTML Block dialog staying open when the source was cleared. If the source is empty or contains only whitespace, choose Apply and then Delete block to remove the block and close the dialog.
- Deletion preserves surrounding content and can be undone with Ctrl+Z. The editor remains usable after the last block is removed.

## 0.4.0-alpha.58

### Fixed

- Bold text (`<strong>`) and times (`<time>`) now flow with surrounding text in the visual editor and wrap naturally. No changes to article HTML are required.
- Level-four headings (`<h4>`) no longer inherit the sidebar's font size and layout. Draft list and form styles no longer interfere with inline formatting.

## 0.4.0-alpha.57

### Fixed

- Use cached post slugs, confirm unsaved account changes and improve narrow windows, dark mode, tabs and Article Center.

## 0.4.0-alpha.56

### Fixed

- Kept the left sidebar resize handle inside its edge to prevent a stray horizontal scrollbar.

## 0.4.0-alpha.55

### Improved

- Scroll through loaded site posts and pages with a sticky header. Loading more keeps your position. Simplified date filter labels.
- Added top-right close buttons to dialogs with existing safeguards.

## 0.4.0-alpha.54

### Improved

- Hide the web image notice with × and bring it back with Image notices in the status bar. Writer remembers your choice.

## 0.4.0-alpha.53

### Fixed

- Fixed category wrapping and new category labels in the publish dialog. Post links now use the WordPress permalink template when available.

## 0.4.0-alpha.52

### Added

- Prepared the first public preview with screenshots, a comparison with the C# edition, bilingual issue forms, automated Windows x64 builds and release packaging with SHA-256 checksums.

## 0.4.0-alpha.51

### Added

- Read release notes offline in Settings → About. Search by version or feature. The installer and both ZIP packages include bilingual release notes and the roadmap.

## 0.4.0-alpha.50

### Added

- Double-click preserved blocks to edit HTML with a sandboxed preview. Insert offers six block templates.

## 0.4.0-alpha.49

### Added

- Advanced table properties, mobile previews and sticky headers or columns.

## 0.4.0-alpha.48

### Improved

- Edit supported legacy and WordPress tables directly. Nested tables retain their source.

### Known issues

- Nested and irregular tables retain their original HTML.

## 0.4.0-alpha.47

### Added

- Edit DIV, Grid and Flex content and adjust layout in Properties.

## 0.4.0-alpha.46

### Improved

- Choose a parent when creating a category. Site accounts, draft history and language moved to Settings. The app version moved to the top right of the ribbon.

## 0.4.0-alpha.45

### Fixed

- Aligned category names beside compact checkboxes and wrapped long names within the list.

## 0.4.0-alpha.44

### Fixed

- Kept Recently closed on one line and allowed category, tag and date menus to open over the editor.

## 0.4.0-alpha.43

### Security

- Pre-upgrade database snapshots and a recovery wizard under Backup. Close all windows and relaunch to apply a staged recovery. The old database is retained in Drafts/Damaged. Connect the correct drive on first use. Missing or changed drives open a separate offline library. Offline drafts are not merged automatically.

## 0.4.0-alpha.42

### Added

- Search WordPress directly, customize columns, quick-edit posts, trash and restore to draft. Review changed fields and estimated upload bytes before publishing.

## 0.4.0-alpha.41

### Added

- Opt into original downloads per account under More tools. Plain FTP requires separate consent. Layer groups, rotation, redaction and spotlight. Check the exported image before sharing. Retained originals still contain redacted information.

## 0.4.0-alpha.40

### Improved

- Format painter, Ctrl+H find and replace, detachable tabs, table insertion handles and in-memory undo snapshots across modes. Closing the window clears snapshots.

## 0.4.0-alpha.39

### Performance

- Large libraries, autosave recovery, portable data checks and a migration wizard. Re-enter credentials on the destination PC. Improved high-DPI and dark dialogs.

## 0.4.0-alpha.38

### Improved

- Article Center can switch between posts and pages, load additional results and edit publication details after confirmation. Download images explicitly for offline use.

## 0.4.0-alpha.37

### Added

- Local image cache, batch resize and format conversion for article images, context actions, region blur and descriptive export names.

## 0.4.0-alpha.36

### Improved

- Preserve reading position between editing modes. Edit captions, links and alternative text. Replacing responsive variants with one edited image requires confirmation.

## 0.4.0-alpha.35

### Improved

- Edit existing images in linked figures and Gutenberg blocks by double-click or context menu. Changes use a new attachment and keep links and captions. Multi-source pictures and srcset require source editing.

## 0.4.0-alpha.34

### Added

- Collapsible post properties below the title. Saved drafts share site-specific categories, tags and scheduling with Publish. Scheduling still requires publish confirmation.

## 0.4.0-alpha.33

### Improved

- Source and Split show long single-line HTML as indented blocks. Switch to raw view to inspect the original. Display-only breaks stay out of drafts.

## 0.4.0-alpha.32

### Improved

- Left-aligned titles. Linked posts automatically load HTTPS images under the configured public or CDN prefix. Read original files on demand via saved FTP, FTPS or SFTP accounts without rewriting source URLs.

## 0.4.0-alpha.31

### Improved

- Article Center lists 12 posts per page beside a source sidebar. Open a preview from the toolbar or context menu. Load HTTPS images on demand in editing and preview, including redirects and WebP, without changing source URLs.

## 0.4.0-alpha.30

### Improved

- Article Center reports the failing page and HTTP status. Missing categories, tags or thumbnails no longer hide synced posts.

## 0.4.0-alpha.29

### Performance

- Article Center defaults to the 20 most recently modified posts. Choose 20, 50, 100, 500, 1000, 3000 or all per account and press Sync. Full sync overrides the limit and rebuilds the cache.

## 0.4.0-alpha.28

### Added

- In Article Center, click to preview, double-click to edit, or right-click to create an unlinked copy or open in a browser. Compare on demand. Reuse linked drafts and recheck versions before loading site content into local history. The publish dialog loads site metadata and available REST SEO fields for posts opened this way.

## 0.4.0-alpha.27

### Performance

- Browse drafts 50 at a time. Inspect backups, review space usage and rotate scheduled copies. Restore to a new folder. More tools → Transfer encrypted account exports a single profile including remembered passwords, without SSH key files. Import it as a new profile on another PC using the transfer password. Protect the file and password separately. Optional update checks are off by default. The separate x64 installer installs for the current user.

## 0.4.0-alpha.26

### Added

- More tools → Site library opens cached posts offline. Explicitly load public HTTPS thumbnails, compare paragraphs and confirm batch changes to authors, schedules, categories or tags. Category and tag changes replace the full list. Check uncertain writes on the site before retrying.

## 0.4.0-alpha.25

### Improved

- More tools → Image workflows sets clipboard rules per site. Keep original bytes or process a file with a preset. Resize, align and rotate layers, add a magnifier or trim white margins. Transfer Manager accepts relative upload patterns such as `{year}/{month}/{slug}/{seq}.{ext}` for new uploads.

## 0.4.0-alpha.24

### Improved

- Customize Ribbon commands and editor appearance. Inspect invisible characters, fold source, edit matching tags and paste TSV into expanding tables. Save styles in the table properties panel.

## 0.4.0-alpha.23

### Added

- Explicitly fetch public same-origin styles for offline previews at three widths. External images, fonts and scripts are restricted, so rendering can differ from the site. Search or drag media, crop a featured-only image, confirm cache reconciliation during full sync and review up to 50 local publication records per draft.

## 0.4.0-alpha.22

### Improved

- Clipboard images stay on disk with relative references in source. Name optional copies with {title}, {date}, {hash} and {seq}. Use site-specific watermark presets, drag text or logos, undo and redo edits, replace images in batches and review upload associations.

## 0.4.0-alpha.21

### Improved

- Table properties use five tabs. Apply presets, drag rows and table edges, move images, choose a paste mode for Office or web content, and insert custom tags, highlighted code or WordPress More markers.

## 0.4.0-alpha.20

### Improved

- Customize quick access by right-clicking ribbon commands. Contextual tabs and a collapsible properties panel follow the selection. Search Settings in either language.

## 0.4.0-alpha.19

### Improved

- Table properties now show one group at a time (Cells, Borders, Table or Columns), with wrapping controls for narrow editors. Search synced sites offline, star, tag, archive and compare drafts, view the cached calendar, insert related posts or snippets with Ctrl+Alt+1–9, export HTML or Markdown with attachments, and print to PDF.

## 0.4.0-alpha.18

### Added

- Publish pages and REST-enabled custom post types, feature an uploaded article image, compare revisions and reconcile ambiguous writes. File uploads support subfolders, CDN mapping and SFTP keys. Stage encrypted keys using a temporary passphrase. Cached images retain their old URLs. Choose featured media from the library if an older upload lacks an ID.

## 0.4.0-alpha.17

### Improved

- Paste as PNG, JPEG, WebP, AVIF or automatic. Clipboard images use disk files with relative paths in HTML. Compression targets are best effort. Manage captions, order, batch watermarks and export copies by draft.

## 0.4.0-alpha.16

### Added

- Pin, drag, restore and reopen tabs, resize sidebars, use full-screen focus, context menus and visual zoom. Settings include appearance, shortcuts and autosave timing.

## 0.4.0-alpha.15

### Added

- adds templates, preflight, verified backups and maintenance. Manual backups can be encrypted. Scheduled backups run when due at startup and are unencrypted. Restoration creates a separate directory under Restored without switching the active library. Backups exclude unsaved edits, accounts, archived history and quarantined files. Copy the entire Drafts directory before upgrading.

## 0.4.0-alpha.14

### Added

- adds WordPress site management, per-draft publishing preferences and image staging. Only current posts import as linked drafts. Pages, custom types and older revisions import as unlinked copies. SFTP key authentication covers browsing and folder creation. Publishing requires a password.

## 0.4.0-alpha.13

### Added

- adds screen capture, annotation layers, collages, batch watermarking and native effects. Clipboard settings use the last publishing account or defaults. Named exports are optional. Linking originals also uploads them and can expose location metadata.

## 0.4.0-alpha.12

### Added

- adds the ribbon, draft tabs, themes, writing statistics, outline navigation, shortcuts, HTML checks and Markdown preview.

## 0.4.0-alpha.11

### Added

- adds WordPress categories, tags, scheduling, progress and SEO checks. Yoast and Rank Math require writable REST fields. Link checks make external requests only with consent.

## 0.4.0-alpha.10

### Improved

- adds customizable and floating toolbars, image handles, Office paste, table styles, contents, snippets, macros and synchronized source and preview panes. Edit protected blocks in source.

## 0.4.0-alpha.9

### Added

- adds annotations, mosaic, cropping, flipping, brightness, contrast, logo watermarks, AVIF export, SFTP and optional HTTPS upload verification. Verify the SSH host key independently.

## 0.4.0-alpha.8

### Added

- imports .wpost copies and adds full-text search and an article center for explicit WordPress sync, comparisons, draft import and pending post reconciliation. Full sync removes stale cache entries. Sync needs saved credentials. Cached content is unencrypted. Older versions cannot open the upgraded database.

## 0.4.0-alpha.7

### Improved

- adds native image processing, watermark presets and batches of up to 30 images (5 MB each). Press Ctrl+V in the editor and double-click an image to crop, rotate or resize. Export PNG, JPEG or WebP. Animation may be flattened. Keep separate copies.

## 0.4.0-alpha.6

### Improved

- adds text styles, alignment, links (Ctrl+K), tables (Ctrl+Alt+T) and image tools. Unchanged HTML and Gutenberg blocks retain source formatting. Edit protected blocks and unsupported tables in HTML mode. Preview blocks remote images.

## 0.4.0-alpha.5

### Added

- adds multiple site profiles, read-only connection tests and optional Windows DPAPI password storage. You may need to re-enter passwords after moving PCs.

## 0.4.0-alpha.4

### Added

- imports JSON into SQLite, saves after 1.5 seconds of inactivity or Ctrl+S, and adds history, recovery and conflict handling. Large posts can exceed the recovery journal quota. Check the save indicator.

## 0.4.0-alpha.3

### Known issues

- The archived package confirms this release. Its notes match alpha.2 and list no separate changes.

## 0.4.0-alpha.2

### Added

- Save WordPress drafts or publish posts. Upload images to the media library or via FTP or FTPS. Crop, rotate and watermark images.

## 0.4.0-alpha.1

### Added

- Offline writing on Windows x64 with visual editing, HTML source, preview, pasted images and manual saves to JSON drafts.

# Editor Lab

The lab opens a copy of an article in a modal WebView2 window. `EditorLabDialog(string html)` exposes `ResultHtml` after `ShowDialog(owner)` returns `DialogResult.OK`. Review displays the before and after HTML as text and highlights the changed span. Apply returns the reviewed snapshot. Esc, Cancel and the close box discard the copy; when the copy differs from the article, the lab asks first. Tests set `ConfirmDiscard` so no message box waits for input.

## Rebuild

Run these commands from this directory with Node.js 22.18 or later.

```powershell
npm ci
npm run build
npm test
```

Keep `EditorLab.js` and `THIRD-PARTY-NOTICES.txt` with the source. `build.mjs` regenerates both from the pinned npm dependencies. The Windows app embeds the resources and runs without Node or network access. The NUnit fixture `EditorLabTests` requires the installed WebView2 Runtime.

## Editing scope

- Edit standalone paragraphs and headings. Use bold, italic, links, undo and redo. Paste inserts plain text.
- Tables, images, custom elements, shortcodes, comments, Gutenberg blocks and paragraphs containing unsupported or ambiguous markup appear as protected source. Edit that content in Writer's source view.
- Untouched blocks and protected source are copied from the input string. An edited block keeps its original tags and attributes when the block type stays the same. Its supported inline HTML is serialized again and can use different tag casing or entity spelling. The preview shows the exact HTML that Apply will return.
- The lab displays supported content with its own styles. WordPress block validity, the site's theme rendering and the release-level IME and performance checks need validation with representative articles.

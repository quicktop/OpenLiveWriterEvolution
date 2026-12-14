# olw-html · 0.3.23

## 繁體中文

保留原始碼的 HTML 解析與可選格式化。`olw_html.dll`（x86）供 C# 編輯器以 P/Invoke 使用，純 Rust 介面（`tokenize`、`analyze`、`format`）也可在 x64 的 writer-rust 重用。

- 不重新序列化任何內容：標籤、屬性、實體、Gutenberg 區塊註解、`<!--more-->`、`<!--nextpage-->`、script、style、pre、textarea、SVG、MathML 逐位元組保留。
- 只改寫「區塊容器內、兩個區塊邊界之間、只含空白」的間隙；行內空白與 `&nbsp;` 不變。保留空行（最多一行）以配合 wpautop，換行樣式沿用文件原有的第一種。
- 預設只重排既有空白；「加入換行」需明確開啟，因為主題若以 class 把區塊設成 inline-block，可能多出間距。
- 遇到未關閉／錯序的標籤、隱含關閉、表格搬移、異常標記、Gutenberg 區塊不對稱等無法確定的結構，一律拒絕格式化，原文不變。
- `wp:html`、`wp:code`、`wp:preformatted`、`wp:verse`、`wp:shortcode`、`wp:freeform` 區塊內部與帶 `white-space` 樣式的元素不重排。

## English

Source-preserving HTML analysis and optional formatting. `olw_html.dll` (x86) is loaded by the C# editor through P/Invoke; the pure Rust API (`tokenize`, `analyze`, `format`) is reusable from the x64 writer-rust edition.

- Nothing is re-serialized. Tags, attributes, entities, Gutenberg delimiters, `<!--more-->`, `<!--nextpage-->`, script, style, pre, textarea, SVG and MathML are copied byte for byte.
- Only whitespace-only gaps between two block boundaries inside a block container are rewritten. Inline whitespace and `&nbsp;` never change. One blank line is kept for wpautop; the document's first line-break style is reused.
- By default only existing whitespace is re-indented. Inserting breaks between touching block tags is opt-in because theme classes may style blocks as inline-block.
- Uncertain structure (unclosed or misordered tags, implicit closes, table foster parenting, bogus markup, unbalanced Gutenberg blocks) refuses formatting and keeps the original.

## ABI

`olw_html_abi() -> u32` returns 1. `olw_html_run(ptr, len, *Buffer) -> i32` takes and returns the UTF-8 envelope described in `src/envelope.rs` (0 success, 1 invalid UTF-8, 2 bad envelope, negative from `olw-bridge`). Free every returned buffer with `olw_html_release`. The C runtime is linked statically (`.cargo/config.toml`).

## Build

```powershell
. .\src\rust\Use-Rust.ps1          # from the repository root; targets i686-pc-windows-msvc
Set-Location src\rust\html
cargo test --release --locked -j 2
cargo build --release --locked -j 2  # target\i686-pc-windows-msvc\release\olw_html.dll
```

Copy `olw_html.dll` beside `OpenLiveWriter.exe`. Without it the editor works as before and the menu item is disabled.

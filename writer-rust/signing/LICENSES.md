# α60 第三方授權盤點 / Dependency review

`node signing/Inventory.mjs` uses offline, locked Cargo metadata for x86_64-pc-windows-msvc and all non-root npm lock entries. The local report `out/license-inventory.json` contains names, versions and declared licenses. The check fails on missing declarations. No local paths or credentials are included.

| 來源 / Source | 筆數 / Entries | 範圍 / Scope |
| --- | ---: | --- |
| Cargo | 334 | 外部套件，含建置套件 / external crates including build dependencies |
| npm | 200 | 所有鎖定項目，含其他平台選用套件 / includes optional platforms |
| NOTICES.txt | 484 | 本次 x64 套件的 334 個 Cargo 及 150 個已安裝 npm 項目 / packaged notices |

外部宣告缺漏為 0。四個本機 crate（writer-rust、olw-bridge、olw-image、olw-upload）未在 metadata 個別標授權，需核實[專案授權](../../license.txt)。本清單包含開發工具，不能直接推定每個套件都會散布，亦不代表已取得法律或基金會核准。

## 補充聲明來源 / Supplementary notices

Eleven packages had no standalone notice text in the initial bundle. The pinned supplements below do not require network access at build time. For dual MIT/Apache packages the supplemental text uses MIT. Review again whenever versions change.

- [alloc-stdlib](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE), [lazy-regex-proc_macros](https://github.com/Canop/lazy-regex/blob/3263b3380ef7ca68f134340a44da87b34311edb8/LICENSE), [profiling and profiling-procmacros](https://github.com/aclysma/profiling/blob/8271551172eb6fa4cba47369aedd93790c623df9/LICENSE-MIT), [suppaftp](https://github.com/veeso/suppaftp/blob/597462a073c482c3f9946ef439bab03e2570aa42/LICENSE-MIT).
- [webview2-com and webview2-com-sys](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) and [webview2-com-macros](https://github.com/wravery/webview2-rs/blob/dffa41a8a46d3f5565eefbff2de57d38d399f158/LICENSE) share identical MIT text.
- [selectors](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs) references MPL 2.0. The standard text was copied from the locked cssparser 0.38.0 LICENSE.
- [saxes](https://github.com/lddubeau/saxes/blob/v6.0.0/LICENSE) and @esbuild/win32-x64 (matching local esbuild LICENSE.md).

## 人工查核 / Open checks

- Verify exact corresponding source availability for MPL-2.0 cssparser, cssparser-macros, dtoa-short, option-ext and selectors, including any local changes. The bundle links their versioned crates.
- Review combined obligations including IJG in jpeg-encoder, Unicode data notices, vendored libwebp, libssh2 and zlib, and distinguish build-only tools from shipped bytes.
- Confirm WebView2 loader/runtime distribution rights and eligibility with the Foundation. Check branding, icons and other assets independently. No automated finding here establishes OSI eligibility or complete compliance.

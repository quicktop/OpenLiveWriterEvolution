# Writer Rust preview checklist

1. Use a fresh checkout on Windows x64 with WebView2, Edge, VS C++ Build Tools, the Windows SDK, .NET Framework C# compiler, stable MSVC Rust and Node 24. Keep the sibling `src/rust` crates. Run all commands below from `writer-rust`.
2. Match the version in Cargo, npm, both lockfiles, Tauri, README and both changelogs. Check the staged files for secrets, private drafts, profiles and generated artifacts. Use only synthetic screenshots.
3. Run `.\build.ps1` in PowerShell. This installs locked dependencies, tests both suites, builds and packages both ZIPs. Check the notices for dependencies requiring separate attribution. Review `license.txt` and `NOTICES.txt` in the staged distribution.
4. Run `node tests/smoke.mjs out/WriterRust-0.4.0-alpha.52-win-x64/WriterRust.exe` with the current version substituted. To refresh screenshots separately, set `WRITER_DOC_SCREENSHOTS=1` for a separate run and unset it before running the full test.
5. Run `.\release.ps1` once on the clean build. It tests the installer, creates an unsigned Setup file, verifies its payload and writes `out/SHA256SUMS.txt`. Existing installer files are protected against replacement. Test installing and launching in a disposable Windows profile. Check a portable launch and backup restore using sample drafts.
6. Before public distribution, exercise media upload, remote draft creation, re-opening and conflict handling on a disposable WordPress site. Keep credentials out of CI. Record any skipped checks and known limitations in release notes.
7. Review the Windows workflow result for the exact commit. Only after publication approval, push a tag matching the package version exactly, such as `writer-rust-v0.4.0-alpha.77`, `writer-rust-v0.4.0-beta.1` or `writer-rust-v0.4.0-rc.1`. These lowercase preview tags trigger a fresh build. With `WRITER_RUST_SIGNING` unset or set to `unsigned`, successful verification and SHA-256 checks **automatically publish** a GitHub prerelease with `--latest=false`. Other signing settings block this publication job. Stable tags and classic C# tags do not trigger it. Manual CI runs only upload workflow artifacts.
8. Verify all three downloads against the checksum file from that same run. Installer builds can differ across runs. Check the prerelease flag and links. Keep the unsigned warning until signing is implemented.

## Installer version limits

Setup preserves the full version in ProductVersion. FileVersion uses four unsigned 16-bit fields. The first three match the major, minor and patch numbers (0–65535 each). Use decimal numbers without leading zeros. Each preview sequence accepts 0–21844 inclusive. The builder rejects overflow before compilation and checks the resulting PE metadata.

| Channel | Fourth field | Range |
| --- | --- | --- |
| alpha.N | N | 0–21844 |
| beta.N | 21845 + N | 21845–43689 |
| rc.N | 43690 + N | 43690–65534 |
| stable | 65535 | 65535 |

Run `node --test tests/changelog.test.js tests/preview-release.test.js` for release ordering, search and workflow guards. Run `.\installer\Test-Installer.ps1` on Windows to check synthetic Setup metadata, boundaries, payload verification and overwrite protection in temporary directories.

# Writer Rust preview checklist

1. Use a fresh checkout on Windows x64 with WebView2, Edge, VS C++ Build Tools, the Windows SDK, .NET Framework C# compiler, stable MSVC Rust and Node 24. Keep the sibling `src/rust` crates. Run all commands below from `writer-rust`.
2. Match the version in Cargo, npm, both lockfiles, Tauri, README and both changelogs. Check the staged files for secrets, private drafts, profiles and generated artifacts. Use only synthetic screenshots.
3. Run `.\build.ps1` in PowerShell. This installs locked dependencies, tests both suites, builds and packages both ZIPs. Check the notices for dependencies requiring separate attribution. Review `license.txt` and `NOTICES.txt` in the staged distribution.
4. Run `node tests/smoke.mjs out/WriterRust-0.4.0-alpha.52-win-x64/WriterRust.exe` with the current version substituted. To refresh screenshots separately, set `WRITER_DOC_SCREENSHOTS=1` for a separate run and unset it before running the full test.
5. Run `.\release.ps1` once on the clean build. It tests the installer, creates an unsigned Setup file, verifies its payload and writes `out/SHA256SUMS.txt`. Existing installer files are protected against replacement. Test installing and launching in a disposable Windows profile. Check a portable launch and backup restore using sample drafts.
6. Before public distribution, exercise media upload, remote draft creation, re-opening and conflict handling on a disposable WordPress site. Keep credentials out of CI. Record any skipped checks and known limitations in release notes.
7. Push the release commit to `master` and wait for the **Writer Rust Windows x64** workflow to pass on that exact commit. Leave `[skip ci]` out of its message, since that also suppresses the tag workflow.
8. After publication approval, push the tag as described below. **Do not create the GitHub release by hand** with `gh release create`, the website or locally built files.
9. Verify all three downloads against the published `SHA256SUMS.txt`. Check the prerelease flag and links. Keep the unsigned warning until signing is implemented.

## Publishing: push the tag, nothing else

The tag must match the package version exactly, such as `writer-rust-v0.4.0-alpha.79`, `writer-rust-v0.4.0-beta.1` or `writer-rust-v0.4.0-rc.1`. Tag the commit that passed CI:

```powershell
git tag writer-rust-v0.4.0-alpha.79 <verified-sha>
git push origin refs/tags/writer-rust-v0.4.0-alpha.79
```

The [release workflow](../.github/workflows/rust-release.yml) rebuilds and tests that commit. If verification passes and `WRITER_RUST_SIGNING` is unset or `unsigned`, [publish-preview.mjs](publish-preview.mjs) confirms that the tag still points to the verified commit and **automatically publishes** a prerelease with `--latest=false`. It attaches Setup, both ZIPs and `SHA256SUMS.txt` from that run. The notes combine this version's sections from both changelogs with download instructions and the unsigned warning. Other signing settings block publication. Stable tags and classic C# tags do not trigger it. Manual CI runs only upload workflow artifacts.

To record extra checks or limitations, edit only the notes after publication. Reruns do not compare the title or notes.

### If publishing fails

Use **Re-run failed jobs**, which reuses the files that passed verification. Avoid **Re-run all jobs** once a release exists: installer builds can differ across runs, so a rebuild may not match the published files.

| Release for this tag | Result |
| --- | --- |
| None | Created from the verified files, then checked |
| Same commit, prerelease, identical four files | Succeeds without changes |
| Different commit or files, draft, or not a prerelease | Fails and lists the differences. Nothing is overwritten |

Investigate a mismatch before doing anything else. An interrupted upload can leave a draft. Confirm that it is an unpublished leftover, delete only that draft, then re-run the failed job. If a published release is wrong, fix the problem and publish the next version. Do not move the tag or replace its files.

Alpha 76–78 were released by hand with files built separately from CI. The Alpha 76 and 77 tag runs failed verification. Alpha 78 passed verification, then failed because its release already existed. Leave those runs as they are.

## Installer version limits

Setup preserves the full version in ProductVersion. FileVersion uses four unsigned 16-bit fields. The first three match the major, minor and patch numbers (0–65535 each). Use decimal numbers without leading zeros. Each preview sequence accepts 0–21844 inclusive. The builder rejects overflow before compilation and checks the resulting PE metadata.

| Channel | Fourth field | Range |
| --- | --- | --- |
| alpha.N | N | 0–21844 |
| beta.N | 21845 + N | 21845–43689 |
| rc.N | 43690 + N | 43690–65534 |
| stable | 65535 | 65535 |

Run `node --test tests/changelog.test.js tests/preview-release.test.js` for release ordering, search and publishing guards. These tests work offline. Run `.\installer\Test-Installer.ps1` on Windows to check synthetic Setup metadata, boundaries, payload verification and overwrite protection in temporary directories.

# Writer Rust Windows installer

Run the existing regular packaging step, then point the installer builder at the resulting regular stage.

```powershell
.\installer\Build-Installer.ps1 -Stage .\out\WriterRust-0.4.0-alpha.52-win-x64
```

The builder uses the Windows .NET Framework compiler and embeds the seven regular package files in a single x64 setup executable. Setup requires Windows with .NET Framework 4.x. Writer itself has the same runtime prerequisites as the regular build.

Setup installs for the current Windows user under `%LOCALAPPDATA%\Programs\WriterRust\<version>`. Open **Writer Rust <version>** from the Start menu. Each version has its own folder and setup refuses a collision with a different payload.

To remove a version, close Writer and choose **Writer Rust <version>** under **Settings → Apps → Installed apps**. Uninstall uses Windows PowerShell and preserves the shared library and settings, other versions, and extra files in the install folder. Builds through beta.1 can be removed by deleting their version folders after checking the folders for user data.

For a headless smoke check, run the installer with `--verify`. It tests extraction, repeat setup, collision handling, a Start menu shortcut and install registration, and uninstall with portable, locked and extra files. It uses temporary paths and a disposable registry key and exits with code 0 on success.

```powershell
$verification = Start-Process -FilePath .\out\WriterRust-0.4.0-alpha.52-win-x64-setup.exe -ArgumentList '--verify' -Wait -PassThru -WindowStyle Hidden
$verification.ExitCode
```

Publish Rust releases in the shared repository with tags of the form `writer-rust-v<version>`. For example, use `writer-rust-v0.4.0-alpha.52` only after publication approval. The [release workflow](../../.github/workflows/rust-release.yml) automatically publishes a prerelease after successful verification. Do not create the release by hand. See the [release checklist](../RELEASING.md). Stable installations follow stable releases. The checker only reads release metadata.

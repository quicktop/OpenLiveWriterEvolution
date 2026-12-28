# Writer Rust Windows installer

Run the existing regular packaging step, then point the installer builder at the resulting regular stage.

```powershell
.\installer\Build-Installer.ps1 -Stage .\out\WriterRust-0.4.0-alpha.52-win-x64
```

The builder uses the Windows .NET Framework compiler and embeds the seven regular package files in a single x64 setup executable. Setup requires Windows with .NET Framework 4.x. Writer itself has the same runtime prerequisites as the regular build.

Setup prompts before installing into `%LOCALAPPDATA%\Programs\WriterRust\<version>`. Run `WriterRust.exe` from the folder shown on completion. Each version has its own directory and setup refuses a collision with different files. There is no data migration. To remove installed binaries, close Writer and remove that version's folder if it contains only packaged files. Keep Writer's separate application data and any portable data you created.

For a headless smoke check, run the installer with `--verify`. It uses a fresh temporary directory and exits with code 0 on success. It exercises extraction, repeat setup, and refusal to replace an existing payload. It never starts Writer.

```powershell
$verification = Start-Process -FilePath .\out\WriterRust-0.4.0-alpha.52-win-x64-setup.exe -ArgumentList '--verify' -Wait -PassThru -WindowStyle Hidden
$verification.ExitCode
```

Publish Rust releases in the shared repository with tags of the form `writer-rust-v<version>`. For example, use `writer-rust-v0.4.0-alpha.52` only after publication approval. The [release workflow](../../.github/workflows/rust-release.yml) automatically publishes a prerelease after successful verification. Do not create the release by hand. See the [release checklist](../RELEASING.md). Stable installations follow stable releases. The checker only reads release metadata.

$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new()
    $version = (Get-Content tauri.conf.json -Raw | ConvertFrom-Json).version
    $name = "WriterRust-$version-win-x64"
    $stage = Join-Path $PSScriptRoot "out\$name"
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    Copy-Item 'target\x86_64-pc-windows-msvc\release\writer-rust.exe' "$stage\WriterRust.exe" -Force
    Copy-Item README.md, CHANGELOG.md, CHANGELOG.en.md, ROADMAP.md, ..\license.txt $stage -Force
    if (Test-Path '..\src\rust\Use-Rust.ps1') { . '..\src\rust\Use-Rust.ps1' }
    $env:CARGO_BUILD_TARGET = 'x86_64-pc-windows-msvc'
    $metadata = cargo metadata --format-version 1 --locked --filter-platform $env:CARGO_BUILD_TARGET
    if ($LASTEXITCODE) { throw 'Cargo metadata failed' }
    $meta = $metadata | ConvertFrom-Json
        $notices = New-Object System.Text.StringBuilder
        [void]$notices.AppendLine("Open Live Writer Evolution - $name - third-party Cargo dependencies")
        foreach ($dep in ($meta.packages | Where-Object { $_.source } | Sort-Object name,version)) {
            [void]$notices.AppendLine("---- $($dep.name) $($dep.version) | $($dep.license) | $($dep.repository) ----")
            $dir = Split-Path $dep.manifest_path
            $noticeDirs = @($dir)
            if ($dep.name -eq 'libwebp-sys') { $noticeDirs += (Join-Path $dir 'vendor') }
            if ($dep.name -eq 'libssh2-sys') { $noticeDirs += (Join-Path $dir 'libssh2') }
            if ($dep.name -eq 'libz-sys') { $noticeDirs += (Join-Path $dir 'src\zlib') }
            $extra = @{
                'alloc-stdlib 0.3.0' = 'alloc-stdlib'
                'lazy-regex-proc_macros 3.6.2' = 'lazy-regex'
                'profiling 1.0.18' = 'profiling'
                'profiling-procmacros 1.0.18' = 'profiling'
                'selectors 0.41.0' = 'MPL-2.0'
                'suppaftp 7.1.0' = 'suppaftp'
                'webview2-com 0.39.1' = 'webview2-rs'
                'webview2-com-macros 0.8.1' = 'webview2-rs'
                'webview2-com-sys 0.39.1' = 'webview2-rs'
            }["$($dep.name) $($dep.version)"]
            if ($extra) { [void]$notices.AppendLine([IO.File]::ReadAllText("$PSScriptRoot/signing/licenses/$extra.txt")) }
            if ($dep.license -eq 'MPL-2.0') {
                [void]$notices.AppendLine("Source: https://crates.io/api/v1/crates/$($dep.name)/$($dep.version)/download")
            }
            foreach ($file in (Get-ChildItem -LiteralPath $noticeDirs -File | Where-Object { $_.Name -match '^(LICENSE|LICENCE|COPYING|NOTICE|PATENTS)([.-].*)?$' })) {
                [void]$notices.AppendLine([IO.File]::ReadAllText($file.FullName))
            }
        }
    $npmNotices = node notices.mjs
    if ($LASTEXITCODE) { throw 'npm notices failed' }
    [void]$notices.AppendLine(($npmNotices -join [Environment]::NewLine))
    [IO.File]::WriteAllText((Join-Path $stage 'NOTICES.txt'), $notices.ToString())
    Compress-Archive -LiteralPath "$stage\WriterRust.exe","$stage\README.md","$stage\CHANGELOG.md","$stage\CHANGELOG.en.md","$stage\ROADMAP.md","$stage\license.txt","$stage\NOTICES.txt" -DestinationPath "$stage.zip" -Force
    Get-FileHash "$stage.zip"
    # Explicit file list only: never include a user's live Data folder.
    $portable = Join-Path $PSScriptRoot "out\$name-portable"
    New-Item -ItemType Directory -Force -Path $portable | Out-Null
    $files = @("WriterRust.exe","README.md","CHANGELOG.md","CHANGELOG.en.md","ROADMAP.md","license.txt","NOTICES.txt")
    foreach ($file in $files) {
        Copy-Item -LiteralPath (Join-Path $stage $file) -Destination (Join-Path $portable $file) -Force
    }
    $flag = Join-Path $portable 'portable.flag'
    if (!(Test-Path -LiteralPath $flag)) { [IO.File]::WriteAllText($flag, "Writer portable mode") }
    if ([IO.File]::ReadAllText($flag) -cne "Writer portable mode") { throw "Unexpected portable flag" }
    $manifest = ($files + @('portable.flag')) | ForEach-Object { Join-Path $portable $_ }
    Compress-Archive -LiteralPath $manifest -DestinationPath "$portable.zip" -Force
    Get-FileHash "$portable.zip"
} finally { Pop-Location }

# Called by the portable build scripts after MSBuild. A normal C# build
# never needs a Rust installation. Opt in with OLW_RUST_MODULES.
param(
    [Parameter(Mandatory=$true)][ValidateSet('Debug','Release')][string]$Configuration,
    [string]$Modules = $env:OLW_RUST_MODULES
)
$ErrorActionPreference = 'Stop'
$bin = Join-Path $PSScriptRoot "..\managed\bin\$Configuration\i386\Writer"
$known = @('image','html','upload','wordpress')
$selected = @($Modules -split ',' | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ } | Select-Object -Unique)
if ($Modules -eq 'all') { $selected = $known }
foreach ($module in $selected) {
    if ($module -notin $known) { throw "Unknown Rust module $module" }
}
# Clean only outputs owned by this script. Never ship stale DLLs from a prior build.
foreach ($module in $known) {
    foreach ($file in @("olw_$module.dll","olw_$module.NOTICES.txt")) {
        $old = Join-Path $bin $file
        if (Test-Path -LiteralPath $old -PathType Leaf) { Remove-Item -LiteralPath $old -Force }
    }
}
if (!$selected.Count) { return }
. "$PSScriptRoot\Use-Rust.ps1"
foreach ($module in $selected) {
    Push-Location (Join-Path $PSScriptRoot $module)
    try {
        $name = "olw_$module"
        Write-Host "Building $name for $env:CARGO_BUILD_TARGET"
        cargo build --release --locked -j 2 --target $env:CARGO_BUILD_TARGET
        if ($LASTEXITCODE) { throw "Cargo build failed for $module" }
        $metadata = cargo metadata --format-version 1 --locked --filter-platform $env:CARGO_BUILD_TARGET
        if ($LASTEXITCODE) { throw "Cargo metadata failed for $module" }
        $meta = $metadata | ConvertFrom-Json
        $dll = Join-Path $meta.target_directory "$env:CARGO_BUILD_TARGET\release\$name.dll"
        $bytes = [IO.File]::ReadAllBytes($dll)
        $pe = [BitConverter]::ToInt32($bytes,0x3c)
        if ([BitConverter]::ToUInt32($bytes,$pe) -ne 0x4550 -or [BitConverter]::ToUInt16($bytes,$pe+4) -ne 0x14c) {
            throw "$dll is not an x86 PE file"
        }
        $notices = New-Object System.Text.StringBuilder
        [void]$notices.AppendLine("Open Live Writer Evolution - $name - third-party Cargo dependencies")
        foreach ($dep in ($meta.packages | Where-Object { $_.source } | Sort-Object name,version)) {
            [void]$notices.AppendLine("---- $($dep.name) $($dep.version) | $($dep.license) | $($dep.repository) ----")
            $dir = Split-Path $dep.manifest_path
            $noticeDirs = @($dir)
            if ($dep.name -eq 'libwebp-sys') { $noticeDirs += (Join-Path $dir 'vendor') }
            if ($dep.name -eq 'libssh2-sys') { $noticeDirs += (Join-Path $dir 'libssh2') }
            if ($dep.name -eq 'libz-sys') { $noticeDirs += (Join-Path $dir 'src\zlib') }
            foreach ($file in (Get-ChildItem -LiteralPath $noticeDirs -File | Where-Object { $_.Name -match '^(LICENSE|LICENCE|COPYING|NOTICE|PATENTS)([.-].*)?$' })) {
                [void]$notices.AppendLine([IO.File]::ReadAllText($file.FullName))
            }
        }
        [IO.File]::WriteAllText([IO.Path]::GetFullPath((Join-Path $bin "$name.NOTICES.txt")), $notices.ToString())
        Copy-Item -LiteralPath $dll -Destination $bin -Force
    } finally { Pop-Location }
}

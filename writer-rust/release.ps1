[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $version = (Get-Content tauri.conf.json -Raw | ConvertFrom-Json).version
    $name = "WriterRust-$version-win-x64"
    $stage = Join-Path $PSScriptRoot "out\$name"
    & .\verify-zips.ps1
    & .\installer\Test-Installer.ps1
    & .\installer\Build-Installer.ps1 -Stage $stage
    $verify = Start-Process -FilePath "$stage-setup.exe" -ArgumentList '--verify' -Wait -PassThru -WindowStyle Hidden
    if ($verify.ExitCode -ne 0) { throw 'Setup verification failed' }
    $hashes = foreach ($suffix in @('-setup.exe','.zip','-portable.zip')) {
        $hash = Get-FileHash -LiteralPath "$stage$suffix" -Algorithm SHA256
        "$($hash.Hash.ToLowerInvariant())  $name$suffix"
    }
    [IO.File]::WriteAllText("$PSScriptRoot\out\SHA256SUMS.txt", ($hashes -join [char]10) + [char]10, [Text.Encoding]::ASCII)
} finally { Pop-Location }

param([Parameter(Mandatory)][string]$File, [Parameter(Mandatory)][string]$Original)
$ErrorActionPreference = 'Stop'
$pin = $env:WRITER_SIGNER_SHA256
if ($pin -notmatch '^[A-Fa-f0-9]{64}$') { throw 'Missing or invalid signer certificate SHA-256' }
$sig = Get-AuthenticodeSignature -LiteralPath $File
if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or !$sig.TimeStamperCertificate) {
    throw "A trusted, timestamped embedded signature is required on $File ($($sig.Status))"
}
$cert = [IO.MemoryStream]::new($sig.SignerCertificate.RawData)
try {
    if ((Get-FileHash -InputStream $cert -Algorithm SHA256).Hash -ne $pin) { throw 'Unexpected publisher certificate' }
} finally { $cert.Dispose() }
$info = (Get-Item -LiteralPath $File).VersionInfo
$version = (Get-Content "$PSScriptRoot\..\tauri.conf.json" -Raw | ConvertFrom-Json).version
if ($info.ProductName -cne 'Open Live Writer Evolution Rust' -or $info.ProductVersion -cne $version) { throw 'Wrong product or version' }
& "$PSScriptRoot\Compare-Payload.ps1" -Original $Original -Signed $File
$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\signtool.exe" |
    Sort-Object FullName -Descending | Select-Object -First 1
if (!$tool) { throw 'Windows SDK SignTool missing' }
& $tool.FullName verify /pa /all /tw /v $File
if ($LASTEXITCODE -ne 0) { throw 'SignTool verification failed or returned warnings' }

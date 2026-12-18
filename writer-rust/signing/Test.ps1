# Run after package.ps1 and release.ps1. No private key or trust-store changes.
$ErrorActionPreference = 'Stop'
$version = (Get-Content "$PSScriptRoot\..\tauri.conf.json" -Raw | ConvertFrom-Json).version
$stage = "$PSScriptRoot\..\out\WriterRust-$version-win-x64"
$entries = [regex]::Split([IO.File]::ReadAllText("$stage\NOTICES.txt"), '(?m)^---- [^\n]+ ----\r?\n')
if ($entries.Count -lt 2) { throw 'Missing third-party notices' }
foreach ($entry in $entries[1..($entries.Length-1)]) {
    if (!($entry -replace '(?m)^Source: https://crates.io/.*$', '').Trim()) { throw 'Empty dependency notice' }
}
$temp = [IO.Path]::GetTempFileName()
$old = $env:WRITER_SIGNER_SHA256
function Expect-Rejection([scriptblock]$Check,[string]$Reason) {
    try { & $Check } catch { if ($_.Exception.Message -like "*$Reason*") { return }; throw }
    throw "Expected rejection for $Reason"
}
try {
    foreach ($file in @("$stage\WriterRust.exe","$stage-setup.exe")) {
        $v = (Get-Item $file).VersionInfo
        if ($v.ProductVersion -cne $version -or $v.ProductName -cne 'Open Live Writer Evolution Rust') { throw 'Version mismatch' }
        $env:WRITER_SIGNER_SHA256 = ''
        Expect-Rejection { & "$PSScriptRoot\Verify.ps1" $file $file } 'Missing or invalid'
        $env:WRITER_SIGNER_SHA256 = '0'*64
        Expect-Rejection { & "$PSScriptRoot\Verify.ps1" $file $file } 'NotSigned'
        # Synthetic directory for the byte comparison only. It is not a valid signature.
        $original = [IO.File]::ReadAllBytes($file)
        $start = [int]([Math]::Ceiling($original.Length/8)*8)
        $data = [byte[]]::new($start+16)
        $original.CopyTo($data,0)
        $dir = [BitConverter]::ToInt32($data,60)+24+112+32
        [BitConverter]::GetBytes($start).CopyTo($data,$dir)
        [BitConverter]::GetBytes(16).CopyTo($data,($dir+4))
        [IO.File]::WriteAllBytes($temp,$data)
        & "$PSScriptRoot\Compare-Payload.ps1" $file $temp
        $data[1024] = $data[1024] -bxor 1
        [IO.File]::WriteAllBytes($temp,$data)
        Expect-Rejection { & "$PSScriptRoot\Compare-Payload.ps1" $file $temp } 'payload differs'
        [IO.File]::WriteAllBytes($temp,$data[0..1023])
        Expect-Rejection { & "$PSScriptRoot\Compare-Payload.ps1" $file $temp } 'certificate table extent'
    }
    'Signing guard tests passed'
} finally {
    $env:WRITER_SIGNER_SHA256 = $old
    [IO.File]::Delete($temp)
}

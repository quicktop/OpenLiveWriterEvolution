$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$version = (Get-Content "$PSScriptRoot\tauri.conf.json" -Raw | ConvertFrom-Json).version
$stage = "$PSScriptRoot\out\WriterRust-$version-win-x64"
$docs = @('README.md','CHANGELOG.md','CHANGELOG.en.md','ROADMAP.md')
$files = $docs + @('WriterRust.exe','license.txt','NOTICES.txt')
foreach ($suffix in @('', '-portable')) {
    $expected = $files
    if ($suffix) { $expected += 'portable.flag' }
    $zip = [IO.Compression.ZipFile]::OpenRead("$stage$suffix.zip")
    try {
        if (Compare-Object -CaseSensitive $expected @($zip.Entries.FullName)) { throw "Unexpected ZIP contents: $stage$suffix.zip" }
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            $source = switch ($name) {
                'WriterRust.exe' { "$PSScriptRoot\target\x86_64-pc-windows-msvc\release\writer-rust.exe" }
                'license.txt' { "$PSScriptRoot\..\license.txt" }
                'NOTICES.txt' { "$stage\NOTICES.txt" }
                'portable.flag' { "$stage-portable\portable.flag" }
                default { "$PSScriptRoot\$name" }
            }
            $stream = $entry.Open()
            try {
                if (!$entry.Length -or (Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
                    throw "Empty or mismatched ZIP entry: $name"
                }
            } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
}

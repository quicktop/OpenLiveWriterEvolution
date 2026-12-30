[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Stage,
    [string]$Output
)
$ErrorActionPreference = 'Stop'
$source = Get-Item -LiteralPath $Stage
if (!$source.PSIsContainer -or ($source.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Select a regular staged package directory.'
}
$number = '(?:0|[1-9][0-9]{0,4})'
if ($source.Name -cnotmatch "^WriterRust-(?<version>(?<core>$number\.$number\.$number)(?:-(?<channel>alpha|beta|rc)\.(?<serial>$number))?)-win-x64\z") {
    throw 'Expected WriterRust-<version>-win-x64 from package.ps1.'
}
$version = $Matches.version
foreach ($part in $Matches.core.Split('.')) {
    if ([int]$part -gt 65535) { throw "Installer version component exceeds 65535: $version" }
}
# Split the 16-bit revision into three equal bands and reserve the last value for stable.
$revision = 65535
if ($Matches.channel) {
    $serial = [int]$Matches.serial
    if ($serial -ge 21845) { throw "Installer preview number exceeds 21844: $version" }
    $revision = @{alpha=0; beta=21845; rc=43690}[$Matches.channel] + $serial
}
$numeric = "$($Matches.core).$revision"
if (Test-Path -LiteralPath (Join-Path $source.FullName 'portable.flag')) {
    throw 'Select the regular staged package.'
}
if (!$Output) { $Output = "$($source.FullName)-setup.exe" }
$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
$compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'The Windows .NET Framework C# compiler is required.' }

$staging = Join-Path ([IO.Path]::GetTempPath()) ("writer-setup-build-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $staging | Out-Null
$files = @('WriterRust.exe', 'README.md','CHANGELOG.md','CHANGELOG.en.md','ROADMAP.md', 'license.txt', 'NOTICES.txt')
try {
    $resources = foreach ($file in $files) {
        $item = Get-Item -LiteralPath (Join-Path $source.FullName $file)
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -eq 0) {
            throw "Invalid package file: $file"
        }
        $copy = Join-Path $staging $file
        Copy-Item -LiteralPath $item.FullName -Destination $copy
        "/resource:$copy,writer.$file"
    }
    $binary = [IO.File]::OpenRead((Join-Path $staging 'WriterRust.exe'))
    try {
        $reader = New-Object IO.BinaryReader($binary)
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw 'WriterRust.exe is missing its executable header.' }
        $binary.Position = 0x3c
        $binary.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
            throw 'WriterRust.exe must be a Windows x64 executable.'
        }
    } finally { $binary.Dispose() }

    $versionFile = Join-Path $staging 'version.txt'
    [IO.File]::WriteAllText($versionFile, $version)
    $exe = Join-Path $staging 'Setup.exe'
    $metadata = Join-Path $staging 'metadata.cs'
    [IO.File]::WriteAllText($metadata, @"
using System.Reflection;
[assembly: AssemblyProduct("Open Live Writer Evolution Rust")]
[assembly: AssemblyTitle("Writer Rust Setup")]
[assembly: AssemblyFileVersion("$numeric")]
[assembly: AssemblyInformationalVersion("$version")]
"@)
    $uninstall = Join-Path $PSScriptRoot 'Uninstall.ps1'
    & $compiler "/win32icon:$PSScriptRoot\..\icon.ico" /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Windows.Forms.dll "/out:$exe" "/resource:$versionFile,writer.version" "/resource:$uninstall,writer.uninstall" @resources $metadata (Join-Path $PSScriptRoot 'Setup.cs')
    if ($LASTEXITCODE) { throw "C# compilation failed ($LASTEXITCODE)." }
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe)
    $actual = "$($info.FileMajorPart).$($info.FileMinorPart).$($info.FileBuildPart).$($info.FilePrivatePart)"
    if ($actual -cne $numeric -or $info.ProductVersion -cne $version) {
        throw "Unexpected installer metadata: $actual / $($info.ProductVersion)"
    }
    [IO.File]::Copy($exe, $destination, $false)
    Get-FileHash -LiteralPath $destination
} finally {
    # Only clean files in the newly allocated temporary build directory.
    foreach ($name in ($files + @('version.txt', 'Setup.exe', 'metadata.cs'))) {
        $path = Join-Path $staging $name
        if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
    }
    [IO.Directory]::Delete($staging)
}

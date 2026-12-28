$ErrorActionPreference = 'Stop'
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ("writer-fixture-" + [Guid]::NewGuid())
$stage = Join-Path $fixtureRoot 'WriterRust-0.4.0-alpha.27-win-x64'
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
    $source = Join-Path $fixtureRoot 'Fixture.cs'
    [IO.File]::WriteAllText($source, 'class Fixture { static int Main() { return 99; } }')
    $compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /platform:x64 "/out:$stage\WriterRust.exe" $source
    if ($LASTEXITCODE) { throw 'Fixture build failed.' }
    foreach ($file in @('README.md','CHANGELOG.md','CHANGELOG.en.md','ROADMAP.md','license.txt','NOTICES.txt','ignored-user-data.txt')) {
        [IO.File]::WriteAllText((Join-Path $stage $file), 'fixture')
    }
    $setup = Join-Path $fixtureRoot 'Setup.exe'
    & (Join-Path $PSScriptRoot 'Build-Installer.ps1') -Stage $stage -Output $setup | Out-Null
    $verify = Start-Process -FilePath $setup -ArgumentList '--verify' -PassThru -Wait -WindowStyle Hidden
    if ($verify.ExitCode -ne 0) { throw "Installer verification failed ($($verify.ExitCode))." }
    $hash = (Get-FileHash -LiteralPath $setup).Hash
    $refused = $false
    try { & (Join-Path $PSScriptRoot 'Build-Installer.ps1') -Stage $stage -Output $setup }
    catch [IO.IOException] { $refused = $true }
    if (!$refused -or (Get-FileHash -LiteralPath $setup).Hash -ne $hash) { throw 'Existing setup was replaced.' }
    $versions = [ordered]@{
        '0.4.0-alpha.0' = '0.4.0.0'
        '0.4.0-alpha.77' = '0.4.0.77'
        '0.4.0-alpha.21844' = '0.4.0.21844'
        '0.4.0-beta.0' = '0.4.0.21845'
        '0.4.0-beta.1' = '0.4.0.21846'
        '0.4.0-beta.21844' = '0.4.0.43689'
        '0.4.0-rc.0' = '0.4.0.43690'
        '0.4.0-rc.1' = '0.4.0.43691'
        '0.4.0-rc.21844' = '0.4.0.65534'
        '0.4.0' = '0.4.0.65535'
        '0.4.1-alpha.0' = '0.4.1.0'
        '65535.65535.65535' = '65535.65535.65535.65535'
    }
    $invalid = @('0.4.0-alpha.21845','0.4.0-beta.21845','0.4.0-rc.21845',
        '65536.0.0','0.65536.0','0.0.65536','0.04.0','0.4.0-beta.01','0.4.0-RC.1','0.4.0-rc.100000')
    $previous = $null
    $candidate = Join-Path $fixtureRoot 'Candidate.exe'
    foreach ($version in (@($versions.Keys) + $invalid)) {
        $stage = (Rename-Item -LiteralPath $stage -NewName "WriterRust-$version-win-x64" -PassThru).FullName
        try {
            & (Join-Path $PSScriptRoot 'Build-Installer.ps1') -Stage $stage -Output $candidate | Out-Null
        } catch {
            if ($version -cin $invalid -and $_.Exception.Message -match '^(Expected WriterRust-|Installer .* exceeds )' -and !(Test-Path -LiteralPath $candidate)) { continue }
            throw
        }
        if ($version -cin $invalid) { throw "Accepted invalid version: $version" }
        $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($candidate)
        $actual = [version]::new($info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart, $info.FilePrivatePart)
        if ($actual.ToString() -cne $versions[$version] -or $info.ProductVersion -cne $version -or ($previous -and $previous -ge $actual)) {
            throw "Unexpected PE version for $version ($actual)."
        }
        $previous = $actual
        [IO.File]::Delete($candidate)
    }
    Write-Output 'Installer PE ordering, boundaries and invalid versions passed.'
    Write-Output 'Installer fixture and output collision checks passed.'
} finally {
    foreach ($file in @('WriterRust.exe','README.md','CHANGELOG.md','CHANGELOG.en.md','ROADMAP.md','license.txt','NOTICES.txt','ignored-user-data.txt')) {
        [IO.File]::Delete((Join-Path $stage $file))
    }
    [IO.File]::Delete((Join-Path $fixtureRoot 'Setup.exe'))
    [IO.File]::Delete((Join-Path $fixtureRoot 'Candidate.exe'))
    [IO.File]::Delete((Join-Path $fixtureRoot 'Fixture.cs'))
    [IO.Directory]::Delete($stage)
    [IO.Directory]::Delete($fixtureRoot)
}

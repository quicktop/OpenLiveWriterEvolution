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
    Write-Output 'Installer fixture and output collision checks passed.'
} finally {
    foreach ($file in @('WriterRust.exe','README.md','CHANGELOG.md','CHANGELOG.en.md','ROADMAP.md','license.txt','NOTICES.txt','ignored-user-data.txt')) {
        [IO.File]::Delete((Join-Path $stage $file))
    }
    [IO.File]::Delete((Join-Path $fixtureRoot 'Setup.exe'))
    [IO.File]::Delete((Join-Path $fixtureRoot 'Fixture.cs'))
    [IO.Directory]::Delete($stage)
    [IO.Directory]::Delete($fixtureRoot)
}

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\Use-Rust.ps1"
Push-Location "$PSScriptRoot\bridge"
try {
    cargo test --locked --offline
    if ($LASTEXITCODE) { throw 'Rust bridge tests failed' }
    cargo build --locked --offline --release --example olw_probe
    if ($LASTEXITCODE) { throw 'Probe build failed' }
    $probe = "target\$env:CARGO_BUILD_TARGET\release\examples\Probe.exe"
    & "$env:WINDIR\Microsoft.NET\Framework\v4.0.30319\csc.exe" /nologo /platform:x86 "/out:$probe" Probe.cs
    if ($LASTEXITCODE) { throw 'C# compilation failed' }
    & ".\$probe"
    if ($LASTEXITCODE) { throw 'Interop test failed' }
} finally {
    Pop-Location
}

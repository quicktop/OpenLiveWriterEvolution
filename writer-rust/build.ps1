$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    if (Test-Path '..\src\rust\Use-Rust.ps1') { . '..\src\rust\Use-Rust.ps1' }
    $env:CARGO_BUILD_TARGET = 'x86_64-pc-windows-msvc'
    npm.cmd ci --no-fund --no-audit
    if ($LASTEXITCODE) { throw 'npm ci failed' }
    npm.cmd test
    if ($LASTEXITCODE) { throw 'Editor tests failed' }
    npm.cmd run build
    if ($LASTEXITCODE) { throw 'Frontend build failed' }
    cargo test --release --locked
    if ($LASTEXITCODE) { throw 'Rust tests failed' }
    cargo build --release --locked
    if ($LASTEXITCODE) { throw 'Rust build failed' }
    & .\package.ps1
} finally { Pop-Location }

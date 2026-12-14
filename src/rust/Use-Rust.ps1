# Dot-source to use the isolated Writer developer toolchain for this process.
$rustRoot = Join-Path $env:LOCALAPPDATA 'OpenLiveWriterDev\Rust'
if (Test-Path "$rustRoot\cargo\bin\cargo.exe") {
    $env:RUSTUP_HOME = "$rustRoot\rustup"
    $env:CARGO_HOME = "$rustRoot\cargo"
    $env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
}
$env:CARGO_BUILD_TARGET = 'i686-pc-windows-msvc'

# Optional Rust modules for Writer on Windows

The .NET Framework application runs as x86. Its portable build does not require Rust by default. The independent x64 Tauri application in `writer-rust` has its own version, Cargo lockfile, data and output directories.

## Build

Use a Windows PowerShell session with Visual Studio C++ build tools, the Windows SDK and a Rust MSVC toolchain. The helper selects the isolated Writer toolchain when present. Otherwise it uses Cargo on PATH.

```powershell
. .\src\rust\Use-Rust.ps1
rustup target add i686-pc-windows-msvc
.\src\rust\Test-Bridge.ps1
$env:OLW_CONFIG = 'Release'
$env:OLW_RUST_MODULES = 'image'
.\build.ps1
```

Set `OLW_RUST_MODULES` to a comma-separated list of crate directories or `all`. The packaging step uses the locked Release DLL for each selected module, checks the PE machine type and adds dependency notices. If a requested DLL cannot be built, packaging stops. Remove the variable with `Remove-Item Env:OLW_RUST_MODULES` for the C# build. The script removes previously staged optional DLLs from the build output before each package. Keep personal posts and settings outside build and distribution directories.

For a single module, run `cargo test --locked --target i686-pc-windows-msvc` in its directory. To check the Rust interface for the separate desktop application, repeat with `--target x86_64-pc-windows-msvc`. The x86 DLLs cannot be loaded by the x64 application.

## Interop contract

Each module exposes a Rust library and a C ABI shared through [bridge](bridge/src/lib.rs). Use Cdecl and pointer-sized lengths. The caller keeps the input alive for the call, initializes a separate output buffer and releases it in a finally block through the same DLL. Do not free Rust memory with a .NET allocator. Keep panic unwinding enabled so the bridge can report failure.

An unavailable module can be detected before invoking an operation. Once a network write has started, a timeout or interop failure may mean that the server accepted it. Check the destination before retrying. Never replay an uncertain write through a different client. Use synthetic credentials and loopback servers for tests.

# Bundled WebP codec

`olw-libwebp-x86.dll` is built from [Google libwebp v1.6.0](https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz). The x86 DLL statically links libwebp, SharpYUV, and the Visual C++ runtime. Its only imported DLL is Windows' `KERNEL32.dll`.

Distribute `libwebp-COPYING.txt` and `libwebp-PATENTS.txt` beside the DLL. They are the upstream BSD-3-Clause license and patent grant from the same source archive.

| Artifact | SHA-256 |
| --- | --- |
| `libwebp-1.6.0.tar.gz` | `e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564` |
| `olw-libwebp-x86.dll` | `ea3d68a78b515751ade0eec8c286706fe57f7c1b2b1e2a268445eee2aa4bd159` |

Build the DLL from the unpacked archive in an x86 Visual Studio Native Tools Command Prompt. The bundled copy was built with MSVC 14.52.37025.

```cmd
nmake /nologo /f Makefile.vc CFG=release-static ARCH=x86 RTLIBCFG=static OBJDIR=output output\release-static\x86\lib\libwebp.lib
link /nologo /DLL /MACHINE:X86 /DYNAMICBASE /NXCOMPAT /SAFESEH /Brepro /OUT:olw-libwebp-x86.dll /EXPORT:WebPGetEncoderVersion /EXPORT:WebPGetDecoderVersion /EXPORT:WebPEncodeBGRA /EXPORT:WebPGetInfo /EXPORT:WebPDecodeBGRAInto /EXPORT:WebPFree output\release-static\x86\lib\libwebp.lib output\release-static\x86\lib\libsharpyuv.lib
dumpbin /headers /dependents /exports olw-libwebp-x86.dll
```

Copy the DLL and notices to the same output directory as `OpenLiveWriter.PostEditor.dll`. The codec works synchronously in a 32-bit process with no browser or network access. `Save` writes lossy WebP at quality 0–100 and preserves alpha. `Load` returns a caller-owned bitmap for a still WebP file. The bitmap API carries pixel data and dimensions.

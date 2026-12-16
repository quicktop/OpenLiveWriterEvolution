//! AVIF output through `ravif` (pure Rust rav1e, built without the `asm` feature).
//!
//! AVIF 輸出：使用 ravif（不含 nasm 組語），只負責編碼，不支援 AVIF 輸入。
//!
//! Resource limits / 資源限制:
//! - output is capped at `MAX_PIXELS` (enough for 3840x2160) because AV1 encoding needs
//!   several full-size planes and is much slower than PNG/JPEG/WebP;
//! - only one AVIF encode runs at a time (`GATE`), on top of the general picture gate, so
//!   a batch of AVIF pictures cannot multiply that memory;
//! - the BGRA buffer is converted to RGBA in place and consumed, never copied here.

use olw_image::Image;
use std::sync::Mutex;

/// Largest AVIF output, in pixels (4096x2048).
pub const MAX_PIXELS: u64 = 8_388_608;
/// rav1e speed preset: 1 is slowest/smallest, 10 fastest. Without `asm`/`threading` a
/// 3840x2160 picture took ~33 s at 7, ~31 s at 8, ~19 s at 9 (similar size) and ~13 s at 10
/// (+30 % size) on a desktop CPU, so 9 is the interactive compromise.
pub const SPEED: u8 = 9;

pub(super) static GATE: Mutex<()> = Mutex::new(());

/// `Ok` when a `width` x `height` picture may be encoded as AVIF.
pub fn check(width: u32, height: u32) -> Result<(), &'static str> {
    if width == 0 || height == 0 {
        return Err(super::error::INVALID_REQUEST);
    }
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(super::error::TOO_LARGE);
    }
    Ok(())
}

/// Encode a straight BGRA picture as an AVIF file. Fully opaque pictures are stored
/// without an alpha plane. `quality` is 1..=100 (validated by the caller).
pub fn encode(mut image: Image, quality: u8) -> Result<Vec<u8>, &'static str> {
    use rgb::FromSlice as _;

    check(image.width, image.height)?;
    let (width, height) = (image.width as usize, image.height as usize);
    let pixels = image.pixels.get_mut(..width * height * 4).ok_or(super::error::INVALID_REQUEST)?;
    for px in pixels.chunks_exact_mut(4) {
        px.swap(0, 2); // BGRA -> RGBA
    }
    let quality = f32::from(quality.clamp(1, 100));
    let encoder = ravif::Encoder::new()
        .with_quality(quality)
        .with_alpha_quality(quality)
        .with_speed(SPEED);

    let _gate = GATE.lock().unwrap_or_else(|e| e.into_inner());
    let rgba = ravif::Img::new(pixels.as_rgba(), width, height);
    // rav1e reports misuse by panicking; never let that unwind into the Tauri runtime.
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| encoder.encode_rgba(rgba)))
        .map_err(|_| super::error::ENCODE)?
        .map(|encoded| encoded.avif_file)
        .map_err(|_| super::error::ENCODE)
}

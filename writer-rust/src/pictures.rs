//! Picture processing for the editor: decode a data URL, scale it down, adjust brightness,
//! contrast and mirroring, composite an optional canvas-rendered overlay and re-encode as
//! PNG, JPEG, WebP or AVIF.
//!
//! 圖片處理：解碼 data URL、等比縮小（絕不放大）、調整亮度／對比與水平／垂直翻轉（見 `adjust`），
//! 合成前端 canvas 產生的透明遮罩，再輸出 PNG／JPEG／WebP／AVIF data URL。縮放、合成與編碼全部重用 `../src/rust/image`
//! （`olw_image`）的純 Rust API，這裡只負責解碼、驗證、資源限制與 Tauri 介面。
//!
//! Resource limits / 資源限制:
//! - data URL text is capped at `MAX_DATA_URL` bytes before base64 decoding;
//! - image dimensions are checked against `olw_image::MAX_SIDE` / `MAX_PIXELS` from the
//!   header *before* any pixel buffer is allocated;
//! - at most `concurrency()` pictures are processed at once, so a batch cannot exhaust memory;
//! - AVIF output is capped at `avif::MAX_PIXELS` and encoded one picture at a time.

mod adjust;
mod avif;
mod effects;
mod trim;
pub use effects::Effects;

use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::Engine as _;
use olw_image::{Format, Image, Job};
use serde::{Deserialize, Deserializer};
use std::sync::{Condvar, Mutex};

/// Largest accepted data URL (characters), about 48 MiB of binary data.
pub const MAX_DATA_URL: usize = 64 * 1024 * 1024;
/// Default quality when the request omits it.
pub const DEFAULT_QUALITY: u32 = 85;

/// Stable error codes returned to the front end.
pub mod error {
    /// The request itself is malformed (width 0, quality out of range…).
    pub const INVALID_REQUEST: &str = "invalid-request";
    /// `src` is not a usable base64 image data URL or cannot be decoded.
    pub const INVALID_SOURCE: &str = "invalid-source";
    /// `mask` is not a decodable image.
    pub const INVALID_MASK: &str = "invalid-mask";
    /// The source is not PNG, JPEG or WebP (or is an animated WebP).
    pub const UNSUPPORTED: &str = "unsupported-format";
    /// Input text or dimensions exceed the limits.
    pub const TOO_LARGE: &str = "too-large";
    /// The encoder failed.
    pub const ENCODE: &str = "encode-failed";
    /// The worker thread was lost.
    pub const FAILED: &str = "failed";
    /// The batch was cancelled before this picture was processed.
    pub const CANCELLED: &str = "cancelled";
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputFormat {
    #[default]
    Png,
    #[serde(alias = "jpg")]
    Jpeg,
    Webp,
    /// AV1 still image via `ravif`; output only (AVIF sources are not decoded).
    Avif,
}

impl OutputFormat {
    fn mime(self) -> &'static str {
        match self {
            OutputFormat::Png => "image/png",
            OutputFormat::Jpeg => "image/jpeg",
            OutputFormat::Webp => "image/webp",
            OutputFormat::Avif => "image/avif",
        }
    }

    /// The shared `olw_image` encoder, or `None` for AVIF (encoded by `avif`).
    fn codec(self) -> Option<Format> {
        match self {
            OutputFormat::Png => Some(Format::Png),
            OutputFormat::Jpeg => Some(Format::Jpeg),
            OutputFormat::Webp => Some(Format::Webp),
            OutputFormat::Avif => None,
        }
    }
}

/// `invoke('process_picture', { request: { src, width, format, quality, mask,
/// brightness, contrast, flipX, flipY, effects } })`. Tone, flips and effects filters are
/// applied after resizing and before the mask. The effects frame wraps the composite.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Source picture as a base64 data URL (PNG, JPEG or WebP; sniffed from the bytes).
    pub src: String,
    /// Maximum output width in pixels; never upscales. Omitted/null keeps the source width.
    #[serde(default)]
    pub width: Option<u32>,
    pub format: OutputFormat,
    /// 1..=100. Ignored by PNG but still validated.
    #[serde(default = "default_quality")]
    pub quality: u32,
    /// Optional transparent overlay (PNG data URL) at the full output size. A mask whose
    /// size differs is resampled to the output size.
    #[serde(default)]
    pub mask: Option<String>,
    /// -100..=100; CSS `brightness(1 + value/100)`.
    #[serde(default, deserialize_with = "nullable")]
    pub brightness: f64,
    /// -100..=100; CSS `contrast(1 + value/100)`.
    #[serde(default, deserialize_with = "nullable")]
    pub contrast: f64,
    /// Mirror left/right.
    #[serde(default, deserialize_with = "nullable")]
    pub flip_x: bool,
    /// Mirror top/bottom.
    #[serde(default, deserialize_with = "nullable")]
    pub flip_y: bool,
    /// Optional native effects. All controls are neutral at zero.
    #[serde(default)]
    pub effects: Option<Effects>,
}

fn default_quality() -> u32 {
    DEFAULT_QUALITY
}

/// Treat JSON `null` like an omitted field.
fn nullable<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(deserializer: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

/// Process one picture and return the encoded result as a data URL.
pub fn process(request: &Request) -> Result<String, &'static str> {
    let quality = u8::try_from(request.quality)
        .ok()
        .filter(|q| (1..=100).contains(q))
        .ok_or(error::INVALID_REQUEST)?;
    if request.width == Some(0) || !adjust::valid(request.brightness) || !adjust::valid(request.contrast) {
        return Err(error::INVALID_REQUEST);
    }

    let effects = request.effects.as_ref().cloned().unwrap_or_default();
    let border_color = effects.border_color().ok_or(error::INVALID_REQUEST)?;
    let source = decode_data_url(&request.src).map_err(|e| e.unwrap_or(error::INVALID_SOURCE))?;
    let bounds_width = request.width.unwrap_or(source.width).min(source.width);
    let (width, height) = olw_image::fit((source.width, source.height), (bounds_width, source.height));
    let (final_width, final_height) = effects.output_size(width, height);
    olw_image::check_size(final_width, final_height).map_err(map_error)?;
    if request.format == OutputFormat::Avif {
        // Refuse before resizing so an oversized AVIF request costs nothing more.
        avif::check(final_width, final_height)?;
    }

    // Resize without a background so tone and filters operate on the source alpha.
    let mut image = olw_image::render(&Job {
        source: source.view(),
        width,
        height,
        background: [0, 0, 0, 0],
        layers: Vec::new(),
    })
    .map_err(map_error)?;
    drop(source);

    if let Some(table) = adjust::lut(request.brightness, request.contrast) {
        adjust::tone(&mut image, &table);
    }
    adjust::flip(&mut image, request.flip_x, request.flip_y);
    effects.filter(&mut image);
    // Keep the existing JPEG compositing order unless the frame introduces new alpha.
    if request.format == OutputFormat::Jpeg && !effects.has_transparent_frame() {
        olw_image::flatten(&mut image, [255, 255, 255, 255]);
    }

    if let Some(mask) = request.mask.as_deref().filter(|m| !m.is_empty()) {
        let overlay = decode_data_url(mask).map_err(|e| e.filter(|&c| c == error::TOO_LARGE).unwrap_or(error::INVALID_MASK))?;
        let overlay = if (overlay.width, overlay.height) == (width, height) {
            overlay
        } else {
            olw_image::resize(&overlay.view(), width, height).map_err(map_error)?
        };
        overlay_onto(&mut image, &overlay);
    }

    let mut image = effects.frame(image, border_color);
    if request.format == OutputFormat::Jpeg && effects.has_transparent_frame() {
        olw_image::flatten(&mut image, [255, 255, 255, 255]);
    }

    let bytes = match request.format.codec() {
        Some(codec) => olw_image::encode(&image, codec, quality).map_err(map_error)?,
        None => avif::encode(image, quality)?,
    };
    let engine = base64::engine::general_purpose::STANDARD;
    let mut url = String::with_capacity(32 + bytes.len() * 4 / 3);
    url.push_str("data:");
    url.push_str(request.format.mime());
    url.push_str(";base64,");
    engine.encode_string(&bytes, &mut url);
    Ok(url)
}

/// Process many pictures in order; each item fails independently.
/// 批次處理：逐張處理，單張失敗不影響其他張。
pub fn process_batch(requests: &[Request]) -> Vec<Result<String, &'static str>> {
    process_batch_until(requests, || false)
}

/// Like [`process_batch`], but stops starting new pictures once `cancelled` returns true.
/// Already finished items keep their results; remaining items report [`error::CANCELLED`].
/// Source data URLs are never rewritten.
pub fn process_batch_until(requests: &[Request], cancelled: impl Fn() -> bool) -> Vec<Result<String, &'static str>> {
    let mut out = Vec::with_capacity(requests.len());
    for request in requests {
        if cancelled() {
            out.push(Err(error::CANCELLED));
            continue;
        }
        out.push(limited(|| process(request)));
    }
    out
}

/// Tauri command: `invoke('process_picture', { request })` → data URL string.
#[tauri::command]
pub async fn process_picture(request: Request) -> Result<String, &'static str> {
    tauri::async_runtime::spawn_blocking(move || limited(|| process(&request)))
        .await
        .map_err(|_| error::FAILED)?
}

/// Optional Tauri command: `invoke('process_pictures', { requests })` →
/// `[{ ok: dataUrl } | { error: code }]`, in request order.
#[tauri::command]
pub async fn process_pictures(requests: Vec<Request>) -> Result<Vec<serde_json::Value>, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        process_batch(&requests)
            .into_iter()
            .map(|r| match r {
                Ok(url) => serde_json::json!({ "ok": url }),
                Err(code) => serde_json::json!({ "error": code }),
            })
            .collect()
    })
    .await
    .map_err(|_| error::FAILED)
}

// ---- automatic white-edge trim -------------------------------------------------------------

/// `invoke('trim_picture', { request: { src, tolerance? } })`. `tolerance` (0..=64, default 12)
/// is the per-channel distance from white still treated as margin; transparent pixels are
/// always margin. 自動裁白邊請求。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimRequest {
    pub src: String,
    #[serde(default)]
    pub tolerance: Option<u8>,
}

/// Content bounds in source pixels (after EXIF orientation), with the decoded size so the
/// front end can turn them into crop fractions.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimBounds {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
    pub image_width: u32,
    pub image_height: u32,
}

/// Find the content inside white/transparent margins; `Ok(None)` when the picture is blank.
pub fn trim_bounds(request: &TrimRequest) -> Result<Option<TrimBounds>, &'static str> {
    let tolerance = request.tolerance.unwrap_or(trim::DEFAULT_TOLERANCE);
    if tolerance > trim::MAX_TOLERANCE {
        return Err(error::INVALID_REQUEST);
    }
    let image = decode_data_url(&request.src).map_err(|e| e.unwrap_or(error::INVALID_SOURCE))?;
    Ok(trim::bounds(&image.pixels, image.width, image.height, tolerance).map(|(x, y, width, height)| TrimBounds {
        x,
        y,
        width,
        height,
        image_width: image.width,
        image_height: image.height,
    }))
}

/// Tauri command: `invoke('trim_picture', { request })` → `{x,y,width,height,imageWidth,imageHeight}`
/// or `null` for a blank picture. Read-only; nothing is written.
#[tauri::command]
pub async fn trim_picture(request: TrimRequest) -> Result<Option<TrimBounds>, &'static str> {
    tauri::async_runtime::spawn_blocking(move || limited(|| trim_bounds(&request)))
        .await
        .map_err(|_| error::FAILED)?
}

// ---- concurrency gate -------------------------------------------------------------------

static RUNNING: Mutex<usize> = Mutex::new(0);
static SLOT_FREED: Condvar = Condvar::new();

/// How many pictures may be decoded at once (each can hold ~160 MB at the pixel limit).
pub fn concurrency() -> usize {
    std::thread::available_parallelism().map_or(2, |n| n.get() / 2).clamp(1, 4)
}

fn limited<T>(work: impl FnOnce() -> T) -> T {
    struct Slot;
    impl Drop for Slot {
        fn drop(&mut self) {
            let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
            *running -= 1;
            SLOT_FREED.notify_one();
        }
    }
    {
        let limit = concurrency();
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        while *running >= limit {
            running = SLOT_FREED.wait(running).unwrap_or_else(|e| e.into_inner());
        }
        *running += 1;
    }
    let _slot = Slot;
    work()
}

// ---- decoding -------------------------------------------------------------------------

fn map_error(error: olw_image::Error) -> &'static str {
    match error {
        olw_image::Error::InvalidRequest => error::INVALID_REQUEST,
        olw_image::Error::TooLarge => error::TOO_LARGE,
        olw_image::Error::Encode => error::ENCODE,
    }
}

/// `Err(None)` means "malformed input"; the caller supplies the source/mask code.
type DecodeResult = Result<Image, Option<&'static str>>;

fn decode_data_url(url: &str) -> DecodeResult {
    if url.len() > MAX_DATA_URL {
        return Err(Some(error::TOO_LARGE));
    }
    let rest = url.strip_prefix("data:").ok_or(None)?;
    let comma = rest.find(',').ok_or(None)?;
    let (meta, payload) = (&rest[..comma], &rest[comma + 1..]);
    if !meta.split(';').any(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return Err(None);
    }
    let engine = GeneralPurpose::new(
        &alphabet::STANDARD,
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
    );
    let compact: String;
    let payload = if payload.bytes().any(|b| b.is_ascii_whitespace()) {
        compact = payload.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        compact.as_str()
    } else {
        payload
    };
    let bytes = engine.decode(payload).map_err(|_| None)?;
    decode_bytes(&bytes)
}

fn decode_bytes(bytes: &[u8]) -> DecodeResult {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        decode_png(bytes)
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        decode_jpeg(bytes)
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        decode_webp(bytes)
    } else {
        Err(Some(error::UNSUPPORTED))
    }
}

fn checked(width: u32, height: u32) -> Result<(), Option<&'static str>> {
    olw_image::check_size(width, height).map_err(|e| Some(map_error(e)).filter(|_| e == olw_image::Error::TooLarge))
}

fn decode_png(bytes: &[u8]) -> DecodeResult {
    // IHDR is always the first chunk: check its size before the decoder reads further.
    if bytes.get(12..16) == Some(b"IHDR") {
        let be = |i: usize| u32::from_be_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
        if bytes.len() >= 24 {
            checked(be(16), be(20))?;
        }
    }
    let limits = png::Limits { bytes: (olw_image::MAX_PIXELS as usize) * 8 };
    let mut decoder = png::Decoder::new_with_limits(std::io::Cursor::new(bytes), limits);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| match e {
        png::DecodingError::LimitsExceeded => Some(error::TOO_LARGE),
        _ => None,
    })?;
    let (width, height) = (reader.info().width, reader.info().height);
    checked(width, height)?;
    let size = reader.output_buffer_size().ok_or(Some(error::TOO_LARGE))?;
    let mut buffer = vec![0u8; size];
    let pixels = {
        let frame = reader.next_frame(&mut buffer).map_err(|_| None)?;
        let data = &buffer[..frame.buffer_size()];
        let channels = match frame.color_type {
            png::ColorType::Grayscale => 1,
            png::ColorType::GrayscaleAlpha => 2,
            png::ColorType::Rgb => 3,
            png::ColorType::Rgba => 4,
            png::ColorType::Indexed => return Err(None),
        };
        if frame.bit_depth != png::BitDepth::Eight || frame.width != width || frame.height != height {
            return Err(None);
        }
        let row = width as usize * channels;
        let stride = frame.line_size;
        let mut pixels = Vec::with_capacity(width as usize * height as usize * 4);
        for y in 0..height as usize {
            let line = data.get(y * stride..y * stride + row).ok_or(None)?;
            for p in line.chunks_exact(channels) {
                pixels.extend_from_slice(&match channels {
                    1 => [p[0], p[0], p[0], 255],
                    2 => [p[0], p[0], p[0], p[1]],
                    3 => [p[2], p[1], p[0], 255],
                    _ => [p[2], p[1], p[0], p[3]],
                });
            }
        }
        pixels
    };
    drop(reader);
    drop(buffer);
    Ok(Image { width, height, pixels })
}

fn decode_jpeg(bytes: &[u8]) -> DecodeResult {
    let mut decoder = jpeg_decoder::Decoder::new(bytes);
    decoder.set_max_decoding_buffer_size(olw_image::MAX_PIXELS as usize * 4);
    decoder.read_info().map_err(|_| None)?;
    let info = decoder.info().ok_or(None)?;
    let (width, height) = (info.width as u32, info.height as u32);
    checked(width, height)?;
    let orientation = decoder.exif_data().map_or(1, exif_orientation);
    let data = decoder.decode().map_err(|_| None)?;
    let count = width as usize * height as usize;
    let mut pixels = Vec::with_capacity(count * 4);
    match info.pixel_format {
        jpeg_decoder::PixelFormat::L8 => {
            for &l in data.get(..count).ok_or(None)? {
                pixels.extend_from_slice(&[l, l, l, 255]);
            }
        }
        jpeg_decoder::PixelFormat::L16 => {
            for l in data.get(..count * 2).ok_or(None)?.chunks_exact(2) {
                pixels.extend_from_slice(&[l[0], l[0], l[0], 255]);
            }
        }
        jpeg_decoder::PixelFormat::RGB24 => {
            for p in data.get(..count * 3).ok_or(None)?.chunks_exact(3) {
                pixels.extend_from_slice(&[p[2], p[1], p[0], 255]);
            }
        }
        jpeg_decoder::PixelFormat::CMYK32 => {
            // Adobe CMYK JPEGs store inverted values; approximate like browsers do.
            for p in data.get(..count * 4).ok_or(None)?.chunks_exact(4) {
                let k = p[3] as u32;
                let c = |v: u8| (v as u32 * k / 255) as u8;
                pixels.extend_from_slice(&[c(p[2]), c(p[1]), c(p[0]), 255]);
            }
        }
    }
    drop(data);
    Ok(orient(Image { width, height, pixels }, orientation))
}

fn decode_webp(bytes: &[u8]) -> DecodeResult {
    let (mut width, mut height) = (0i32, 0i32);
    // SAFETY: `bytes` is a valid slice for the duration of each call; the decoded buffer
    // is allocated by libwebp, copied, and released with WebPFree exactly once.
    unsafe {
        if libwebp_sys::WebPGetInfo(bytes.as_ptr(), bytes.len(), &mut width, &mut height) == 0 {
            return Err(Some(error::UNSUPPORTED));
        }
        let (w, h) = (u32::try_from(width).map_err(|_| None)?, u32::try_from(height).map_err(|_| None)?);
        checked(w, h)?;
        let (mut dw, mut dh) = (0i32, 0i32);
        let output = libwebp_sys::WebPDecodeBGRA(bytes.as_ptr(), bytes.len(), &mut dw, &mut dh);
        if output.is_null() {
            // Animated WebP and other unsupported bitstreams fail here.
            return Err(Some(error::UNSUPPORTED));
        }
        let ok = (dw, dh) == (width, height);
        let pixels = if ok { std::slice::from_raw_parts(output, w as usize * h as usize * 4).to_vec() } else { Vec::new() };
        libwebp_sys::WebPFree(output.cast());
        if !ok {
            return Err(None);
        }
        Ok(Image { width: w, height: h, pixels })
    }
}

/// Read the EXIF Orientation tag (0x0112); 1 when absent or malformed.
fn exif_orientation(data: &[u8]) -> u16 {
    let tiff = data.strip_prefix(b"Exif\0\0").unwrap_or(data);
    let little = match tiff.get(..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => return 1,
    };
    let u16_at = |i: usize| {
        tiff.get(i..i + 2).map(|b| if little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) })
    };
    let u32_at = |i: usize| {
        tiff.get(i..i + 4).map(|b| {
            let a = [b[0], b[1], b[2], b[3]];
            if little { u32::from_le_bytes(a) } else { u32::from_be_bytes(a) }
        })
    };
    let Some(ifd) = u32_at(4).map(|o| o as usize) else { return 1 };
    let Some(count) = u16_at(ifd) else { return 1 };
    for n in 0..count.min(512) as usize {
        let entry = ifd + 2 + n * 12;
        if u16_at(entry) == Some(0x0112) && u16_at(entry + 2) == Some(3) {
            return u16_at(entry + 8).filter(|v| (1..=8).contains(v)).unwrap_or(1);
        }
    }
    1
}

/// Apply an EXIF orientation so the result matches how browsers display the JPEG.
fn orient(image: Image, orientation: u16) -> Image {
    if !(2..=8).contains(&orientation) {
        return image;
    }
    let (w, h) = (image.width as usize, image.height as usize);
    let swap = orientation >= 5;
    let (ow, oh) = if swap { (h, w) } else { (w, h) };
    let mut pixels = vec![0u8; image.pixels.len()];
    for dy in 0..oh {
        for dx in 0..ow {
            let (sx, sy) = match orientation {
                2 => (w - 1 - dx, dy),
                3 => (w - 1 - dx, h - 1 - dy),
                4 => (dx, h - 1 - dy),
                5 => (dy, dx),
                6 => (dy, h - 1 - dx),
                7 => (w - 1 - dy, h - 1 - dx),
                _ => (w - 1 - dy, dx),
            };
            let s = (sy * w + sx) * 4;
            let d = (dy * ow + dx) * 4;
            pixels[d..d + 4].copy_from_slice(&image.pixels[s..s + 4]);
        }
    }
    Image { width: ow as u32, height: oh as u32, pixels }
}

/// Source-over every overlay pixel using `olw_image::composite_mask`, one 1x1 mask per
/// visible pixel so the blend math is exactly the shared pipeline's.
fn overlay_onto(image: &mut Image, overlay: &Image) {
    const FULL: [u8; 1] = [255];
    for y in 0..overlay.height {
        for x in 0..overlay.width {
            let color = overlay.pixel(x, y);
            if color[3] == 0 {
                continue;
            }
            let mask = olw_image::Mask { x: x as i32, y: y as i32, width: 1, height: 1, coverage: &FULL };
            olw_image::composite_mask(image, &mask, color, 255);
        }
    }
}

#[cfg(test)]
#[path = "pictures_tests.rs"]
mod pictures_tests;

#[cfg(test)]
mod tests;

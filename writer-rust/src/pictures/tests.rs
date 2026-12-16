//! Tests for brightness, contrast, mirroring and AVIF output (no Tauri runtime, no files,
//! no network). 亮度／對比／翻轉與 AVIF 輸出的單元測試。

use super::*;

fn url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn bytes_of(data_url: &str) -> (String, Vec<u8>) {
    let (meta, payload) = data_url.split_once(',').unwrap();
    (meta.to_owned(), base64::engine::general_purpose::STANDARD.decode(payload).unwrap())
}

fn solid(width: u32, height: u32, bgra: [u8; 4]) -> Image {
    Image { width, height, pixels: bgra.repeat((width * height) as usize) }
}

fn png_url(image: &Image) -> String {
    url("image/png", &olw_image::encode(image, Format::Png, 100).unwrap())
}

fn request(src: String, format: OutputFormat) -> Request {
    Request { src, format, quality: 90, ..Default::default() }
}

fn decoded(data_url: &str) -> Image {
    decode_bytes(&bytes_of(data_url).1).unwrap()
}

const BLUE: [u8; 4] = [255, 0, 0, 255];
const RED: [u8; 4] = [0, 0, 255, 255];

/// 16x4: left half blue, right half red.
fn halves() -> Image {
    let mut image = solid(16, 4, BLUE);
    for px in image.pixels.chunks_exact_mut(4).enumerate().filter(|(i, _)| i % 16 >= 8).map(|(_, p)| p) {
        px.copy_from_slice(&RED);
    }
    image
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}

// ---- request contract -------------------------------------------------------------------

#[test]
fn pictures_adjust_request_deserializes_new_optional_fields() {
    let req: Request = serde_json::from_value(serde_json::json!({
        "src": "x", "format": "avif", "brightness": -25.5, "contrast": 40,
        "flipX": true, "flipY": false
    }))
    .unwrap();
    assert_eq!(req.format, OutputFormat::Avif);
    assert_eq!((req.brightness, req.contrast, req.flip_x, req.flip_y), (-25.5, 40.0, true, false));

    let req: Request = serde_json::from_value(serde_json::json!({
        "src": "x", "format": "png", "brightness": null, "contrast": null, "flipX": null, "flipY": null
    }))
    .unwrap();
    assert_eq!((req.brightness, req.contrast, req.flip_x, req.flip_y), (0.0, 0.0, false, false));

    let req: Request = serde_json::from_value(serde_json::json!({ "src": "x", "format": "webp" })).unwrap();
    assert_eq!((req.brightness, req.contrast, req.flip_x, req.flip_y), (0.0, 0.0, false, false));
    assert!(serde_json::from_value::<Request>(serde_json::json!({ "src": "x", "format": "png", "flipX": "yes" })).is_err());
}

#[test]
fn pictures_adjust_rejects_out_of_range_values() {
    let src = png_url(&solid(4, 4, BLUE));
    for (brightness, contrast) in [(100.5, 0.0), (-101.0, 0.0), (0.0, 1000.0), (0.0, -100.01), (f64::NAN, 0.0), (0.0, f64::INFINITY)] {
        let req = Request { brightness, contrast, ..request(src.clone(), OutputFormat::Png) };
        assert_eq!(process(&req), Err(error::INVALID_REQUEST), "{brightness} {contrast}");
    }
    for (brightness, contrast) in [(100.0, -100.0), (-100.0, 100.0), (0.5, -0.5)] {
        let req = Request { brightness, contrast, ..request(src.clone(), OutputFormat::Png) };
        assert!(process(&req).is_ok(), "{brightness} {contrast}");
    }
}

// ---- tone ------------------------------------------------------------------------------

#[test]
fn pictures_adjust_lut_matches_css_brightness_and_contrast() {
    assert!(adjust::lut(0.0, 0.0).is_none());
    let dark = adjust::lut(-100.0, 0.0).unwrap();
    assert!(dark.iter().all(|&v| v == 0));
    let bright = adjust::lut(100.0, 0.0).unwrap();
    assert_eq!((bright[0], bright[100], bright[127], bright[200]), (0, 200, 254, 255));
    let half = adjust::lut(-50.0, 0.0).unwrap();
    assert_eq!((half[200], half[255]), (100, 128));
    let flat = adjust::lut(0.0, -100.0).unwrap();
    assert!(flat.iter().all(|&v| v == 128));
    let steep = adjust::lut(0.0, 100.0).unwrap();
    assert_eq!((steep[0], steep[192], steep[255]), (0, 255, 255));
    assert!(steep[64] <= 1 && (127..=129).contains(&steep[128]));
    for table in [bright, half, steep, adjust::lut(30.0, -40.0).unwrap()] {
        assert!(table.windows(2).all(|w| w[0] <= w[1]), "monotonic");
    }
    // Brightness is applied before contrast, as in `filter: brightness() contrast()`.
    let both = adjust::lut(100.0, 100.0).unwrap();
    assert_eq!(both[100], adjust::lut(0.0, 100.0).unwrap()[200]);
}

#[test]
fn pictures_adjust_tone_keeps_alpha() {
    let mut image = solid(3, 1, [100, 50, 200, 7]);
    adjust::tone(&mut image, &adjust::lut(100.0, 0.0).unwrap());
    assert!(image.pixels.chunks_exact(4).all(|p| p == [200, 100, 255, 7]));
}

#[test]
fn pictures_brightness_is_applied_end_to_end() {
    let src = png_url(&solid(8, 8, [100, 100, 100, 255]));
    let req = Request { brightness: 50.0, ..request(src.clone(), OutputFormat::Png) };
    assert!(decoded(&process(&req).unwrap()).pixels.chunks_exact(4).all(|p| p == [150, 150, 150, 255]));
    let req = Request { contrast: -100.0, ..request(src, OutputFormat::Png) };
    assert!(decoded(&process(&req).unwrap()).pixels.chunks_exact(4).all(|p| p == [128, 128, 128, 255]));
}

// ---- flip ------------------------------------------------------------------------------

#[test]
fn pictures_adjust_flip_mirrors_in_place() {
    // 3x2: a b c / d e f, one distinct grey per pixel.
    let original = Image { width: 3, height: 2, pixels: (1..=6u8).flat_map(|v| [v, v, v, 255]).collect() };
    let order = |image: &Image| image.pixels.chunks_exact(4).map(|p| p[0]).collect::<Vec<_>>();

    let mut x = original.clone();
    adjust::flip(&mut x, true, false);
    assert_eq!(order(&x), [3, 2, 1, 6, 5, 4]);
    let mut y = original.clone();
    adjust::flip(&mut y, false, true);
    assert_eq!(order(&y), [4, 5, 6, 1, 2, 3]);
    let mut both = original.clone();
    adjust::flip(&mut both, true, true);
    assert_eq!(order(&both), [6, 5, 4, 3, 2, 1]);
    let mut none = original.clone();
    adjust::flip(&mut none, false, false);
    assert_eq!(none, original);

    let mut one = solid(1, 1, BLUE);
    adjust::flip(&mut one, true, true);
    assert_eq!(one, solid(1, 1, BLUE));
}

#[test]
fn pictures_flip_is_applied_end_to_end() {
    let src = png_url(&halves());
    let out = decoded(&process(&Request { flip_x: true, ..request(src.clone(), OutputFormat::Png) }).unwrap());
    assert_eq!((out.pixel(0, 0), out.pixel(15, 3)), (RED, BLUE));
    let out = decoded(&process(&Request { flip_y: true, ..request(src, OutputFormat::Png) }).unwrap());
    assert_eq!((out.pixel(0, 0), out.pixel(15, 3)), (BLUE, RED));
}

// ---- ordering against the mask and JPEG background ---------------------------------------

#[test]
fn pictures_adjustments_happen_before_the_mask() {
    let mut overlay = solid(16, 4, [0, 0, 0, 0]);
    overlay.pixels[..4].copy_from_slice(&[255, 255, 255, 255]); // white dot at (0, 0)
    let req = Request {
        flip_x: true,
        brightness: -100.0,
        mask: Some(png_url(&overlay)),
        ..request(png_url(&halves()), OutputFormat::Png)
    };
    let out = decoded(&process(&req).unwrap());
    // The mask is neither mirrored nor darkened; the picture under it is black.
    assert_eq!(out.pixel(0, 0), [255, 255, 255, 255]);
    assert_eq!(out.pixel(15, 0), [0, 0, 0, 255]);
    assert_eq!(out.pixel(1, 0), [0, 0, 0, 255]);
}

#[test]
fn pictures_jpeg_background_is_not_adjusted() {
    let src = png_url(&solid(16, 16, [0, 0, 0, 0]));
    let req = Request { brightness: -100.0, contrast: 100.0, ..request(src, OutputFormat::Jpeg) };
    let out = decoded(&process(&req).unwrap());
    assert!(out.pixels.chunks_exact(4).all(|p| p[0] > 245 && p[1] > 245 && p[2] > 245 && p[3] == 255));
}

#[test]
fn pictures_adjust_keeps_transparency_for_png() {
    let src = png_url(&solid(8, 8, [10, 20, 30, 0]));
    let req = Request { brightness: 80.0, flip_x: true, flip_y: true, ..request(src, OutputFormat::Png) };
    assert!(decoded(&process(&req).unwrap()).pixels.chunks_exact(4).all(|p| p[3] == 0));
}

// ---- AVIF ------------------------------------------------------------------------------

#[test]
fn pictures_avif_output_is_an_avif_file() {
    for (width, height) in [(32, 24), (7, 5), (1, 1)] {
        let src = png_url(&solid(width, height, [40, 120, 200, 255]));
        let out = process(&request(src, OutputFormat::Avif)).unwrap();
        let (meta, bytes) = bytes_of(&out);
        assert_eq!(meta, "data:image/avif;base64");
        assert_eq!(&bytes[4..12], b"ftypavif", "{width}x{height}");
        assert!(contains(&bytes, b"av01"), "AV1 item");
    }
}

#[test]
fn pictures_avif_keeps_alpha_only_when_needed() {
    const ALPHA: &[u8] = b"auxiliary:alpha";
    let opaque = process(&request(png_url(&solid(16, 16, BLUE)), OutputFormat::Avif)).unwrap();
    assert!(!contains(&bytes_of(&opaque).1, ALPHA));
    let mut picture = solid(16, 16, BLUE);
    for px in picture.pixels.chunks_exact_mut(4).step_by(3) {
        px[3] = 0;
    }
    let transparent = process(&request(png_url(&picture), OutputFormat::Avif)).unwrap();
    assert!(contains(&bytes_of(&transparent).1, ALPHA));
}

#[test]
fn pictures_avif_quality_changes_size() {
    let mut picture = solid(48, 32, [0, 0, 0, 255]);
    for (i, px) in picture.pixels.chunks_exact_mut(4).enumerate() {
        px[..3].copy_from_slice(&[(i * 7) as u8, (i * 13) as u8, (i / 48 * 8) as u8]);
    }
    let src = png_url(&picture);
    let low = process(&Request { quality: 10, ..request(src.clone(), OutputFormat::Avif) }).unwrap();
    let high = process(&Request { quality: 95, ..request(src, OutputFormat::Avif) }).unwrap();
    assert!(low.len() < high.len(), "{} < {}", low.len(), high.len());
}

#[test]
fn pictures_avif_accepts_adjustments_and_mask() {
    let mut overlay = solid(8, 2, [0, 0, 0, 0]);
    overlay.pixels[..4].copy_from_slice(&RED);
    let req = Request {
        width: Some(8),
        brightness: 20.0,
        contrast: -10.0,
        flip_x: true,
        flip_y: true,
        mask: Some(png_url(&overlay)),
        ..request(png_url(&halves()), OutputFormat::Avif)
    };
    assert!(process(&req).unwrap().starts_with("data:image/avif;base64,"));
}

#[test]
fn pictures_avif_size_is_bounded() {
    assert_eq!(avif::check(4096, 2048), Ok(()));
    assert_eq!(avif::check(3840, 2160), Ok(()));
    assert_eq!(avif::check(4097, 2048), Err(error::TOO_LARGE));
    assert_eq!(avif::check(16384, 1024), Err(error::TOO_LARGE));
    assert_eq!(avif::check(0, 10), Err(error::INVALID_REQUEST));
    assert_eq!(avif::encode(solid(4097, 2048, BLUE), 80), Err(error::TOO_LARGE));

    // Rejected after reading the header, before resizing or encoding; a width limit
    // that brings the output under the cap is accepted by the check.
    let big = png_url(&solid(4100, 2100, BLUE));
    assert_eq!(process(&request(big.clone(), OutputFormat::Avif)), Err(error::TOO_LARGE));
    assert!(process(&request(big, OutputFormat::Png)).is_ok(), "other formats keep the general limit");
}

#[test]
fn pictures_avif_concurrent_calls_release_the_avif_gate() {
    // Calls `process` directly: the shared `limited` counter is asserted by another test.
    let good = Request { width: Some(8), ..request(png_url(&halves()), OutputFormat::Avif) };
    assert_eq!(process(&request("data:,".into(), OutputFormat::Avif)), Err(error::INVALID_SOURCE));
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let req = good.clone();
            std::thread::spawn(move || process(&req))
        })
        .collect();
    for handle in handles {
        assert!(handle.join().unwrap().is_ok());
    }
    // Other tests may be encoding right now, so only check the gate is still usable.
    assert!(!avif::GATE.is_poisoned());
}

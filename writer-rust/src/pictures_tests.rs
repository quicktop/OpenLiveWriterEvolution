//! Isolated tests for `pictures` (no Tauri runtime, no files, no network).

use super::*;

fn url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn bytes_of(data_url: &str) -> (String, Vec<u8>) {
    let (meta, payload) = data_url.split_once(',').unwrap();
    (meta.to_owned(), base64::engine::general_purpose::STANDARD.decode(payload).unwrap())
}

/// Straight BGRA gradient with the given alpha.
fn gradient(width: u32, height: u32, alpha: u8) -> Image {
    let mut pixels = Vec::new();
    for y in 0..height {
        for x in 0..width {
            pixels.extend_from_slice(&[(x * 255 / width) as u8, (y * 255 / height) as u8, 90, alpha]);
        }
    }
    Image { width, height, pixels }
}

fn solid(width: u32, height: u32, bgra: [u8; 4]) -> Image {
    Image { width, height, pixels: bgra.repeat((width * height) as usize) }
}

fn png_url(image: &Image) -> String {
    url("image/png", &olw_image::encode(image, Format::Png, 100).unwrap())
}

fn request(src: String, width: Option<u32>, format: OutputFormat) -> Request {
    Request { src, width, format, quality: 90, mask: None, ..Default::default() }
}

fn decoded(data_url: &str) -> Image {
    let (_, bytes) = bytes_of(data_url);
    decode_bytes(&bytes).unwrap()
}

fn with_effects(source: &Image, effects: serde_json::Value) -> Request {
    serde_json::from_value(serde_json::json!({
        "src": png_url(source), "format": "png", "effects": effects,
    })).unwrap()
}

#[test]
fn effects_defaults_produce_identical_bytes_and_invalid_settings_fail() {
    let image = gradient(12, 10, 127);
    let baseline = process(&with_effects(&image, serde_json::Value::Null)).unwrap();
    assert_eq!(process(&with_effects(&image, serde_json::json!({}))).unwrap(), baseline);
    for effects in [
        serde_json::json!({"blur": 25}),
        serde_json::json!({"sharpen": 101}),
        serde_json::json!({"saturation": -101}),
        serde_json::json!({"border": 65}),
        serde_json::json!({"radius": 129}),
        serde_json::json!({"shadow": 33}),
        serde_json::json!({"color": "#é0000"}),
    ] {
        assert_eq!(process(&with_effects(&image, effects)), Err(error::INVALID_REQUEST));
    }
}

#[test]
fn effects_blur_weights_alpha_and_sharpen_preserves_alpha() {
    let mut image = solid(3, 1, [0, 0, 0, 0]);
    image.pixels[4..8].copy_from_slice(&[0, 0, 255, 255]);
    let blur = decoded(&process(&with_effects(&image, serde_json::json!({"blur": 1}))).unwrap());
    assert_eq!(blur.pixel(1, 0), [0, 0, 255, 85]);
    assert_eq!(blur.pixel(0, 0), [0, 0, 255, 128]);

    let mut image = solid(3, 1, [60, 60, 60, 200]);
    image.pixels[4..8].copy_from_slice(&[150, 150, 150, 200]);
    let sharp = decoded(&process(&with_effects(&image, serde_json::json!({"sharpen": 100}))).unwrap());
    assert_eq!(sharp.pixel(1, 0), [210, 210, 210, 200]);
}

#[test]
fn effects_frame_preserves_overlay_position_and_saturation_applies_to_source() {
    let image = solid(12, 12, [0, 0, 255, 255]);
    let mut overlay = solid(12, 12, [0, 0, 0, 0]);
    let dot = (6 * 12 + 6) * 4;
    overlay.pixels[dot..dot + 4].copy_from_slice(&[0, 255, 255, 255]);
    let mut request = with_effects(&image, serde_json::json!({
        "saturation": -100, "border": 1, "radius": 4, "shadow": 2, "color": "#123456"
    }));
    request.mask = Some(png_url(&overlay));
    let output = decoded(&process(&request).unwrap());
    assert_eq!((output.width, output.height), (18, 18));
    assert_eq!(output.pixel(0, 0)[3], 0);
    assert_eq!(output.pixel(8, 2), [0x56, 0x34, 0x12, 255]);
    assert_eq!(output.pixel(7, 8), [54, 54, 54, 255]);
    assert_eq!(output.pixel(8, 8), [0, 255, 255, 255]);
    assert!((1..128).contains(&output.pixel(8, 15)[3]));
}

#[test]
fn pictures_downscale_keeps_aspect_and_never_upscales() {
    let src = png_url(&gradient(400, 200, 255));
    let small = decoded(&process(&request(src.clone(), Some(100), OutputFormat::Png)).unwrap());
    assert_eq!((small.width, small.height), (100, 50));
    let same = decoded(&process(&request(src.clone(), Some(4000), OutputFormat::Png)).unwrap());
    assert_eq!((same.width, same.height), (400, 200));
    let original = decoded(&process(&request(src, None, OutputFormat::Png)).unwrap());
    assert_eq!((original.width, original.height), (400, 200));
}

#[test]
fn pictures_outputs_each_format_with_matching_mime() {
    let src = png_url(&gradient(64, 48, 255));
    for (format, mime, magic) in [
        (OutputFormat::Png, "data:image/png;base64", &b"\x89PNG"[..]),
        (OutputFormat::Jpeg, "data:image/jpeg;base64", &[0xff, 0xd8, 0xff][..]),
        (OutputFormat::Webp, "data:image/webp;base64", &b"RIFF"[..]),
    ] {
        let out = process(&request(src.clone(), Some(32), format)).unwrap();
        let (meta, bytes) = bytes_of(&out);
        assert_eq!(meta, mime);
        assert!(bytes.starts_with(magic), "{format:?}");
        let image = decode_bytes(&bytes).unwrap();
        assert_eq!((image.width, image.height), (32, 24));
    }
}

#[test]
fn pictures_quality_changes_jpeg_and_webp_size() {
    let src = png_url(&gradient(160, 120, 255));
    for format in [OutputFormat::Jpeg, OutputFormat::Webp] {
        let mut low = request(src.clone(), None, format);
        low.quality = 10;
        let mut high = low.clone();
        high.quality = 95;
        assert!(process(&low).unwrap().len() < process(&high).unwrap().len(), "{format:?}");
    }
}

#[test]
fn pictures_jpeg_flattens_transparency_onto_white() {
    let src = png_url(&solid(16, 16, [0, 0, 0, 0]));
    let out = decoded(&process(&request(src, None, OutputFormat::Jpeg)).unwrap());
    assert!(out.pixels.chunks_exact(4).all(|p| p[0] > 245 && p[1] > 245 && p[2] > 245 && p[3] == 255));
}

#[test]
fn pictures_png_and_webp_keep_transparency() {
    let src = png_url(&solid(8, 8, [10, 20, 30, 0]));
    for format in [OutputFormat::Png, OutputFormat::Webp] {
        let out = decoded(&process(&request(src.clone(), None, format)).unwrap());
        assert!(out.pixels.chunks_exact(4).all(|p| p[3] == 0), "{format:?}");
    }
}

#[test]
fn pictures_mask_is_composited_over_the_resized_picture() {
    let src = png_url(&solid(200, 100, [255, 0, 0, 255])); // blue
    let mut overlay = solid(50, 25, [0, 0, 0, 0]);
    // Opaque red top-left pixel, half-transparent white at (1, 0).
    overlay.pixels[..4].copy_from_slice(&[0, 0, 255, 255]);
    overlay.pixels[4..8].copy_from_slice(&[255, 255, 255, 128]);
    let mut req = request(src, Some(50), OutputFormat::Png);
    req.mask = Some(png_url(&overlay));
    let out = decoded(&process(&req).unwrap());
    assert_eq!((out.width, out.height), (50, 25));
    assert_eq!(out.pixel(0, 0), [0, 0, 255, 255]);
    let half = out.pixel(1, 0);
    assert_eq!(half[0], 255);
    assert!((half[1] as i32 - 128).abs() <= 1, "{half:?}");
    assert_eq!(out.pixel(2, 0), [255, 0, 0, 255]);
}

#[test]
fn pictures_mask_of_another_size_is_resampled() {
    let src = png_url(&solid(40, 20, [255, 255, 255, 255]));
    let mut req = request(src, Some(20), OutputFormat::Png);
    req.mask = Some(png_url(&solid(40, 20, [0, 0, 0, 255])));
    let out = decoded(&process(&req).unwrap());
    assert_eq!((out.width, out.height), (20, 10));
    assert!(out.pixels.chunks_exact(4).all(|p| p == [0, 0, 0, 255]));
}

#[test]
fn pictures_empty_mask_is_ignored_and_bad_mask_is_reported() {
    let src = png_url(&solid(4, 4, [1, 2, 3, 255]));
    let mut req = request(src, None, OutputFormat::Png);
    req.mask = Some(String::new());
    assert!(process(&req).is_ok());
    req.mask = Some("data:image/png;base64,AAAA".into());
    assert_eq!(process(&req), Err(error::INVALID_MASK));
}

#[test]
fn pictures_accepts_jpeg_and_webp_sources() {
    let image = gradient(30, 20, 255);
    for (mime, format) in [("image/jpeg", Format::Jpeg), ("image/webp", Format::Webp)] {
        let src = url(mime, &olw_image::encode(&image, format, 90).unwrap());
        let out = decoded(&process(&request(src, Some(15), OutputFormat::Png)).unwrap());
        assert_eq!((out.width, out.height), (15, 10), "{mime}");
    }
}

#[test]
fn pictures_mime_is_sniffed_not_trusted() {
    let bytes = olw_image::encode(&gradient(10, 10, 255), Format::Png, 100).unwrap();
    let src = url("image/jpeg", &bytes);
    assert!(process(&request(src, None, OutputFormat::Png)).is_ok());
}

#[test]
fn pictures_rejects_bad_requests() {
    let src = png_url(&solid(4, 4, [0, 0, 0, 255]));
    assert_eq!(process(&request(src.clone(), Some(0), OutputFormat::Png)), Err(error::INVALID_REQUEST));
    for quality in [0, 101, 1000] {
        let mut req = request(src.clone(), None, OutputFormat::Jpeg);
        req.quality = quality;
        assert_eq!(process(&req), Err(error::INVALID_REQUEST), "{quality}");
    }
    for bad in ["", "not a url", "data:image/png,plain", "data:image/png;base64,***"] {
        assert_eq!(process(&request(bad.into(), None, OutputFormat::Png)), Err(error::INVALID_SOURCE), "{bad}");
    }
    let gif = url("image/gif", b"GIF89a\x01\x00\x01\x00\x00\x00\x00;");
    assert_eq!(process(&request(gif, None, OutputFormat::Png)), Err(error::UNSUPPORTED));
}

#[test]
fn pictures_rejects_huge_headers_before_allocating() {
    // A PNG header claiming 20000x20000 with no pixel data.
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, 20000, 20000);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let writer = encoder.write_header().unwrap();
        std::mem::forget(writer); // skip finish(): only IHDR is written
    }
    let src = url("image/png", &bytes);
    assert_eq!(process(&request(src, Some(10), OutputFormat::Png)), Err(error::TOO_LARGE));
}

#[test]
fn pictures_rejects_oversized_data_urls() {
    let src = format!("data:image/png;base64,{}", "A".repeat(MAX_DATA_URL));
    assert_eq!(process(&request(src, None, OutputFormat::Png)), Err(error::TOO_LARGE));
}

#[test]
fn pictures_request_deserializes_from_front_end_json() {
    let req: Request = serde_json::from_value(serde_json::json!({
        "src": "data:image/png;base64,AA==", "width": 800, "format": "jpg", "quality": 70, "mask": null
    }))
    .unwrap();
    assert_eq!((req.width, req.format, req.quality, req.mask), (Some(800), OutputFormat::Jpeg, 70, None));
    let req: Request = serde_json::from_value(serde_json::json!({ "src": "x", "format": "webp" })).unwrap();
    assert_eq!((req.width, req.quality), (None, DEFAULT_QUALITY));
    assert!(serde_json::from_value::<Request>(serde_json::json!({ "src": "x", "format": "gif" })).is_err());
}

#[test]
fn pictures_batch_reports_each_item_independently() {
    let good = request(png_url(&solid(6, 3, [9, 9, 9, 255])), Some(2), OutputFormat::Webp);
    let bad = request("data:,".into(), None, OutputFormat::Png);
    let results = process_batch(&[good.clone(), bad, good]);
    assert_eq!(results.len(), 3);
    assert!(results[0].as_ref().unwrap().starts_with("data:image/webp;base64,"));
    assert_eq!(results[1], Err(error::INVALID_SOURCE));
    assert!(results[2].is_ok());
}

#[test]
fn pictures_batch_compresses_synthetic_images_to_the_requested_width() {
    let sources = [
        png_url(&gradient(80, 40, 255)),
        png_url(&solid(64, 64, [20, 40, 80, 255])),
        png_url(&gradient(48, 96, 255)),
    ];
    let originals = sources.clone();
    let requests: Vec<_> = sources
        .iter()
        .cloned()
        .map(|src| request(src, Some(16), OutputFormat::Jpeg))
        .collect();
    let results = process_batch(&requests);
    assert_eq!(results.len(), 3);
    for result in &results {
        let out = decoded(result.as_ref().unwrap());
        assert_eq!(out.width, 16);
        assert!(result.as_ref().unwrap().starts_with("data:image/jpeg;base64,"));
    }
    for (request, original) in requests.iter().zip(originals.iter()) {
        assert_eq!(&request.src, original, "compression must not rewrite the source data URL");
    }
}

#[test]
fn pictures_batch_watermark_mask_is_applied_to_each_synthetic_image() {
    let mut overlay = solid(16, 8, [0, 0, 0, 0]);
    overlay.pixels[..4].copy_from_slice(&[0, 0, 255, 255]);
    let mask = png_url(&overlay);
    let requests: Vec<_> = [
        png_url(&solid(32, 16, [255, 0, 0, 255])),
        png_url(&solid(16, 8, [0, 255, 0, 255])),
    ]
    .into_iter()
    .map(|src| {
        let mut req = request(src, Some(16), OutputFormat::Png);
        req.mask = Some(mask.clone());
        req
    })
    .collect();
    let results = process_batch(&requests);
    for result in results {
        let out = decoded(&result.unwrap());
        assert_eq!((out.width, out.height), (16, 8));
        assert_eq!(out.pixel(0, 0), [0, 0, 255, 255], "watermark pixel");
    }
}

#[test]
fn pictures_failed_item_keeps_the_original_source_and_releases_the_gate() {
    let src = png_url(&solid(8, 8, [1, 2, 3, 255]));
    let original = src.clone();
    let bad = request("data:,".into(), None, OutputFormat::Png);
    let good = request(src.clone(), Some(4), OutputFormat::Png);
    let results = process_batch(&[bad, good]);
    assert_eq!(results[0], Err(error::INVALID_SOURCE));
    assert!(results[1].is_ok());
    assert_eq!(src, original);
    assert_eq!(*RUNNING.lock().unwrap(), 0, "failed and successful work both release the decode slot");
}

#[test]
fn pictures_batch_cancel_stops_remaining_work_and_keeps_originals() {
    let first = request(png_url(&solid(12, 6, [9, 8, 7, 255])), Some(6), OutputFormat::Png);
    let second = request(png_url(&solid(10, 10, [1, 1, 1, 255])), Some(5), OutputFormat::Jpeg);
    let originals = [first.src.clone(), second.src.clone()];
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let results = process_batch_until(&[first, second], || {
        let already = cancel.swap(true, std::sync::atomic::Ordering::SeqCst);
        already
    });
    assert!(results[0].as_ref().unwrap().starts_with("data:image/png;base64,"));
    assert_eq!(results[1], Err(error::CANCELLED));
    assert_eq!(originals[1], png_url(&solid(10, 10, [1, 1, 1, 255])));
    assert_eq!(*RUNNING.lock().unwrap(), 0);
}

#[test]
fn pictures_concurrent_calls_respect_the_gate() {
    let src = png_url(&gradient(120, 80, 255));
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let req = request(src.clone(), Some(60), OutputFormat::Jpeg);
            std::thread::spawn(move || limited(|| process(&req)))
        })
        .collect();
    for handle in handles {
        assert!(handle.join().unwrap().is_ok());
    }
    assert_eq!(*RUNNING.lock().unwrap(), 0);
}

#[test]
fn pictures_exif_orientation_is_parsed_and_applied() {
    // Little-endian TIFF, one IFD entry: Orientation (0x0112), SHORT, count 1, value 6.
    let mut tiff = b"Exif\0\0II*\0\x08\0\0\0\x01\0".to_vec();
    tiff.extend_from_slice(&[0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
    assert_eq!(exif_orientation(&tiff), 6);
    assert_eq!(exif_orientation(&tiff[6..]), 6);
    assert_eq!(exif_orientation(b"junk"), 1);

    // 2x1 image: A B. Rotating 90° clockwise gives a 1x2 column A over B.
    let a = [1, 0, 0, 255];
    let b = [2, 0, 0, 255];
    let image = Image { width: 2, height: 1, pixels: [a, b].concat() };
    let cw = orient(image.clone(), 6);
    assert_eq!((cw.width, cw.height), (1, 2));
    assert_eq!((cw.pixel(0, 0), cw.pixel(0, 1)), (a, b));
    let ccw = orient(image.clone(), 8);
    assert_eq!((ccw.pixel(0, 0), ccw.pixel(0, 1)), (b, a));
    let mirrored = orient(image.clone(), 2);
    assert_eq!((mirrored.pixel(0, 0), mirrored.pixel(1, 0)), (b, a));
    assert_eq!(orient(image.clone(), 1), image);
}

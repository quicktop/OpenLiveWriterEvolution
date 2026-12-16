//! Automatic white-edge trim: find the content inside white (or transparent) margins.
//! The editor turns the bounds into its crop rectangle, so the trim stays reversible.
//!
//! 自動裁白邊：找出白色或透明邊框內的內容範圍；前端把結果寫入裁切，因此可復原。

/// Default per-channel distance from pure white still treated as background.
pub const DEFAULT_TOLERANCE: u8 = 12;
/// Largest accepted tolerance (a larger value would eat into light content).
pub const MAX_TOLERANCE: u8 = 64;

/// A pixel (4 bytes, BGRA or RGBA) is background when nearly transparent or nearly white.
fn background(pixel: &[u8], tolerance: u8) -> bool {
    let floor = 255 - tolerance;
    pixel[3] <= 8 || pixel[..3].iter().all(|&c| c >= floor)
}

/// Content bounds `(x, y, width, height)` of a 4-byte-per-pixel buffer, or `None` when every
/// pixel is background (or the buffer is too short for the dimensions).
pub fn bounds(pixels: &[u8], width: u32, height: u32, tolerance: u8) -> Option<(u32, u32, u32, u32)> {
    let (w, h) = (width as usize, height as usize);
    if w == 0 || h == 0 || pixels.len() < w * h * 4 {
        return None;
    }
    let at = |x: usize, y: usize| &pixels[(y * w + x) * 4..(y * w + x) * 4 + 4];
    let row = |y: usize| (0..w).any(|x| !background(at(x, y), tolerance));
    let top = (0..h).find(|&y| row(y))?;
    let bottom = (top..h).rev().find(|&y| row(y))?;
    let column = |x: usize| (top..=bottom).any(|y| !background(at(x, y), tolerance));
    let left = (0..w).find(|&x| column(x))?;
    let right = (left..w).rev().find(|&x| column(x))?;
    Some((left as u32, top as u32, (right - left + 1) as u32, (bottom - top + 1) as u32))
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [u8; 4] = [255, 255, 255, 255];
    const CLEAR: [u8; 4] = [10, 20, 30, 0];
    const INK: [u8; 4] = [40, 40, 40, 255];

    fn canvas(width: u32, height: u32, fill: [u8; 4]) -> Vec<u8> {
        fill.repeat((width * height) as usize)
    }

    fn put(pixels: &mut [u8], width: u32, x: u32, y: u32, color: [u8; 4]) {
        let i = ((y * width + x) * 4) as usize;
        pixels[i..i + 4].copy_from_slice(&color);
    }

    #[test]
    fn picture_trim_finds_content_inside_white_margins() {
        let mut pixels = canvas(10, 8, WHITE);
        put(&mut pixels, 10, 2, 3, INK);
        put(&mut pixels, 10, 6, 5, INK);
        assert_eq!(bounds(&pixels, 10, 8, DEFAULT_TOLERANCE), Some((2, 3, 5, 3)));
    }

    #[test]
    fn picture_trim_treats_transparent_and_near_white_as_background() {
        let mut pixels = canvas(6, 6, CLEAR);
        put(&mut pixels, 6, 0, 0, [250, 248, 252, 255]);
        put(&mut pixels, 6, 4, 2, INK);
        assert_eq!(bounds(&pixels, 6, 6, DEFAULT_TOLERANCE), Some((4, 2, 1, 1)));
        // With no tolerance the off-white corner counts as content.
        assert_eq!(bounds(&pixels, 6, 6, 0), Some((0, 0, 5, 3)));
    }

    #[test]
    fn picture_trim_handles_blank_full_and_malformed_input() {
        assert_eq!(bounds(&canvas(4, 4, WHITE), 4, 4, DEFAULT_TOLERANCE), None);
        assert_eq!(bounds(&canvas(4, 4, INK), 4, 4, DEFAULT_TOLERANCE), Some((0, 0, 4, 4)));
        assert_eq!(bounds(&[0; 8], 4, 4, DEFAULT_TOLERANCE), None);
        assert_eq!(bounds(&[], 0, 0, DEFAULT_TOLERANCE), None);
    }

    #[test]
    fn picture_trim_request_decodes_a_png_data_url() {
        use base64::Engine as _;
        let mut pixels = canvas(12, 9, WHITE);
        put(&mut pixels, 12, 3, 1, INK);
        put(&mut pixels, 12, 8, 7, INK);
        let image = olw_image::Image { width: 12, height: 9, pixels };
        let png = olw_image::encode(&image, olw_image::Format::Png, 100).unwrap();
        let src = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png));
        let found = super::super::trim_bounds(&super::super::TrimRequest { src: src.clone(), tolerance: None }).unwrap();
        assert_eq!(
            found,
            Some(super::super::TrimBounds { x: 3, y: 1, width: 6, height: 7, image_width: 12, image_height: 9 })
        );
        let invalid = super::super::trim_bounds(&super::super::TrimRequest { src, tolerance: Some(MAX_TOLERANCE + 1) });
        assert_eq!(invalid, Err(super::super::error::INVALID_REQUEST));
        let bad = super::super::trim_bounds(&super::super::TrimRequest { src: "data:image/png;base64,AAAA".into(), tolerance: None });
        assert!(bad.is_err());
    }
}

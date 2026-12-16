//! Tone and orientation adjustments applied to the resized picture before the mask.
//!
//! 亮度／對比與水平、垂直翻轉，在縮放之後、合成遮罩之前套用，全部就地修改，不另配置像素緩衝區。
//!
//! The math matches the CSS preview `filter: brightness(1 + b/100) contrast(1 + c/100)`
//! (brightness first, each step clamped to 0..=255) and `transform: scale(±1, ±1)`, so the
//! front end can preview with plain CSS:
//! - brightness `b` in `-100..=100`: every colour channel is multiplied by `1 + b/100`
//!   (`-100` is black, `100` doubles);
//! - contrast `c` in `-100..=100`: `(v - 0.5) * (1 + c/100) + 0.5` on `0..=1` values
//!   (`-100` is flat 50 % grey, `100` doubles the slope).
//!
//! Alpha is never changed. Pixels are straight BGRA (`olw_image::Image`).

use olw_image::Image;

/// Largest magnitude accepted for brightness and contrast.
pub const RANGE: f64 = 100.0;

/// `true` when `value` is a finite number inside `-RANGE..=RANGE`.
pub fn valid(value: f64) -> bool {
    value.is_finite() && (-RANGE..=RANGE).contains(&value)
}

/// Lookup table for one colour channel, or `None` when both adjustments are neutral.
pub fn lut(brightness: f64, contrast: f64) -> Option<[u8; 256]> {
    if brightness == 0.0 && contrast == 0.0 {
        return None;
    }
    let b = 1.0 + brightness / RANGE;
    let c = 1.0 + contrast / RANGE;
    let mut table = [0u8; 256];
    for (v, out) in table.iter_mut().enumerate() {
        let lit = (v as f64 / 255.0 * b).clamp(0.0, 1.0);
        let toned = ((lit - 0.5) * c + 0.5).clamp(0.0, 1.0);
        *out = (toned * 255.0).round() as u8;
    }
    Some(table)
}

/// Map the B, G and R channels through `table`; alpha is left untouched.
pub fn tone(image: &mut Image, table: &[u8; 256]) {
    for px in image.pixels.chunks_exact_mut(4) {
        px[0] = table[px[0] as usize];
        px[1] = table[px[1] as usize];
        px[2] = table[px[2] as usize];
    }
}

/// Mirror in place: `x` swaps left/right, `y` swaps top/bottom.
pub fn flip(image: &mut Image, x: bool, y: bool) {
    let row = image.width as usize * 4;
    let height = image.height as usize;
    if row == 0 || height == 0 || image.pixels.len() < row * height {
        return;
    }
    let pixels = &mut image.pixels[..row * height];
    if x {
        for line in pixels.chunks_exact_mut(row) {
            let width = line.len() / 4;
            for i in 0..width / 2 {
                let (left, right) = line.split_at_mut((width - 1 - i) * 4);
                left[i * 4..i * 4 + 4].swap_with_slice(&mut right[..4]);
            }
        }
    }
    if y {
        for top in 0..height / 2 {
            let bottom = height - 1 - top;
            let (upper, lower) = pixels.split_at_mut(bottom * row);
            upper[top * row..top * row + row].swap_with_slice(&mut lower[..row]);
        }
    }
}

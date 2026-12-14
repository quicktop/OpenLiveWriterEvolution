//! Source-over compositing on straight BGRA, matching GDI+ on `Format32bppArgb`.

use crate::Image;

/// An 8-bit coverage mask (for example text rasterized by GDI) placed on the image.
/// `x`/`y` may be negative or extend past the image; the excess is clipped.
#[derive(Clone, Copy)]
pub struct Mask<'a> {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub coverage: &'a [u8],
}

impl Mask<'_> {
    pub fn is_valid(&self) -> bool {
        (self.width as u64) * (self.height as u64) == self.coverage.len() as u64
    }
}

#[inline]
fn over(dst: &mut [u8], color: [u8; 4], alpha: f32) {
    if alpha <= 0.0 {
        return;
    }
    let da = dst[3] as f32 / 255.0;
    let sa = alpha / 255.0;
    let out_a = sa + da * (1.0 - sa);
    if out_a <= 0.0 {
        dst.copy_from_slice(&[0, 0, 0, 0]);
        return;
    }
    for c in 0..3 {
        let value = (color[c] as f32 * sa + dst[c] as f32 * da * (1.0 - sa)) / out_a;
        dst[c] = value.round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// Paint `background` underneath every pixel (JPEG output uses opaque white).
pub fn flatten(image: &mut Image, background: [u8; 4]) {
    for px in image.pixels.chunks_exact_mut(4) {
        if px[3] == 255 {
            continue;
        }
        let top = [px[0], px[1], px[2]];
        let alpha = px[3] as f32;
        px.copy_from_slice(&background);
        over(px, [top[0], top[1], top[2], 255], alpha);
    }
}

/// Paint `color` through `mask`; effective alpha is coverage * color alpha * opacity.
pub fn composite_mask(image: &mut Image, mask: &Mask<'_>, color: [u8; 4], opacity: u8) {
    if !mask.is_valid() || opacity == 0 || color[3] == 0 {
        return;
    }
    let scale = color[3] as f32 * opacity as f32 / (255.0 * 255.0);
    let x0 = mask.x.max(0) as i64;
    let y0 = mask.y.max(0) as i64;
    let x1 = (mask.x as i64 + mask.width as i64).min(image.width as i64);
    let y1 = (mask.y as i64 + mask.height as i64).min(image.height as i64);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let row = image.width as usize * 4;
    for y in y0..y1 {
        let my = (y - mask.y as i64) as usize;
        for x in x0..x1 {
            let mx = (x - mask.x as i64) as usize;
            let coverage = mask.coverage[my * mask.width as usize + mx];
            if coverage == 0 {
                continue;
            }
            let i = y as usize * row + x as usize * 4;
            over(&mut image.pixels[i..i + 4], color, coverage as f32 * scale);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flatten_blends_partial_alpha_with_the_background() {
        let mut image = Image { width: 3, height: 1, pixels: vec![0, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 128] };
        flatten(&mut image, [255, 255, 255, 255]);
        assert_eq!(image.pixel(0, 0), [255, 255, 255, 255]);
        assert_eq!(image.pixel(1, 0), [0, 0, 0, 255]);
        let p = image.pixel(2, 0);
        assert_eq!(p[3], 255);
        assert!((p[0] as i32 - 127).abs() <= 1);
    }

    #[test]
    fn masks_clip_and_scale_alpha_by_coverage_and_opacity() {
        let mut image = Image::new(4, 4).unwrap();
        let coverage = [255, 128, 0, 255];
        let mask = Mask { x: -1, y: 3, width: 2, height: 2, coverage: &coverage };
        composite_mask(&mut image, &mask, [255, 255, 255, 255], 128);
        assert_eq!(image.pixel(0, 3), [255, 255, 255, 64]);
        assert_eq!(image.pixel(1, 3), [0, 0, 0, 0]);
        assert!(image.pixels[..12 * 4].iter().all(|&b| b == 0));
    }

    #[test]
    fn shadow_then_text_accumulates_like_gdi() {
        // Opacity 45% -> text alpha 115, shadow alpha 86 (as in PictureStudioProcessor).
        let mut image = Image::new(1, 1).unwrap();
        let full = [255u8];
        let mask = Mask { x: 0, y: 0, width: 1, height: 1, coverage: &full };
        composite_mask(&mut image, &mask, [0, 0, 0, 255], 86);
        composite_mask(&mut image, &mask, [255, 255, 255, 255], 115);
        let p = image.pixel(0, 0);
        assert!((p[3] as i32 - 162).abs() <= 1, "{p:?}");
        assert!(p[0] > 128 && p[0] == p[1] && p[1] == p[2]);
    }

    #[test]
    fn malformed_masks_are_ignored() {
        let mut image = Image::new(2, 2).unwrap();
        let coverage = [255u8; 3];
        composite_mask(&mut image, &Mask { x: 0, y: 0, width: 2, height: 2, coverage: &coverage }, [0, 0, 0, 255], 255);
        assert!(image.pixels.iter().all(|&b| b == 0));
    }
}

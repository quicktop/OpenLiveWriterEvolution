//! Separable Catmull-Rom resampling in premultiplied alpha.
//!
//! When shrinking, the kernel is widened by the scale factor so every source pixel
//! contributes (area-aware, like GDI+ HighQualityBicubic). Rows are resampled
//! horizontally on demand and kept in a small ring, so memory stays proportional
//! to the output width rather than the source size.

use crate::{check_size, Error, Image, ImageView};

struct Weights {
    taps: usize,
    starts: Vec<u32>,
    counts: Vec<u32>,
    values: Vec<f32>,
}

fn cubic(x: f64) -> f64 {
    let x = x.abs();
    if x < 1.0 {
        (1.5 * x - 2.5) * x * x + 1.0
    } else if x < 2.0 {
        ((-0.5 * x + 2.5) * x - 4.0) * x + 2.0
    } else {
        0.0
    }
}

fn weights(source: u32, target: u32) -> Weights {
    let scale = target as f64 / source as f64;
    let stretch = if scale < 1.0 { 1.0 / scale } else { 1.0 };
    let support = 2.0 * stretch;
    let taps = (support * 2.0).ceil() as usize + 1;
    let mut result = Weights {
        taps,
        starts: Vec::with_capacity(target as usize),
        counts: Vec::with_capacity(target as usize),
        values: vec![0.0; taps * target as usize],
    };
    let mut scratch = vec![0f64; taps];
    for i in 0..target as usize {
        let center = (i as f64 + 0.5) / scale;
        let first = ((center - support).floor() as i64).max(0);
        let last = ((center + support).ceil() as i64).min(source as i64);
        let mut count = 0usize;
        let mut sum = 0.0;
        for j in first..last {
            if count == taps {
                break;
            }
            let w = cubic((j as f64 + 0.5 - center) / stretch);
            scratch[count] = w;
            sum += w;
            count += 1;
        }
        let row = &mut result.values[i * taps..i * taps + taps];
        if count == 0 || sum.abs() < 1e-12 {
            // Degenerate window: sample the nearest pixel.
            let nearest = (center.floor() as i64).clamp(0, source as i64 - 1);
            result.starts.push(nearest as u32);
            result.counts.push(1);
            row[0] = 1.0;
            continue;
        }
        // Trim zero-weight edges so the inner loops do no wasted work.
        let mut lead = 0;
        while lead + 1 < count && scratch[lead] == 0.0 {
            lead += 1;
        }
        let mut end = count;
        while end > lead + 1 && scratch[end - 1] == 0.0 {
            end -= 1;
        }
        for (k, w) in scratch[lead..end].iter().enumerate() {
            row[k] = (w / sum) as f32;
        }
        result.starts.push((first as usize + lead) as u32);
        result.counts.push((end - lead) as u32);
    }
    result
}

/// Resample `source` to `width` x `height`. Equal sizes copy the pixels unchanged.
pub fn resize(source: &ImageView<'_>, width: u32, height: u32) -> Result<Image, Error> {
    check_size(width, height)?;
    let mut output = Image::new(width, height)?;
    if source.width == width && source.height == height {
        let row = width as usize * 4;
        for y in 0..height {
            output.pixels[y as usize * row..(y as usize + 1) * row].copy_from_slice(source.row(y));
        }
        return Ok(output);
    }

    let horizontal = weights(source.width, width);
    let vertical = weights(source.height, height);
    let row_len = width as usize * 4;
    let ring = vertical.taps;
    let mut cache = vec![0f32; ring * row_len];
    let mut tags = vec![u32::MAX; ring];
    let mut premultiplied = vec![0f32; source.width as usize * 4];
    let mut accumulator = vec![0f32; row_len];

    for y in 0..height as usize {
        let start = vertical.starts[y];
        let count = vertical.counts[y] as usize;
        for k in 0..count {
            let src_y = start + k as u32;
            let slot = src_y as usize % ring;
            if tags[slot] != src_y {
                tags[slot] = src_y;
                premultiply(source.row(src_y), &mut premultiplied);
                horizontal_pass(&premultiplied, &horizontal, &mut cache[slot * row_len..(slot + 1) * row_len]);
            }
        }

        accumulator.iter_mut().for_each(|v| *v = 0.0);
        let column = &vertical.values[y * vertical.taps..y * vertical.taps + count];
        for (k, &w) in column.iter().enumerate() {
            let slot = (start as usize + k) % ring;
            let cached = &cache[slot * row_len..(slot + 1) * row_len];
            for (a, &c) in accumulator.iter_mut().zip(cached) {
                *a += w * c;
            }
        }

        let out = &mut output.pixels[y * row_len..(y + 1) * row_len];
        for (px, acc) in out.chunks_exact_mut(4).zip(accumulator.chunks_exact(4)) {
            let alpha = acc[3].clamp(0.0, 255.0);
            let a = alpha.round();
            if a <= 0.0 {
                px.copy_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let unpremultiply = 255.0 / alpha;
            for c in 0..3 {
                px[c] = (acc[c].clamp(0.0, alpha) * unpremultiply).round().min(255.0) as u8;
            }
            px[3] = a as u8;
        }
    }
    Ok(output)
}

fn premultiply(row: &[u8], out: &mut [f32]) {
    for (src, dst) in row.chunks_exact(4).zip(out.chunks_exact_mut(4)) {
        let a = src[3] as f32;
        let f = a / 255.0;
        dst[0] = src[0] as f32 * f;
        dst[1] = src[1] as f32 * f;
        dst[2] = src[2] as f32 * f;
        dst[3] = a;
    }
}

fn horizontal_pass(row: &[f32], weights: &Weights, out: &mut [f32]) {
    for (x, px) in out.chunks_exact_mut(4).enumerate() {
        let start = weights.starts[x] as usize * 4;
        let count = weights.counts[x] as usize;
        let taps = &weights.values[x * weights.taps..x * weights.taps + count];
        let mut acc = [0f32; 4];
        for (k, &w) in taps.iter().enumerate() {
            let s = &row[start + k * 4..start + k * 4 + 4];
            acc[0] += w * s[0];
            acc[1] += w * s[1];
            acc[2] += w * s[2];
            acc[3] += w * s[3];
        }
        px.copy_from_slice(&acc);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: u32, height: u32, color: [u8; 4]) -> Image {
        Image { width, height, pixels: color.repeat((width * height) as usize) }
    }

    #[test]
    fn weights_are_normalised_and_inside_the_source() {
        for (source, target) in [(1000, 3), (7, 7), (3, 1000), (5472, 1600), (1, 9), (9, 1)] {
            let w = weights(source, target);
            for i in 0..target as usize {
                let count = w.counts[i] as usize;
                assert!(count >= 1 && count <= w.taps);
                assert!(w.starts[i] as usize + count <= source as usize);
                let sum: f32 = w.values[i * w.taps..i * w.taps + count].iter().sum();
                assert!((sum - 1.0).abs() < 1e-4, "{source}->{target} [{i}] sum {sum}");
            }
        }
    }

    #[test]
    fn solid_colours_survive_any_scale() {
        let color = [10, 120, 250, 255];
        for (w, h) in [(37, 19), (300, 140), (1, 1), (90, 3)] {
            let image = solid(90, 45, color);
            let out = resize(&image.view(), w, h).unwrap();
            assert!(out.pixels.chunks_exact(4).all(|p| p == color), "{w}x{h}");
        }
    }

    #[test]
    fn same_size_is_an_exact_copy_and_honours_stride() {
        let mut padded = vec![9u8; 3 * 12];
        for y in 0..3 {
            for x in 0..2 {
                padded[y * 12 + x * 4..y * 12 + x * 4 + 4].copy_from_slice(&[x as u8, y as u8, 7, 200]);
            }
        }
        let view = ImageView::new(2, 3, 12, &padded).unwrap();
        let out = resize(&view, 2, 3).unwrap();
        assert_eq!(out.pixel(1, 2), [1, 2, 7, 200]);
        assert_eq!(out.pixels.len(), 2 * 3 * 4);
    }

    #[test]
    fn transparent_pixels_do_not_bleed_their_colour() {
        // Left half opaque red, right half transparent green: no green may appear.
        let mut image = solid(40, 10, [0, 0, 255, 255]);
        for y in 0..10 {
            for x in 20..40 {
                let i = (y * 40 + x) * 4;
                image.pixels[i..i + 4].copy_from_slice(&[0, 255, 0, 0]);
            }
        }
        let out = resize(&image.view(), 13, 4).unwrap();
        for p in out.pixels.chunks_exact(4) {
            if p[3] > 0 {
                assert!(p[1] <= 1, "green leaked into {p:?}");
            }
        }
        assert_eq!(out.pixel(0, 0), [0, 0, 255, 255]);
        assert_eq!(out.pixel(12, 0)[3], 0);
    }

    #[test]
    fn downscaling_averages_fine_detail() {
        // One-pixel black/white stripes average to mid grey when shrunk by 8.
        let mut image = solid(64, 8, [255, 255, 255, 255]);
        for y in 0..8 {
            for x in (0..64).step_by(2) {
                let i = (y * 64 + x) * 4;
                image.pixels[i..i + 3].copy_from_slice(&[0, 0, 0]);
            }
        }
        let out = resize(&image.view(), 8, 1).unwrap();
        for p in out.pixels.chunks_exact(4) {
            assert!((p[0] as i32 - 128).abs() <= 8, "{p:?}");
        }
    }
}

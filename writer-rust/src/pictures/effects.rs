//! Effects operate on straight BGRA. Blur averages alpha-weighted colors.

use olw_image::{Image, Mask};
use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Effects {
    blur: u8,
    sharpen: u8,
    saturation: i16,
    border: u8,
    radius: u8,
    shadow: u8,
    color: Option<String>,
}

impl Effects {
    pub(super) fn border_color(&self) -> Option<[u8; 4]> {
        if self.blur > 24
            || self.sharpen > 100
            || !(-100..=100).contains(&self.saturation)
            || self.border > 64
            || self.radius > 128
            || self.shadow > 32
        {
            return None;
        }
        let Some(color) = &self.color else {
            return Some([0, 0, 0, 255]);
        };
        let hex = color.strip_prefix('#')?;
        if hex.len() != 6 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let rgb = u32::from_str_radix(hex, 16).ok()?;
        Some([rgb as u8, (rgb >> 8) as u8, (rgb >> 16) as u8, 255])
    }

    pub(super) fn has_transparent_frame(&self) -> bool {
        self.radius != 0 || self.shadow != 0
    }

    pub(super) fn output_size(&self, width: u32, height: u32) -> (u32, u32) {
        let extra = 3 * u32::from(self.shadow);
        (width + extra, height + extra)
    }

    pub(super) fn filter(&self, image: &mut Image) {
        blur(image, self.blur.into());
        if self.sharpen != 0 {
            let mut soft = Image {
                width: image.width,
                height: image.height,
                pixels: image.pixels.clone(),
            };
            blur(&mut soft, 1);
            let strength = f32::from(self.sharpen) / 100.0;
            for (pixel, average) in image
                .pixels
                .chunks_exact_mut(4)
                .zip(soft.pixels.chunks_exact(4))
            {
                if pixel[3] != 0 {
                    for channel in 0..3 {
                        let original = f32::from(pixel[channel]);
                        pixel[channel] =
                            byte(original + strength * (original - f32::from(average[channel])));
                    }
                }
            }
        }
        if self.saturation != 0 {
            let scale = 1.0 + f32::from(self.saturation) / 100.0;
            for pixel in image.pixels.chunks_exact_mut(4) {
                let gray = 0.0722 * f32::from(pixel[0])
                    + 0.7152 * f32::from(pixel[1])
                    + 0.2126 * f32::from(pixel[2]);
                for channel in &mut pixel[..3] {
                    *channel = byte(gray + scale * (f32::from(*channel) - gray));
                }
            }
        }
    }

    pub(super) fn frame(&self, mut image: Image, color: [u8; 4]) -> Image {
        if self.border != 0 || self.radius != 0 {
            draw_frame(&mut image, self.border.into(), self.radius.into(), color);
        }
        if self.shadow == 0 {
            return image;
        }
        let (width, height) = self.output_size(image.width, image.height);
        let mut output = Image {
            width,
            height,
            pixels: vec![0; width as usize * height as usize * 4],
        };
        let padding = u32::from(self.shadow);
        for y in 0..image.height {
            for x in 0..image.width {
                let dest = offset(width, x + 2 * padding, y + 2 * padding);
                output.pixels[dest + 3] = image.pixel(x, y)[3] / 2;
            }
        }
        blur(&mut output, padding as usize);
        for y in 0..image.height {
            for x in 0..image.width {
                paint(
                    &mut output,
                    x + padding,
                    y + padding,
                    image.pixel(x, y),
                    255,
                );
            }
        }
        output
    }
}

fn offset(width: u32, x: u32, y: u32) -> usize {
    (y as usize * width as usize + x as usize) * 4
}

fn byte(value: f32) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

fn paint(image: &mut Image, x: u32, y: u32, color: [u8; 4], coverage: u8) {
    let mask = Mask {
        x: x as i32,
        y: y as i32,
        width: 1,
        height: 1,
        coverage: &[coverage],
    };
    olw_image::composite_mask(image, &mask, color, 255);
}

fn draw_frame(image: &mut Image, border: f32, radius: f32, color: [u8; 4]) {
    let radius = radius.min(image.width.min(image.height) as f32 / 2.0);
    for y in 0..image.height {
        for x in 0..image.width {
            let dx = x.min(image.width - 1 - x) as f32 + 0.5;
            let dy = y.min(image.height - 1 - y) as f32 + 0.5;
            let distance = if dx < radius && dy < radius {
                radius - (radius - dx).hypot(radius - dy)
            } else {
                dx.min(dy)
            };
            if border > 0.0 && distance < border + 0.5 {
                paint(image, x, y, color, byte(255.0 * (border + 0.5 - distance)));
            }
            if distance < 0.5 {
                let pixel = offset(image.width, x, y);
                image.pixels[pixel + 3] =
                    byte(f32::from(image.pixels[pixel + 3]) * (distance + 0.5).max(0.0));
                if image.pixels[pixel + 3] == 0 {
                    image.pixels[pixel..pixel + 3].fill(0);
                }
            }
        }
    }
}

fn blur(image: &mut Image, radius: usize) {
    if radius == 0 {
        return;
    }
    let width = image.width as usize;
    let height = image.height as usize;
    let mut line = Vec::with_capacity(width.max(height));
    for (length, lines, stride, step) in
        [(width, height, 4, width * 4), (height, width, width * 4, 4)]
    {
        for index in 0..lines {
            let start = index * step;
            line.clear();
            for position in 0..length {
                let i = start + position * stride;
                let [b, g, r, a]: [u8; 4] = image.pixels[i..i + 4].try_into().unwrap();
                let alpha = u32::from(a);
                line.push([
                    u32::from(b) * alpha,
                    u32::from(g) * alpha,
                    u32::from(r) * alpha,
                    alpha,
                ]);
            }
            let mut sums = [0u32; 4];
            for position in 0..length + radius {
                if position < length {
                    for (sum, value) in sums.iter_mut().zip(line[position]) {
                        *sum += value;
                    }
                }
                if position > 2 * radius {
                    for (sum, value) in sums.iter_mut().zip(line[position - 2 * radius - 1]) {
                        *sum -= value;
                    }
                }
                if position < radius {
                    continue;
                }
                let center = position - radius;
                let count = (position.min(length - 1) + 1 - center.saturating_sub(radius)) as u32;
                let i = start + center * stride;
                let alpha = sums[3];
                image.pixels[i + 3] = ((alpha + count / 2) / count) as u8;
                for (channel, &sum) in sums[..3].iter().enumerate() {
                    image.pixels[i + channel] = ((sum + alpha / 2) / alpha.max(1)) as u8;
                }
            }
        }
    }
}

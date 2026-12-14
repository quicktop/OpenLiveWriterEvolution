//! PNG, JPEG and WebP encoders for straight BGRA images.

use crate::{Error, Image, MAX_WEBP_SIDE};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    /// Width and height as little-endian u32, then tight BGRA rows.
    RawBgra,
    Png,
    Jpeg,
    Webp,
}

impl Format {
    pub fn from_code(code: u8) -> Option<Format> {
        match code {
            0 => Some(Format::RawBgra),
            1 => Some(Format::Png),
            2 => Some(Format::Jpeg),
            3 => Some(Format::Webp),
            _ => None,
        }
    }
}

/// `quality` is 1..=100 and ignored for PNG and raw output.
pub fn encode(image: &Image, format: Format, quality: u8) -> Result<Vec<u8>, Error> {
    crate::check_size(image.width, image.height)?;
    if image.pixels.len() != image.width as usize * image.height as usize * 4 {
        return Err(Error::InvalidRequest);
    }
    if format != Format::RawBgra && format != Format::Png && !(1..=100).contains(&quality) {
        return Err(Error::InvalidRequest);
    }
    match format {
        Format::RawBgra => {
            let mut out = Vec::with_capacity(8 + image.pixels.len());
            out.extend_from_slice(&image.width.to_le_bytes());
            out.extend_from_slice(&image.height.to_le_bytes());
            out.extend_from_slice(&image.pixels);
            Ok(out)
        }
        Format::Png => png(image),
        Format::Jpeg => jpeg(image, quality),
        Format::Webp => webp(image, quality),
    }
}

fn png(image: &Image) -> Result<Vec<u8>, Error> {
    let opaque = image.pixels.chunks_exact(4).all(|p| p[3] == 255);
    let channels = if opaque { 3 } else { 4 };
    let mut data = Vec::with_capacity(image.width as usize * image.height as usize * channels);
    for p in image.pixels.chunks_exact(4) {
        data.extend_from_slice(&[p[2], p[1], p[0]]);
        if !opaque {
            data.push(p[3]);
        }
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, image.width, image.height);
        encoder.set_color(if opaque { png::ColorType::Rgb } else { png::ColorType::Rgba });
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::High);
        let mut writer = encoder.write_header().map_err(|_| Error::Encode)?;
        writer.write_image_data(&data).map_err(|_| Error::Encode)?;
        writer.finish().map_err(|_| Error::Encode)?;
    }
    Ok(out)
}

fn jpeg(image: &Image, quality: u8) -> Result<Vec<u8>, Error> {
    let width = u16::try_from(image.width).map_err(|_| Error::TooLarge)?;
    let height = u16::try_from(image.height).map_err(|_| Error::TooLarge)?;
    let mut out = Vec::new();
    let mut encoder = jpeg_encoder::Encoder::new(&mut out, quality);
    encoder.set_optimized_huffman_tables(true);
    // Alpha is ignored; callers flatten onto a background first.
    encoder
        .encode(&image.pixels, width, height, jpeg_encoder::ColorType::Bgra)
        .map_err(|_| Error::Encode)?;
    Ok(out)
}

fn webp(image: &Image, quality: u8) -> Result<Vec<u8>, Error> {
    if image.width > MAX_WEBP_SIDE || image.height > MAX_WEBP_SIDE {
        return Err(Error::TooLarge);
    }
    let stride = image.width as i32 * 4;
    let mut output: *mut u8 = std::ptr::null_mut();
    // SAFETY: pixels hold height * stride bytes and outlive the call; libwebp allocates
    // `output`, which is copied and then freed with WebPFree exactly once.
    unsafe {
        let len = libwebp_sys::WebPEncodeBGRA(
            image.pixels.as_ptr(),
            image.width as i32,
            image.height as i32,
            stride,
            quality as f32,
            &mut output,
        );
        if output.is_null() {
            return Err(Error::Encode);
        }
        let result = if len == 0 { Err(Error::Encode) } else { Ok(std::slice::from_raw_parts(output, len).to_vec()) };
        libwebp_sys::WebPFree(output.cast());
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gradient(width: u32, height: u32, alpha: u8) -> Image {
        let mut pixels = Vec::new();
        for y in 0..height {
            for x in 0..width {
                pixels.extend_from_slice(&[(x * 255 / width) as u8, (y * 255 / height) as u8, 90, alpha]);
            }
        }
        Image { width, height, pixels }
    }

    #[test]
    fn png_round_trips_transparency_and_drops_alpha_when_opaque() {
        let mut image = gradient(17, 9, 255);
        let opaque = encode(&image, Format::Png, 0).unwrap();
        image.pixels[3] = 10;
        let translucent = encode(&image, Format::Png, 0).unwrap();
        for (bytes, color, first) in [(&opaque, png::ColorType::Rgb, 255u8), (&translucent, png::ColorType::Rgba, 10)] {
            let mut reader = png::Decoder::new(std::io::Cursor::new(bytes.as_slice())).read_info().unwrap();
            let mut buf = vec![0; reader.output_buffer_size().unwrap()];
            let info = reader.next_frame(&mut buf).unwrap();
            assert_eq!((info.width, info.height, info.color_type), (17, 9, color));
            // BGRA (0, 0, 90) is stored as RGB (90, 0, 0).
            assert_eq!(&buf[..3], &[90, 0, 0]);
            if color == png::ColorType::Rgba {
                assert_eq!(buf[3], first);
            }
        }
    }

    #[test]
    fn jpeg_quality_controls_size_and_markers_are_valid() {
        let image = gradient(64, 48, 255);
        let small = encode(&image, Format::Jpeg, 20).unwrap();
        let large = encode(&image, Format::Jpeg, 95).unwrap();
        assert_eq!(&small[..3], &[0xff, 0xd8, 0xff]);
        assert_eq!(&small[small.len() - 2..], &[0xff, 0xd9]);
        assert!(small.len() < large.len());
    }

    #[test]
    fn webp_produces_a_riff_container_and_respects_limits() {
        let image = gradient(31, 7, 200);
        let bytes = encode(&image, Format::Webp, 80).unwrap();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        let mut width = 0;
        let mut height = 0;
        let ok = unsafe { libwebp_sys::WebPGetInfo(bytes.as_ptr(), bytes.len(), &mut width, &mut height) };
        assert_eq!((ok, width, height), (1, 31, 7));
        let wide = Image { width: MAX_WEBP_SIDE + 1, height: 1, pixels: vec![0; (MAX_WEBP_SIDE as usize + 1) * 4] };
        assert_eq!(encode(&wide, Format::Webp, 80), Err(Error::TooLarge));
    }

    #[test]
    fn oversized_public_image_is_rejected_before_stride_arithmetic() {
        let image = Image { width: 65536, height: 65536, pixels: Vec::new() };
        assert_eq!(encode(&image, Format::Png, 80), Err(Error::TooLarge));
    }

    #[test]
    fn raw_output_has_a_size_header_and_bad_quality_is_rejected() {
        let image = gradient(2, 1, 255);
        let raw = encode(&image, Format::RawBgra, 0).unwrap();
        assert_eq!(&raw[..8], &[2, 0, 0, 0, 1, 0, 0, 0]);
        assert_eq!(&raw[8..], image.pixels.as_slice());
        assert_eq!(encode(&image, Format::Jpeg, 0), Err(Error::InvalidRequest));
        assert_eq!(encode(&image, Format::Webp, 101), Err(Error::InvalidRequest));
    }
}

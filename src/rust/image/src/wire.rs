//! Request layout for `olw_image_process` (all integers little-endian).
//!
//! ```text
//! 0   [u8; 4]  magic "OLWI"
//! 4   u16      ABI_VERSION
//! 6   u8       output format: 0 raw BGRA, 1 PNG, 2 JPEG, 3 WebP
//! 7   u8       quality 1..=100 (JPEG, WebP)
//! 8   u32      source width
//! 12  u32      source height
//! 16  u32      source stride in bytes
//! 20  u32      output width
//! 24  u32      output height
//! 28  [u8; 4]  background BGRA, painted under the picture when alpha != 0
//! 32  u32      layer count (at most MAX_LAYERS)
//! 36  layers   each: i32 x, i32 y, u32 width, u32 height, [u8; 4] BGRA colour,
//!              u8 opacity, [u8; 3] reserved (zero), then width * height coverage bytes
//! ..  pixels   source height * stride bytes of straight BGRA; nothing may follow
//! ```
//!
//! The response is the encoded file, or for raw output: u32 width, u32 height, BGRA rows.

use crate::{check_size, fit, Error, Format, ImageView, Job, Layer, Mask, ABI_VERSION, MAX_PIXELS};

pub const MAGIC: &[u8; 4] = b"OLWI";
pub const HEADER_LEN: usize = 36;
pub const LAYER_HEADER_LEN: usize = 24;
pub const MAX_LAYERS: u32 = 8;

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let end = self.at.checked_add(n).ok_or(Error::InvalidRequest)?;
        let slice = self.bytes.get(self.at..end).ok_or(Error::InvalidRequest)?;
        self.at = end;
        Ok(slice)
    }
    fn u8(&mut self) -> Result<u8, Error> {
        Ok(self.take(1)?[0])
    }
    fn u16(&mut self) -> Result<u16, Error> {
        Ok(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn i32(&mut self) -> Result<i32, Error> {
        Ok(i32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    fn bgra(&mut self) -> Result<[u8; 4], Error> {
        Ok(self.take(4)?.try_into().unwrap())
    }
}

/// Parsed request, borrowing from the input bytes.
pub struct Request<'a> {
    pub job: Job<'a>,
    pub format: Format,
    pub quality: u8,
}

pub fn parse(bytes: &[u8]) -> Result<Request<'_>, Error> {
    let mut r = Reader { bytes, at: 0 };
    if r.take(4)? != MAGIC || r.u16()? as u32 != ABI_VERSION {
        return Err(Error::InvalidRequest);
    }
    let format = Format::from_code(r.u8()?).ok_or(Error::InvalidRequest)?;
    let quality = r.u8()?;
    let (src_w, src_h, stride) = (r.u32()?, r.u32()?, r.u32()?);
    let (width, height) = (r.u32()?, r.u32()?);
    check_size(src_w, src_h)?;
    check_size(width, height)?;
    let background = r.bgra()?;
    let count = r.u32()?;
    if count > MAX_LAYERS {
        return Err(Error::InvalidRequest);
    }
    let mut layers = Vec::with_capacity(count as usize);
    for _ in 0..count {
        let (x, y, w, h) = (r.i32()?, r.i32()?, r.u32()?, r.u32()?);
        let color = r.bgra()?;
        let opacity = r.u8()?;
        if r.take(3)? != [0, 0, 0] {
            return Err(Error::InvalidRequest);
        }
        let area = w as u64 * h as u64;
        if area > MAX_PIXELS {
            return Err(Error::TooLarge);
        }
        let coverage = r.take(area as usize)?;
        layers.push(Layer { mask: Mask { x, y, width: w, height: h, coverage }, color, opacity });
    }
    let pixel_len = (stride as usize).checked_mul(src_h as usize).ok_or(Error::InvalidRequest)?;
    let pixels = r.take(pixel_len)?;
    if r.at != bytes.len() {
        return Err(Error::InvalidRequest);
    }
    let source = ImageView::new(src_w, src_h, stride as usize, pixels)?;
    Ok(Request { job: Job { source, width, height, background, layers }, format, quality })
}

/// Entry point behind the C export.
pub fn handle(bytes: &[u8]) -> Result<Vec<u8>, Error> {
    let request = parse(bytes)?;
    crate::process(&request.job, request.format, request.quality)
}

/// Builds a request; used by tests and by Rust hosts that want the byte protocol.
pub struct RequestBuilder {
    header: Vec<u8>,
    layers: Vec<u8>,
    count: u32,
}

impl RequestBuilder {
    pub fn new(format: Format, quality: u8, source: (u32, u32, u32), output: (u32, u32), background: [u8; 4]) -> Self {
        let code = match format {
            Format::RawBgra => 0u8,
            Format::Png => 1,
            Format::Jpeg => 2,
            Format::Webp => 3,
        };
        let mut header = Vec::with_capacity(HEADER_LEN);
        header.extend_from_slice(MAGIC);
        header.extend_from_slice(&(ABI_VERSION as u16).to_le_bytes());
        header.extend_from_slice(&[code, quality]);
        for v in [source.0, source.1, source.2, output.0, output.1] {
            header.extend_from_slice(&v.to_le_bytes());
        }
        header.extend_from_slice(&background);
        RequestBuilder { header, layers: Vec::new(), count: 0 }
    }

    pub fn layer(mut self, x: i32, y: i32, width: u32, height: u32, color: [u8; 4], opacity: u8, coverage: &[u8]) -> Self {
        self.layers.extend_from_slice(&x.to_le_bytes());
        self.layers.extend_from_slice(&y.to_le_bytes());
        self.layers.extend_from_slice(&width.to_le_bytes());
        self.layers.extend_from_slice(&height.to_le_bytes());
        self.layers.extend_from_slice(&color);
        self.layers.extend_from_slice(&[opacity, 0, 0, 0]);
        self.layers.extend_from_slice(coverage);
        self.count += 1;
        self
    }

    pub fn finish(mut self, pixels: &[u8]) -> Vec<u8> {
        self.header.extend_from_slice(&self.count.to_le_bytes());
        self.header.extend_from_slice(&self.layers);
        self.header.extend_from_slice(pixels);
        self.header
    }
}

/// Convenience used by hosts: output size for a maximum box.
pub fn output_size(source: (u32, u32), max: (u32, u32)) -> (u32, u32) {
    fit(source, max)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Buffer;

    fn opaque(width: u32, height: u32) -> Vec<u8> {
        [40u8, 80, 160, 255].repeat((width * height) as usize)
    }

    fn call(request: &[u8]) -> (i32, Vec<u8>) {
        let mut out = Buffer { data: std::ptr::null_mut(), len: 0 };
        unsafe {
            let status = crate::olw_image_process(request.as_ptr(), request.len(), &mut out);
            let bytes = if out.data.is_null() { Vec::new() } else { std::slice::from_raw_parts(out.data, out.len).to_vec() };
            crate::olw_image_release(&mut out);
            assert!(out.data.is_null());
            (status, bytes)
        }
    }

    #[test]
    fn raw_requests_round_trip_through_the_c_abi() {
        let request = RequestBuilder::new(Format::RawBgra, 0, (8, 4, 32), (4, 2), [0; 4])
            .layer(0, 0, 1, 1, [255, 255, 255, 255], 255, &[255])
            .finish(&opaque(8, 4));
        let (status, bytes) = call(&request);
        assert_eq!(status, 0);
        assert_eq!(&bytes[..8], &[4, 0, 0, 0, 2, 0, 0, 0]);
        assert_eq!(bytes.len(), 8 + 4 * 2 * 4);
        assert_eq!(&bytes[8..12], &[255, 255, 255, 255]);
        assert_eq!(&bytes[12..16], &[40, 80, 160, 255]);
    }

    #[test]
    fn every_encoder_is_reachable() {
        for (format, magic) in [(Format::Png, &b"\x89PNG"[..]), (Format::Jpeg, &[0xff, 0xd8][..]), (Format::Webp, &b"RIFF"[..])] {
            let request = RequestBuilder::new(format, 80, (6, 6, 24), (3, 3), [255, 255, 255, 255]).finish(&opaque(6, 6));
            let (status, bytes) = call(&request);
            assert_eq!(status, 0, "{format:?}");
            assert!(bytes.starts_with(magic), "{format:?}");
        }
    }

    #[test]
    fn malformed_requests_fail_without_output() {
        let good = RequestBuilder::new(Format::Png, 80, (2, 2, 8), (2, 2), [0; 4]).finish(&opaque(2, 2));
        assert_eq!(call(&good).0, 0);

        let mut trailing = good.clone();
        trailing.push(0);
        let mut magic = good.clone();
        magic[0] = b'X';
        let mut version = good.clone();
        version[4] = 99;
        let mut format = good.clone();
        format[6] = 9;
        let short = &good[..good.len() - 1];
        for bad in [&trailing[..], &magic[..], &version[..], &format[..], short, &[][..]] {
            let (status, bytes) = call(bad);
            assert_eq!(status, Error::InvalidRequest.code());
            assert!(bytes.is_empty());
        }

        let huge = RequestBuilder::new(Format::Png, 80, (2, 2, 8), (5000, 5000), [0; 4]).finish(&opaque(2, 2));
        assert_eq!(call(&huge).0, Error::TooLarge.code());
        let bad_stride = RequestBuilder::new(Format::Png, 80, (2, 2, 4), (2, 2), [0; 4]).finish(&opaque(1, 2));
        assert_eq!(call(&bad_stride).0, Error::InvalidRequest.code());
        let mut layers = RequestBuilder::new(Format::Png, 80, (2, 2, 8), (2, 2), [0; 4]);
        for _ in 0..=MAX_LAYERS {
            layers = layers.layer(0, 0, 1, 1, [0; 4], 1, &[1]);
        }
        assert_eq!(call(&layers.finish(&opaque(2, 2))).0, Error::InvalidRequest.code());
        let bad_quality = RequestBuilder::new(Format::Jpeg, 0, (2, 2, 8), (2, 2), [0; 4]).finish(&opaque(2, 2));
        assert_eq!(call(&bad_quality).0, Error::InvalidRequest.code());
    }

    #[test]
    fn header_length_is_stable() {
        let request = RequestBuilder::new(Format::Png, 1, (1, 1, 4), (1, 1), [0; 4]).finish(&[]);
        assert_eq!(request.len(), HEADER_LEN);
        let layered = RequestBuilder::new(Format::Png, 1, (1, 1, 4), (1, 1), [0; 4]).layer(0, 0, 0, 0, [0; 4], 0, &[]).finish(&[]);
        assert_eq!(layered.len(), HEADER_LEN + LAYER_HEADER_LEN);
        assert_eq!(output_size((800, 400), (200, 300)), (200, 100));
    }
}

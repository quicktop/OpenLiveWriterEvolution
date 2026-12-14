//! Picture Studio image pipeline.
//!
//! The pure Rust API (`fit`, `resize`, `flatten`, `composite_mask`, `encode`, `process`)
//! has no platform or pointer-width assumptions, so an x64 host can reuse it directly.
//! The `extern "C"` exports at the bottom wrap it in the shared `olw-bridge` byte ABI
//! (see `wire` for the request layout).
//!
//! All pixel buffers are straight (non-premultiplied) 8-bit BGRA, which is the memory
//! layout of a GDI+ `Format32bppArgb` bitmap.

mod compose;
mod encode;
mod resize;
pub mod wire;

pub use compose::{composite_mask, flatten, Mask};
pub use encode::{encode, Format};
pub use resize::resize;

/// Largest side accepted for any input or output image.
pub const MAX_SIDE: u32 = 16384;
/// Largest pixel count accepted for any input or output image.
pub const MAX_PIXELS: u64 = 20_000_000;
/// libwebp cannot encode more than this many pixels per side.
pub const MAX_WEBP_SIDE: u32 = 16383;

/// Failures are reported as positive codes through the C ABI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// The request was malformed or inconsistent.
    InvalidRequest = 1,
    /// Dimensions exceed the supported limits.
    TooLarge = 2,
    /// The encoder failed.
    Encode = 3,
}

impl Error {
    pub fn code(self) -> i32 {
        self as i32
    }
}

/// Borrowed straight BGRA pixels. `stride` is in bytes and may exceed `width * 4`.
#[derive(Clone, Copy)]
pub struct ImageView<'a> {
    pub width: u32,
    pub height: u32,
    pub stride: usize,
    pub pixels: &'a [u8],
}

impl<'a> ImageView<'a> {
    pub fn new(width: u32, height: u32, stride: usize, pixels: &'a [u8]) -> Result<Self, Error> {
        check_size(width, height)?;
        let row = width as usize * 4;
        if stride < row {
            return Err(Error::InvalidRequest);
        }
        let needed = stride
            .checked_mul(height as usize - 1)
            .and_then(|n| n.checked_add(row))
            .ok_or(Error::InvalidRequest)?;
        if pixels.len() < needed {
            return Err(Error::InvalidRequest);
        }
        Ok(ImageView { width, height, stride, pixels })
    }

    #[inline]
    pub fn row(&self, y: u32) -> &'a [u8] {
        let start = y as usize * self.stride;
        &self.pixels[start..start + self.width as usize * 4]
    }
}

/// Owned straight BGRA pixels with a tight stride of `width * 4`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Image {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl Image {
    /// A fully transparent image.
    pub fn new(width: u32, height: u32) -> Result<Self, Error> {
        check_size(width, height)?;
        Ok(Image { width, height, pixels: vec![0; width as usize * height as usize * 4] })
    }

    pub fn view(&self) -> ImageView<'_> {
        ImageView { width: self.width, height: self.height, stride: self.width as usize * 4, pixels: &self.pixels }
    }

    #[inline]
    pub fn pixel(&self, x: u32, y: u32) -> [u8; 4] {
        let i = (y as usize * self.width as usize + x as usize) * 4;
        [self.pixels[i], self.pixels[i + 1], self.pixels[i + 2], self.pixels[i + 3]]
    }
}

pub fn check_size(width: u32, height: u32) -> Result<(), Error> {
    if width == 0 || height == 0 {
        return Err(Error::InvalidRequest);
    }
    if width > MAX_SIDE || height > MAX_SIDE || width as u64 * height as u64 > MAX_PIXELS {
        return Err(Error::TooLarge);
    }
    Ok(())
}

/// Proportional fit inside `bounds` that never enlarges and never rounds a side to zero.
/// Matches `PictureStudioProcessor.Fit` in C#, including banker's rounding.
pub fn fit(source: (u32, u32), bounds: (u32, u32)) -> (u32, u32) {
    if source.0 == 0 || source.1 == 0 {
        return (source.0.max(1), source.1.max(1));
    }
    let scale = (bounds.0 as f64 / source.0 as f64)
        .min(bounds.1 as f64 / source.1 as f64)
        .min(1.0);
    let side = |s: u32| ((s as f64 * scale).round_ties_even() as u32).max(1);
    (side(source.0), side(source.1))
}

/// A text or shape overlay: an 8-bit coverage mask placed at (`x`, `y`) on the output,
/// painted with `color` (BGRA; its alpha is multiplied by `opacity`).
#[derive(Clone, Copy)]
pub struct Layer<'a> {
    pub mask: Mask<'a>,
    pub color: [u8; 4],
    pub opacity: u8,
}

/// Everything needed to turn a source picture into the final picture.
pub struct Job<'a> {
    pub source: ImageView<'a>,
    pub width: u32,
    pub height: u32,
    /// Painted underneath the resized picture when its alpha is non-zero (JPEG uses white).
    pub background: [u8; 4],
    /// Composited in order after resizing and flattening.
    pub layers: Vec<Layer<'a>>,
}

/// Resize, flatten and composite. The result is an owned BGRA image.
pub fn render(job: &Job<'_>) -> Result<Image, Error> {
    let mut image = resize(&job.source, job.width, job.height)?;
    if job.background[3] != 0 {
        flatten(&mut image, job.background);
    }
    for layer in &job.layers {
        composite_mask(&mut image, &layer.mask, layer.color, layer.opacity);
    }
    Ok(image)
}

/// Render and encode in one step.
pub fn process(job: &Job<'_>, format: Format, quality: u8) -> Result<Vec<u8>, Error> {
    encode(&render(job)?, format, quality)
}

// ---- C ABI -------------------------------------------------------------------------------

/// Version of the request layout in `wire`. The host refuses to use a DLL that differs.
pub const ABI_VERSION: u32 = 1;

pub use olw_bridge::Buffer;

#[no_mangle]
pub extern "C" fn olw_image_abi_version() -> u32 {
    ABI_VERSION
}

/// # Safety
/// See `olw_bridge::invoke`. The output must be released with `olw_image_release`.
#[no_mangle]
pub unsafe extern "C" fn olw_image_process(input: *const u8, len: usize, output: *mut Buffer) -> i32 {
    unsafe { olw_bridge::invoke(input, len, output, |bytes| wire::handle(bytes).map_err(Error::code)) }
}

/// # Safety
/// See `olw_bridge::release`.
#[no_mangle]
pub unsafe extern "C" fn olw_image_release(output: *mut Buffer) {
    unsafe { olw_bridge::release(output) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_matches_the_managed_rules() {
        assert_eq!(fit((800, 400), (200, 300)), (200, 100));
        assert_eq!(fit((400, 800), (200, 150)), (75, 150));
        assert_eq!(fit((40, 20), (200, 200)), (40, 20));
        assert_eq!(fit((1, 10000), (10, 10)), (1, 10));
        // 5 * 0.5 = 2.5 rounds to even, like Math.Round in .NET.
        assert_eq!(fit((5, 10), (100, 5)), (2, 5));
        assert_eq!(fit((7, 10), (100, 5)), (4, 5));
    }

    #[test]
    fn views_reject_short_buffers_and_oversized_dimensions() {
        let pixels = [0u8; 16];
        assert!(ImageView::new(2, 2, 8, &pixels).is_ok());
        assert_eq!(ImageView::new(2, 2, 8, &pixels[..15]).err(), Some(Error::InvalidRequest));
        assert_eq!(ImageView::new(2, 2, 7, &pixels).err(), Some(Error::InvalidRequest));
        assert_eq!(ImageView::new(0, 2, 8, &pixels).err(), Some(Error::InvalidRequest));
        assert_eq!(ImageView::new(MAX_SIDE + 1, 1, 0, &pixels).err(), Some(Error::TooLarge));
        assert_eq!(Image::new(5000, 5000).err(), Some(Error::TooLarge));
    }

    #[test]
    fn render_resizes_flattens_and_composites_in_order() {
        let source = Image { width: 4, height: 2, pixels: [0u8, 0, 255, 0].repeat(8) };
        let coverage = [255u8; 4];
        let job = Job {
            source: source.view(),
            width: 2,
            height: 1,
            background: [255, 255, 255, 255],
            layers: vec![Layer {
                mask: Mask { x: 1, y: 0, width: 2, height: 2, coverage: &coverage },
                color: [0, 0, 0, 255],
                opacity: 255,
            }],
        };
        let image = render(&job).unwrap();
        assert_eq!((image.width, image.height), (2, 1));
        assert_eq!(image.pixel(0, 0), [255, 255, 255, 255]);
        assert_eq!(image.pixel(1, 0), [0, 0, 0, 255]);
    }
}

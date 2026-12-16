//! Screen capture (contract #07): whole desktop / one display, a region of it and single windows,
//! optionally delayed, through plain Win32 GDI calls (no extra crates).
//!
//! Every capture starts from an explicit `capture_take` call made by a button in `Capture.jsx`;
//! nothing here runs on its own. Pictures stay in memory and leave as PNG data URLs; nothing is
//! written to disk. For region captures the last desktop frame is kept in memory so the user can
//! select (and re-select) a part with `capture_crop`; `capture_clear` (sent when the dialog closes)
//! and every new capture drop it.
//!
//! 螢幕擷取：全桌面／單一螢幕、區域與視窗，可延遲；只在使用者按下按鈕時執行，結果僅存在記憶體。
//!
//! Commands for `main.rs` (parent registers them): `capture::capture_targets`,
//! `capture::capture_take`, `capture::capture_crop`, `capture::capture_clear`.
//!
//! Coordinates are physical desktop pixels (Tauri runs per-monitor DPI aware). The pure parts
//! (validation, cropping, colour conversion, PNG encoding, hide/restore ordering) are tested with
//! synthetic frames; the GDI calls in `native` are never run by tests.

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

pub mod error {
    #[cfg(not(windows))]
    pub const UNSUPPORTED: &str = "unsupported";
    pub const BUSY: &str = "busy";
    pub const DELAY: &str = "delay";
    pub const WINDOW: &str = "window";
    pub const MINIMIZED: &str = "minimized";
    pub const REGION: &str = "region";
    pub const TOO_LARGE: &str = "too-large";
    pub const NONE: &str = "none";
    pub const FAILED: &str = "failed";
}

/// Longest delay a user can ask for, in milliseconds.
pub const MAX_DELAY_MS: u32 = 10_000;
/// Time given to the desktop compositor to remove the hidden Writer window from the screen.
pub const SETTLE_MS: u64 = 300;
/// Largest picture accepted (64 Mi pixels, 256 MiB of BGRA); larger desktops must pick a display.
pub const MAX_PIXELS: u64 = 64 * 1024 * 1024;
const MAX_TITLE: usize = 160;

/// A rectangle in physical pixels. For the desktop it is in virtual-screen coordinates, for
/// `capture_crop` it is relative to the stored frame's top-left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    pub fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Rect { x, y, width, height }
    }
    fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }
    fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }
    /// Overlap of two rectangles, `None` when they do not share a pixel.
    pub fn intersect(&self, other: &Rect) -> Option<Rect> {
        let x = (self.x as i64).max(other.x as i64);
        let y = (self.y as i64).max(other.y as i64);
        let r = self.right().min(other.right());
        let b = self.bottom().min(other.bottom());
        (r > x && b > y).then(|| Rect::new(x as i32, y as i32, (r - x) as u32, (b - y) as u32))
    }
}

/// Rejects empty pictures and pictures above `MAX_PIXELS`.
pub fn check_size(width: u32, height: u32) -> Result<(), &'static str> {
    if width == 0 || height == 0 {
        return Err(error::REGION);
    }
    if width as u64 * height as u64 > MAX_PIXELS {
        return Err(error::TOO_LARGE);
    }
    Ok(())
}

/// An RGBA picture with its top-left position on the desktop.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl Frame {
    /// Builds a frame from top-down 32-bit BGRX/BGRA rows (GDI's layout). GDI leaves the alpha
    /// byte undefined, so every pixel becomes opaque.
    pub fn from_bgra(x: i32, y: i32, width: u32, height: u32, mut data: Vec<u8>) -> Result<Frame, &'static str> {
        check_size(width, height)?;
        if data.len() as u64 != width as u64 * height as u64 * 4 {
            return Err(error::FAILED);
        }
        for px in data.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }
        Ok(Frame { x, y, width, height, rgba: data })
    }

    /// Copies `rect` (relative to this frame) into a new frame; the part outside is dropped.
    pub fn crop(&self, rect: &Rect) -> Result<Frame, &'static str> {
        let own = Rect::new(0, 0, self.width, self.height);
        let r = own.intersect(rect).ok_or(error::REGION)?;
        let stride = self.width as usize * 4;
        let mut rgba = Vec::with_capacity(r.width as usize * r.height as usize * 4);
        for row in r.y as usize..r.y as usize + r.height as usize {
            let start = row * stride + r.x as usize * 4;
            rgba.extend_from_slice(&self.rgba[start..start + r.width as usize * 4]);
        }
        Ok(Frame { x: self.x + r.x, y: self.y + r.y, width: r.width, height: r.height, rgba })
    }
}

/// What the dialog receives: a PNG data URL plus its size and desktop position.
#[derive(Clone, Debug, Serialize)]
pub struct Shot {
    pub src: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
}

pub fn encode(frame: &Frame) -> Result<Shot, &'static str> {
    check_size(frame.width, frame.height)?;
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, frame.width, frame.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|_| error::FAILED)?;
        writer.write_image_data(&frame.rgba).map_err(|_| error::FAILED)?;
        writer.finish().map_err(|_| error::FAILED)?;
    }
    let data = base64::engine::general_purpose::STANDARD.encode(&png_bytes);
    Ok(Shot {
        src: format!("data:image/png;base64,{data}"),
        width: frame.width,
        height: frame.height,
        x: frame.x,
        y: frame.y,
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// The whole desktop or `area` (a display's bounds, or any part of the desktop).
    Screen,
    /// One top-level window identified by `window`.
    Window,
}

fn yes() -> bool {
    true
}

/// `capture_take` request from the dialog.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub mode: Mode,
    /// Window id from `capture_targets` (decimal handle as a string).
    #[serde(default)]
    pub window: Option<String>,
    /// Part of the desktop for `Screen`; the whole virtual desktop when absent.
    #[serde(default)]
    pub area: Option<Rect>,
    /// Delay before capturing, in milliseconds (0..=MAX_DELAY_MS).
    #[serde(default)]
    pub delay: u32,
    /// Hide the Writer window while capturing (default true).
    #[serde(default = "yes")]
    pub hide: bool,
    /// Keep the frame in memory for `capture_crop` (region selection).
    #[serde(default)]
    pub keep: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Screen(Option<Rect>),
    Window(isize),
}

pub fn parse_window_id(id: &str) -> Result<isize, &'static str> {
    let id = id.trim();
    if id.is_empty() || id.len() > 24 {
        return Err(error::WINDOW);
    }
    match id.parse::<isize>() {
        Ok(0) | Err(_) => Err(error::WINDOW),
        Ok(v) => Ok(v),
    }
}

/// Validates a request before anything is hidden or captured.
pub fn plan(request: &Request) -> Result<Target, &'static str> {
    if request.delay > MAX_DELAY_MS {
        return Err(error::DELAY);
    }
    match request.mode {
        Mode::Window => {
            if request.keep {
                return Err(error::WINDOW);
            }
            Ok(Target::Window(parse_window_id(request.window.as_deref().unwrap_or(""))?))
        }
        Mode::Screen => {
            if let Some(a) = request.area {
                check_size(a.width, a.height)?;
            }
            Ok(Target::Screen(request.area))
        }
    }
}

/// Where pixels come from; `native::Native` on Windows, synthetic frames in tests.
pub trait Source {
    fn desktop(&self) -> Result<Rect, &'static str>;
    /// `area` is already clipped to `desktop()`.
    fn screen(&self, area: Rect) -> Result<Frame, &'static str>;
    fn window(&self, id: isize) -> Result<Frame, &'static str>;
}

/// The Writer window around a capture.
pub trait Host {
    fn hide(&self) -> Result<(), &'static str>;
    fn restore(&self);
    fn sleep(&self, ms: u64);
}

struct Restore<'a>(&'a dyn Host);
impl Drop for Restore<'_> {
    fn drop(&mut self) {
        self.0.restore();
    }
}

/// Validates, hides Writer if asked, waits, captures and always shows Writer again.
pub fn take(source: &dyn Source, host: &dyn Host, request: &Request) -> Result<Frame, &'static str> {
    let target = plan(request)?;
    let _restore = if request.hide {
        let guard = Restore(host);
        host.hide()?;
        Some(guard)
    } else {
        None
    };
    let wait = request.delay as u64 + if request.hide { SETTLE_MS } else { 0 };
    if wait > 0 {
        host.sleep(wait);
    }
    match target {
        Target::Window(id) => source.window(id),
        Target::Screen(area) => {
            let desktop = source.desktop()?;
            let area = match area {
                Some(a) => a.intersect(&desktop).ok_or(error::REGION)?,
                None => desktop,
            };
            check_size(area.width, area.height)?;
            source.screen(area)
        }
    }
}

/// One capture at a time, across all windows.
static BUSY: AtomicBool = AtomicBool::new(false);
pub struct Busy(());
impl Busy {
    pub fn acquire() -> Result<Busy, &'static str> {
        BUSY.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| Busy(()))
            .map_err(|_| error::BUSY)
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::Release);
    }
}

/// Last desktop frame of a region capture; in memory only.
static LAST: Mutex<Option<Frame>> = Mutex::new(None);

fn last() -> std::sync::MutexGuard<'static, Option<Frame>> {
    LAST.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn store_last(frame: Option<Frame>) {
    *last() = frame;
}

pub fn crop_last(rect: &Rect) -> Result<Shot, &'static str> {
    let guard = last();
    let frame = guard.as_ref().ok_or(error::NONE)?;
    encode(&frame.crop(rect)?)
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Display {
    #[serde(flatten)]
    pub rect: Rect,
    pub primary: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct WindowInfo {
    pub id: String,
    pub title: String,
    #[serde(flatten)]
    pub rect: Rect,
}

#[derive(Clone, Debug, Serialize)]
pub struct Targets {
    pub desktop: Rect,
    pub displays: Vec<Display>,
    pub windows: Vec<WindowInfo>,
}

/// Trims a window title for display: no control characters, bounded length.
pub fn clean_title(raw: &str) -> String {
    let mut out: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if out.chars().count() > MAX_TITLE {
        out = out.chars().take(MAX_TITLE - 1).collect::<String>() + "…";
    }
    out
}

/// Orders displays primary first, then left-to-right, top-to-bottom.
pub fn sort_displays(list: &mut [Display]) {
    list.sort_by_key(|d| (!d.primary, d.rect.x, d.rect.y));
}

// ------------------------------------------------------------------------------- commands

struct Window(tauri::WebviewWindow);
impl Host for Window {
    fn hide(&self) -> Result<(), &'static str> {
        self.0.hide().map_err(|_| error::FAILED)
    }
    fn restore(&self) {
        let _ = self.0.show();
        let _ = self.0.set_focus();
    }
    fn sleep(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
}

/// Desktop bounds, displays and capturable top-level windows (Writer's own are left out).
#[tauri::command]
pub async fn capture_targets() -> Result<Targets, &'static str> {
    tauri::async_runtime::spawn_blocking(native::targets)
        .await
        .map_err(|_| error::FAILED)?
}

/// Captures now (after `delay`) and returns a PNG data URL.
#[tauri::command]
pub async fn capture_take(window: tauri::WebviewWindow, request: Request) -> Result<Shot, &'static str> {
    let busy = Busy::acquire()?;
    store_last(None);
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = busy;
        let frame = take(&native::Native, &Window(window), &request)?;
        let shot = encode(&frame)?;
        if request.keep {
            store_last(Some(frame));
        }
        Ok(shot)
    })
    .await
    .map_err(|_| error::FAILED)?
}

/// Crops the frame kept by the last region capture.
#[tauri::command]
pub async fn capture_crop(rect: Rect) -> Result<Shot, &'static str> {
    tauri::async_runtime::spawn_blocking(move || crop_last(&rect))
        .await
        .map_err(|_| error::FAILED)?
}

/// Forgets the frame kept for region selection.
#[tauri::command]
pub fn capture_clear() {
    store_last(None);
}

// ------------------------------------------------------------------------------- Win32

#[cfg(not(windows))]
mod native {
    use super::*;
    pub struct Native;
    impl Source for Native {
        fn desktop(&self) -> Result<Rect, &'static str> {
            Err(error::UNSUPPORTED)
        }
        fn screen(&self, _: Rect) -> Result<Frame, &'static str> {
            Err(error::UNSUPPORTED)
        }
        fn window(&self, _: isize) -> Result<Frame, &'static str> {
            Err(error::UNSUPPORTED)
        }
    }
    pub fn targets() -> Result<Targets, &'static str> {
        Err(error::UNSUPPORTED)
    }
}

#[cfg(windows)]
#[allow(non_snake_case, clippy::upper_case_acronyms)]
mod native {
    use super::*;
    use std::ffi::c_void;

    type HWND = isize;
    type HDC = isize;
    type HGDIOBJ = isize;
    type HMONITOR = isize;
    type BOOL = i32;

    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    struct RECT {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }
    #[repr(C)]
    struct BITMAPINFOHEADER {
        biSize: u32,
        biWidth: i32,
        biHeight: i32,
        biPlanes: u16,
        biBitCount: u16,
        biCompression: u32,
        biSizeImage: u32,
        biXPelsPerMeter: i32,
        biYPelsPerMeter: i32,
        biClrUsed: u32,
        biClrImportant: u32,
    }
    #[repr(C)]
    struct BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER,
        bmiColors: [u32; 1],
    }
    #[repr(C)]
    struct MONITORINFO {
        cbSize: u32,
        rcMonitor: RECT,
        rcWork: RECT,
        dwFlags: u32,
    }

    type EnumWindowsProc = unsafe extern "system" fn(HWND, isize) -> BOOL;
    type MonitorEnumProc = unsafe extern "system" fn(HMONITOR, HDC, *mut RECT, isize) -> BOOL;

    #[link(name = "user32")]
    extern "system" {
        fn GetDC(hwnd: HWND) -> HDC;
        fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
        fn GetSystemMetrics(index: i32) -> i32;
        fn EnumWindows(cb: EnumWindowsProc, lparam: isize) -> BOOL;
        fn EnumDisplayMonitors(hdc: HDC, clip: *const RECT, cb: MonitorEnumProc, lparam: isize) -> BOOL;
        fn GetMonitorInfoW(monitor: HMONITOR, info: *mut MONITORINFO) -> BOOL;
        fn IsWindow(hwnd: HWND) -> BOOL;
        fn IsWindowVisible(hwnd: HWND) -> BOOL;
        fn IsIconic(hwnd: HWND) -> BOOL;
        fn GetWindowTextLengthW(hwnd: HWND) -> i32;
        fn GetWindowTextW(hwnd: HWND, text: *mut u16, max: i32) -> i32;
        fn GetWindowThreadProcessId(hwnd: HWND, pid: *mut u32) -> u32;
        fn GetWindowRect(hwnd: HWND, rect: *mut RECT) -> BOOL;
        fn PrintWindow(hwnd: HWND, hdc: HDC, flags: u32) -> BOOL;
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: HWND, index: i32) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn GetWindowLongW(hwnd: HWND, index: i32) -> i32;
    }
    #[link(name = "gdi32")]
    extern "system" {
        fn CreateCompatibleDC(hdc: HDC) -> HDC;
        fn DeleteDC(hdc: HDC) -> BOOL;
        fn CreateCompatibleBitmap(hdc: HDC, w: i32, h: i32) -> HGDIOBJ;
        fn SelectObject(hdc: HDC, obj: HGDIOBJ) -> HGDIOBJ;
        fn DeleteObject(obj: HGDIOBJ) -> BOOL;
        fn BitBlt(dst: HDC, x: i32, y: i32, w: i32, h: i32, src: HDC, sx: i32, sy: i32, rop: u32) -> BOOL;
        fn GetDIBits(hdc: HDC, bmp: HGDIOBJ, start: u32, lines: u32, bits: *mut c_void, info: *mut BITMAPINFO, usage: u32) -> i32;
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: HWND, attr: u32, value: *mut c_void, size: u32) -> i32;
    }

    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const SM_CYVIRTUALSCREEN: i32 = 79;
    const SRCCOPY: u32 = 0x00CC_0020;
    const CAPTUREBLT: u32 = 0x4000_0000;
    const PW_RENDERFULLCONTENT: u32 = 2;
    const GWL_EXSTYLE: i32 = -20;
    const WS_EX_TOOLWINDOW: isize = 0x80;
    const WS_EX_NOACTIVATE: isize = 0x0800_0000;
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const DWMWA_CLOAKED: u32 = 14;
    const MONITORINFOF_PRIMARY: u32 = 1;

    fn ex_style(hwnd: HWND) -> isize {
        #[cfg(target_pointer_width = "64")]
        unsafe {
            GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
        }
        #[cfg(target_pointer_width = "32")]
        unsafe {
            GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 as isize
        }
    }

    fn rect_of(r: RECT) -> Option<Rect> {
        let w = r.right as i64 - r.left as i64;
        let h = r.bottom as i64 - r.top as i64;
        (w > 0 && h > 0 && w <= u32::MAX as i64 && h <= u32::MAX as i64)
            .then(|| Rect::new(r.left, r.top, w as u32, h as u32))
    }

    /// Screen DC released on drop.
    struct ScreenDc(HDC);
    impl ScreenDc {
        fn get() -> Result<ScreenDc, &'static str> {
            let dc = unsafe { GetDC(0) };
            if dc == 0 {
                Err(error::FAILED)
            } else {
                Ok(ScreenDc(dc))
            }
        }
    }
    impl Drop for ScreenDc {
        fn drop(&mut self) {
            unsafe { ReleaseDC(0, self.0) };
        }
    }

    /// Paints into a fresh `width`×`height` bitmap with `draw(memory_dc)` and returns its
    /// top-down BGRA bytes.
    fn paint(width: u32, height: u32, draw: impl FnOnce(HDC) -> bool) -> Result<Vec<u8>, &'static str> {
        check_size(width, height)?;
        let (w, h) = (i32::try_from(width).map_err(|_| error::TOO_LARGE)?, i32::try_from(height).map_err(|_| error::TOO_LARGE)?);
        let screen = ScreenDc::get()?;
        unsafe {
            let mem = CreateCompatibleDC(screen.0);
            if mem == 0 {
                return Err(error::FAILED);
            }
            let bmp = CreateCompatibleBitmap(screen.0, w, h);
            if bmp == 0 {
                DeleteDC(mem);
                return Err(error::TOO_LARGE);
            }
            let old = SelectObject(mem, bmp);
            let drawn = draw(mem);
            SelectObject(mem, old);
            let mut result = Err(error::FAILED);
            if drawn {
                let mut info = BITMAPINFO {
                    bmiHeader: BITMAPINFOHEADER {
                        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                        biWidth: w,
                        biHeight: -h,
                        biPlanes: 1,
                        biBitCount: 32,
                        biCompression: 0,
                        biSizeImage: 0,
                        biXPelsPerMeter: 0,
                        biYPelsPerMeter: 0,
                        biClrUsed: 0,
                        biClrImportant: 0,
                    },
                    bmiColors: [0],
                };
                let mut data = Vec::new();
                if data.try_reserve_exact(width as usize * height as usize * 4).is_ok() {
                    data.resize(width as usize * height as usize * 4, 0u8);
                    let lines = GetDIBits(mem, bmp, 0, height, data.as_mut_ptr().cast(), &mut info, 0);
                    if lines == h {
                        result = Ok(data);
                    }
                } else {
                    result = Err(error::TOO_LARGE);
                }
            }
            DeleteObject(bmp);
            DeleteDC(mem);
            result
        }
    }

    pub struct Native;

    impl Source for Native {
        fn desktop(&self) -> Result<Rect, &'static str> {
            let r = unsafe {
                RECT {
                    left: GetSystemMetrics(SM_XVIRTUALSCREEN),
                    top: GetSystemMetrics(SM_YVIRTUALSCREEN),
                    right: GetSystemMetrics(SM_XVIRTUALSCREEN) + GetSystemMetrics(SM_CXVIRTUALSCREEN),
                    bottom: GetSystemMetrics(SM_YVIRTUALSCREEN) + GetSystemMetrics(SM_CYVIRTUALSCREEN),
                }
            };
            rect_of(r).ok_or(error::FAILED)
        }

        fn screen(&self, area: Rect) -> Result<Frame, &'static str> {
            let screen = ScreenDc::get()?;
            let data = paint(area.width, area.height, |mem| unsafe {
                BitBlt(mem, 0, 0, area.width as i32, area.height as i32, screen.0, area.x, area.y, SRCCOPY | CAPTUREBLT) != 0
            })?;
            Frame::from_bgra(area.x, area.y, area.width, area.height, data)
        }

        fn window(&self, id: isize) -> Result<Frame, &'static str> {
            unsafe {
                if IsWindow(id) == 0 || own(id) || IsWindowVisible(id) == 0 {
                    return Err(error::WINDOW);
                }
                if IsIconic(id) != 0 {
                    return Err(error::MINIMIZED);
                }
                let mut wr = RECT::default();
                if GetWindowRect(id, &mut wr) == 0 {
                    return Err(error::WINDOW);
                }
                let whole = rect_of(wr).ok_or(error::WINDOW)?;
                // The visible frame, without the invisible resize borders and shadow.
                let visible = frame_bounds(id).and_then(|v| v.intersect(&whole)).unwrap_or(whole);
                let printed = paint(whole.width, whole.height, |mem| PrintWindow(id, mem, PW_RENDERFULLCONTENT) != 0);
                match printed {
                    Ok(data) => {
                        let frame = Frame::from_bgra(whole.x, whole.y, whole.width, whole.height, data)?;
                        frame.crop(&Rect::new(visible.x - whole.x, visible.y - whole.y, visible.width, visible.height))
                    }
                    Err(e) if e == error::TOO_LARGE => Err(e),
                    // Some windows refuse PrintWindow: copy what is on screen instead.
                    Err(_) => {
                        let area = visible.intersect(&self.desktop()?).ok_or(error::WINDOW)?;
                        self.screen(area)
                    }
                }
            }
        }
    }

    fn own(hwnd: HWND) -> bool {
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        pid == std::process::id()
    }

    fn frame_bounds(hwnd: HWND) -> Option<Rect> {
        let mut r = RECT::default();
        let hr = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut r as *mut RECT).cast(), std::mem::size_of::<RECT>() as u32) };
        if hr == 0 {
            rect_of(r)
        } else {
            None
        }
    }

    fn cloaked(hwnd: HWND) -> bool {
        let mut v = 0u32;
        let hr = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut v as *mut u32).cast(), 4) };
        hr == 0 && v != 0
    }

    unsafe extern "system" fn on_window(hwnd: HWND, lparam: isize) -> BOOL {
        let list = &mut *(lparam as *mut Vec<WindowInfo>);
        if list.len() >= 500 {
            return 0;
        }
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || own(hwnd) || cloaked(hwnd) {
            return 1;
        }
        if ex_style(hwnd) & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0 {
            return 1;
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return 1;
        }
        let mut buf = vec![0u16; len as usize + 1];
        let got = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        let title = clean_title(&String::from_utf16_lossy(&buf[..got.max(0) as usize]));
        let mut wr = RECT::default();
        let rect = if GetWindowRect(hwnd, &mut wr) != 0 { rect_of(wr) } else { None };
        if let (false, Some(rect)) = (title.is_empty(), frame_bounds(hwnd).or(rect)) {
            list.push(WindowInfo { id: hwnd.to_string(), title, rect });
        }
        1
    }

    unsafe extern "system" fn on_monitor(monitor: HMONITOR, _: HDC, _: *mut RECT, lparam: isize) -> BOOL {
        let list = &mut *(lparam as *mut Vec<Display>);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, rcMonitor: RECT::default(), rcWork: RECT::default(), dwFlags: 0 };
        if GetMonitorInfoW(monitor, &mut info) != 0 {
            if let Some(rect) = rect_of(info.rcMonitor) {
                list.push(Display { rect, primary: info.dwFlags & MONITORINFOF_PRIMARY != 0 });
            }
        }
        (list.len() < 32) as BOOL
    }

    pub fn targets() -> Result<Targets, &'static str> {
        let desktop = Native.desktop()?;
        let mut displays: Vec<Display> = Vec::new();
        let mut windows: Vec<WindowInfo> = Vec::new();
        unsafe {
            EnumDisplayMonitors(0, std::ptr::null(), on_monitor, &mut displays as *mut Vec<Display> as isize);
            EnumWindows(on_window, &mut windows as *mut Vec<WindowInfo> as isize);
        }
        sort_displays(&mut displays);
        Ok(Targets { desktop, displays, windows })
    }
}

#[cfg(test)]
#[path = "capture_tests.rs"]
mod tests;

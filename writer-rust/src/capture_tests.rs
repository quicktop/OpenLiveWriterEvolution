// Capture (contract #07) tests. Only synthetic frames: no desktop, window or GDI call is made.
use super::*;
use std::cell::RefCell;

/// A synthetic desktop: pixel (x, y) is BGRA (x, y, x^y, 0) in desktop coordinates.
struct Fake {
    desktop: Rect,
    log: RefCell<Vec<String>>,
}

fn bgra_at(desktop: &Rect, area: Rect) -> Vec<u8> {
    let mut out = Vec::new();
    for y in area.y..area.y + area.height as i32 {
        for x in area.x..area.x + area.width as i32 {
            let (lx, ly) = ((x - desktop.x) as u8, (y - desktop.y) as u8);
            out.extend_from_slice(&[lx, ly, lx ^ ly, 0]);
        }
    }
    out
}

impl Source for Fake {
    fn desktop(&self) -> Result<Rect, &'static str> {
        self.log.borrow_mut().push("desktop".into());
        Ok(self.desktop)
    }
    fn screen(&self, area: Rect) -> Result<Frame, &'static str> {
        self.log.borrow_mut().push(format!("screen {} {} {} {}", area.x, area.y, area.width, area.height));
        Frame::from_bgra(area.x, area.y, area.width, area.height, bgra_at(&self.desktop, area))
    }
    fn window(&self, id: isize) -> Result<Frame, &'static str> {
        self.log.borrow_mut().push(format!("window {id}"));
        if id == 7 {
            Err(error::MINIMIZED)
        } else {
            Frame::from_bgra(10, 20, 2, 1, vec![1, 2, 3, 0, 4, 5, 6, 0])
        }
    }
}

struct FakeHost<'a> {
    log: &'a RefCell<Vec<String>>,
    fail_hide: bool,
}
impl Host for FakeHost<'_> {
    fn hide(&self) -> Result<(), &'static str> {
        self.log.borrow_mut().push("hide".into());
        if self.fail_hide {
            Err(error::FAILED)
        } else {
            Ok(())
        }
    }
    fn restore(&self) {
        self.log.borrow_mut().push("restore".into());
    }
    fn sleep(&self, ms: u64) {
        self.log.borrow_mut().push(format!("sleep {ms}"));
    }
}

fn fake() -> Fake {
    // Two side-by-side "displays", the left one at negative coordinates.
    Fake { desktop: Rect::new(-40, 0, 80, 30), log: RefCell::new(Vec::new()) }
}

fn request(json: &str) -> Request {
    serde_json::from_str(json).expect("request parses")
}

fn run(f: &Fake, json: &str, fail_hide: bool) -> Result<Frame, &'static str> {
    let host = FakeHost { log: &f.log, fail_hide };
    take(f, &host, &request(json))
}

fn decode(src: &str) -> (u32, u32, Vec<u8>) {
    let b64 = src.strip_prefix("data:image/png;base64,").expect("png data url");
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
    let mut buf = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut buf).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgba);
    buf.truncate(info.buffer_size());
    (info.width, info.height, buf)
}

#[test]
fn capture_rect_intersection_handles_negative_and_disjoint() {
    let a = Rect::new(-10, -10, 20, 20);
    assert_eq!(a.intersect(&Rect::new(0, 0, 100, 100)), Some(Rect::new(0, 0, 10, 10)));
    assert_eq!(a.intersect(&Rect::new(10, 0, 5, 5)), None, "touching edges share no pixel");
    let huge = Rect::new(i32::MAX - 1, 0, u32::MAX, 1);
    assert_eq!(huge.intersect(&Rect::new(i32::MAX - 1, 0, 1, 1)), Some(Rect::new(i32::MAX - 1, 0, 1, 1)));
}

#[test]
fn capture_bgra_to_opaque_rgba_and_length_checked() {
    let f = Frame::from_bgra(0, 0, 2, 1, vec![1, 2, 3, 0, 9, 8, 7, 128]).unwrap();
    assert_eq!(f.rgba, vec![3, 2, 1, 255, 7, 8, 9, 255]);
    assert_eq!(Frame::from_bgra(0, 0, 2, 2, vec![0; 8]), Err(error::FAILED));
    assert_eq!(Frame::from_bgra(0, 0, 0, 2, vec![]), Err(error::REGION));
    assert_eq!(check_size(16_384, 4_097), Err(error::TOO_LARGE));
    assert_eq!(check_size(16_384, 4_096), Ok(()));
}

#[test]
fn capture_crop_clips_and_keeps_desktop_position() {
    let f = fake();
    let frame = f.screen(f.desktop).unwrap();
    let part = frame.crop(&Rect::new(38, 5, 4, 2)).unwrap();
    assert_eq!((part.x, part.y, part.width, part.height), (-2, 5, 4, 2));
    // First pixel is desktop-local (38, 5): BGRA (38, 5, 38^5) -> RGBA (38^5, 5, 38).
    assert_eq!(&part.rgba[..4], &[38 ^ 5, 5, 38, 255]);
    let clipped = frame.crop(&Rect::new(78, 28, 10, 10)).unwrap();
    assert_eq!((clipped.width, clipped.height), (2, 2));
    assert_eq!(frame.crop(&Rect::new(80, 0, 5, 5)), Err(error::REGION));
    assert_eq!(frame.crop(&Rect::new(-5, -5, 5, 5)), Err(error::REGION));
}

#[test]
fn capture_png_data_url_round_trips() {
    let f = fake();
    let frame = f.screen(Rect::new(-3, 4, 7, 5)).unwrap();
    let shot = encode(&frame).unwrap();
    assert_eq!((shot.width, shot.height, shot.x, shot.y), (7, 5, -3, 4));
    let (w, h, rgba) = decode(&shot.src);
    assert_eq!((w, h), (7, 5));
    assert_eq!(rgba, frame.rgba);
}

#[test]
fn capture_requests_are_validated_before_hiding() {
    let f = fake();
    assert_eq!(run(&f, r#"{"mode":"screen","delay":10001}"#, false), Err(error::DELAY));
    assert_eq!(run(&f, r#"{"mode":"window"}"#, false), Err(error::WINDOW));
    assert_eq!(run(&f, r#"{"mode":"window","window":"0"}"#, false), Err(error::WINDOW));
    assert_eq!(run(&f, r#"{"mode":"window","window":"12x"}"#, false), Err(error::WINDOW));
    assert_eq!(run(&f, r#"{"mode":"window","window":"5","keep":true}"#, false), Err(error::WINDOW));
    assert_eq!(run(&f, r#"{"mode":"screen","area":{"x":0,"y":0,"width":0,"height":5}}"#, false), Err(error::REGION));
    assert!(serde_json::from_str::<Request>(r#"{"mode":"desktop"}"#).is_err());
    assert!(f.log.borrow().is_empty(), "nothing hidden or captured: {:?}", f.log.borrow());
    assert_eq!(parse_window_id(" 123456 "), Ok(123456));
    assert_eq!(parse_window_id("-77"), Ok(-77));
}

#[test]
fn capture_screen_hides_waits_and_restores_in_order() {
    let f = fake();
    let frame = run(&f, r#"{"mode":"screen","delay":3000}"#, false).unwrap();
    assert_eq!((frame.x, frame.width, frame.height), (-40, 80, 30));
    assert_eq!(
        *f.log.borrow(),
        vec!["hide", "sleep 3300", "desktop", "screen -40 0 80 30", "restore"]
    );
}

#[test]
fn capture_area_is_clipped_to_desktop_without_hiding() {
    let f = fake();
    let frame = run(&f, r#"{"mode":"screen","hide":false,"area":{"x":30,"y":-5,"width":50,"height":10}}"#, false).unwrap();
    assert_eq!((frame.x, frame.y, frame.width, frame.height), (30, 0, 10, 5));
    assert_eq!(*f.log.borrow(), vec!["desktop", "screen 30 0 10 5"]);
    let off = run(&f, r#"{"mode":"screen","hide":false,"area":{"x":500,"y":0,"width":5,"height":5}}"#, false);
    assert_eq!(off, Err(error::REGION));
}

#[test]
fn capture_window_errors_still_restore_writer() {
    let f = fake();
    assert_eq!(run(&f, r#"{"mode":"window","window":"7"}"#, false), Err(error::MINIMIZED));
    assert_eq!(*f.log.borrow(), vec!["hide", "sleep 300", "window 7", "restore"]);
    f.log.borrow_mut().clear();
    assert_eq!(run(&f, r#"{"mode":"window","window":"8","hide":false}"#, false).unwrap().rgba, vec![3, 2, 1, 255, 6, 5, 4, 255]);
    assert_eq!(*f.log.borrow(), vec!["window 8"]);
}

#[test]
fn capture_failed_hide_restores_and_skips_capture() {
    let f = fake();
    assert_eq!(run(&f, r#"{"mode":"screen"}"#, true), Err(error::FAILED));
    assert_eq!(*f.log.borrow(), vec!["hide", "restore"]);
}

#[test]
fn capture_busy_guard_allows_one_capture_at_a_time() {
    let first = Busy::acquire().expect("free");
    assert_eq!(Busy::acquire().err(), Some(error::BUSY));
    drop(first);
    drop(Busy::acquire().expect("free again"));
}

#[test]
fn capture_last_frame_crop_and_clear() {
    let f = fake();
    store_last(None);
    assert_eq!(crop_last(&Rect::new(0, 0, 1, 1)).err(), Some(error::NONE));
    store_last(Some(f.screen(f.desktop).unwrap()));
    let shot = crop_last(&Rect::new(1, 2, 3, 4)).unwrap();
    assert_eq!((shot.x, shot.y, shot.width, shot.height), (-39, 2, 3, 4));
    let (_, _, rgba) = decode(&shot.src);
    assert_eq!(&rgba[..4], &[1 ^ 2, 2, 1, 255]);
    // The kept frame can be cropped again with another selection.
    assert!(crop_last(&Rect::new(0, 0, 80, 30)).is_ok());
    store_last(None);
    assert_eq!(crop_last(&Rect::new(0, 0, 1, 1)).err(), Some(error::NONE));
}

#[test]
fn capture_titles_and_display_order() {
    assert_eq!(clean_title("  Doc\t\u{0007}— 編輯器\r\n "), "Doc — 編輯器");
    let long = "字".repeat(400);
    let t = clean_title(&long);
    assert_eq!(t.chars().count(), 160);
    assert!(t.ends_with('…'));
    let mut list = vec![
        Display { rect: Rect::new(1920, 0, 1920, 1080), primary: false },
        Display { rect: Rect::new(-1280, 0, 1280, 1024), primary: false },
        Display { rect: Rect::new(0, 0, 1920, 1080), primary: true },
    ];
    sort_displays(&mut list);
    assert_eq!(list.iter().map(|d| d.rect.x).collect::<Vec<_>>(), vec![0, -1280, 1920]);
    let json = serde_json::to_value(&list[0]).unwrap();
    assert_eq!(json, serde_json::json!({"x":0,"y":0,"width":1920,"height":1080,"primary":true}));
}

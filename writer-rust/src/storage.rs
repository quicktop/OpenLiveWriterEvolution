//! Select the data layout once, before either WebView or any background work starts.
//!
//! Alpha 43 #7 (fail closed, never locked out):
//! * Every custom folder outside the app data folder carries a `.writer-library`
//!   marker whose id is remembered in `library-id.json`. A removed disk
//!   (`missing`), another disk mounted at the same path (`swapped`) or a folder
//!   that lost its marker (`unverified`) is never written to or recreated.
//! * A portable `Data` folder that cannot be written (`readonly`) is not used.
//! * In all those cases Writer still starts, in an isolated `Offline` library
//!   inside the local app data folder, and says why (`offline`). The user can
//!   reconnect the disk and restart, trust the folder (`storage_trust`) or
//!   schedule a switch back to the Windows defaults (no copy).
//! * A portable `Data` folder that was used before (`portable-library.json` next
//!   to the program) and is gone counts as `missing`; only a portable copy that
//!   never had one creates it.
//! * Folders are identified before anything, even a write probe, touches them.
//! * A switch that fails half way removes its own copies and keeps the original
//!   configuration; an interrupted copy can never be opened as a library.
//! * Low free space on the library volumes is reported (`notices`), not fatal.
//! * A recovery staged by the recovery wizard is applied here, before anything
//!   opens the database, under the exclusive storage lock.
//!
//! 可移除磁碟遺失或被換掉時一律不寫入、不重建；可攜 Data 無法寫入時也不使用。
//! 用過的可攜 Data 遺失時不重建；切換失敗會清掉自己複製的檔案並保留原設定。
//! 這些情況仍可啟動，改用本機的隔離「Offline」資料庫並說明原因，絕不鎖死。
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
};
type Result<T> = std::result::Result<T, &'static str>;
const FLAG: &str = "portable.flag";
const NEXT: &str = "storage-next.json";
const CONFIG: &str = "storage.json";
const PREFS: &str = "settings.json";
const MARKER: &str = ".writer-library";
const IDENTITY: &str = "library-id.json";
const OFFLINE: &str = "Offline";
/// Next to the program: the marker id of the portable library used there.
const PORTABLE: &str = "portable-library.json";
/// In every folder a switch is copying to, until the copy is in use.
const COPYING: &str = ".writer-copying";
/// Free space below this on a library volume is reported (not fatal).
pub const LOW_SPACE: u64 = 256 << 20;
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Paths {
    drafts: PathBuf,
    images: PathBuf,
    backups: PathBuf,
}
impl Paths {
    fn new(base: &Path) -> Self {
        let drafts = base.join("Drafts");
        Self {
            images: drafts.join("attachments"),
            drafts,
            backups: base.join("Backups"),
        }
    }
    fn dirs(&self) -> [&Path; 3] {
        [&self.drafts, &self.images, &self.backups]
    }
}
static ACTIVE: OnceLock<Paths> = OnceLock::new();
/// `(drafts root, verified markers)` of the running session.
static GUARD: OnceLock<(PathBuf, Vec<(PathBuf, String)>)> = OnceLock::new();
pub fn images(root: &Path) -> PathBuf {
    ACTIVE
        .get()
        .filter(|p| p.drafts == root)
        .map(|p| p.images.clone())
        .unwrap_or_else(|| root.join("attachments"))
}
pub fn backups(root: &Path) -> Option<PathBuf> {
    ACTIVE
        .get()
        .filter(|p| p.drafts == root)
        .map(|p| p.backups.clone())
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Plan {
    mode: String,
    paths: Paths,
    copy: bool,
}
#[derive(Serialize, Deserialize)]
struct Pending {
    exe: PathBuf,
    source: Paths,
    plan: Plan,
    /// The destination when the switch was scheduled (absent before alpha 68).
    #[serde(default)]
    seen: Option<Seen>,
}
/// Tells whether the scheduled destination is still the same disk.
#[derive(Serialize, Deserialize, PartialEq)]
struct Seen {
    markers: Vec<Option<String>>,
    library: bool,
}
impl Seen {
    fn new(paths: &Paths) -> Result<Self> {
        let markers = paths.dirs().into_iter().map(|d| match read_marker(d) {
            Err("unverified") => Ok(Some(String::new())),
            other => other,
        });
        Ok(Self {
            markers: markers.collect::<Result<_>>()?,
            library: paths.drafts.join(crate::store::DATABASE).is_file(),
        })
    }
}
pub struct Storage {
    pub base: PathBuf,
    home: PathBuf,
    exe: PathBuf,
    portable: bool,
    paths: Paths,
    _lock: fs::File,
    changes: std::sync::Mutex<()>,
    warning: Option<String>,
    /// Why the configured folders are not in use (`missing`, `swapped`,
    /// `unverified`, `readonly`); `None` in normal operation.
    offline: Option<&'static str>,
    /// The configured folders while `offline`.
    configured: Option<Paths>,
    /// Verified volume markers of custom folders.
    markers: Vec<(PathBuf, String)>,
    /// Non-fatal startup notes (`space:<which>:<free>`, `recovered:<folder>`,
    /// `recovery-failed:<code>`, `recovery-waiting`).
    notices: Vec<String>,
}
fn disk<T>(r: io::Result<T>) -> Result<T> {
    r.map_err(|_| "disk")
}
fn write_json(path: &Path, value: &impl Serialize) -> Result<()> {
    let mut tmp = disk(tempfile::NamedTempFile::new_in(
        path.parent().ok_or("path")?,
    ))?;
    serde_json::to_writer_pretty(&mut tmp, value).map_err(|_| "disk")?;
    disk(tmp.flush())?;
    disk(tmp.as_file().sync_all())?;
    tmp.persist(path).map_err(|_| "disk")?;
    Ok(())
}
fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T> {
    serde_json::from_reader(disk(fs::File::open(path))?).map_err(|_| "config")
}
fn ordinary(path: &Path) -> Result<fs::Metadata> {
    let m = disk(fs::symlink_metadata(path))?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Err("link");
    }
    if m.is_symlink() {
        return Err("link");
    }
    Ok(m)
}
/// Checks that `path` is a writable local folder. Missing parts are created
/// only with `create`.
fn safe_dir(path: &Path, create: bool) -> Result<()> {
    if !path.is_absolute()
        || path.parent().is_none()
        || path
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err("path");
    }
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err("path");
    }
    for dir in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        if !disk(dir.try_exists())? {
            if !create {
                return Err("missing");
            }
            disk(fs::create_dir(dir))?;
        }
        if !ordinary(dir)?.is_dir() {
            return Err("path");
        }
    }
    disk(tempfile::NamedTempFile::new_in(path))?;
    Ok(())
}
fn overlap(a: &Path, b: &Path) -> bool {
    // Windows ignores case and may resolve short names. Never recurse into a destination.
    let key = |p: &Path| {
        PathBuf::from(
            fs::canonicalize(p)
                .unwrap_or_else(|_| p.to_owned())
                .to_string_lossy()
                .to_lowercase(),
        )
    };
    let (a, b) = (key(a), key(b));
    a.starts_with(&b) || b.starts_with(&a)
}
fn validate(p: &Paths, old: &Paths, copy: bool, base: &Path, create: bool) -> Result<()> {
    for (i, d) in p.dirs().into_iter().enumerate() {
        safe_dir(d, create)?;
        if base.starts_with(d)
            || overlap(d, &base.join("EBWebView"))
            || overlap(d, &base.join("Restored"))
        {
            return Err("overlap");
        }
        for j in 0..i {
            if overlap(d, p.dirs()[j]) && !(i == 1 && d == p.drafts.join("attachments")) {
                return Err("overlap");
            }
        }
        if d == old.dirs()[i] {
            continue;
        }
        for (k, src) in old.dirs().into_iter().enumerate() {
            if overlap(src, d)
                && !(i == 1
                    && k == 0
                    && p.drafts == old.drafts
                    && d == old.drafts.join("attachments"))
            {
                return Err("overlap");
            }
        }
        // The rest of an interrupted copy is not a library to continue with.
        if d.join(COPYING).exists() {
            return Err("occupied");
        }
        if disk(fs::read_dir(d))?.next().is_some() {
            let empty_images = d.join("attachments");
            let only_empty = i == 0
                && empty_images == p.images
                && disk(fs::read_dir(d))?.count() == 1
                && empty_images.is_dir()
                && disk(fs::read_dir(empty_images))?.next().is_none();
            if !only_empty && (copy || (i == 0 && !d.join(crate::store::DATABASE).is_file())) {
                return Err("occupied");
            }
        }
    }
    Ok(())
}
// The old installation stays intact. Never replace a file at the destination.
// `made` lists what was created. The identity of the source folder is not
// copied: two disks with one id could be mistaken for each other.
fn copy_tree(src: &Path, dest: &Path, skip: &[&str], made: &mut Vec<PathBuf>) -> Result<()> {
    for entry in disk(fs::read_dir(src))? {
        let entry = disk(entry)?;
        let name = entry.file_name();
        if skip.iter().any(|s| name.eq_ignore_ascii_case(s)) {
            continue;
        }
        let path = entry.path();
        let to = dest.join(name);
        let meta = ordinary(&path)?;
        if meta.is_dir() {
            disk(fs::create_dir(&to))?;
            made.push(to.clone());
            copy_tree(&path, &to, &[], made)?;
        } else if meta.is_file() {
            let mut output = disk(fs::File::create_new(&to))?;
            made.push(to);
            let mut input = disk(fs::File::open(path))?;
            if disk(io::copy(&mut input, &mut output))? != meta.len() {
                return Err("disk");
            }
            disk(output.sync_all())?;
        } else {
            return Err("link");
        }
    }
    Ok(())
}
/// What a switch has written so far, so that a failure can take it back.
#[derive(Default)]
struct Written {
    /// `(destination, id in its COPYING file, created files and folders)`
    copies: Vec<(PathBuf, String, Vec<PathBuf>)>,
    markers: Vec<(PathBuf, String)>,
    settings: Option<PathBuf>,
}
impl Written {
    fn copy(&mut self, src: &Path, dest: &Path, images: bool) -> Result<()> {
        if src == dest {
            return Ok(());
        }
        let id = write_id(dest, COPYING).map_err(|_| "disk")?;
        self.copies.push((dest.to_owned(), id, Vec::new()));
        let made = &mut self.copies.last_mut().ok_or("disk")?.2;
        let skip: &[&str] = if images { &[MARKER, COPYING, "attachments"] } else { &[MARKER, COPYING] };
        copy_tree(src, dest, skip, made)
    }
    /// Every destination is still the disk that received the copy.
    fn intact(&self) -> bool {
        self.copies.iter().all(|(dir, id, _)| holds(dir, COPYING, id))
    }
    /// Best effort. A folder that no longer carries our id is another disk (or
    /// gone) and is left alone.
    fn undo(self) {
        for (dir, id) in &self.markers {
            if holds(dir, MARKER, id) {
                let _ = fs::remove_file(dir.join(MARKER));
            }
        }
        if let Some(path) = &self.settings {
            if self.intact() {
                let _ = fs::remove_file(path);
            }
        }
        for (dir, id, made) in &self.copies {
            if !holds(dir, COPYING, id) {
                continue;
            }
            let mut clean = true;
            for path in made.iter().rev() {
                clean &= fs::remove_file(path).or_else(|_| fs::remove_dir(path)).is_ok();
            }
            if clean {
                let _ = fs::remove_file(dir.join(COPYING));
            }
        }
    }
}
// ---- volume identity (alpha 43) -------------------------------------------------------------

#[derive(Serialize, Deserialize, Default)]
struct Identity {
    known: Vec<(PathBuf, String)>,
}
/// Custom folders that may live on another (removable) volume.
fn strict_dirs<'a>(paths: &'a Paths, base: &Path) -> Vec<&'a Path> {
    let mut out = Vec::new();
    if !paths.drafts.starts_with(base) {
        out.push(paths.drafts.as_path());
    }
    if !paths.images.starts_with(base) && !paths.images.starts_with(&paths.drafts) {
        out.push(paths.images.as_path());
    }
    if !paths.backups.starts_with(base) {
        out.push(paths.backups.as_path());
    }
    out
}
fn read_marker(dir: &Path) -> Result<Option<String>> {
    read_id(dir, MARKER)
}
fn holds(dir: &Path, name: &str, id: &str) -> bool {
    matches!(read_id(dir, name), Ok(Some(found)) if found == id)
}
fn read_id(dir: &Path, name: &str) -> Result<Option<String>> {
    let path = dir.join(name);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("disk"),
        Ok(m) if !m.is_file() => return Err("unverified"),
        Ok(_) => {}
    }
    ordinary(&path).map_err(|_| "unverified")?;
    use io::Read;
    let mut text = String::new();
    disk(disk(fs::File::open(&path))?.take(128).read_to_string(&mut text))?;
    let id = text.trim();
    match uuid::Uuid::parse_str(id) {
        Ok(u) if u.to_string() == id => Ok(Some(id.to_owned())),
        _ => Err("unverified"),
    }
}
/// Creates `name` with a new id. It appears complete or not at all.
fn write_id(dir: &Path, name: &str) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let mut f = tempfile::NamedTempFile::new_in(dir).map_err(|_| "readonly")?;
    f.write_all(id.as_bytes()).map_err(|_| "readonly")?;
    f.as_file().sync_all().map_err(|_| "readonly")?;
    f.persist_noclobber(dir.join(name)).map_err(|_| "readonly")?;
    Ok(id)
}
/// Uses the marker of a folder the user chose, or gives it one. An unreadable
/// marker is set aside, never deleted. Returns whether the marker is new.
fn adopt(dir: &Path) -> Result<(String, bool)> {
    match read_marker(dir) {
        Ok(Some(id)) => return Ok((id, false)),
        Ok(None) => {}
        Err("disk") => return Err("disk"),
        Err(_) => {
            let aside = dir.join(format!("{MARKER}.old-{}", crate::backup::now()));
            disk(fs::rename(dir.join(MARKER), aside))?;
        }
    }
    match write_id(dir, MARKER) {
        Ok(id) => Ok((id, true)),
        // Another window starting at the same time may have been faster.
        Err(e) => read_marker(dir).ok().flatten().map(|id| (id, false)).ok_or(e),
    }
}
/// `None` when nothing was ever recorded. A record that exists but cannot be
/// read is an error: it must not turn a swapped disk into a "first use".
fn load_identity(base: &Path) -> Result<Option<Identity>> {
    let path = base.join(IDENTITY);
    match path.try_exists() {
        Ok(false) => Ok(None),
        Ok(true) => read_json(&path).map(Some).map_err(|_| "unverified"),
        Err(_) => Err("unverified"),
    }
}
/// For explicit user decisions: a damaged record is set aside, never deleted.
fn renew_identity(base: &Path) -> Result<Identity> {
    let path = base.join(IDENTITY);
    if disk(path.try_exists())? {
        match read_json(&path) {
            Ok(known) => return Ok(known),
            Err("config") => disk(fs::rename(&path, base.join(format!("{IDENTITY}.old-{}", crate::backup::now()))))?,
            Err(e) => return Err(e),
        }
    }
    Ok(Identity::default())
}
impl Identity {
    fn set(&mut self, dir: &Path, id: &str) {
        self.known.retain(|(p, _)| p != dir);
        self.known.push((dir.to_owned(), id.to_owned()));
    }
}
/// A folder that has been used as a drafts folder.
fn library(drafts: &Path) -> bool {
    drafts.join(crate::store::DATABASE).is_file()
        || fs::read_dir(drafts)
            .is_ok_and(|list| list.flatten().any(|e| e.path().extension().is_some_and(|x| x == "json")))
}
/// Compares the marker of every custom folder with the record. Only reads.
/// `None`: configured before markers existed (alpha 43) and not marked yet.
fn identify(base: &Path, paths: &Paths) -> Result<Vec<(PathBuf, Option<String>)>> {
    let dirs = strict_dirs(paths, base);
    if dirs.is_empty() {
        return Ok(Vec::new());
    }
    let known = load_identity(base)?.unwrap_or_default();
    let mut out = Vec::new();
    for dir in dirs {
        let expected = known.known.iter().find(|(p, _)| p == dir).map(|(_, id)| id);
        let id = match (expected, read_marker(dir)?) {
            (Some(e), Some(m)) if *e == m => Some(m),
            (Some(_), Some(_)) => return Err("swapped"),
            // The record of a marked folder is lost: ask instead of guessing.
            (Some(_), None) | (None, Some(_)) => return Err("unverified"),
            // An empty disk with the right folder names is not the library.
            (None, None) if dir == paths.drafts && !library(dir) => return Err("unverified"),
            (None, None) => None,
        };
        out.push((dir.to_owned(), id));
    }
    Ok(out)
}
/// Marks and records the folders `identify` found without a marker.
fn register(base: &Path, found: Vec<(PathBuf, Option<String>)>) -> Result<Vec<(PathBuf, String)>> {
    let changed = found.iter().any(|(_, id)| id.is_none());
    let mut verified = Vec::new();
    for (dir, id) in found {
        let id = match id {
            Some(id) => id,
            None => adopt(&dir)?.0,
        };
        verified.push((dir, id));
    }
    if changed {
        let mut known = load_identity(base)?.unwrap_or_default();
        for (dir, id) in &verified {
            known.set(dir, id);
        }
        write_json(&base.join(IDENTITY), &known)?;
    }
    Ok(verified)
}
/// Accepts the folders as they are now (explicit user decision).
fn trust(base: &Path, paths: &Paths) -> Result<()> {
    let dirs = strict_dirs(paths, base);
    for dir in &dirs {
        if !ordinary(dir)?.is_dir() {
            return Err("missing");
        }
    }
    let mut known = renew_identity(base)?;
    for dir in dirs {
        known.set(dir, &adopt(dir)?.0);
    }
    write_json(&base.join(IDENTITY), &known)
}
/// Fails when the portable library used here before is gone. A fresh portable
/// copy (no record, no used `Data`) passes and is created as usual.
fn portable_present(exe: &Path) -> Result<()> {
    let (data, record) = (exe.join("Data"), exe.join(PORTABLE));
    let drafts = data.join("Drafts");
    if !matches!(record.try_exists(), Ok(false)) {
        // A `Data` folder brought from another portable copy is fine.
        let same = || read_json::<String>(&record).is_ok_and(|id| holds(&drafts, MARKER, &id));
        // Something else in the way of the folder is reported as unusable later.
        if !data.is_file() && !(drafts.is_dir() && (library(&drafts) || same())) {
            return Err("missing");
        }
    } else if data.join(PREFS).is_file() && !drafts.is_dir() {
        return Err("missing");
    }
    Ok(())
}
/// Marks the portable library for the write guard and records it.
fn portable_marker(exe: &Path, drafts: &Path) -> Result<Vec<(PathBuf, String)>> {
    let id = adopt(drafts)?.0;
    let record = exe.join(PORTABLE);
    if read_json::<String>(&record).ok().as_ref() != Some(&id) {
        // Optional: `Data` may be writable where the program folder is not.
        let _ = write_json(&record, &id);
    }
    Ok(vec![(drafts.to_owned(), id)])
}
/// Marker check used before every library write (`guard`).
pub(crate) fn check_markers(markers: &[(PathBuf, String)]) -> Result<()> {
    for (dir, id) in markers {
        match read_marker(dir) {
            Ok(Some(m)) if &m == id => {}
            Ok(Some(_)) => return Err("volume-swapped"),
            _ => return Err("volume-missing"),
        }
    }
    Ok(())
}
/// Fails when a custom library folder of this session was removed or
/// replaced by another disk. Other roots (tests, restored copies) pass.
pub fn guard(root: &Path) -> io::Result<()> {
    match GUARD.get() {
        Some((drafts, markers)) if drafts == root => check_markers(markers).map_err(io::Error::other),
        _ => Ok(()),
    }
}
/// Consumes a pending "back to Windows defaults, no copy" request while the
/// configured folders are unavailable. `storage.json` is kept aside.
fn escape(base: &Path) -> Result<bool> {
    let pending = base.join(NEXT);
    let Ok(request) = read_json::<Pending>(&pending) else { return Ok(false) };
    if request.plan.mode != "default" || request.plan.copy {
        return Ok(false);
    }
    let aside = base.join(format!("{CONFIG}.unavailable-{}", crate::backup::now()));
    disk(fs::rename(base.join(CONFIG), aside))?;
    disk(fs::remove_file(pending))?;
    Ok(true)
}
/// The same request while the portable library is missing: `portable.flag` is
/// kept aside. The local configuration of this computer stays as it is.
fn escape_portable(home: &Path, exe: &Path) -> Result<bool> {
    let pending = home.join(NEXT);
    let Ok(request) = read_json::<Pending>(&pending) else { return Ok(false) };
    if request.plan.mode != "default"
        || request.plan.copy
        || request.exe != exe
        || request.source != Paths::new(&home.join(OFFLINE))
    {
        return Ok(false);
    }
    let aside = exe.join(format!("{FLAG}.unavailable-{}", crate::backup::now()));
    disk(fs::rename(exe.join(FLAG), aside))?;
    let _ = fs::remove_file(pending);
    Ok(true)
}
fn space_notices(paths: &Paths) -> Vec<String> {
    let mut out = Vec::new();
    for (which, dir) in [("drafts", &paths.drafts), ("backups", &paths.backups)] {
        if let Some((free, _)) = crate::store::health::disk_space(dir) {
            if low_space(free) {
                out.push(format!("space:{which}:{free}"));
            }
        }
    }
    out
}
pub(crate) fn low_space(free: u64) -> bool {
    free < LOW_SPACE
}
fn open_lock(base: &Path) -> Result<fs::File> {
    disk(
        fs::File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(base.join("storage.lock")),
    )
}
/// The folders the configuration names, for display while offline.
fn configured(home: &Path, exe: &Path) -> Option<Paths> {
    if exe.join(FLAG).exists() {
        Some(Paths::new(&exe.join("Data")))
    } else if home.join(CONFIG).exists() {
        read_json(&home.join(CONFIG)).ok()
    } else {
        None
    }
}

impl Storage {
    fn pending(&self) -> PathBuf {
        self.base.join(NEXT)
    }
    fn plan(&self, mut plan: Plan) -> Result<Plan> {
        // Offline: only "back to Windows defaults without copying" is possible.
        if self.offline.is_some() && (self.offline == Some("readonly") || plan.mode != "default" || plan.copy) {
            return Err("offline");
        }
        let base = match plan.mode.as_str() {
            "portable" if !self.portable => self.exe.join("Data"),
            "default" | "custom" if !self.portable => self.home.clone(),
            "return" if self.portable => {
                return Ok(Plan {
                    mode: "return".into(),
                    copy: false,
                    paths: self.paths.clone(),
                })
            }
            _ => return Err("mode"),
        };
        if plan.mode != "custom" {
            plan.paths = Paths::new(&base)
        }
        if plan.paths == self.paths {
            return Err("unchanged");
        }
        if plan.mode == "portable" {
            safe_dir(&self.exe, true)?;
            if base.join(PREFS).exists() && plan.copy {
                return Err("occupied");
            }
        }
        validate(&plan.paths, &self.paths, plan.copy, &base, true)?;
        Ok(plan)
    }
    /// Records a switch for the next start.
    fn schedule(&self, plan: Plan) -> Result<()> {
        self.present()?;
        let plan = self.plan(plan)?;
        write_json(
            &self.pending(),
            &Pending {
                exe: self.exe.clone(),
                source: self.paths.clone(),
                seen: Some(Seen::new(&plan.paths)?),
                plan,
            },
        )
    }
    /// The request file of a portable library lives on the removable disk.
    fn present(&self) -> Result<()> {
        if self.portable { check_markers(&self.markers) } else { Ok(()) }
    }
    /// Preferences of the offline session stay out of the original file.
    fn settings(&self, values: Option<serde_json::Value>) -> Result<serde_json::Value> {
        let original = self.base.join(PREFS);
        let path = if self.offline.is_some() { self.base.join(OFFLINE).join(PREFS) } else { original.clone() };
        if let Some(value) = values {
            if !value.is_object() {
                return Err("config");
            }
            write_json(&path, &value)?;
            Ok(value)
        } else if path.exists() {
            read_json(&path)
        } else if original.exists() {
            read_json(&original)
        } else {
            Ok(serde_json::json!({}))
        }
    }
    fn apply(&self, pending: Pending) -> Result<()> {
        if pending.source != self.paths || pending.exe != self.exe {
            return Err("changed");
        }
        // Scheduling created the folders. If they are gone or differ now, the
        // disk was removed or replaced: do not start a library on this one.
        if pending.plan.mode != "return" {
            let target = &pending.plan.paths;
            if target.dirs().iter().any(|d| !d.is_dir())
                || pending.seen.is_some_and(|seen| Seen::new(target).ok() != Some(seen))
            {
                return Err("changed");
            }
        }
        let plan = self.plan(pending.plan)?;
        if plan.mode == "return" {
            disk(fs::remove_file(self.exe.join(FLAG)))?;
            return Ok(());
        }
        let mut written = Written::default();
        let result = self.switch(&plan, &mut written);
        if result.is_err() {
            written.undo();
        }
        result
    }
    /// Copies, checks and marks the destination. Changing the configuration is
    /// the last step, so every failure leaves the original in use.
    fn switch(&self, plan: &Plan, written: &mut Written) -> Result<()> {
        let new = &plan.paths;
        if plan.copy {
            for (i, (src, dst)) in self.paths.dirs().into_iter().zip(new.dirs()).enumerate() {
                written.copy(src, dst, i == 0)?;
            }
            // Neither side may have been exchanged during a long copy.
            check_markers(&self.markers).map_err(|_| "disk")?;
            if !written.intact() {
                return Err("disk");
            }
        }
        if new.drafts != self.paths.drafts && new.drafts.join(crate::store::DATABASE).exists() {
            ordinary(&new.drafts.join(crate::store::DATABASE))?;
            let db = rusqlite::Connection::open_with_flags(
                new.drafts.join(crate::store::DATABASE),
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .map_err(|_| "database")?;
            if db
                .query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
                .map_err(|_| "database")?
                != "ok"
            {
                return Err("database");
            }
        }
        if plan.mode == "portable" {
            if plan.copy && self.base.join(PREFS).is_file() {
                let settings: serde_json::Value = read_json(&self.base.join(PREFS))?;
                let path = self.exe.join("Data").join(PREFS);
                write_json(&path, &settings)?;
                written.settings = Some(path);
            }
            // The record belongs to the previous portable library.
            match fs::remove_file(self.exe.join(PORTABLE)) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err("disk"),
                _ => {}
            }
            disk(fs::File::create_new(self.exe.join(FLAG)))?;
        } else {
            let dirs = strict_dirs(new, &self.home);
            if !dirs.is_empty() {
                let mut known = renew_identity(&self.home)?;
                for dir in dirs {
                    let (id, fresh) = adopt(dir).map_err(|_| "disk")?;
                    known.set(dir, &id);
                    if fresh {
                        written.markers.push((dir.to_owned(), id));
                    }
                }
                write_json(&self.home.join(IDENTITY), &known)?;
            }
            write_json(&self.home.join(CONFIG), new)?;
        }
        Ok(())
    }
    fn start(home: PathBuf, exe: PathBuf, process: bool) -> Result<Self> {
        let portable = disk(exe.join(FLAG).try_exists())?;
        let base = if portable {
            exe.join("Data")
        } else {
            home.clone()
        };
        // A read-only or broken portable Data folder is never used.
        let portable_err = |e: &'static str| if portable { "readonly" } else { e };
        if portable {
            portable_present(&exe)?;
        }
        safe_dir(&base, true).map_err(portable_err)?;
        let lock = open_lock(&base).map_err(portable_err)?;
        let pending = base.join(NEXT);
        let switching = process && disk(pending.try_exists())?;
        if switching {
            lock.try_lock().map_err(|_| "busy")?
        } else {
            lock.try_lock_shared().map_err(|_| "busy")?
        }
        let custom = !portable && disk(base.join(CONFIG).try_exists())?;
        let paths: Paths = if custom {
            read_json(&base.join(CONFIG))?
        } else {
            Paths::new(&base)
        };
        let checked = (|| -> Result<Vec<(PathBuf, String)>> {
            // Never recreate configured folders: a removed disk stays removed.
            if custom && paths.dirs().iter().any(|d| !d.is_dir()) {
                return Err("missing");
            }
            let readonly = |e| if e == "disk" && (custom || portable) { "readonly" } else { e };
            // Identify first: `validate` probes the folders by writing.
            let found = if portable { Vec::new() } else { identify(&base, &paths).map_err(readonly)? };
            validate(&paths, &paths, false, &base, !custom).map_err(readonly)?;
            if portable {
                portable_marker(&exe, &paths.drafts).map_err(readonly)
            } else {
                register(&base, found).map_err(readonly)
            }
        })();
        let markers = match checked {
            Ok(m) => m,
            Err(code @ ("missing" | "swapped" | "unverified" | "readonly")) if custom && switching => {
                // A failed escape must not lock the user out: go offline instead.
                if escape(&base).unwrap_or(false) {
                    drop(lock);
                    return Self::start(home, exe, false);
                }
                return Err(code);
            }
            Err(code) => return Err(code),
        };
        // These folders are in use, so the copy that filled them was complete.
        for dir in paths.dirs() {
            let _ = fs::remove_file(dir.join(COPYING));
        }
        let mut s = Self {
            base,
            home,
            exe,
            portable,
            paths,
            _lock: lock,
            changes: Default::default(),
            warning: None,
            offline: None,
            configured: None,
            markers,
            notices: Vec::new(),
        };
        if switching {
            let request: Pending = read_json(&pending)?;
            if request.exe == s.exe {
                match s.apply(request) {
                    Ok(()) => {
                        let _ = fs::remove_file(pending);
                        let (home, exe) = (s.home.clone(), s.exe.clone());
                        drop(s);
                        return Self::start(home, exe, false);
                    }
                    Err(reason) => {
                        disk(fs::remove_file(pending))?;
                        s.warning = Some(reason.into())
                    }
                }
            }
        }
        if process && crate::backup::recover::pending(&s.paths.drafts) {
            s.recover(switching)?;
        }
        if crate::backup::recover::incomplete_move(&s.paths.drafts) {
            return Err("busy");
        }
        s.notices.extend(space_notices(&s.paths));
        Ok(s)
    }
    /// Applies a recovery staged by the wizard. Needs the exclusive lock so
    /// no other Writer window has the database open.
    fn recover(&mut self, exclusive: bool) -> Result<()> {
        if !exclusive {
            self._lock.unlock().map_err(|_| "busy")?;
            #[cfg(test)]
            tests::contend_after_unlock(false);
            // A restarting Writer may still be exiting: wait a moment for it.
            let mut got = false;
            for _ in 0..12 {
                if self._lock.try_lock().is_ok() {
                    got = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            if !got {
                self._lock.try_lock_shared().map_err(|_| "busy")?;
                self.notices.push("recovery-waiting".into());
                return Ok(());
            }
        }
        match crate::backup::recover::apply_pending(&self.paths.drafts) {
            Ok(Some(done)) => self.notices.push(format!("recovered:{}", done.quarantine)),
            Ok(None) => {}
            Err(code) => self.notices.push(format!("recovery-failed:{code}")),
        }
        if !exclusive {
            self._lock.unlock().map_err(|_| "busy")?;
            #[cfg(test)]
            tests::contend_after_unlock(true);
            // Downgrading is not atomic. Startup needs at least one lock.
            self._lock
                .try_lock_shared()
                .or_else(|_| self._lock.try_lock())
                .map_err(|_| "busy")?;
        }
        Ok(())
    }
    /// Isolated library in the local app data folder used when the
    /// configured folders cannot be used safely. Never touches them.
    fn offline(home: PathBuf, exe: PathBuf, reason: &'static str) -> Result<Self> {
        let base = home.clone();
        safe_dir(&base, true)?;
        let lock = open_lock(&base)?;
        lock.try_lock_shared().map_err(|_| "busy")?;
        let paths = Paths::new(&base.join(OFFLINE));
        validate(&paths, &paths, false, &base, true)?;
        let configured = configured(&home, &exe);
        let notices = space_notices(&paths);
        Ok(Self {
            base,
            home,
            exe,
            portable: false,
            paths,
            _lock: lock,
            changes: Default::default(),
            warning: None,
            offline: Some(reason),
            configured,
            markers: Vec::new(),
            notices,
        })
    }
    /// Normal start, or the offline library when the configured folders are
    /// missing, swapped, unverified or read-only. Other errors stay errors.
    fn open(home: PathBuf, exe: PathBuf) -> Result<Self> {
        match Self::start(home.clone(), exe.clone(), true) {
            Ok(s) => Ok(s),
            Err("missing") if exe.join(FLAG).exists() && escape_portable(&home, &exe).unwrap_or(false) => {
                Self::open(home, exe)
            }
            Err(code @ ("missing" | "swapped" | "unverified" | "readonly")) => Self::offline(home, exe, code),
            Err(e) => Err(e),
        }
    }
}
pub fn boot(home: PathBuf, testing: bool) -> Result<Storage> {
    let exe = if testing {
        home.join("test-bin")
    } else {
        disk(std::env::current_exe())?
            .parent()
            .ok_or("path")?
            .to_owned()
    };
    let s = Storage::open(home, exe)?;
    ACTIVE.set(s.paths.clone()).map_err(|_| "busy")?;
    let _ = GUARD.set((s.paths.drafts.clone(), s.markers.clone()));
    Ok(s)
}
impl Storage {
    pub fn profile(&self) -> PathBuf {
        if self.offline.is_some() { self.base.join(OFFLINE) } else { self.base.clone() }
    }
    pub fn drafts(&self) -> PathBuf {
        self.paths.drafts.clone()
    }
}
#[tauri::command]
pub fn storage_info(s: tauri::State<Storage>) -> Result<serde_json::Value> {
    let plan = if s.pending().exists() {
        Some(read_json::<Pending>(&s.pending())?.plan)
    } else {
        None
    };
    let free = crate::store::health::disk_space(&s.paths.drafts).map(|v| v.0);
    Ok(
        serde_json::json!({"paths":s.paths,"portable":s.portable,"base":s.base,"defaults":Paths::new(&s.home),"mobile":Paths::new(&s.exe.join("Data")),"pending":plan,"warning":s.warning,
            "offline":s.offline,"configured":s.configured,"notices":s.notices,"free":free,"lowSpace":LOW_SPACE}),
    )
}
/// `invoke('storage_trust', {confirm:true})`: while offline because a folder
/// is `swapped` or `unverified`, accept the folders as they are now. Takes
/// effect on the next start. Nothing is moved or deleted.
#[tauri::command]
pub fn storage_trust(s: tauri::State<Storage>, confirm: bool) -> Result<()> {
    let _guard = s.changes.lock().map_err(|_| "busy")?;
    if !confirm {
        return Err("confirm");
    }
    match (s.offline, &s.configured) {
        (Some("swapped" | "unverified"), Some(paths)) => trust(&s.home, paths),
        _ => Err("mode"),
    }
}
#[tauri::command]
pub fn storage_plan(s: tauri::State<Storage>, plan: Option<Plan>) -> Result<()> {
    let _guard = s.changes.lock().map_err(|_| "busy")?;
    if let Some(plan) = plan {
        s.schedule(plan)
    } else {
        s.present()?;
        if s.pending().exists() {
            disk(fs::remove_file(s.pending()))?
        }
        Ok(())
    }
}
#[tauri::command]
pub fn storage_open(s: tauri::State<Storage>, which: String) -> Result<()> {
    let dir = match which.as_str() {
        "drafts" => &s.paths.drafts,
        "images" => &s.paths.images,
        "backups" => &s.paths.backups,
        "base" => &s.base,
        _ => return Err("path"),
    };
    disk(std::process::Command::new("explorer.exe").arg(dir).spawn())?;
    Ok(())
}
#[tauri::command]
pub fn settings_file(
    s: tauri::State<Storage>,
    values: Option<serde_json::Value>,
) -> Result<serde_json::Value> {
    let _guard = s.changes.lock().map_err(|_| "busy")?;
    s.settings(values)
}
#[cfg(windows)]
fn pick() -> Result<Option<String>> {
    use windows::Win32::{System::Com::*, UI::Shell::*};
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| "dialog")?;
        let result = (|| {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)
                    .map_err(|_| "dialog")?;
            dialog
                .SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST)
                .map_err(|_| "dialog")?;
            if dialog.Show(None).is_err() {
                return Ok(None);
            }
            let path = dialog
                .GetResult()
                .and_then(|r| r.GetDisplayName(SIGDN_FILESYSPATH))
                .map_err(|_| "dialog")?;
            let text = path.to_string().map_err(|_| "path");
            CoTaskMemFree(Some(path.0.cast()));
            text.map(Some)
        })();
        CoUninitialize();
        result
    }
}
#[tauri::command]
pub async fn storage_pick() -> Result<Option<String>> {
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(|| {
        std::thread::spawn(pick).join().map_err(|_| "dialog")?
    })
    .await
    .map_err(|_| "dialog")?;
    #[cfg(not(windows))]
    Err("dialog")
}

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "storage_volume_tests.rs"]
mod volume_tests;

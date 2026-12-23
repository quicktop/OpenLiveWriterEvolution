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
//! * Low free space on the library volumes is reported (`notices`), not fatal.
//! * A recovery staged by the recovery wizard is applied here, before anything
//!   opens the database, under the exclusive storage lock.
//!
//! 可移除磁碟遺失或被換掉時一律不寫入、不重建；可攜 Data 無法寫入時也不使用。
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
fn safe_dir(path: &Path) -> Result<()> {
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
fn validate(p: &Paths, old: &Paths, copy: bool, base: &Path) -> Result<()> {
    for (i, d) in p.dirs().into_iter().enumerate() {
        safe_dir(d)?;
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
fn copy_tree(src: &Path, dest: &Path, skip_images: bool) -> Result<()> {
    if src == dest {
        return Ok(());
    }
    for entry in disk(fs::read_dir(src))? {
        let entry = disk(entry)?;
        let name = entry.file_name();
        if skip_images && name.eq_ignore_ascii_case("attachments") {
            continue;
        }
        let path = entry.path();
        let to = dest.join(name);
        let meta = ordinary(&path)?;
        if meta.is_dir() {
            disk(fs::create_dir(&to))?;
            copy_tree(&path, &to, false)?;
        } else if meta.is_file() {
            let mut output = disk(fs::File::create_new(&to))?;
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
    let path = dir.join(MARKER);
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
fn write_marker(dir: &Path) -> Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let mut f = fs::File::create_new(dir.join(MARKER)).map_err(|_| "readonly")?;
    f.write_all(id.as_bytes()).map_err(|_| "readonly")?;
    f.sync_all().map_err(|_| "readonly")?;
    Ok(id)
}
fn load_identity(base: &Path) -> Identity {
    read_json(&base.join(IDENTITY)).unwrap_or_default()
}
/// Checks (and on first use records) the marker of every custom folder.
fn identity(base: &Path, paths: &Paths) -> Result<Vec<(PathBuf, String)>> {
    let mut known = load_identity(base);
    let mut verified = Vec::new();
    let mut changed = false;
    for dir in strict_dirs(paths, base) {
        let expected = known.known.iter().find(|(p, _)| p == dir).map(|(_, id)| id.clone());
        let id = match (expected, read_marker(dir)?) {
            (Some(e), Some(m)) if e == m => m,
            (Some(_), Some(_)) => return Err("swapped"),
            (Some(_), None) => return Err("unverified"),
            (None, Some(m)) => {
                changed = true;
                m
            }
            (None, None) => {
                changed = true;
                write_marker(dir)?
            }
        };
        if changed {
            known.known.retain(|(p, _)| p != dir);
            known.known.push((dir.to_owned(), id.clone()));
        }
        verified.push((dir.to_owned(), id));
    }
    if changed {
        write_json(&base.join(IDENTITY), &known)?;
    }
    Ok(verified)
}
/// Accepts the folders as they are now (explicit user decision).
fn trust(base: &Path, paths: &Paths) -> Result<()> {
    let mut known = load_identity(base);
    for dir in strict_dirs(paths, base) {
        if !ordinary(dir)?.is_dir() {
            return Err("missing");
        }
        let id = match read_marker(dir) {
            Ok(Some(id)) => id,
            Ok(None) => write_marker(dir)?,
            Err("disk") => return Err("disk"),
            Err(_) => {
                // An unreadable marker is set aside, never deleted.
                let aside = dir.join(format!("{MARKER}.old-{}", crate::backup::now()));
                disk(fs::rename(dir.join(MARKER), aside))?;
                write_marker(dir)?
            }
        };
        known.known.retain(|(p, _)| p != dir);
        known.known.push((dir.to_owned(), id));
    }
    write_json(&base.join(IDENTITY), &known)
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
            safe_dir(&self.exe)?;
            if base.join(PREFS).exists() && plan.copy {
                return Err("occupied");
            }
        }
        validate(&plan.paths, &self.paths, plan.copy, &base)?;
        Ok(plan)
    }
    fn apply(&self, pending: Pending) -> Result<()> {
        if pending.source != self.paths || pending.exe != self.exe {
            return Err("changed");
        }
        let plan = self.plan(pending.plan)?;
        let new = &plan.paths;
        if plan.mode == "return" {
            disk(fs::remove_file(self.exe.join(FLAG)))?;
            return Ok(());
        }
        if plan.copy {
            for (i, (src, dst)) in self.paths.dirs().into_iter().zip(new.dirs()).enumerate() {
                copy_tree(src, dst, i == 0)?;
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
                write_json(&self.exe.join("Data").join(PREFS), &settings)?;
            }
            disk(fs::File::create_new(self.exe.join(FLAG)))?;
        } else {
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
        safe_dir(&base).map_err(portable_err)?;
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
            validate(&paths, &paths, false, &base).map_err(|e| match e {
                "disk" if custom || portable => "readonly",
                e => e,
            })?;
            identity(&base, &paths).map_err(|e| if e == "disk" { "readonly" } else { e })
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
            s.recover(switching);
        }
        if crate::backup::recover::incomplete_move(&s.paths.drafts) {
            return Err("busy");
        }
        s.notices.extend(space_notices(&s.paths));
        Ok(s)
    }
    /// Applies a recovery staged by the wizard. Needs the exclusive lock so
    /// no other Writer window has the database open.
    fn recover(&mut self, exclusive: bool) {
        if !exclusive {
            let _ = self._lock.unlock();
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
                let _ = self._lock.try_lock_shared();
                self.notices.push("recovery-waiting".into());
                return;
            }
        }
        match crate::backup::recover::apply_pending(&self.paths.drafts) {
            Ok(Some(done)) => self.notices.push(format!("recovered:{}", done.quarantine)),
            Ok(None) => {}
            Err(code) => self.notices.push(format!("recovery-failed:{code}")),
        }
        if !exclusive {
            let _ = self._lock.unlock();
            if self._lock.try_lock_shared().is_err() {
                // Another process won the race; keep exclusive rather than none.
                let _ = self._lock.try_lock();
            }
        }
    }
    /// Isolated library in the local app data folder used when the
    /// configured folders cannot be used safely. Never touches them.
    fn offline(home: PathBuf, exe: PathBuf, reason: &'static str) -> Result<Self> {
        let base = home.clone();
        safe_dir(&base)?;
        let lock = open_lock(&base)?;
        lock.try_lock_shared().map_err(|_| "busy")?;
        let paths = Paths::new(&base.join(OFFLINE));
        validate(&paths, &paths, false, &base)?;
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
        write_json(
            &s.pending(),
            &Pending {
                exe: s.exe.clone(),
                source: s.paths.clone(),
                plan: s.plan(plan)?,
            },
        )
    } else {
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
    let path = s.base.join(PREFS);
    if let Some(value) = values {
        if !value.is_object() {
            return Err("config");
        }
        write_json(&path, &value)?;
        Ok(value)
    } else if path.exists() {
        read_json(&path)
    } else {
        Ok(serde_json::json!({}))
    }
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

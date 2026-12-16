//! Alpha 43 #7: automatic SQLite snapshot before any schema upgrade.
//!
//! Before `open` changes the schema of an existing library it copies the
//! database with the SQLite online backup API into
//! `<drafts>/PreUpgrade/drafts-v<from>-to-v<to>-<time>.sqlite`. The copy is
//! written under a temporary name, switched to a single DELETE-journal file,
//! quick-checked and must still report the old `user_version`; only then is
//! it renamed into place. If any step fails (no space, unwritable folder,
//! damaged source) the upgrade does not run and the library stays exactly as
//! it was: fail closed. Snapshots are never deleted automatically; the
//! recovery wizard lists them as restore sources.
//!
//! 升級前自動快照：結構升級前先以 SQLite 線上備份複製一份到 PreUpgrade，
//! 驗證成功才升級；任何步驟失敗就不升級，原資料庫完全不動。快照不會自動刪除，
//! 復原精靈可直接從快照還原。
use super::{sql, DATABASE};
use rusqlite::{Connection, OpenFlags};
use std::{
    fs, io,
    path::{Path, PathBuf},
};

/// Folder inside the drafts root that holds pre-upgrade snapshots.
pub const FOLDER: &str = "PreUpgrade";
/// Extra free space required beyond the database size.
const MARGIN: u64 = 32 << 20;

fn fail(code: &'static str) -> io::Error {
    io::Error::other(code)
}

/// `<drafts>/PreUpgrade`, refusing links and non-folders.
pub(crate) fn folder(root: &Path) -> PathBuf {
    root.join(FOLDER)
}

fn ensure(dir: &Path) -> io::Result<()> {
    match fs::symlink_metadata(dir) {
        Ok(m) if m.is_dir() && !m.file_type().is_symlink() => {
            #[cfg(windows)]
            if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
                return Err(fail("snapshot-path"));
            }
            Ok(())
        }
        Ok(_) => Err(fail("snapshot-path")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            fs::create_dir(dir).map_err(|_| fail("snapshot-disk"))?;
            Ok(())
        }
        Err(_) => Err(fail("snapshot-disk")),
    }
}

fn stamp() -> String {
    crate::backup::stamp(crate::backup::now())
}

/// Bytes the live database occupies (pages, plus WAL frames copied by the
/// backup API). Errors count as zero; the backup itself still fails cleanly.
fn size_of(db: &Connection, root: &Path) -> u64 {
    let pages: i64 = db.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap_or(0);
    let page: i64 = db.query_row("PRAGMA page_size", [], |r| r.get(0)).unwrap_or(0);
    let wal = fs::metadata(root.join(format!("{DATABASE}-wal"))).map_or(0, |m| m.len());
    (pages.max(0) as u64).saturating_mul(page.max(0) as u64).saturating_add(wal)
}

/// Pure space rule shared with the tests: unknown free space never blocks.
pub(crate) fn fits(need: u64, free: Option<u64>) -> bool {
    free.map_or(true, |f| f >= need.saturating_add(MARGIN))
}

/// Takes and verifies the snapshot; returns its path, or `None` when another
/// thread finished the same upgrade in the meantime (nothing to protect).
/// On any error nothing but our own temporary file is touched (and removed).
pub(crate) fn before_upgrade(db: &Connection, root: &Path, from: i64, to: i64) -> io::Result<Option<PathBuf>> {
    let dir = folder(root);
    ensure(&dir)?;
    if !fits(size_of(db, root), crate::store::health::disk_space(&dir).map(|s| s.0)) {
        return Err(fail("snapshot-space"));
    }
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let name = format!("drafts-v{from}-to-v{to}-{}-{}.sqlite", stamp(), &suffix[..6]);
    let partial = dir.join(format!(".{name}.partial"));
    let result = (|| -> io::Result<i64> {
        db.backup("main", &partial, None).map_err(|e| match sql(e).kind() {
            io::ErrorKind::InvalidData => fail("snapshot-damaged"),
            _ => fail("snapshot-disk"),
        })?;
        verify(&partial)
    })();
    let found = match result {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_file(&partial);
            let _ = fs::remove_file(dir.join(format!(".{name}.partial-journal")));
            return Err(e);
        }
    };
    if found != from {
        let _ = fs::remove_file(&partial);
        // A concurrent open already upgraded (and snapshotted) the library.
        return if found == to { Ok(None) } else { Err(fail("snapshot-version")) };
    }
    let target = dir.join(&name);
    if target.exists() {
        let _ = fs::remove_file(&partial);
        return Err(fail("snapshot-exists"));
    }
    if fs::rename(&partial, &target).is_err() {
        let _ = fs::remove_file(&partial);
        return Err(fail("snapshot-disk"));
    }
    Ok(Some(target))
}

/// Single-file DELETE journal and structurally sound; returns its version.
fn verify(path: &Path) -> io::Result<i64> {
    {
        let c = Connection::open(path).map_err(|_| fail("snapshot-disk"))?;
        c.pragma_update(None, "journal_mode", "DELETE").map_err(|_| fail("snapshot-disk"))?;
    }
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| fail("snapshot-disk"))?;
    let ok: String = c
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|_| fail("snapshot-damaged"))?;
    let version: i64 = c
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|_| fail("snapshot-damaged"))?;
    if ok != "ok" {
        return Err(fail("snapshot-damaged"));
    }
    Ok(version)
}

/// One snapshot as listed by the recovery wizard.
#[derive(serde::Serialize, Clone, Debug)]
pub struct Snapshot {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
    /// Schema the snapshot was taken at (`v<from>` in the name), 0 if unknown.
    pub from: i64,
}

/// Finished snapshots, newest first. Temporary `.partial` files are ignored.
pub fn list(root: &Path) -> Vec<Snapshot> {
    let Ok(items) = fs::read_dir(folder(root)) else { return Vec::new() };
    let mut out = Vec::new();
    for item in items.flatten() {
        let Some(name) = item.file_name().to_str().map(str::to_owned) else { continue };
        if !valid_name(&name) {
            continue;
        }
        let Ok(m) = fs::symlink_metadata(item.path()) else { continue };
        if !m.is_file() {
            continue;
        }
        let modified = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let from = name
            .strip_prefix("drafts-v")
            .and_then(|r| r.split('-').next())
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        out.push(Snapshot {
            path: item.path().to_string_lossy().into_owned(),
            name,
            size: m.len(),
            modified,
            from,
        });
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.name.cmp(&a.name)));
    out
}

/// A finished snapshot file name (no folders, no temporary files).
pub(crate) fn valid_name(name: &str) -> bool {
    name.starts_with("drafts-v")
        && name.ends_with(".sqlite")
        && name.len() <= 200
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

#[cfg(test)]
#[path = "snapshot_tests.rs"]
mod tests;

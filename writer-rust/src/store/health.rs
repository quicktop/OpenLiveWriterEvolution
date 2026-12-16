//! Capacity, consistency and upkeep of `drafts.sqlite` for large libraries.
//!
//! * [`stats`] and [`problems`] are read-only: they never create, upgrade or
//!   lock the database for writing and tolerate older or partial schemas.
//! * [`optimize`] runs only when the user asks: it re-indexes drafts missing
//!   from the search index, merges FTS segments, updates planner statistics,
//!   checkpoints the WAL and, optionally, `VACUUM`s after checking free disk
//!   space. Nothing is deleted: `VACUUM` only drops free pages.
//!
//! 大型文章庫的容量、一致性與維護；統計與檢查皆唯讀，最佳化僅由使用者觸發，
//! 不刪除任何文章或歷史版本。
use super::{images, open, sql, DATABASE};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::{collections::HashSet, fs, io, path::Path};

/// Most individual problem codes listed; the rest are summarised.
pub const LISTED: usize = 20;

/// Size and row counts of the live library. Missing tables count as 0.
#[derive(Debug, Serialize, Clone, Default, PartialEq, Eq)]
pub struct Stats {
    /// `drafts.sqlite` bytes on disk.
    pub database: u64,
    /// `drafts.sqlite-wal` bytes (0 when absent).
    pub wal: u64,
    /// Bytes held by free pages (reclaimable with `VACUUM`).
    pub free: u64,
    pub drafts: u64,
    pub history: u64,
    pub blobs: u64,
    pub blob_bytes: u64,
    pub originals: u64,
    /// Drafts present in the search index.
    pub indexed: u64,
    pub schema: i64,
}

fn size(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// Read-only connection to an existing database (`NotFound` when missing).
pub(crate) fn read_only(root: &Path) -> io::Result<Connection> {
    let path = root.join(DATABASE);
    if !fs::metadata(&path)?.is_file() {
        return Err(io::ErrorKind::NotFound.into());
    }
    let c = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(sql)?;
    c.busy_timeout(std::time::Duration::from_secs(10)).map_err(sql)?;
    Ok(c)
}

fn has_table(db: &Connection, name: &str) -> bool {
    db.query_row("SELECT 1 FROM sqlite_master WHERE name=?1", [name], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

fn scalar(db: &Connection, q: &str) -> u64 {
    db.query_row(q, [], |r| r.get::<_, Option<i64>>(0))
        .ok()
        .flatten()
        .map_or(0, |n| n.max(0) as u64)
}

pub(crate) fn stats_of(db: &Connection, root: &Path) -> Stats {
    let page = scalar(db, "PRAGMA page_size");
    let mut s = Stats {
        database: size(&root.join(DATABASE)),
        wal: size(&root.join(format!("{DATABASE}-wal"))),
        free: scalar(db, "PRAGMA freelist_count") * page,
        schema: db.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0),
        ..Stats::default()
    };
    if has_table(db, "drafts") {
        s.drafts = scalar(db, "SELECT count(*) FROM drafts");
    }
    if has_table(db, "history") {
        s.history = scalar(db, "SELECT count(*) FROM history");
    }
    if has_table(db, "blobs") {
        s.blobs = scalar(db, "SELECT count(*) FROM blobs");
        s.blob_bytes = scalar(db, "SELECT sum(length(data)) FROM blobs");
    }
    if has_table(db, "originals") {
        s.originals = scalar(db, "SELECT count(*) FROM originals");
    }
    if has_table(db, "docs") && has_table(db, "drafts") {
        s.indexed = scalar(db, "SELECT count(*) FROM drafts d JOIN docs m ON m.id=d.id");
    }
    s
}

/// Read-only statistics of the live library.
pub fn stats(root: &Path) -> io::Result<Stats> {
    let db = read_only(root)?;
    Ok(stats_of(&db, root))
}

/// Consistency problems beyond `PRAGMA integrity_check`, read-only:
/// `missing-blob:<hash>` (an image referenced by a draft or history version
/// is gone), `bad-image-refs:<table>` (unreadable reference list),
/// `search-index:<n>` (drafts not searchable; repaired by [`optimize`]) and
/// `newer-schema`. At most [`LISTED`] codes per kind, then `<kind>-more:<n>`.
pub fn problems(db: &Connection) -> Vec<String> {
    let mut out = Vec::new();
    let schema: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0);
    if schema > 2 {
        out.push("newer-schema".into());
        return out;
    }
    if !has_table(db, "blobs") {
        return out;
    }
    let blobs: HashSet<String> = db
        .prepare("SELECT hash FROM blobs")
        .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
        .unwrap_or_default();
    let mut missing = Vec::new();
    let mut reported = HashSet::new();
    for table in ["drafts", "history"] {
        let refs: Vec<String> = db
            .prepare(&format!("SELECT images FROM {table} WHERE images<>''"))
            .and_then(|mut q| q.query_map([], |r| r.get(0))?.collect())
            .unwrap_or_default();
        let mut bad = false;
        for list in refs {
            match images::decode_refs(&list) {
                Ok(refs) => {
                    for images::Ref(_, _, hash) in refs {
                        if !blobs.contains(&hash) && reported.insert(hash.clone()) {
                            missing.push(hash);
                        }
                    }
                }
                Err(_) => bad = true,
            }
        }
        if bad {
            out.push(format!("bad-image-refs:{table}"));
        }
    }
    let extra = missing.len().saturating_sub(LISTED);
    out.extend(missing.into_iter().take(LISTED).map(|h| format!("missing-blob:{h}")));
    if extra > 0 {
        out.push(format!("missing-blob-more:{extra}"));
    }
    if has_table(db, "docs") {
        let unindexed = scalar(
            db,
            "SELECT count(*) FROM drafts d WHERE NOT EXISTS(SELECT 1 FROM docs m WHERE m.id=d.id)",
        );
        if unindexed > 0 {
            out.push(format!("search-index:{unindexed}"));
        }
    }
    out
}

/// Free and total bytes of the volume holding `path` (or its nearest
/// existing ancestor). `None` when unknown.
pub fn disk_space(path: &Path) -> Option<(u64, u64)> {
    let mut p = path;
    while !p.exists() {
        p = p.parent()?;
    }
    space(p)
}

#[cfg(windows)]
fn space(path: &Path) -> Option<(u64, u64)> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDiskFreeSpaceExW(dir: *const u16, avail: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    }
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let (mut avail, mut total, mut free) = (0u64, 0u64, 0u64);
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    (ok != 0).then_some((avail, total))
}

#[cfg(not(windows))]
fn space(_: &Path) -> Option<(u64, u64)> {
    None
}

/// Result of [`optimize`].
#[derive(Debug, Serialize, Clone)]
pub struct Optimized {
    pub before: Stats,
    pub after: Stats,
    /// Drafts added back to the search index.
    pub reindexed: u64,
    pub vacuumed: bool,
}

/// User-initiated upkeep; see the module documentation. `vacuum` requires
/// free space of at least twice the database size, otherwise `space`.
pub fn optimize(root: &Path, vacuum: bool) -> io::Result<Optimized> {
    // Never creates a library as a side effect.
    drop(read_only(root)?);
    let (mut db, _) = open(root)?;
    let before = stats_of(&db, root);
    if vacuum {
        let need = before.database.saturating_add(before.wal).saturating_mul(2);
        if disk_space(root).is_some_and(|(free, _)| free < need) {
            return Err(io::Error::other(NoSpace));
        }
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(sql)?;
    let missing = tx
        .prepare(
            "SELECT id,title,html FROM drafts d WHERE NOT EXISTS(SELECT 1 FROM docs m WHERE m.id=d.id)",
        )
        .map_err(sql)?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    for (id, title, html) in &missing {
        super::index(&tx, id, title, html)?;
    }
    // Index rows whose document entry is gone can never match; drop them.
    tx.execute_batch(
        "DELETE FROM search WHERE rowid NOT IN (SELECT n FROM docs);
         INSERT INTO search(search) VALUES('optimize');",
    )
        .map_err(sql)?;
    tx.commit().map_err(sql)?;
    db.execute_batch("PRAGMA optimize;").map_err(sql)?;
    if vacuum {
        db.execute_batch("VACUUM;").map_err(sql)?;
    }
    // Best effort: another reader may keep the WAL alive.
    let _ = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    let after = stats_of(&db, root);
    Ok(Optimized { before, after, reindexed: missing.len() as u64, vacuumed: vacuum })
}

/// Marker for "not enough free disk space".
#[derive(Debug)]
pub(crate) struct NoSpace;
impl std::fmt::Display for NoSpace {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("space")
    }
}
impl std::error::Error for NoSpace {}

fn message(e: io::Error) -> String {
    if e.get_ref().is_some_and(|i| i.is::<NoSpace>()) {
        return "space".into();
    }
    match e.kind() {
        io::ErrorKind::NotFound => "empty".into(),
        io::ErrorKind::WouldBlock => "busy".into(),
        io::ErrorKind::InvalidData => "integrity".into(),
        io::ErrorKind::Unsupported => "version".into(),
        _ => "disk".into(),
    }
}

/// `invoke('drafts_optimize', {vacuum})` → `{before,after,reindexed,vacuumed}`.
/// Only on explicit user request.
#[tauri::command]
pub async fn drafts_optimize(
    dir: tauri::State<'_, crate::Directory>,
    vacuum: Option<bool>,
) -> Result<Optimized, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || optimize(&root, vacuum.unwrap_or(false)))
        .await
        .map_err(|_| "disk")?
        .map_err(message)
}

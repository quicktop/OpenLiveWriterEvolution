//! Library maintenance: history retention, unused attachment quarantine and
//! integrity checks. Nothing here runs automatically and nothing is ever
//! deleted:
//!
//! * Every change is two-step. An overview computes a plan and a `token`
//!   (digest of the plan); applying recomputes the plan at the same instant
//!   and refuses with `changed` unless the token still matches.
//! * Retention moves old history rows (and copies of the image blobs they
//!   use) into `maintenance/history-archive.sqlite`, committed before the rows
//!   leave `drafts.sqlite`. Archived batches can be restored at any time.
//!   The current draft, its current revision, the newest `keepVersions`
//!   versions, versions younger than `keepDays` and the history of drafts
//!   without a current row are never archived.
//! * Quarantine moves unreferenced `attachments/<sha256>.<ext>` files into
//!   `maintenance/quarantine/<batch>/` without overwriting anything, and can
//!   move them back. An attachment is protected when its hash appears
//!   anywhere in current drafts, history, kept originals, the history
//!   archive, any file in the drafts root (legacy `.json`, `.remote` publish
//!   state, accounts …), the `keep` texts supplied by the caller (unsaved
//!   editor/recovery content) or when it is younger than `graceDays`.
//!   Files are re-checked after the move and returned if they became
//!   referenced meanwhile. Remote servers are never contacted.
//! * Integrity checks are read-only.
//!
//! 文庫維護：歷史保留、未使用附件隔離與完整性檢查。全部需要使用者先預覽再
//! 確認，任何資料都只搬移不刪除，可隨時還原；目前草稿、歷史、未儲存內容、
//! 遠端發佈狀態引用的附件一律受保護。
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, String>;

const FOLDER: &str = "maintenance";
const ARCHIVE: &str = "history-archive.sqlite";
const QUARANTINE: &str = "quarantine";
const SETTINGS: &str = "settings.json";
const MANIFEST: &str = "manifest.json";
const EXTENSIONS: [&str; 5] = ["png", "jpg", "webp", "gif", "avif"];
const DAY: u64 = 86_400_000;
/// Items listed per plan; counts, sizes and tokens always cover everything.
pub const LISTED: usize = 500;
/// Largest root-level file scanned for references; a larger one aborts.
const MAX_SCAN: u64 = 256 << 20;
/// Largest total size of caller supplied `keep` texts.
const MAX_KEEP: usize = 64 << 20;

/// Serializes maintenance operations of this process.
static LOCK: Mutex<()> = Mutex::new(());

fn guard() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn db_err(e: rusqlite::Error) -> String {
    match &e {
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            ) =>
        {
            "busy".into()
        }
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            ) =>
        {
            "corrupt".into()
        }
        _ => format!("database: {e}"),
    }
}

fn disk(e: io::Error) -> String {
    format!("disk: {e}")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

// ---------------------------------------------------------------------------
// Settings

/// Retention and quarantine policy, persisted in `maintenance/settings.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Policy {
    /// Newest versions always kept per draft (1..=10000).
    pub keep_versions: u32,
    /// Versions younger than this many days are always kept (0..=36500).
    pub keep_days: u32,
    /// Attachments younger than this many days are never quarantined (1..=3650).
    pub grace_days: u32,
}

impl Default for Policy {
    fn default() -> Self {
        Policy { keep_versions: 20, keep_days: 90, grace_days: 7 }
    }
}

impl Policy {
    pub fn check(&self) -> Result<()> {
        if (1..=10_000).contains(&self.keep_versions)
            && self.keep_days <= 36_500
            && (1..=3_650).contains(&self.grace_days)
        {
            Ok(())
        } else {
            Err("policy".into())
        }
    }
}

fn checked_dir(path: &Path) -> Result<()> {
    let m = fs::symlink_metadata(path).map_err(disk)?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Err("disk: reparse point".into());
    }
    if m.is_symlink() || !m.is_dir() {
        return Err("disk: not a folder".into());
    }
    Ok(())
}

/// `maintenance/` (and optionally a child), created on demand.
fn folder(root: &Path, child: Option<&str>) -> Result<PathBuf> {
    let mut dir = root.join(FOLDER);
    fs::create_dir_all(&dir).map_err(disk)?;
    checked_dir(&dir)?;
    if let Some(c) = child {
        dir = dir.join(c);
        fs::create_dir_all(&dir).map_err(disk)?;
        checked_dir(&dir)?;
    }
    Ok(dir)
}

pub fn load_policy(root: &Path) -> Policy {
    fs::read(root.join(FOLDER).join(SETTINGS))
        .ok()
        .and_then(|b| serde_json::from_slice::<Policy>(&b).ok())
        .filter(|p| p.check().is_ok())
        .unwrap_or_default()
}

pub fn save_policy(root: &Path, policy: Policy) -> Result<Policy> {
    policy.check()?;
    let dir = folder(root, None)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(disk)?;
    tmp.write_all(&serde_json::to_vec_pretty(&policy).map_err(|e| e.to_string())?)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(disk)?;
    tmp.persist(dir.join(SETTINGS)).map_err(|e| disk(e.error))?;
    Ok(policy)
}

// ---------------------------------------------------------------------------
// Databases

fn database(root: &Path) -> PathBuf {
    root.join(crate::store::DATABASE)
}

/// Opens `drafts.sqlite` without creating it; `None` when there is none.
/// Only the schema written by the current store (2) is accepted.
fn open_main(root: &Path) -> Result<Option<Connection>> {
    let path = database(root);
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(db_err)?;
    db.busy_timeout(Duration::from_secs(10)).map_err(db_err)?;
    let version: i64 = db
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(db_err)?;
    if version != 2 {
        return Err("schema".into());
    }
    Ok(Some(db))
}

fn archive_path(root: &Path) -> PathBuf {
    root.join(FOLDER).join(ARCHIVE)
}

const ARCHIVE_SCHEMA: &str = "
    CREATE TABLE IF NOT EXISTS archived(
        n INTEGER PRIMARY KEY AUTOINCREMENT,
        batch TEXT NOT NULL,
        archived INTEGER NOT NULL,
        restored INTEGER,
        seq INTEGER NOT NULL,
        id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        title TEXT NOT NULL,
        html TEXT NOT NULL,
        images TEXT NOT NULL,
        updated INTEGER NOT NULL,
        hash TEXT NOT NULL,
        origin TEXT NOT NULL,
        stored INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS archived_batch ON archived(batch);
    CREATE TABLE IF NOT EXISTS blobs(
        hash TEXT PRIMARY KEY NOT NULL,
        data BLOB NOT NULL);";

/// Attaches the history archive as `arc`, creating it when `create`.
/// Returns false when it does not exist and was not created.
fn attach_archive(db: &Connection, root: &Path, create: bool) -> Result<bool> {
    let path = archive_path(root);
    if !path.is_file() {
        if !create {
            return Ok(false);
        }
        folder(root, None)?;
        // The main connection is opened without CREATE, so make the file here.
        let new = Connection::open(&path).map_err(db_err)?;
        new.pragma_update(None, "journal_mode", "WAL").map_err(db_err)?;
        new.execute_batch(ARCHIVE_SCHEMA).map_err(db_err)?;
    }
    db.execute("ATTACH DATABASE ?1 AS arc", [path.to_string_lossy()])
        .map_err(db_err)?;
    db.execute_batch(&ARCHIVE_SCHEMA.replace("IF NOT EXISTS ", "IF NOT EXISTS arc."))
        .map_err(db_err)?;
    db.pragma_update(Some("arc"), "synchronous", "FULL").map_err(db_err)?;
    Ok(true)
}

/// Lowercase 64-digit hex runs in `text`; longer runs are kept separately
/// so a hash embedded in them is still found.
#[derive(Default)]
struct Refs {
    exact: HashSet<String>,
    long: Vec<String>,
}

impl Refs {
    fn scan(&mut self, text: &[u8]) {
        let mut start = None;
        for i in 0..=text.len() {
            let is_hex = text.get(i).is_some_and(u8::is_ascii_hexdigit);
            match (is_hex, start) {
                (true, None) => start = Some(i),
                (false, Some(s)) => {
                    let run = &text[s..i];
                    if run.len() == 64 {
                        self.exact.insert(String::from_utf8_lossy(run).to_ascii_lowercase());
                    } else if run.len() > 64 {
                        self.long.push(String::from_utf8_lossy(run).to_ascii_lowercase());
                    }
                    start = None;
                }
                _ => {}
            }
        }
    }
    fn contains(&self, stem: &str) -> bool {
        self.exact.contains(stem) || self.long.iter().any(|r| r.contains(stem))
    }
}

fn scan_query(db: &Connection, sql: &str, refs: &mut Refs) -> Result<()> {
    let mut q = db.prepare(sql).map_err(db_err)?;
    let mut rows = q.query([]).map_err(db_err)?;
    while let Some(r) = rows.next().map_err(db_err)? {
        for i in 0..r.as_ref().column_count() {
            if let Ok(Some(s)) = r.get::<_, Option<String>>(i) {
                refs.scan(s.as_bytes());
            }
        }
    }
    Ok(())
}

/// Every reference known on this machine, see the module documentation.
fn references(root: &Path, keep: &[String]) -> Result<Refs> {
    let mut refs = Refs::default();
    if let Some(db) = open_main(root)? {
        scan_query(&db, "SELECT html,images FROM drafts", &mut refs)?;
        scan_query(&db, "SELECT html,images FROM history", &mut refs)?;
        scan_query(&db, "SELECT key,head,hash,text FROM originals", &mut refs)?;
        if attach_archive(&db, root, false)? {
            scan_query(&db, "SELECT html,images FROM arc.archived", &mut refs)?;
        }
    }
    let skip: Vec<String> = ["", "-wal", "-shm", "-journal"]
        .iter()
        .map(|s| format!("{}{s}", crate::store::DATABASE))
        .collect();
    if root.is_dir() {
        for entry in fs::read_dir(root).map_err(disk)? {
            let entry = entry.map_err(disk)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = fs::symlink_metadata(entry.path()).map_err(disk)?;
            if !meta.is_file() || skip.contains(&name) {
                continue;
            }
            if meta.len() > MAX_SCAN {
                return Err(format!("scan: {name}"));
            }
            refs.scan(&fs::read(entry.path()).map_err(disk)?);
        }
    }
    if keep.iter().map(String::len).sum::<usize>() > MAX_KEEP {
        return Err("keep".into());
    }
    for text in keep {
        refs.scan(text.as_bytes());
    }
    Ok(refs)
}

fn token(parts: &impl Serialize) -> String {
    sha(serde_json::to_string(parts).unwrap_or_default().as_bytes())
}

// ---------------------------------------------------------------------------
// History retention

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Version {
    pub seq: i64,
    pub id: String,
    pub title: String,
    pub revision: u64,
    pub updated: u64,
    pub stored: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct HistoryPlan {
    /// Versions that would be archived (first [`LISTED`]).
    pub items: Vec<Version>,
    pub count: u64,
    pub bytes: u64,
    /// Versions that stay in place.
    pub kept: u64,
    pub token: String,
}

/// Every version the policy would archive, in a stable order.
fn history_candidates(root: &Path, policy: Policy, at: u64) -> Result<(Vec<Version>, u64)> {
    policy.check()?;
    let (mut items, mut kept) = (Vec::new(), 0);
    let Some(db) = open_main(root)? else { return Ok((items, kept)) };
    let mut q = db
        .prepare(
            "SELECT h.seq,h.id,h.title,h.revision,h.updated,h.stored,
                    length(CAST(h.html AS BLOB))+length(CAST(h.images AS BLOB)),d.revision
             FROM history h LEFT JOIN drafts d ON d.id=h.id
             ORDER BY h.id, h.revision DESC, h.stored DESC, h.seq DESC",
        )
        .map_err(db_err)?;
    let rows = q
        .query_map([], |r| {
            Ok((
                Version {
                    seq: r.get(0)?,
                    id: r.get(1)?,
                    title: r.get(2)?,
                    revision: r.get::<_, i64>(3)? as u64,
                    updated: r.get::<_, i64>(4)? as u64,
                    stored: r.get::<_, i64>(5)? as u64,
                    bytes: r.get::<_, i64>(6)? as u64,
                },
                r.get::<_, Option<i64>>(7)?,
            ))
        })
        .map_err(db_err)?;
    let limit = at.saturating_sub(policy.keep_days as u64 * DAY);
    let (mut last, mut rank) = (String::new(), 0u32);
    for row in rows {
        let (v, current) = row.map_err(db_err)?;
        if v.id != last {
            last.clone_from(&v.id);
            rank = 0;
        }
        rank = rank.saturating_add(1);
        // Drafts without a current row keep their whole history.
        let old = v.updated.max(v.stored) <= limit;
        match current {
            Some(c) if rank > policy.keep_versions && (v.revision as i64) < c && old => items.push(v),
            _ => kept += 1,
        }
    }
    Ok((items, kept))
}

fn history_token(policy: Policy, at: u64, items: &[Version]) -> String {
    let seqs: Vec<i64> = items.iter().map(|v| v.seq).collect();
    token(&("history", policy, at, seqs))
}

pub fn plan_history(root: &Path, policy: Policy, at: u64) -> Result<HistoryPlan> {
    let (mut items, kept) = history_candidates(root, policy, at)?;
    let token = history_token(policy, at, &items);
    let count = items.len() as u64;
    let bytes = items.iter().map(|v| v.bytes).sum();
    items.sort_by(|a, b| a.stored.cmp(&b.stored).then(a.seq.cmp(&b.seq)));
    items.truncate(LISTED);
    Ok(HistoryPlan { items, count, bytes, kept, token })
}

/// Moves the planned versions into the archive; returns the batch id.
pub fn archive_history(root: &Path, policy: Policy, at: u64, expected: &str) -> Result<Option<String>> {
    let _g = guard();
    if at > now() {
        return Err("changed".into());
    }
    let (items, _) = history_candidates(root, policy, at)?;
    if history_token(policy, at, &items) != expected {
        return Err("changed".into());
    }
    if items.is_empty() {
        return Ok(None);
    }
    let all: Vec<i64> = items.iter().map(|v| v.seq).collect();
    let mut db = open_main(root)?.ok_or("changed")?;
    attach_archive(&db, root, true)?;
    let batch = batch_id(at);
    let stamp = now() as i64;
    // 1. Copy rows and their image blobs into the archive and commit.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_err)?;
    for seq in &all {
        let n = tx
            .execute(
                "INSERT INTO arc.archived(batch,archived,seq,id,revision,title,html,images,updated,hash,origin,stored)
                 SELECT ?1,?2,seq,id,revision,title,html,images,updated,hash,origin,stored
                 FROM main.history WHERE seq=?3",
                params![batch, stamp, seq],
            )
            .map_err(db_err)?;
        if n != 1 {
            return Err("changed".into());
        }
        let images: String = tx
            .query_row("SELECT images FROM main.history WHERE seq=?1", [seq], |r| r.get(0))
            .map_err(db_err)?;
        let mut refs = Refs::default();
        refs.scan(images.as_bytes());
        for hash in refs.exact {
            tx.execute(
                "INSERT OR IGNORE INTO arc.blobs(hash,data) SELECT hash,data FROM main.blobs WHERE hash=?1",
                [hash],
            )
            .map_err(db_err)?;
        }
    }
    tx.commit().map_err(db_err)?;
    // 2. Remove only rows whose exact copy is now in the archive.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_err)?;
    for seq in &all {
        tx.execute(
            "DELETE FROM main.history WHERE seq=?1 AND EXISTS(
                SELECT 1 FROM arc.archived a WHERE a.batch=?2 AND a.seq=history.seq
                AND a.hash=history.hash AND a.html=history.html AND a.images=history.images)",
            params![seq, batch],
        )
        .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    Ok(Some(batch))
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct ArchiveBatch {
    pub batch: String,
    pub archived: u64,
    pub count: u64,
    pub bytes: u64,
}

pub fn archive_batches(root: &Path) -> Result<Vec<ArchiveBatch>> {
    let Some(db) = open_main(root)? else { return Ok(Vec::new()) };
    if !attach_archive(&db, root, false)? {
        return Ok(Vec::new());
    }
    let mut q = db
        .prepare(
            "SELECT batch,MIN(archived),COUNT(*),SUM(length(CAST(html AS BLOB))+length(CAST(images AS BLOB)))
             FROM arc.archived WHERE restored IS NULL GROUP BY batch ORDER BY 2 DESC, 1 DESC",
        )
        .map_err(db_err)?;
    let rows = q
        .query_map([], |r| {
            Ok(ArchiveBatch {
                batch: r.get(0)?,
                archived: r.get::<_, i64>(1)? as u64,
                count: r.get::<_, i64>(2)? as u64,
                bytes: r.get::<_, i64>(3)? as u64,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

/// Puts an archived batch back into `history`; returns rows restored (rows
/// already present are skipped). The archive keeps its copy, marked restored.
pub fn restore_history(root: &Path, batch: &str) -> Result<u64> {
    let _g = guard();
    valid_batch(batch)?;
    let mut db = open_main(root)?.ok_or("batch")?;
    if !attach_archive(&db, root, false)? {
        return Err("batch".into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(db_err)?;
    let pending: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM arc.archived WHERE batch=?1 AND restored IS NULL",
            [batch],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    if pending == 0 {
        return Err("batch".into());
    }
    let images: Vec<String> = tx
        .prepare("SELECT images FROM arc.archived WHERE batch=?1 AND restored IS NULL")
        .map_err(db_err)?
        .query_map([batch], |r| r.get(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    let mut refs = Refs::default();
    for i in &images {
        refs.scan(i.as_bytes());
    }
    for hash in refs.exact {
        tx.execute(
            "INSERT OR IGNORE INTO main.blobs(hash,data) SELECT hash,data FROM arc.blobs WHERE hash=?1",
            [hash],
        )
        .map_err(db_err)?;
    }
    let restored = tx
        .execute(
            "INSERT OR IGNORE INTO main.history(id,revision,title,html,images,updated,hash,origin,stored)
             SELECT id,revision,title,html,images,updated,hash,origin,stored
             FROM arc.archived WHERE batch=?1 AND restored IS NULL ORDER BY n",
            [batch],
        )
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    db.execute(
        "UPDATE arc.archived SET restored=?2 WHERE batch=?1 AND restored IS NULL",
        params![batch, now() as i64],
    )
    .map_err(db_err)?;
    Ok(restored as u64)
}

// ---------------------------------------------------------------------------
// Attachments

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileInfo {
    pub name: String,
    pub bytes: u64,
    pub modified: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct AttachmentPlan {
    /// Unreferenced files older than the grace period (first [`LISTED`]).
    pub items: Vec<FileInfo>,
    pub count: u64,
    pub bytes: u64,
    pub referenced: u64,
    pub recent: u64,
    /// Entries that are not canonical attachments; never touched.
    pub other: u64,
    pub token: String,
}

fn canonical(name: &str) -> Option<&str> {
    let (stem, ext) = name.split_once('.')?;
    (stem.len() == 64
        && stem.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && EXTENSIONS.contains(&ext))
    .then_some(stem)
}

fn modified_ms(m: &fs::Metadata) -> Option<u64> {
    m.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn plain_file(m: &fs::Metadata) -> bool {
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(m) & 0x400 != 0 {
        return false;
    }
    m.is_file() && !m.is_symlink()
}

fn candidates(root: &Path, policy: Policy, at: u64, refs: &Refs) -> Result<(Vec<FileInfo>, u64, u64, u64)> {
    let dir = crate::storage::images(root);
    let (mut out, mut referenced, mut recent, mut other) = (Vec::new(), 0, 0, 0);
    if !dir.is_dir() {
        return Ok((out, 0, 0, 0));
    }
    checked_dir(&dir)?;
    let limit = at.saturating_sub(policy.grace_days as u64 * DAY);
    for entry in fs::read_dir(&dir).map_err(disk)? {
        let entry = entry.map_err(disk)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let meta = match fs::symlink_metadata(entry.path()) {
            Ok(m) if plain_file(&m) => m,
            _ => {
                other += 1;
                continue;
            }
        };
        let Some(stem) = canonical(&name) else {
            other += 1;
            continue;
        };
        if refs.contains(stem) {
            referenced += 1;
            continue;
        }
        match modified_ms(&meta) {
            Some(m) if m <= limit => out.push(FileInfo { name, bytes: meta.len(), modified: m }),
            _ => recent += 1,
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok((out, referenced, recent, other))
}

pub fn plan_attachments(root: &Path, policy: Policy, at: u64, keep: &[String]) -> Result<AttachmentPlan> {
    policy.check()?;
    let refs = references(root, keep)?;
    let (items, referenced, recent, other) = candidates(root, policy, at, &refs)?;
    let token = token(&("attachments", policy, at, &items));
    let count = items.len() as u64;
    let bytes = items.iter().map(|f| f.bytes).sum();
    let mut items = items;
    items.truncate(LISTED);
    Ok(AttachmentPlan { items, count, bytes, referenced, recent, other, token })
}

fn batch_id(at: u64) -> String {
    format!("{at:013}-{}", uuid::Uuid::new_v4())
}

fn valid_batch(batch: &str) -> Result<()> {
    match batch.split_once('-') {
        Some((t, u))
            if t.len() == 13
                && t.bytes().all(|b| b.is_ascii_digit())
                && uuid::Uuid::parse_str(u).is_ok_and(|x| x.to_string() == u) =>
        {
            Ok(())
        }
        _ => Err("batch".into()),
    }
}

fn same_content(a: &Path, b: &Path) -> io::Result<bool> {
    Ok(fs::metadata(a)?.len() == fs::metadata(b)?.len() && fs::read(a)? == fs::read(b)?)
}

/// Moves `src` to `dst` without ever replacing an existing `dst`. The source
/// is removed only after the destination holds identical bytes.
fn move_file(src: &Path, dst: &Path) -> io::Result<()> {
    if fs::symlink_metadata(dst).is_ok() {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    match fs::hard_link(src, dst) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(e),
        Err(_) => {
            let parent = dst.parent().ok_or(io::ErrorKind::InvalidInput)?;
            let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
            tmp.write_all(&fs::read(src)?)?;
            tmp.as_file().sync_all()?;
            tmp.persist_noclobber(dst).map_err(|e| e.error)?;
        }
    }
    if !same_content(src, dst)? {
        let _ = fs::remove_file(dst);
        return Err(io::ErrorKind::InvalidData.into());
    }
    if let Err(e) = fs::remove_file(src) {
        // Keep the original where it was; drop only our extra link/copy.
        let _ = fs::remove_file(dst);
        return Err(e);
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Manifest {
    pub batch: String,
    pub created: u64,
    pub files: Vec<FileInfo>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct QuarantineResult {
    pub batch: Option<String>,
    pub moved: u64,
    /// Files left in place because they changed or could not be moved.
    pub skipped: u64,
    /// Files moved back because they became referenced during the move.
    pub returned: u64,
}

pub fn quarantine(root: &Path, policy: Policy, at: u64, keep: &[String], expected: &str) -> Result<QuarantineResult> {
    let _g = guard();
    if at > now() {
        return Err("changed".into());
    }
    policy.check()?;
    let refs = references(root, keep)?;
    let (items, ..) = candidates(root, policy, at, &refs)?;
    if token(&("attachments", policy, at, &items)) != expected {
        return Err("changed".into());
    }
    let mut result = QuarantineResult { batch: None, moved: 0, skipped: 0, returned: 0 };
    if items.is_empty() {
        return Ok(result);
    }
    let batch = batch_id(at);
    let dir = folder(root, Some(QUARANTINE))?.join(&batch);
    fs::create_dir(&dir).map_err(disk)?;
    let source = crate::storage::images(root);
    let mut moved = Vec::new();
    for f in items {
        let src = source.join(&f.name);
        let unchanged = fs::symlink_metadata(&src)
            .ok()
            .filter(plain_file)
            .is_some_and(|m| m.len() == f.bytes && modified_ms(&m) == Some(f.modified));
        if unchanged && move_file(&src, &dir.join(&f.name)).is_ok() {
            moved.push(f);
        } else {
            result.skipped += 1;
        }
    }
    // Anything that became referenced while moving goes straight back.
    let after = references(root, keep)?;
    moved.retain(|f| {
        if !after.contains(canonical(&f.name).unwrap_or_default()) {
            return true;
        }
        if move_file(&dir.join(&f.name), &source.join(&f.name)).is_ok() {
            result.returned += 1;
        }
        false
    });
    result.moved = moved.len() as u64;
    let manifest = Manifest { batch: batch.clone(), created: now(), files: moved };
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(disk)?;
    tmp.write_all(&serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(disk)?;
    tmp.persist_noclobber(dir.join(MANIFEST)).map_err(|e| disk(e.error))?;
    result.batch = Some(batch);
    Ok(result)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct QuarantineBatch {
    pub batch: String,
    pub created: u64,
    pub count: u64,
    pub bytes: u64,
}

/// Quarantined files of a batch, read from the folder itself so a batch
/// interrupted before its manifest was written is still listed.
fn batch_files(dir: &Path) -> Result<Vec<FileInfo>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(dir).map_err(disk)? {
        let entry = entry.map_err(disk)?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if canonical(&name).is_none() {
            continue;
        }
        if let Ok(m) = fs::symlink_metadata(entry.path()) {
            if plain_file(&m) {
                out.push(FileInfo { bytes: m.len(), modified: modified_ms(&m).unwrap_or(0), name });
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn quarantine_batches(root: &Path) -> Result<Vec<QuarantineBatch>> {
    let dir = root.join(FOLDER).join(QUARANTINE);
    let mut out = Vec::new();
    if !dir.is_dir() {
        return Ok(out);
    }
    for entry in fs::read_dir(&dir).map_err(disk)? {
        let entry = entry.map_err(disk)?;
        let batch = entry.file_name().to_string_lossy().into_owned();
        if valid_batch(&batch).is_err() || checked_dir(&entry.path()).is_err() {
            continue;
        }
        let files = batch_files(&entry.path())?;
        if files.is_empty() {
            continue;
        }
        out.push(QuarantineBatch {
            created: batch[..13].parse().unwrap_or(0),
            count: files.len() as u64,
            bytes: files.iter().map(|f| f.bytes).sum(),
            batch,
        });
    }
    out.sort_by(|a, b| b.batch.cmp(&a.batch));
    Ok(out)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct RestoreResult {
    pub restored: u64,
    /// Files that could not be moved back and stay in quarantine.
    pub kept: u64,
}

/// Moves a quarantined batch back into `attachments/`. A file whose
/// identical copy already exists there is just dropped from quarantine;
/// a different file of the same name is never replaced.
pub fn restore_attachments(root: &Path, batch: &str) -> Result<RestoreResult> {
    let _g = guard();
    valid_batch(batch)?;
    let dir = root.join(FOLDER).join(QUARANTINE).join(batch);
    if !dir.is_dir() {
        return Err("batch".into());
    }
    checked_dir(&dir)?;
    let target = crate::storage::images(root);
    fs::create_dir_all(&target).map_err(disk)?;
    checked_dir(&target)?;
    let mut result = RestoreResult { restored: 0, kept: 0 };
    for f in batch_files(&dir)? {
        let (src, dst) = (dir.join(&f.name), target.join(&f.name));
        let ok = if dst.exists() {
            same_content(&src, &dst).unwrap_or(false) && fs::remove_file(&src).is_ok()
        } else {
            move_file(&src, &dst).is_ok()
        };
        if ok {
            result.restored += 1;
        } else {
            result.kept += 1;
        }
    }
    if result.kept == 0 {
        let _ = fs::remove_file(dir.join(MANIFEST));
        let _ = fs::remove_dir(&dir);
    }
    Ok(result)
}

// ---------------------------------------------------------------------------
// Integrity (read-only)

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Missing {
    pub name: String,
    /// The file is waiting in a quarantine batch and can be restored.
    pub quarantined: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Integrity {
    pub ok: bool,
    /// `ok`, `missing` (no database yet) or the problems SQLite reported.
    pub database: Vec<String>,
    pub drafts: u64,
    pub versions: u64,
    pub missing_blobs: u64,
    pub unindexed: u64,
    pub attachments: u64,
    /// Attachment files whose bytes no longer match their name.
    pub damaged: Vec<String>,
    /// Attachments referenced by drafts or history but absent.
    pub missing: Vec<Missing>,
    pub archive: Vec<String>,
}

fn integrity_of(db: &Connection, schema: Option<&str>) -> Result<Vec<String>> {
    let sql = match schema {
        Some(s) => format!("PRAGMA {s}.integrity_check(20)"),
        None => "PRAGMA integrity_check(20)".into(),
    };
    let mut q = db.prepare(&sql).map_err(db_err)?;
    let rows = q.query_map([], |r| r.get::<_, String>(0)).map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

/// `attachments/<hash>.<ext>` references inside stored HTML.
fn attachment_refs(text: &str, out: &mut HashSet<String>) {
    const P: &str = "attachments/";
    let mut rest = text;
    while let Some(i) = rest.find(P) {
        rest = &rest[i + P.len()..];
        let end = rest
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '.')
            .unwrap_or(rest.len());
        if let Some(name) = rest.get(..end) {
            if canonical(name).is_some() {
                out.insert(name.to_owned());
            }
        }
    }
}

pub fn integrity(root: &Path) -> Result<Integrity> {
    let _g = guard();
    let mut r = Integrity {
        ok: true,
        database: vec!["missing".into()],
        drafts: 0,
        versions: 0,
        missing_blobs: 0,
        unindexed: 0,
        attachments: 0,
        damaged: Vec::new(),
        missing: Vec::new(),
        archive: Vec::new(),
    };
    let mut used = HashSet::new();
    match open_main(root) {
        Ok(Some(db)) => {
            r.database = integrity_of(&db, None)?;
            let count = |sql: &str| -> Result<u64> {
                db.query_row(sql, [], |row| row.get::<_, i64>(0)).map(|v| v as u64).map_err(db_err)
            };
            r.drafts = count("SELECT COUNT(*) FROM drafts")?;
            r.versions = count("SELECT COUNT(*) FROM history")?;
            r.unindexed = count("SELECT COUNT(*) FROM drafts WHERE id NOT IN (SELECT id FROM docs)")?;
            let mut hashes = Refs::default();
            for sql in ["SELECT images,html FROM drafts", "SELECT images,html FROM history"] {
                let mut q = db.prepare(sql).map_err(db_err)?;
                let mut rows = q.query([]).map_err(db_err)?;
                while let Some(row) = rows.next().map_err(db_err)? {
                    hashes.scan(row.get::<_, String>(0).map_err(db_err)?.as_bytes());
                    attachment_refs(&row.get::<_, String>(1).map_err(db_err)?, &mut used);
                }
            }
            scan_query(&db, "SELECT hash FROM originals WHERE hash IS NOT NULL", &mut hashes)?;
            for h in &hashes.exact {
                let found = db
                    .query_row("SELECT 1 FROM blobs WHERE hash=?1", [h], |_| Ok(()))
                    .optional()
                    .map_err(db_err)?;
                r.missing_blobs += u64::from(found.is_none());
            }
            if attach_archive(&db, root, false)? {
                r.archive = integrity_of(&db, Some("arc"))?;
            }
        }
        Ok(None) => {}
        Err(e) => r.database = vec![e],
    }
    let dir = crate::storage::images(root);
    if dir.is_dir() {
        for entry in fs::read_dir(&dir).map_err(disk)? {
            let entry = entry.map_err(disk)?;
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(stem) = canonical(&name) else { continue };
            if !fs::symlink_metadata(entry.path()).is_ok_and(|m| plain_file(&m)) {
                continue;
            }
            r.attachments += 1;
            let good = fs::read(entry.path()).is_ok_and(|b| sha(&b) == stem);
            if !good && r.damaged.len() < 50 {
                r.damaged.push(name);
            }
        }
    }
    let quarantined: HashSet<String> = quarantine_batches(root)?
        .iter()
        .flat_map(|b| batch_files(&root.join(FOLDER).join(QUARANTINE).join(&b.batch)).unwrap_or_default())
        .map(|f| f.name)
        .collect();
    let mut missing: Vec<_> = used.into_iter().filter(|n| !dir.join(n).is_file()).collect();
    missing.sort();
    r.missing = missing
        .into_iter()
        .take(50)
        .map(|name| Missing { quarantined: quarantined.contains(&name), name })
        .collect();
    r.ok = (r.database == ["ok"] || r.database == ["missing"])
        && (r.archive.is_empty() || r.archive == ["ok"])
        && r.missing_blobs == 0
        && r.unindexed == 0
        && r.damaged.is_empty()
        && r.missing.is_empty();
    Ok(r)
}

// ---------------------------------------------------------------------------
// Overview and Tauri commands

#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub policy: Policy,
    /// Instant the plans were computed for; pass it back when applying.
    pub at: u64,
    pub history: HistoryPlan,
    pub attachments: AttachmentPlan,
    pub archives: Vec<ArchiveBatch>,
    pub quarantine: Vec<QuarantineBatch>,
}

pub fn overview(root: &Path, policy: Option<Policy>, keep: &[String]) -> Result<Overview> {
    let _g = guard();
    let policy = policy.unwrap_or_else(|| load_policy(root));
    let at = now();
    Ok(Overview {
        policy,
        at,
        history: plan_history(root, policy, at)?,
        attachments: plan_attachments(root, policy, at, keep)?,
        archives: archive_batches(root)?,
        quarantine: quarantine_batches(root)?,
    })
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "disk".to_owned())?
}

/// `invoke('maintenance_overview', {policy?, keep})` → plans, batches and `at`.
/// `keep`: texts that must stay usable (open editors, recovery journal).
#[tauri::command]
pub async fn maintenance_overview(
    dir: tauri::State<'_, crate::Directory>,
    policy: Option<Policy>,
    keep: Option<Vec<String>>,
) -> Result<Overview> {
    let root = dir.0.clone();
    blocking(move || overview(&root, policy, &keep.unwrap_or_default())).await
}

/// `invoke('maintenance_save_policy', {policy})` → saved policy.
#[tauri::command]
pub async fn maintenance_save_policy(
    dir: tauri::State<'_, crate::Directory>,
    policy: Policy,
) -> Result<Policy> {
    let root = dir.0.clone();
    blocking(move || save_policy(&root, policy)).await
}

/// `invoke('maintenance_archive_history', {policy, at, token})` → batch id or null.
#[tauri::command]
pub async fn maintenance_archive_history(
    dir: tauri::State<'_, crate::Directory>,
    policy: Policy,
    at: u64,
    token: String,
) -> Result<Option<String>> {
    let root = dir.0.clone();
    blocking(move || archive_history(&root, policy, at, &token)).await
}

/// `invoke('maintenance_restore_history', {batch})` → versions restored.
#[tauri::command]
pub async fn maintenance_restore_history(
    dir: tauri::State<'_, crate::Directory>,
    batch: String,
) -> Result<u64> {
    let root = dir.0.clone();
    blocking(move || restore_history(&root, &batch)).await
}

/// `invoke('maintenance_quarantine', {policy, at, token, keep})`.
#[tauri::command]
pub async fn maintenance_quarantine(
    dir: tauri::State<'_, crate::Directory>,
    policy: Policy,
    at: u64,
    token: String,
    keep: Option<Vec<String>>,
) -> Result<QuarantineResult> {
    let root = dir.0.clone();
    blocking(move || quarantine(&root, policy, at, &keep.unwrap_or_default(), &token)).await
}

/// `invoke('maintenance_restore_attachments', {batch})`.
#[tauri::command]
pub async fn maintenance_restore_attachments(
    dir: tauri::State<'_, crate::Directory>,
    batch: String,
) -> Result<RestoreResult> {
    let root = dir.0.clone();
    blocking(move || restore_attachments(&root, &batch)).await
}

/// `invoke('maintenance_integrity')` → read-only report.
#[tauri::command]
pub async fn maintenance_integrity(dir: tauri::State<'_, crate::Directory>) -> Result<Integrity> {
    let root = dir.0.clone();
    blocking(move || integrity(&root)).await
}

#[cfg(test)]
#[path = "maintenance_tests.rs"]
mod tests;

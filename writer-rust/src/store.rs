//! Draft storage backed by SQLite (`drafts.sqlite` inside the drafts root).
//!
//! Legacy `<id>.json` drafts are migrated losslessly and idempotently: the
//! original files are never modified or deleted, every distinct version that
//! was ever seen is kept in `history`, and a JSON file that later gains a
//! higher revision (for example written by an older build) becomes current
//! again without losing the SQLite version. `<id>.remote` publishing state is
//! not touched by this module.
//!
//! Schema 2 cuts inline `data:image/...;base64,` pictures out of the stored
//! HTML into a content-addressed `blobs` table (one copy per distinct image
//! across all drafts, history and kept originals), keeps an FTS5 trigram
//! index for paged search and maps processed picture data URLs to their
//! originals. Every public function still returns the complete HTML.
//!
//! 草稿儲存改用 SQLite；舊 JSON 草稿無損、冪等遷移，原檔保留不動，
//! 所有版本都進入 history，`.remote` 發佈狀態完全不受影響。
//! 第 2 版結構將內嵌圖片抽出去重、建立 FTS5 全文檢索，並保存圖片原檔對照；
//! 對外讀取仍回傳完整 HTML。
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io,
    path::Path,
    rc::Rc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) mod health;
mod images;
pub(crate) mod search;
pub(crate) mod snapshot;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Draft {
    pub id: String,
    pub title: String,
    pub html: String,
    pub revision: u64,
    pub updated: u64,
}

#[derive(Debug, Serialize)]
pub struct Library {
    pub drafts: Vec<Draft>,
    pub skipped: usize,
}

/// One search result: `{id,title,updated,revision,excerpt}`.
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct Hit {
    pub id: String,
    pub title: String,
    pub updated: u64,
    pub revision: u64,
    pub excerpt: String,
}

/// Lightweight draft summary for library paging: no body, no images.
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct Summary {
    pub id: String,
    pub title: String,
    pub updated: u64,
    pub revision: u64,
}

/// One page of [`index_page`]: `{drafts,skipped,total}`; `total` counts every
/// draft matching the query, not just this page.
#[derive(Debug, Serialize, Clone)]
pub struct DraftIndex {
    pub drafts: Vec<Summary>,
    pub skipped: usize,
    pub total: u64,
}

pub(crate) const DATABASE: &str = "drafts.sqlite";
pub(crate) const SCHEMA: i64 = 2;
/// How long an operation waits for another window or command.
const BUSY_WAIT: Duration = Duration::from_secs(10);
/// Default and maximum page size of [`search`].
pub const PAGE: u64 = 50;
pub const MAX_PAGE: u64 = 200;
/// Largest data URL accepted by [`remember_original`].
const MAX_ORIGINAL: usize = 128 << 20;

fn valid(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id)
}

fn sql(e: rusqlite::Error) -> io::Error {
    match e {
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            ) =>
        {
            io::Error::new(io::ErrorKind::WouldBlock, e)
        }
        rusqlite::Error::SqliteFailure(f, _)
            if matches!(
                f.code,
                rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
            ) =>
        {
            io::Error::new(io::ErrorKind::InvalidData, e)
        }
        e => io::Error::other(e),
    }
}

fn int(v: u64) -> io::Result<i64> {
    i64::try_from(v).map_err(|_| io::ErrorKind::InvalidData.into())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Version identity in `history`; always computed over the complete HTML so
/// schema 1 rows and schema 2 rows of the same content stay one version.
fn hash(d: &Draft) -> String {
    let mut h = Sha256::new();
    for part in [d.title.as_bytes(), d.html.as_bytes()] {
        h.update((part.len() as u64).to_le_bytes());
        h.update(part);
    }
    h.update(d.revision.to_le_bytes());
    h.update(d.updated.to_le_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// A row as stored: `html` without extracted images plus their references.
fn row(r: &rusqlite::Row) -> rusqlite::Result<(Draft, String)> {
    Ok((
        Draft {
            id: r.get(0)?,
            title: r.get(1)?,
            html: r.get(2)?,
            revision: r.get::<_, i64>(3)? as u64,
            updated: r.get::<_, i64>(4)? as u64,
        },
        r.get(5)?,
    ))
}

type Cache = HashMap<String, Rc<String>>;

fn blob(db: &Connection, hash: &str) -> io::Result<Vec<u8>> {
    db.query_row("SELECT data FROM blobs WHERE hash=?1", [hash], |r| r.get(0))
        .optional()
        .map_err(sql)?
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "missing image blob"))
}

/// Byte length of a stored picture without reading its bytes.
fn blob_len(db: &Connection, hash: &str) -> Option<usize> {
    db.prepare_cached("SELECT length(data) FROM blobs WHERE hash=?1")
        .and_then(|mut q| q.query_row([hash], |r| r.get::<_, i64>(0)))
        .ok()
        .and_then(|n| usize::try_from(n).ok())
}

/// Restores the complete HTML of a stored row (allocated once, exact size).
fn full(db: &Connection, (mut d, images): (Draft, String), cache: &mut Cache) -> io::Result<Draft> {
    let refs = images::decode_refs(&images)?;
    d.html = images::unpack_sized(&d.html, &refs, cache, |h| blob(db, h), |h| blob_len(db, h))?;
    Ok(d)
}

/// Cuts images out of `html` and stores their bytes; returns the stored HTML
/// and the `images` column value.
fn pack(tx: &Connection, html: &str) -> io::Result<(String, String)> {
    let p = images::pack(html);
    for (hash, bytes) in &p.blobs {
        // Saving a large draft again must not re-send every unchanged picture.
        let known = tx
            .prepare_cached("SELECT 1 FROM blobs WHERE hash=?1")
            .and_then(|mut q| q.exists([hash]))
            .map_err(sql)?;
        if !known {
            tx.prepare_cached("INSERT OR IGNORE INTO blobs(hash,data) VALUES(?1,?2)")
                .and_then(|mut q| q.execute(params![hash, bytes]))
                .map_err(sql)?;
        }
    }
    let refs = p.images();
    Ok((p.html, refs))
}

/// Parses a legacy JSON draft with the same validation rules as before.
fn legacy(path: &Path) -> io::Result<Draft> {
    let d: Draft = serde_json::from_reader(io::BufReader::new(File::open(path)?))?;
    if !valid(&d.id) || path.file_stem() != Some(d.id.as_ref()) || d.revision == 0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    int(d.revision)?;
    int(d.updated)?;
    Ok(d)
}

fn remember(tx: &Connection, d: &Draft, packed: &(String, String), origin: &str) -> io::Result<()> {
    tx.execute(
        "INSERT OR IGNORE INTO history(id,revision,title,html,images,updated,hash,origin,stored)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![
            d.id,
            int(d.revision)?,
            d.title,
            packed.0,
            packed.1,
            int(d.updated)?,
            hash(d),
            origin,
            int(now())?
        ],
    )
    .map_err(sql)?;
    Ok(())
}

fn revision_of(tx: &Connection, id: &str) -> io::Result<Option<u64>> {
    tx.query_row("SELECT revision FROM drafts WHERE id=?1", [id], |r| r.get::<_, i64>(0))
        .optional()
        .map(|r| r.map(|v| v as u64))
        .map_err(sql)
}

fn current(db: &Connection, id: &str) -> io::Result<Option<Draft>> {
    let stored = db
        .query_row(
            "SELECT id,title,html,revision,updated,images FROM drafts WHERE id=?1",
            [id],
            row,
        )
        .optional()
        .map_err(sql)?;
    stored.map(|s| full(db, s, &mut Cache::new())).transpose()
}

/// Refreshes the search index entry of one draft from its stored HTML.
fn index(tx: &Connection, id: &str, title: &str, stored_html: &str) -> io::Result<()> {
    tx.execute("INSERT OR IGNORE INTO docs(id) VALUES(?1)", [id])
        .map_err(sql)?;
    let n: i64 = tx
        .query_row("SELECT n FROM docs WHERE id=?1", [id], |r| r.get(0))
        .map_err(sql)?;
    tx.execute("DELETE FROM search WHERE rowid=?1", [n]).map_err(sql)?;
    tx.execute(
        "INSERT INTO search(rowid,title,body) VALUES(?1,?2,?3)",
        params![n, title, search::text(stored_html)],
    )
    .map_err(sql)?;
    Ok(())
}

fn put(tx: &Connection, d: &Draft, packed: &(String, String)) -> io::Result<()> {
    tx.execute(
        "INSERT INTO drafts(id,title,html,images,revision,updated) VALUES(?1,?2,?3,?4,?5,?6)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title,html=excluded.html,
         images=excluded.images,revision=excluded.revision,updated=excluded.updated",
        params![d.id, d.title, packed.0, packed.1, int(d.revision)?, int(d.updated)?],
    )
    .map_err(sql)?;
    index(tx, &d.id, &d.title, &packed.0)
}

/// Schema 1 → 2: adds the image, original and search tables, extracts inline
/// images from every current and historical version and indexes all drafts.
/// Runs inside the caller's IMMEDIATE transaction, so it is all or nothing.
fn upgrade(tx: &Connection) -> io::Result<()> {
    tx.execute_batch(
        "ALTER TABLE drafts ADD COLUMN images TEXT NOT NULL DEFAULT '';
         ALTER TABLE history ADD COLUMN images TEXT NOT NULL DEFAULT '';
         CREATE TABLE IF NOT EXISTS blobs(
            hash TEXT PRIMARY KEY NOT NULL,
            data BLOB NOT NULL);
         CREATE TABLE IF NOT EXISTS originals(
            key TEXT PRIMARY KEY NOT NULL,
            head TEXT,
            hash TEXT,
            text TEXT,
            stored INTEGER NOT NULL,
            CHECK((text IS NULL)=(hash IS NOT NULL)));
         CREATE TABLE IF NOT EXISTS docs(
            n INTEGER PRIMARY KEY,
            id TEXT UNIQUE NOT NULL);
         CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(title, body, tokenize='trigram');",
    )
    .map_err(sql)?;
    for (table, key) in [("drafts", "rowid"), ("history", "seq")] {
        let keys = tx
            .prepare(&format!("SELECT {key} FROM {table} WHERE html LIKE '%data:%'"))
            .map_err(sql)?
            .query_map([], |r| r.get::<_, i64>(0))
            .map_err(sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql)?;
        for k in keys {
            let html: String = tx
                .query_row(&format!("SELECT html FROM {table} WHERE {key}=?1"), [k], |r| r.get(0))
                .map_err(sql)?;
            let (stored, refs) = pack(tx, &html)?;
            if !refs.is_empty() {
                tx.execute(
                    &format!("UPDATE {table} SET html=?1,images=?2 WHERE {key}=?3"),
                    params![stored, refs, k],
                )
                .map_err(sql)?;
            }
        }
    }
    let all = tx
        .prepare("SELECT id,title,html FROM drafts")
        .map_err(sql)?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    for (id, title, html) in all {
        index(tx, &id, &title, &html)?;
    }
    tx.execute_batch("PRAGMA user_version=2;").map_err(sql)
}

/// Names in the drafts root that are JSON but never drafts.
const NOT_DRAFTS: [&str; 4] = ["accounts.json", "transfer-keys.json", "organizer.json", "transfer-options.json"];
/// Index used by the newest-first listing; created lazily, no schema bump
/// (older builds keep it up to date automatically).
const BY_UPDATED: &str = "CREATE INDEX IF NOT EXISTS drafts_by_updated ON drafts(updated DESC, id)";

/// One `*.json` candidate in the drafts root: `(name, length, modified)`;
/// `None` for an entry that can never be imported (counted as skipped).
type Candidate = Option<(String, i64, i64, std::path::PathBuf)>;

fn candidates(root: &Path) -> io::Result<Vec<Candidate>> {
    let mut out = Vec::new();
    for entry in fs::read_dir(root)? {
        let path = entry?.path();
        if matches!(path.file_name().and_then(|n| n.to_str()), Some(n) if NOT_DRAFTS.contains(&n))
            || path.extension() != Some("json".as_ref())
        {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_owned) else {
            out.push(None);
            continue;
        };
        let meta = match fs::metadata(&path) {
            Ok(m) if m.is_file() => m,
            _ => {
                out.push(None);
                continue;
            }
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos() as i64);
        out.push(Some((name, meta.len() as i64, modified, path)));
    }
    Ok(out)
}

/// `name -> (length, modified, outcome)` of every recorded import, in one query.
fn imports(db: &Connection) -> io::Result<HashMap<String, (i64, i64, String)>> {
    db.prepare("SELECT name,length,modified,outcome FROM imports")
        .map_err(sql)?
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))
        .map_err(sql)?
        .collect::<rusqlite::Result<HashMap<_, _>>>()
        .map_err(sql)
}

/// Read-only fast path: `Some(skipped)` when the schema is current, the
/// listing index exists and no legacy JSON file is new or changed, so no
/// write transaction is needed. Large libraries open without taking the
/// write lock or touching every row.
fn ready(db: &Connection, files: &[Candidate]) -> io::Result<Option<usize>> {
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(sql)?;
    if version != SCHEMA {
        return Ok(None);
    }
    let indexed = db
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type='index' AND name='drafts_by_updated'",
            [],
            |_| Ok(()),
        )
        .optional()
        .map_err(sql)?
        .is_some();
    if !indexed {
        return Ok(None);
    }
    let seen = imports(db)?;
    let mut skipped = 0;
    for c in files {
        match c {
            None => skipped += 1,
            Some((name, length, modified, _)) => match seen.get(name) {
                Some((l, m, outcome)) if l == length && m == modified => {
                    skipped += usize::from(outcome != "ok")
                }
                _ => return Ok(None),
            },
        }
    }
    Ok(Some(skipped))
}

/// Switches a new or restored library to WAL. The switch needs an exclusive
/// lock; skip it when already WAL so readers never wait for a writer. SQLite
/// does not apply the busy timeout to the switch, so wait here while another
/// window or command opens the same library for the first time.
fn use_wal(db: &Connection) -> io::Result<()> {
    let give_up = Instant::now() + BUSY_WAIT;
    loop {
        let mode: String = db.query_row("PRAGMA journal_mode", [], |r| r.get(0)).map_err(sql)?;
        if mode.eq_ignore_ascii_case("wal") {
            return Ok(());
        }
        match db.pragma_update(None, "journal_mode", "WAL").map_err(sql) {
            Err(e) if e.kind() == io::ErrorKind::WouldBlock && Instant::now() < give_up => {
                std::thread::sleep(Duration::from_millis(20));
            }
            done => return done,
        }
    }
}

/// Opens the database, creates or upgrades the schema and imports new or
/// changed legacy JSON files. Returns the connection and the number of
/// unusable JSON files.
fn open(root: &Path) -> io::Result<(Connection, usize)> {
    // Alpha 43: never recreate a library folder on a removed or swapped disk.
    crate::storage::guard(root)?;
    fs::create_dir_all(root)?;
    let mut db = Connection::open(root.join(DATABASE)).map_err(sql)?;
    db.busy_timeout(BUSY_WAIT).map_err(sql)?;
    use_wal(&db)?;
    db.pragma_update(None, "synchronous", "FULL").map_err(sql)?;
    let files = candidates(root)?;
    if let Some(skipped) = ready(&db, &files)? {
        return Ok((db, skipped));
    }
    // Alpha 43: an existing library is copied and verified before its schema
    // changes; a failed snapshot stops the upgrade (fail closed).
    let before: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(sql)?;
    if (1..SCHEMA).contains(&before) {
        snapshot::before_upgrade(&db, root, before, SCHEMA)?;
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    let version: i64 = tx
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(sql)?;
    if version > SCHEMA {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "drafts.sqlite was written by a newer Writer",
        ));
    }
    if version < 1 {
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS drafts(
                id TEXT PRIMARY KEY NOT NULL,
                title TEXT NOT NULL,
                html TEXT NOT NULL,
                revision INTEGER NOT NULL CHECK(revision>0),
                updated INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS history(
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL,
                revision INTEGER NOT NULL,
                title TEXT NOT NULL,
                html TEXT NOT NULL,
                updated INTEGER NOT NULL,
                hash TEXT NOT NULL,
                origin TEXT NOT NULL,
                stored INTEGER NOT NULL,
                UNIQUE(id,hash));
             CREATE INDEX IF NOT EXISTS history_by_id ON history(id,revision);
             CREATE TABLE IF NOT EXISTS imports(
                name TEXT PRIMARY KEY NOT NULL,
                length INTEGER NOT NULL,
                modified INTEGER NOT NULL,
                outcome TEXT NOT NULL);
             PRAGMA user_version=1;",
        )
        .map_err(sql)?;
    }
    if version < 2 {
        upgrade(&tx)?;
    }
    tx.execute_batch(BY_UPDATED).map_err(sql)?;
    let skipped = import(&tx, &files)?;
    tx.commit().map_err(sql)?;
    Ok((db, skipped))
}

fn import(tx: &Connection, files: &[Candidate]) -> io::Result<usize> {
    let seen = imports(tx)?;
    let mut skipped = 0;
    for c in files {
        let Some((name, length, modified, path)) = c else {
            skipped += 1;
            continue;
        };
        if let Some((l, m, outcome)) = seen.get(name) {
            if l == length && m == modified {
                skipped += usize::from(outcome != "ok");
                continue;
            }
        }
        let outcome = match legacy(path) {
            Ok(d) => {
                let packed = pack(tx, &d.html)?;
                remember(tx, &d, &packed, "json")?;
                match revision_of(tx, &d.id)? {
                    Some(r) if r >= d.revision => {}
                    _ => put(tx, &d, &packed)?,
                }
                "ok"
            }
            Err(e) => {
                skipped += 1;
                // Only bad content is remembered. A file that could not be read
                // now (locked by a scanner or sync client) is tried again.
                if !matches!(e.kind(), io::ErrorKind::InvalidData | io::ErrorKind::UnexpectedEof) {
                    continue;
                }
                "invalid"
            }
        };
        tx.execute(
            "INSERT INTO imports(name,length,modified,outcome) VALUES(?1,?2,?3,?4)
             ON CONFLICT(name) DO UPDATE SET length=excluded.length,
             modified=excluded.modified,outcome=excluded.outcome",
            params![name, length, modified, outcome],
        )
        .map_err(sql)?;
    }
    Ok(skipped)
}

/// Reads the current version of the draft named by a legacy `<root>/<id>.json`
/// path. The file itself need not exist; the data comes from SQLite.
pub(crate) fn read(path: &Path) -> io::Result<Draft> {
    let id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|id| valid(id) && path.extension() == Some("json".as_ref()))
        .ok_or(io::ErrorKind::InvalidInput)?;
    let root = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    load(root, id)
}

/// The complete current version of one draft (`NotFound` when missing).
pub fn load(root: &Path, id: &str) -> io::Result<Draft> {
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (db, _) = open(root)?;
    current(&db, id)?.ok_or_else(|| io::ErrorKind::NotFound.into())
}

/// Streams rows and expands each one as it arrives, so the stored (image-less)
/// copies of a large library are never all held next to the results.
fn all(db: &Connection, sql_text: &str, id: Option<&str>) -> io::Result<Vec<Draft>> {
    let mut q = db.prepare(sql_text).map_err(sql)?;
    let rows = match id {
        Some(id) => q.query_map([id], row),
        None => q.query_map([], row),
    }
    .map_err(sql)?;
    let mut cache = Cache::new();
    let mut out = Vec::new();
    for stored in rows {
        out.push(full(db, stored.map_err(sql)?, &mut cache)?);
    }
    Ok(out)
}

pub fn list(root: &Path) -> io::Result<Library> {
    let (db, skipped) = open(root)?;
    let drafts = all(
        &db,
        "SELECT id,title,html,revision,updated,images FROM drafts ORDER BY updated DESC, id",
        None,
    )?;
    Ok(Library { drafts, skipped })
}

/// Every stored version of a draft, newest first; the current version is
/// included as the first entry.
pub fn history(root: &Path, id: &str) -> io::Result<Vec<Draft>> {
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (db, _) = open(root)?;
    all(
        &db,
        &format!("SELECT id,title,html,revision,updated,images FROM history WHERE id=?1 {HISTORY_ORDER}"),
        Some(id),
    )
}

/// One stored version of a draft without its body (see [`history_index`]).
#[derive(Debug, Serialize, Clone, PartialEq, Eq)]
pub struct Version {
    /// Stable key of this version for [`history_version`].
    pub seq: i64,
    pub revision: u64,
    pub title: String,
    pub updated: u64,
    /// `save`, `json` (migrated legacy file) or another importer tag.
    pub origin: String,
    /// Length in bytes of the complete HTML, pictures included.
    pub bytes: u64,
    /// Inline pictures referenced by this version.
    pub images: u64,
    /// Whether this is the version currently in the editor library.
    pub current: bool,
}

const HISTORY_ORDER: &str = "ORDER BY revision DESC,
         EXISTS(SELECT 1 FROM drafts d WHERE d.id=history.id AND d.revision=history.revision
          AND d.updated=history.updated AND d.title=history.title AND d.html=history.html
          AND d.images=history.images) DESC,
         updated DESC, seq DESC";

/// Every stored version of a draft, newest first and in the same order as
/// [`history`], without bodies or pictures: a long history of a large draft
/// lists in constant memory per version. Load one with [`history_version`].
pub fn history_index(root: &Path, id: &str) -> io::Result<Vec<Version>> {
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (db, _) = open(root)?;
    let mut q = db
        .prepare(&format!(
            "SELECT seq,revision,title,updated,origin,length(CAST(html AS BLOB)),images,
              EXISTS(SELECT 1 FROM drafts d WHERE d.id=history.id AND d.revision=history.revision
               AND d.updated=history.updated AND d.title=history.title AND d.html=history.html
               AND d.images=history.images)
             FROM history WHERE id=?1 {HISTORY_ORDER}"
        ))
        .map_err(sql)?;
    let rows = q
        .query_map([id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, bool>(7)?,
            ))
        })
        .map_err(sql)?;
    let mut sizes: HashMap<String, Option<usize>> = HashMap::new();
    let mut out = Vec::new();
    for r in rows {
        let (seq, revision, title, updated, origin, stored, images, current) = r.map_err(sql)?;
        let refs = images::decode_refs(&images)?;
        let mut bytes = stored.max(0) as u64;
        for images::Ref(_, head, hash) in &refs {
            let n = *sizes.entry(hash.clone()).or_insert_with(|| blob_len(&db, hash));
            bytes += (head.len() + n.unwrap_or(0).div_ceil(3) * 4) as u64;
        }
        out.push(Version {
            seq,
            revision: revision as u64,
            title,
            updated: updated as u64,
            origin,
            bytes,
            images: refs.len() as u64,
            current,
        });
    }
    Ok(out)
}

/// The complete stored version `seq` of draft `id` (`NotFound` when that
/// version does not belong to the draft).
pub fn history_version(root: &Path, id: &str, seq: i64) -> io::Result<Draft> {
    if !valid(id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (db, _) = open(root)?;
    let stored = db
        .query_row(
            "SELECT id,title,html,revision,updated,images FROM history WHERE id=?1 AND seq=?2",
            params![id, seq],
            row,
        )
        .optional()
        .map_err(sql)?
        .ok_or(io::ErrorKind::NotFound)?;
    full(&db, stored, &mut Cache::new())
}

pub fn save(root: &Path, mut draft: Draft) -> io::Result<Draft> {
    if draft.id.is_empty() && draft.revision == 0 {
        draft.id = Uuid::new_v4().to_string();
    }
    if !valid(&draft.id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (mut db, _) = open(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    let revision = revision_of(&tx, &draft.id)?.unwrap_or(0);
    if revision != draft.revision {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    draft.revision = revision.checked_add(1).ok_or(io::ErrorKind::InvalidData)?;
    draft.updated = now();
    let packed = pack(&tx, &draft.html)?;
    put(&tx, &draft, &packed)?;
    remember(&tx, &draft, &packed, "save")?;
    tx.commit().map_err(sql)?;
    Ok(draft)
}

/// Paged full-text search over titles and visible text of current drafts.
/// An empty query lists every draft, newest first. `limit` is clamped to
/// `1..=MAX_PAGE`.
pub fn search(root: &Path, query: &str, offset: u64, limit: u64) -> io::Result<Vec<Hit>> {
    hits(root, query, offset, limit.clamp(1, MAX_PAGE))
}

/// Every match of [`search`] in one pass; paging through them would run the
/// whole search again for each page.
pub(crate) fn search_all(root: &Path, query: &str) -> io::Result<Vec<Hit>> {
    hits(root, query, 0, u64::MAX)
}

fn hits(root: &Path, query: &str, offset: u64, limit: u64) -> io::Result<Vec<Hit>> {
    let terms = search::terms(query);
    let (sql_text, values) = search::statement(&terms, offset, limit);
    let (db, _) = open(root)?;
    let mut q = db.prepare(&sql_text).map_err(sql)?;
    // Only the excerpt of each body is kept, so one body is in memory at a time.
    let hits = q
        .query_map(params_from_iter(values), |r| {
            Ok(Hit {
                id: r.get(0)?,
                title: r.get(1)?,
                updated: r.get::<_, i64>(2)? as u64,
                revision: r.get::<_, i64>(3)? as u64,
                excerpt: search::excerpt(r.get_ref(4)?.as_str()?, &terms),
            })
        })
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    Ok(hits)
}

/// Paged summaries (same filter and order as [`search`]) plus the total
/// number of matches. Never reads article bodies or images.
pub fn index_page(root: &Path, query: &str, offset: u64, limit: u64) -> io::Result<DraftIndex> {
    let terms = search::terms(query);
    let limit = limit.clamp(1, MAX_PAGE);
    let (mut db, skipped) = open(root)?;
    // One read snapshot: the total and the page agree even while another
    // window saves.
    let tx = db.transaction().map_err(sql)?;
    let summary = |r: &rusqlite::Row| {
        Ok(Summary {
            id: r.get(0)?,
            title: r.get(1)?,
            updated: r.get::<_, i64>(2)? as u64,
            revision: r.get::<_, i64>(3)? as u64,
        })
    };
    let (total, drafts) = if terms.is_empty() {
        let total = tx
            .query_row("SELECT count(*) FROM drafts", [], |r| r.get::<_, i64>(0))
            .map_err(sql)?;
        let (page_sql, values) = search::summaries(offset, limit);
        let drafts = tx
            .prepare(&page_sql)
            .map_err(sql)?
            .query_map(params_from_iter(values), summary)
            .map_err(sql)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql)?;
        (total.max(0) as u64, drafts)
    } else {
        let (match_sql, values) = search::matches(&terms);
        // Count every match in the same snapshot, but only copy IDs on this page.
        let mut matches = tx.prepare(&match_sql).map_err(sql)?;
        let mut rows = matches.query(params_from_iter(values)).map_err(sql)?;
        let mut total = 0u64;
        let mut ids = Vec::with_capacity(limit as usize);
        while let Some(row) = rows.next().map_err(sql)? {
            if total >= offset && ids.len() < limit as usize {
                ids.push(row.get::<_, String>(0).map_err(sql)?);
            }
            total += 1;
        }
        let mut one = tx
            .prepare("SELECT id,title,updated,revision FROM drafts WHERE id=?1")
            .map_err(sql)?;
        let drafts = ids
            .iter()
            .map(|id| one.query_row([id], summary))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(sql)?;
        (total, drafts)
    };
    Ok(DraftIndex { drafts, skipped, total })
}

fn is_data_url(s: &str) -> bool {
    s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("data:"))
}

/// Lookup key of a processed picture: its decoded bytes when it is a
/// canonical base64 image data URL, otherwise the exact string.
fn original_key(src: &str) -> io::Result<String> {
    if !is_data_url(src) || src.len() > MAX_ORIGINAL {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(match images::data_url(src) {
        Some((len, _, bytes)) if len == src.len() => format!("b:{}", images::sha(&bytes)),
        _ => format!("s:{}", images::sha(src.as_bytes())),
    })
}

/// The stored entry of an original is provably unusable: retrying cannot help.
/// 原圖紀錄確定損壞，重試無效；與忙碌、磁碟等暫時性錯誤分開回報。
const DAMAGED_ORIGINAL: &str = "damaged-original";

fn damaged_original() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, DAMAGED_ORIGINAL)
}

/// Like [`sql`], but a value of the wrong type is a damaged entry.
fn original_sql(e: rusqlite::Error) -> io::Error {
    match e {
        rusqlite::Error::InvalidColumnType(..) | rusqlite::Error::FromSqlConversionFailure(..) => {
            damaged_original()
        }
        e => sql(e),
    }
}

/// `get_original` error codes: `damaged-original` (this entry only),
/// `damaged-library` (SQLite itself reports corruption), otherwise as
/// [`message`]. Anything without such proof stays an ordinary failure.
fn original_message(e: io::Error) -> String {
    let corrupt = e.kind() == io::ErrorKind::InvalidData
        && e.get_ref().is_some_and(|e| e.is::<rusqlite::Error>());
    if corrupt {
        "damaged-library".to_owned()
    } else {
        message(e)
    }
}

/// Permanently remembers the original of a processed picture. The first
/// original recorded for a picture wins; returns whether a new entry was
/// stored. Both arguments must be data URLs.
pub fn remember_original(root: &Path, src: &str, original: &str) -> io::Result<bool> {
    let key = original_key(src)?;
    if !is_data_url(original) || original.len() > MAX_ORIGINAL {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (mut db, _) = open(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    let exists = tx
        .query_row("SELECT 1 FROM originals WHERE key=?1", [&key], |_| Ok(()))
        .optional()
        .map_err(sql)?
        .is_some();
    if exists {
        return Ok(false);
    }
    let (head, hash, text) = match images::data_url(original) {
        Some((len, head, bytes)) if len == original.len() => {
            let hash = images::sha(&bytes);
            let added = tx
                .execute(
                    "INSERT OR IGNORE INTO blobs(hash,data) VALUES(?1,?2)",
                    params![hash, bytes],
                )
                .map_err(sql)?;
            // A damaged blob under this hash is never overwritten, but must
            // not be referenced either: this original is then kept verbatim.
            let usable = added > 0
                || tx
                    .query_row("SELECT data=?2 FROM blobs WHERE hash=?1", params![hash, bytes], |r| {
                        r.get::<_, bool>(0)
                    })
                    .map_err(sql)?;
            if usable {
                (Some(original[..head].to_owned()), Some(hash), None)
            } else {
                (None, None, Some(original))
            }
        }
        _ => (None, None, Some(original)),
    };
    tx.execute(
        "INSERT INTO originals(key,head,hash,text,stored) VALUES(?1,?2,?3,?4,?5)",
        params![key, head, hash, text, int(now())?],
    )
    .map_err(sql)?;
    tx.commit().map_err(sql)?;
    Ok(true)
}

/// The original data URL remembered for a processed picture, if any. Read
/// only; an entry proven unusable (missing or altered bytes, malformed row)
/// fails with [`DAMAGED_ORIGINAL`] and is left exactly as it is.
pub fn original_of(root: &Path, src: &str) -> io::Result<Option<String>> {
    let key = original_key(src)?;
    let (mut db, _) = open(root)?;
    // One snapshot: the entry and its bytes are judged together.
    let tx = db.transaction().map_err(sql)?;
    let found: Option<(Option<String>, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT head,hash,text FROM originals WHERE key=?1",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(original_sql)?;
    match found {
        None => Ok(None),
        Some((_, _, Some(text))) if is_data_url(&text) => Ok(Some(text)),
        Some((Some(head), Some(hash), None)) if is_data_url(&head) => {
            let bytes: Vec<u8> = tx
                .query_row("SELECT data FROM blobs WHERE hash=?1", [&hash], |r| r.get(0))
                .optional()
                .map_err(original_sql)?
                .ok_or_else(damaged_original)?;
            if images::sha(&bytes) != hash {
                return Err(damaged_original());
            }
            let refs = [images::Ref(0, head, hash)];
            images::unpack("", &refs, &mut Cache::new(), |_| Ok(bytes.clone())).map(Some)
        }
        Some(_) => Err(damaged_original()),
    }
}

fn message(e: io::Error) -> String {
    match e.kind() {
        io::ErrorKind::NotFound => "missing".to_owned(),
        io::ErrorKind::InvalidInput => "invalid".to_owned(),
        io::ErrorKind::AlreadyExists => "conflict".to_owned(),
        _ => e.to_string(),
    }
}

/// `invoke('search_drafts', {query, offset, limit})` →
/// `[{id,title,updated,revision,excerpt}]`. `offset` defaults to 0 and
/// `limit` to 50 (max 200).
#[tauri::command]
pub async fn search_drafts(
    dir: tauri::State<'_, crate::Directory>,
    query: Option<String>,
    offset: Option<u64>,
    limit: Option<u64>,
) -> Result<Vec<Hit>, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        search(
            &root,
            query.as_deref().unwrap_or(""),
            offset.unwrap_or(0),
            limit.unwrap_or(PAGE),
        )
    })
    .await
    .map_err(|_| "disk")?
    .map_err(message)
}

/// `invoke('draft_index', {query, offset, limit})` →
/// `{drafts:[{id,title,updated,revision}],skipped,total}`. Same filter and
/// order as `search_drafts`; no bodies cross IPC. `limit` defaults to 50
/// (max 200).
#[tauri::command]
pub async fn draft_index(
    dir: tauri::State<'_, crate::Directory>,
    query: Option<String>,
    offset: Option<u64>,
    limit: Option<u64>,
) -> Result<DraftIndex, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        index_page(
            &root,
            query.as_deref().unwrap_or(""),
            offset.unwrap_or(0),
            limit.unwrap_or(PAGE),
        )
    })
    .await
    .map_err(|_| "disk")?
    .map_err(message)
}

/// `invoke('draft_history_index', {id})` → `[{seq,revision,title,updated,
/// origin,bytes,images,current}]`, newest first; no bodies cross IPC.
#[tauri::command]
pub async fn draft_history_index(
    dir: tauri::State<'_, crate::Directory>,
    id: String,
) -> Result<Vec<Version>, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || history_index(&root, &id))
        .await
        .map_err(|_| "disk")?
        .map_err(message)
}

/// `invoke('draft_history_version', {id, seq})` → full `Draft` of that
/// version; rejects `'missing'`.
#[tauri::command]
pub async fn draft_history_version(
    dir: tauri::State<'_, crate::Directory>,
    id: String,
    seq: i64,
) -> Result<Draft, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || history_version(&root, &id, seq))
        .await
        .map_err(|_| "disk")?
        .map_err(message)
}

/// `invoke('load_draft', {id})` → full `Draft`; rejects `'missing'`.
#[tauri::command]
pub async fn load_draft(
    dir: tauri::State<'_, crate::Directory>,
    id: String,
) -> Result<Draft, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || load(&root, &id))
        .await
        .map_err(|_| "disk")?
        .map_err(message)
}

/// `invoke('keep_original', {src, original})` → `true` when newly stored.
#[tauri::command]
pub async fn keep_original(
    dir: tauri::State<'_, crate::Directory>,
    src: String,
    original: String,
) -> Result<bool, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || remember_original(&root, &src, &original))
        .await
        .map_err(|_| "disk")?
        .map_err(message)
}

/// `invoke('get_original', {src})` → original data URL or `null`; rejects with
/// `damaged-original` / `damaged-library` only on proof (see [`original_message`]).
#[tauri::command]
pub async fn get_original(
    dir: tauri::State<'_, crate::Directory>,
    src: String,
) -> Result<Option<String>, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || original_of(&root, &src))
        .await
        .map_err(|_| "disk")?
        .map_err(original_message)
}

#[cfg(test)]
mod v2_tests;

#[cfg(test)]
mod original_tests;

#[cfg(test)]
mod scale_tests;

#[cfg(test)]
mod stress_tests;

#[cfg(test)]
#[path = "store_migration_tests.rs"]
mod migration_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn account_file_is_not_a_draft_and_history_starts_with_the_actual_current_row() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        fs::write(root.join("accounts.json"), "[]").unwrap();
        fs::write(root.join("organizer.json"), "{}").unwrap();
        fs::write(root.join("transfer-options.json"), "{}").unwrap();
        fs::write(root.join("transfer-keys.json"), "{}").unwrap();
        let saved = save(root, draft()).unwrap();
        let mut legacy = saved.clone();
        legacy.updated += 10;
        legacy.title = "sibling".into();
        fs::write(root.join(format!("{}.json", saved.id)), serde_json::to_vec(&legacy).unwrap()).unwrap();
        let library = list(root).unwrap();
        assert_eq!(library.skipped, 0);
        let versions = history(root, &saved.id).unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(versions[0].title, saved.title);
        assert_eq!(versions[1].title, legacy.title);
    }

    fn draft() -> Draft {
        Draft {
            id: String::new(),
            title: "測試".into(),
            html: "<!-- wp:paragraph -->\r\n<P id='x'>文字</P>\n<!--more-->".into(),
            revision: 0,
            updated: 0,
        }
    }
    #[test]
    fn preserves_source_and_separates_same_titles() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        save(root, draft()).unwrap();
        save(root, draft()).unwrap();
        let all = list(root).unwrap().drafts;
        assert_eq!(all.len(), 2);
        assert_ne!(all[0].id, all[1].id);
        assert_eq!(all[0].html, draft().html);
    }
    #[test]
    fn stale_drafts_are_not_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let old = save(root, draft()).unwrap();
        let mut edit = old.clone();
        edit.title = "changed".into();
        let new = save(root, edit).unwrap();
        assert_eq!(
            save(root, old).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(list(root).unwrap().drafts[0].title, "changed");
        let mut unknown = new.clone();
        unknown.id = Uuid::new_v4().to_string();
        assert_eq!(
            save(root, unknown).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
    }
    #[test]
    fn invalid_paths_fail() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let mut d = save(root, draft()).unwrap();
        d.id = "../outside".into();
        assert!(save(root, d).is_err());
        assert!(read(&root.join("../outside.json")).is_err());
        assert!(history(root, "../x").is_err());
    }
}

//! Whether an archive holds everything the library refers to.
//!
//! * Every new archive records what it had to leave out (`Manifest::incomplete`)
//!   and carries the same verdict in its file name (`-full-` / `-partial-`), so
//!   encrypted archives can be told apart without their password.
//! * Archives from older builds record nothing: they stay [`Completeness::Unknown`]
//!   and are never presented as complete.
//! * Rotation counts partial archives separately, so they can never push a
//!   complete one out of the backup folder.
//!
//! 備份完整性：新備份會記錄略過的項目並標示在檔名；舊備份一律視為「未記錄」。
//! 輪替時部分備份另外計數，永遠不會擠掉完整備份。
use super::*;
use rusqlite::types::ValueRef;

/// Most skipped items listed by name; the rest are summarised.
pub(super) const LISTED: usize = 100;

#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Completeness {
    Complete,
    Partial,
    /// Made by a build that did not record skipped items.
    #[default]
    Unknown,
}

impl Completeness {
    /// Verdict recorded in a manifest.
    pub(super) fn of(m: &Manifest) -> Self {
        match &m.incomplete {
            None => Self::Unknown,
            Some(p) if p.is_empty() => Self::Complete,
            Some(_) => Self::Partial,
        }
    }
    /// Verdict carried by a file name written by [`create`].
    pub(super) fn of_name(name: &str) -> Self {
        if name.contains("-partial-") {
            Self::Partial
        } else if name.contains("-full-") {
            Self::Complete
        } else {
            Self::Unknown
        }
    }
    pub(super) fn tag(problems: &[String]) -> &'static str {
        if problems.is_empty() { "full" } else { "partial" }
    }
}

/// Last failed scheduled run of this session.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub at: u64,
    pub code: String,
}

/// Kept in memory only: a failed run stays due, so the next start tries again,
/// and the backup folder itself may be what is unavailable.
static FAILED: Mutex<Vec<(PathBuf, Failure)>> = Mutex::new(Vec::new());

pub(super) fn record(root: &Path, failure: Option<Failure>) {
    let mut all = FAILED.lock().unwrap_or_else(|e| e.into_inner());
    all.retain(|(r, _)| r != root);
    all.extend(failure.map(|f| (root.to_path_buf(), f)));
}
pub(super) fn failure(root: &Path) -> Option<Failure> {
    let all = FAILED.lock().unwrap_or_else(|e| e.into_inner());
    all.iter().find(|(r, _)| r == root).map(|(_, f)| f.clone())
}

/// Adds the canonical `attachments/<hash>.<ext>` names used by `html`. A
/// longer path or URL that merely contains that text is not a local picture.
fn refs(html: &[u8], out: &mut HashSet<String>) {
    const P: &[u8] = b"attachments/";
    let mut at = 0;
    while let Some(i) = html[at..].windows(P.len()).position(|w| w == P) {
        let start = at + i;
        at = start + P.len();
        if start > 0 && matches!(html[start - 1], b'/' | b'\\' | b'-' | b'_' | b'.' | b'%' | b'0'..=b'9' | b'a'..=b'z' | b'A'..=b'Z') {
            continue;
        }
        let len = html[at..].iter().position(|b| !b.is_ascii_alphanumeric() && *b != b'.').unwrap_or(html.len() - at);
        if let Ok(name) = std::str::from_utf8(&html[start..at + len]) {
            if kind_of(name) == Some(Kind::Attachment) {
                out.insert(name.to_owned());
            }
        }
        at += len;
    }
}

fn scan(db: &Connection, table: &str, out: &mut HashSet<String>) -> rusqlite::Result<()> {
    let mut q = db.prepare(&format!("SELECT html FROM {table} WHERE instr(html,'attachments/')>0"))?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        if let ValueRef::Text(b) | ValueRef::Blob(b) = row.get_ref(0)? {
            refs(b, out);
        }
    }
    Ok(())
}

/// Pictures used by articles or their history that are neither in `have`
/// (entry names) nor already explained by `known` problem codes.
pub(super) fn missing(db: &Connection, have: &HashSet<&str>, known: &[String]) -> Vec<String> {
    let mut used = HashSet::new();
    let mut out = Vec::new();
    for table in ["drafts", "history"] {
        if scan(db, table, &mut used).is_err() {
            out.push(format!("bad-image-refs:{table}"));
        }
    }
    let known: HashSet<&str> = known.iter().filter_map(|p| p.split_once(':')).map(|(_, f)| f).collect();
    let mut gone: Vec<_> = used
        .iter()
        .filter(|n| !have.contains(n.as_str()))
        .map(|n| &n["attachments/".len()..])
        .filter(|f| !known.contains(f))
        .collect();
    gone.sort_unstable();
    out.extend(gone.into_iter().map(|f| format!("attachment-missing:{f}")));
    out
}

/// Whether a health problem means content is absent (a stale search index or
/// a newer schema loses nothing).
fn lossy(problem: &str) -> bool {
    problem.starts_with("missing-blob") || problem.starts_with("bad-image-refs:")
}

/// Everything an archive of `snapshot` plus `sources` lacks; empty = complete.
pub(super) fn assess(snapshot: &Path, sources: &[Source], mut skipped: Vec<String>) -> Result<Vec<String>> {
    let db = Connection::open_with_flags(snapshot, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db)?;
    let have = sources.iter().map(|s| s.entry.name.as_str()).collect();
    let gone = missing(&db, &have, &skipped);
    skipped.extend(gone);
    skipped.extend(crate::store::health::problems(&db).into_iter().filter(|p| lossy(p)));
    let mut seen = HashSet::new();
    skipped.retain(|p| seen.insert(p.clone()));
    let extra = skipped.len().saturating_sub(LISTED);
    if extra > 0 {
        skipped.truncate(LISTED);
        skipped.push(format!("skipped-more:{extra}"));
    }
    Ok(skipped)
}

/// Completes `check` for an extracted archive: the recorded verdict, plus
/// losses that can still be recognised in archives without a record.
pub(super) fn report(db: &Connection, m: &Manifest, check: &mut Check) {
    let mut verdict = Completeness::of(m);
    let mut found = m.incomplete.clone().unwrap_or_default();
    if m.incomplete.is_none() {
        let have = m.entries.iter().map(|e| e.name.as_str()).collect();
        found = missing(db, &have, &[]);
        let extra = found.len().saturating_sub(LISTED);
        if extra > 0 {
            found.truncate(LISTED);
            found.push(format!("skipped-more:{extra}"));
        }
        if !found.is_empty() || check.problems.iter().any(|p| lossy(p)) {
            verdict = Completeness::Partial;
        }
    }
    for p in found {
        if !check.problems.contains(&p) {
            check.problems.push(p);
        }
    }
    check.completeness = Some(verdict);
}

/// Verdict of an unencrypted archive whose length matches its manifest;
/// `None` when it is truncated or unreadable, so it cannot count as usable.
/// Encrypted archives fall back to their file name.
fn usable(info: &Info) -> Option<Completeness> {
    if info.encrypted {
        return Some(info.completeness);
    }
    let path = Path::new(&info.path);
    let mut f = BufReader::new(File::open(path).ok()?);
    let mut head = [0u8; 9];
    f.read_exact(&mut head).ok()?;
    let m = read_manifest(&mut f).ok()?;
    let start = io::Seek::stream_position(&mut f).ok()?;
    let body = m.entries.iter().try_fold(start, |n, e| n.checked_add(e.size))?;
    (body == info.size).then(|| Completeness::of(&m))
}

/// Scheduled archives (newest first) that rotation may move away.
///
/// The newest `keep` archives that are not known to be partial stay, and so do
/// the newest `keep` partial ones. The newest archive recorded as complete
/// always stays. Damaged archives are left alone and count for nothing.
pub(super) fn surplus(auto: Vec<Info>, keep: usize) -> Vec<Info> {
    let (mut whole, mut partial, mut confirmed) = (0, 0, false);
    let mut out = Vec::new();
    for info in auto {
        let Some(verdict) = usable(&info) else { continue };
        let count = if verdict == Completeness::Partial { &mut partial } else { &mut whole };
        *count += 1;
        let first = verdict == Completeness::Complete && !std::mem::replace(&mut confirmed, true);
        if *count > keep && !first {
            out.push(info);
        }
    }
    out
}

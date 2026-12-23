//! Dry run. No uploads or changes to the publication state. A linked draft makes
//! read-only WordPress requests, because its status and date decide the outcome.
use super::*;
use std::collections::HashSet;

pub(super) fn estimate(root: &Path, job: Job) -> Result<Value> {
    let id = &job.id;
    if !uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == *id) {
        return Err("invalid");
    }
    let draft = store::load(root, id).map_err(|_| "disk")?;
    if draft.revision != job.revision || job.parts.len() % 2 != 1 || draft.html != job.parts.concat() {
        return Err("stale");
    }
    let c = resolve(root, job.account_id.as_deref(), job.settings)?;
    let site = validate(&c)?;
    let current = state(root, id)?;
    if !current.site.is_empty() && current.site != site.as_str() {
        return Err("site");
    }
    let mut options = job.options.unwrap_or_default();
    if job.preserve_date { options.date = None; }
    options.check()?;
    let mut seen = HashSet::new();
    let mut reused = 0;
    let mut bytes = 0u64;
    for part in job.parts.iter().skip(1).step_by(2).chain(job.featured_source.iter()) {
        let (_, _, data) = part_image(root, part)?;
        let keys = sync::image_keys(&site, &c, &digest(&data));
        if sync::uploaded(&current, &keys).is_some() || !seen.insert(keys) {
            reused += 1;
        } else {
            bytes += data.len() as u64;
        }
    }
    let now = advanced::now_gmt();
    let status = if current.pending {
        return Err("pending");
    } else if current.post == 0 {
        if job.preserve_date { return Err("preserve_date"); }
        options.status(job.live, &now)
    } else {
        let kind = content_kind(&current);
        if job.kind.as_deref().is_some_and(|k| k != kind) { return Err("kind"); }
        let route = item_route(&content_base(&c, &current, kind)?, current.post);
        let remote = checked_item(&Wp::new(&c, &site)?, &route, kind, &current)?;
        outcome(&options, job.live, job.preserve_date, &remote, &now)?.0
    };
    Ok(json!({"newCount":seen.len(),"reusedCount":reused,"bytes":bytes,"status":status}))
}

#[tauri::command]
pub async fn publish_estimate(dir: tauri::State<'_, crate::Directory>, job: Job) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || estimate(&root, job)).await.map_err(|_| "disk")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn estimate_deduplicates_without_writes_or_network() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let job = super::super::tests::job(root, &server);
        let path = root.join(format!("{}.remote", job.id));
        let bytes = part_image(root, &job.parts[1]).unwrap().2.len();
        assert_eq!(estimate(root, job).unwrap(), json!({"newCount":1,"reusedCount":1,"bytes":bytes,"status":"publish"}));
        assert!(!path.exists());
        server.set_nonblocking(true).unwrap();
        assert_eq!(server.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
    }
}

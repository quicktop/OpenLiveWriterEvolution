use crate::{accounts, network, store, Directory};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{self, BufReader, Read, Write},
    path::Path,
    sync::Mutex,
    time::UNIX_EPOCH,
};

const FILE: &str = "organizer.json";
const CACHE_BYTES: u64 = 64 * 1024 * 1024;
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Metadata {
    entries: BTreeMap<String, Labels>,
    folders: BTreeMap<String, Filter>,
}

#[derive(Default, Deserialize, Serialize)]
struct Labels {
    starred: bool,
    archived: bool,
    tags: Vec<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Filter {
    query: String,
    site: String,
    source: String,
    tag: String,
    starred: bool,
    archived: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Update {
    Star { key: String, value: bool },
    Archive { key: String, value: bool },
    Tags { key: String, tags: Vec<String> },
    SaveFolder { name: String, filter: Filter },
    DeleteFolder { name: String },
}

#[derive(Deserialize)]
struct Cache {
    site: String,
    user: String,
    posts: Vec<CachedPost>,
    tags: BTreeMap<u64, String>,
    categories: BTreeMap<u64, String>,
}

#[derive(Deserialize)]
struct CachedPost {
    id: u64,
    title: String,
    html: String,
    status: String,
    modified: String,
    #[serde(default)]
    date_gmt: Option<String>,
    tags: Vec<u64>,
    categories: Vec<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteRow {
    id: String,
    title: String,
    excerpt: String,
    status: String,
    updated: String,
    date_gmt: Option<String>,
    tags: Vec<String>,
    account: String,
    site: String,
    cached_at: Option<u64>,
}

#[derive(Serialize)]
struct LocalRow {
    #[serde(flatten)]
    hit: store::Hit,
    site: String,
    pending: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    metadata: Metadata,
    local: Vec<LocalRow>,
    remote: Vec<RemoteRow>,
    unavailable: Vec<String>,
    sites: BTreeMap<String, String>,
}

fn uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
}

fn known_key(key: &str) -> bool {
    match key.split(':').collect::<Vec<_>>().as_slice() {
        ["local", id] => uuid(id),
        ["remote", account, identity, post] => {
            uuid(account)
                && identity.len() == 64
                && identity.bytes().all(|byte| byte.is_ascii_hexdigit())
                && post.parse::<u64>().is_ok_and(|id| id > 0)
        }
        _ => false,
    }
}

fn read_metadata(root: &Path) -> io::Result<Metadata> {
    match File::open(root.join(FILE)) {
        Ok(file) => serde_json::from_reader(BufReader::new(file)).map_err(io::Error::other),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Metadata::default()),
        Err(err) => Err(err),
    }
}

fn apply(metadata: &mut Metadata, update: Update) -> Result<(), &'static str> {
    let key = match &update {
        Update::Star { key, .. } | Update::Archive { key, .. } | Update::Tags { key, .. } => {
            if !known_key(key) {
                return Err("invalid");
            }
            Some(key.clone())
        }
        _ => None,
    };
    match update {
        Update::Star { key, value } => metadata.entries.entry(key).or_default().starred = value,
        Update::Archive { key, value } => metadata.entries.entry(key).or_default().archived = value,
        Update::Tags { key, tags } => {
            if tags.len() > 30 || tags.iter().any(|tag| tag.chars().count() > 60) {
                return Err("invalid");
            }
            let mut seen = BTreeSet::new();
            metadata.entries.entry(key).or_default().tags = tags
                .iter()
                .map(|tag| tag.trim())
                .filter(|tag| !tag.is_empty() && seen.insert(tag.to_lowercase()))
                .map(str::to_owned)
                .collect();
        }
        Update::SaveFolder { name, filter } => {
            let name = name.trim();
            if name.is_empty()
                || name.chars().count() > 80
                || filter.query.chars().count() > 200
                || filter.tag.chars().count() > 60
                || filter.site.len() > 2048
                || !matches!(filter.source.as_str(), "" | "local" | "remote")
                || (metadata.folders.len() >= 100 && !metadata.folders.contains_key(name))
            {
                return Err("invalid");
            }
            metadata.folders.insert(name.to_owned(), filter);
        }
        Update::DeleteFolder { name } => {
            metadata.folders.remove(&name);
        }
    }
    if let Some(key) = key {
        metadata.entries.retain(|id, labels| {
            id != &key || labels.starred || labels.archived || !labels.tags.is_empty()
        });
    }
    Ok(())
}

fn update(root: &Path, change: Update) -> Result<Metadata, &'static str> {
    let _guard = LOCK.lock().map_err(|_| "disk")?;
    let mut metadata = read_metadata(root).map_err(|_| "disk")?;
    apply(&mut metadata, change)?;
    fs::create_dir_all(root).map_err(|_| "disk")?;
    let mut file = tempfile::NamedTempFile::new_in(root).map_err(|_| "disk")?;
    serde_json::to_writer(&mut file, &metadata).map_err(|_| "disk")?;
    file.flush().map_err(|_| "disk")?;
    file.as_file().sync_all().map_err(|_| "disk")?;
    file.persist(root.join(FILE)).map_err(|_| "disk")?;
    Ok(metadata)
}

fn offline_cache(
    root: &Path,
    id: &str,
    site: &str,
    user: &str,
) -> Option<(Cache, Option<u64>)> {
    if !uuid(id) || site.is_empty() || user.is_empty() {
        return None;
    }
    let file = File::open(root.join("sync").join(format!("{id}.json"))).ok()?;
    let attributes = file.metadata().ok()?;
    if !attributes.is_file() || attributes.len() > CACHE_BYTES {
        return None;
    }
    let cached_at = attributes.modified().ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|time| time.as_secs());
    let cache: Cache = serde_json::from_reader(BufReader::new(file.take(CACHE_BYTES + 1))).ok()?;
    (cache.site == site && cache.user == user).then_some((cache, cached_at))
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn remote_rows(root: &Path, query: &str, snapshot: &mut Snapshot) -> Result<(), &'static str> {
    let terms = store::search::terms(query);
    let folded: Vec<_> = terms.iter().map(|term| term.to_lowercase()).collect();
    for account in accounts::list(root)? {
        let id = string(&account["id"]);
        let name = string(&account["name"]);
        let settings = &account["settings"];
        let Ok(site) = network::endpoint(string(&settings["site"])) else {
            continue;
        };
        let site = site.as_str();
        let user = string(&settings["user"]);
        snapshot.sites.entry(site.to_owned()).or_insert_with(|| name.to_owned());
        let Some((cache, cached_at)) = offline_cache(root, id, site, user) else {
            snapshot.unavailable.push(name.to_owned());
            continue;
        };
        let identity = network::digest(format!("{site}\0{user}").as_bytes());
        let mut seen = BTreeSet::new();
        for post in cache.posts {
            if post.id == 0 || post.status == "trash" || !seen.insert(post.id) {
                continue;
            }
            let tags = post.tags.iter().filter_map(|id| cache.tags.get(id)).cloned().collect::<Vec<_>>();
            let body = store::search::text(&post.html);
            if !folded.is_empty() {
                let taxonomy = tags.iter().chain(post.categories.iter().filter_map(|id| cache.categories.get(id)));
                let haystack = format!("{} {} {}", post.title, body, taxonomy.cloned().collect::<Vec<_>>().join(" ")).to_lowercase();
                if !folded.iter().all(|term| haystack.contains(term)) {
                    continue;
                }
            }
            snapshot.remote.push(RemoteRow {
                id: format!("remote:{id}:{identity}:{}", post.id),
                title: post.title,
                excerpt: store::search::excerpt(&body, &terms),
                status: post.status,
                updated: post.modified,
                date_gmt: post.date_gmt,
                tags,
                account: name.to_owned(),
                site: site.to_owned(),
                cached_at,
            });
        }
    }
    Ok(())
}

/// Drafts with a publishing state, from one directory listing instead of one failed open per draft.
fn published(root: &Path) -> BTreeSet<String> {
    let Ok(entries) = fs::read_dir(root) else {
        return BTreeSet::new();
    };
    entries
        .flatten()
        .filter_map(|e| Some(e.file_name().to_str()?.strip_suffix(".remote")?.to_owned()))
        .collect()
}

/// Publishing states of the given drafts. Opening a file is slow (virus scanners look at each one),
/// so a large library is read by a few threads.
fn states<'a>(root: &Path, ids: impl Iterator<Item = &'a str>) -> BTreeMap<String, network::State> {
    let published = published(root);
    let ids: Vec<&str> = ids.filter(|id| published.contains(*id)).collect();
    let read = |part: &[&str]| -> Vec<(String, network::State)> {
        part.iter().map(|id| ((*id).to_owned(), network::state(root, id).unwrap_or_default())).collect()
    };
    std::thread::scope(|scope| {
        let workers: Vec<_> = ids
            .chunks(ids.len().div_ceil(4).max(64))
            .map(|part| scope.spawn(move || read(part)))
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap_or_default()).collect()
    })
}

fn load(root: &Path, query: &str) -> Result<Snapshot, &'static str> {
    let metadata = read_metadata(root).map_err(|_| "disk")?;
    let mut snapshot = Snapshot {
        metadata,
        local: Vec::new(),
        remote: Vec::new(),
        unavailable: Vec::new(),
        sites: BTreeMap::new(),
    };
    let query: String = query.chars().take(200).collect();
    let hits = store::search_all(root, &query).map_err(|_| "disk")?;
    let mut states = states(root, hits.iter().map(|hit| hit.id.as_str()));
    snapshot.local = hits
        .into_iter()
        .map(|hit| {
            let state = states.remove(&hit.id).unwrap_or_default();
            LocalRow { hit, site: state.site, pending: state.pending }
        })
        .collect();
    remote_rows(root, &query, &mut snapshot)?;
    Ok(snapshot)
}

#[tauri::command]
pub async fn organizer_load(
    dir: tauri::State<'_, Directory>,
    query: String,
) -> Result<Snapshot, &'static str> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || load(&root, &query))
        .await
        .map_err(|_| "disk")?
}

#[tauri::command]
pub async fn organizer_update(
    dir: tauri::State<'_, Directory>,
    change: Update,
) -> Result<Value, &'static str> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        serde_json::to_value(update(&root, change)?).map_err(|_| "disk")
    })
    .await
    .map_err(|_| "disk")?
}

#[tauri::command]
pub async fn organizer_draft(
    dir: tauri::State<'_, Directory>,
    id: String,
    versions: bool,
) -> Result<Vec<store::Draft>, &'static str> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if versions {
            store::history(&root, &id)
        } else {
            store::load(&root, &id).map(|draft| vec![draft])
        }.map_err(|_| "disk")
    })
    .await
    .map_err(|_| "disk")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "8548c28c-7564-4e4f-8e93-a25972b65d7e";
    const SITE: &str = "https://example.invalid/blog/";

    #[test]
    fn metadata_mutations_preserve_other_fields_and_do_not_overwrite_bad_json() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let key = format!("local:{ID}");
        update(path, Update::Star { key: key.clone(), value: true }).unwrap();
        update(path, Update::Tags {
            key: key.clone(),
            tags: vec![" News ".into(), "news".into(), "Draft".into()],
        }).unwrap();
        update(path, Update::SaveFolder {
            name: " Featured ".into(),
            filter: Filter { starred: true, ..Filter::default() },
        }).unwrap();
        let saved = read_metadata(path).unwrap();
        assert!(saved.entries[&key].starred);
        assert_eq!(saved.entries[&key].tags, ["News", "Draft"]);
        assert!(saved.folders["Featured"].starred);

        let file = path.join(FILE);
        fs::write(&file, "{broken").unwrap();
        assert!(update(path, Update::Archive { key, value: true }).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "{broken");
    }

    #[test]
    fn cache_rejects_inactive_bindings_and_supports_older_posts() {
        let root = tempfile::tempdir().unwrap();
        let sync = root.path().join("sync");
        fs::create_dir(&sync).unwrap();
        let path = sync.join(format!("{ID}.json"));
        let cache = json!({
            "site": SITE, "user": "example", "categories": {}, "tags": {},
            "posts": [
                {"id": 3, "title": "", "html": "", "status": "future", "modified": "", "categories": [], "tags": []},
                {"id": 4, "title": "", "html": "", "status": "future", "modified": "", "categories": [], "tags": [],
                 "date_gmt": "2026-12-15T09:00:00"}
            ]
        });
        fs::write(&path, cache.to_string()).unwrap();
        let (cache, _) = offline_cache(root.path(), ID, SITE, "example").unwrap();
        assert!(cache.posts[0].date_gmt.is_none());
        assert_eq!(cache.posts[1].date_gmt.as_deref(), Some("2026-12-15T09:00:00"));
        assert!(offline_cache(root.path(), ID, SITE, "changed").is_none());
        assert!(offline_cache(root.path(), ID, "https://other.invalid/", "example").is_none());
        assert!(offline_cache(root.path(), "../account", SITE, "example").is_none());
        fs::write(path, "{broken").unwrap();
        assert!(offline_cache(root.path(), ID, SITE, "example").is_none());
    }

    #[test]
    fn states_of_many_drafts_match_their_own_file() {
        let root = std::env::temp_dir().join(format!("writer-organizer-states-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let ids: Vec<String> = (0..300).map(|_| uuid::Uuid::new_v4().to_string()).collect();
        for (n, id) in ids.iter().enumerate().filter(|(n, _)| n % 3 != 0) {
            let state = serde_json::json!({"site": format!("https://s{n}.example/"), "post": 1, "version": "", "pending": false, "images": {}});
            fs::write(root.join(format!("{id}.remote")), serde_json::to_vec(&state).unwrap()).unwrap();
        }
        let found = states(&root, ids.iter().map(String::as_str));
        assert_eq!(found.len(), 200);
        for (n, id) in ids.iter().enumerate() {
            let expected = (n % 3 != 0).then(|| format!("https://s{n}.example/"));
            assert_eq!(found.get(id).map(|state| state.site.clone()), expected);
        }
        assert!(states(&root, std::iter::empty()).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn local_search_reads_body_without_exposing_full_draft() {
        let root = tempfile::tempdir().unwrap();
        let draft = store::save(root.path(), store::Draft {
            id: String::new(),
            title: "Title".into(),
            html: "<p>Searchable body</p>".into(),
            revision: 0,
            updated: 0,
        }).unwrap();
        let found = load(root.path(), "Searchable").unwrap();
        assert_eq!(found.local.len(), 1);
        assert_eq!(found.local[0].hit.id, draft.id);
        assert!(found.local[0].hit.excerpt.contains("Searchable body"));
        assert!(load(root.path(), "absent").unwrap().local.is_empty());
    }
}

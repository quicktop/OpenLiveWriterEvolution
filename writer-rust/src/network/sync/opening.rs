use super::*;
use crate::network::{content_kind, receipt};

// Only return supported SEO fields. Never forward unrelated plugin data.
pub(crate) fn seo_defaults(meta: &Value) -> Value {
    for (plugin, keys) in [
        (
            "yoast",
            [
                "_yoast_wpseo_title",
                "_yoast_wpseo_metadesc",
                "_yoast_wpseo_focuskw",
                "_yoast_wpseo_canonical",
            ],
        ),
        (
            "rankmath",
            [
                "rank_math_title",
                "rank_math_description",
                "rank_math_focus_keyword",
                "rank_math_canonical_url",
            ],
        ),
    ] {
        let mut seo = json!({});
        for (name, key) in ["title", "description", "focus", "canonical"]
            .into_iter()
            .zip(keys)
        {
            if let Some(v) = meta[key].as_str().filter(|s| !s.is_empty()) {
                seo[name] = json!(v);
            }
        }
        let noindex = if plugin == "yoast" {
            match meta["_yoast_wpseo_meta-robots-noindex"].as_str() {
                Some("1") => Some(true),
                Some("2") => Some(false),
                _ => None,
            }
        } else {
            meta["rank_math_robots"]
                .as_array()
                .map(|a| a.iter().any(|x| x == "noindex"))
        };
        if let Some(v) = noindex {
            seo["noindex"] = json!(v);
        }
        if seo != json!({}) {
            seo["plugin"] = json!(plugin);
            return seo;
        }
    }
    json!({})
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reload {
    id: String,
    revision: u64,
    expect: String,
    base: String,
}

pub(super) fn open_with(
    root: &Path,
    c: &Settings,
    post: u64,
    preferred: Option<String>,
    reload: Option<Reload>,
) -> Result<Value> {
    if post == 0 {
        return Err("post");
    }
    let remote = Remote::new(c)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join("open-site.lock"))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let item = remote.post(post)?;
    let p = cached(&item)?;
    let token = version(&item)?;
    let matches =
        |s: &State| s.post == post && s.site == remote.site.as_str() && content_kind(s) == "post";
    let mut candidates = vec![];
    for entry in fs::read_dir(root).map_err(|_| "disk")? {
        let path = entry.map_err(|_| "disk")?.path();
        if path.extension().and_then(|x| x.to_str()) != Some("remote") {
            continue;
        }
        let Some(id) = path
            .file_stem()
            .and_then(|x| x.to_str())
            .filter(|s| valid_id(s))
        else {
            continue;
        };
        let Ok(s) = state(root, id) else { continue };
        if !matches(&s) {
            continue;
        }
        match store::load(root, id) {
            Ok(d) => candidates.push((preferred.as_deref() == Some(id), d.updated, d.id)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err("disk"),
        }
    }
    let Some((_, _, id)) = candidates.into_iter().max() else {
        if reload.is_some() {
            return Err("conflict");
        }
        return Ok(json!({"draft":import_linked(root,&remote.site,"post","posts",&item)?}));
    };
    let guard = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(format!("{id}.lock")))
        .map_err(|_| "disk")?;
    guard.try_lock().map_err(|_| "busy")?;
    let mut s = state(root, &id)?;
    if !matches(&s) {
        return Err("conflict");
    }
    let mut draft = store::load(root, &id).map_err(|_| "disk")?;
    if let Some(r) = reload {
        if s.pending
            || r.id != id
            || r.revision != draft.revision
            || r.expect != token
            || r.base != s.version
        {
            return Err("conflict");
        }
        draft.title = p.title;
        draft.html = p.html;
        draft = store::save(root, draft).map_err(|_| "conflict")?;
        s.version = token;
        s.link = p.link;
        write_state(&root.join(format!("{id}.remote")), &s)?;
    } else if s.pending || s.version != token || draft.title != p.title || draft.html != p.html {
        return Ok(
            json!({"draft":draft,"choice":true,"pending":s.pending,"expect":token,"base":s.version,
            "changed":s.version!=token,"siteTitle":p.title,"siteHtml":p.html}),
        );
    }
    Ok(json!({"draft":draft}))
}

#[tauri::command]
pub async fn open_site_post(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    post_id: u64,
    preferred: Option<String>,
    reload: Option<Reload>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        open_with(
            &root,
            &connect(&root, &account_id)?,
            post_id,
            preferred,
            reload,
        )
    })
    .await
    .map_err(|_| "network")?
}

#[tauri::command]
pub fn browse_site_post(
    dir: tauri::State<crate::Directory>,
    account_id: String,
    post_id: u64,
) -> Result<()> {
    let (site, _) = identity(&dir.0, &account_id)?;
    let mut url = Url::parse(&site).map_err(|_| "url")?;
    if post_id == 0 {
        return Err("post");
    }
    url.query_pairs_mut().append_pair("p", &post_id.to_string());
    receipt::browse(url)
}

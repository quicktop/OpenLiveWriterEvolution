//! SEO metadata for WordPress publishing and an opt-in broken link checker.
//!
//! * [`apply`] adds Yoast SEO / Rank Math post meta to a REST payload, but only
//!   for keys the site's own REST schema (`OPTIONS wp/v2/<kind>`) declares as
//!   writable `meta` properties. Nothing is guessed: a requested field that the
//!   schema does not expose stops publishing with `seo_schema` before any write.
//! * [`fields`] (command `seo_schema`) is the read-only discovery used by the UI.
//! * [`check_links`] (command `seo_check_links`) runs only with explicit consent,
//!   never follows redirects automatically, sends no cookies, credentials,
//!   referrer or proxy traffic, and refuses loopback, private, link-local,
//!   reserved and internal-name targets (DNS is resolved once and pinned).
use super::{client, response, Result, Settings};
use reqwest::{blocking::Client, header, redirect::Policy, Method, Url};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs},
    path::Path,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    time::Duration,
};

/// UI value (`job.seo`). Unknown keys are ignored; `{}`/`null` is a no-op.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Seo {
    /// `""`/`"none"`, `"yoast"` or `"rankmath"`.
    plugin: String,
    /// REST collection: `"posts"` (default) or `"pages"`.
    kind: String,
    title: String,
    description: String,
    focus: String,
    canonical: String,
    /// `None` leaves robots untouched, `Some(true)` = noindex, `Some(false)` = index.
    noindex: Option<bool>,
}

/// Logical field → (Yoast meta key, Rank Math meta key).
const KEYS: [(&str, &str, &str); 5] = [
    ("title", "_yoast_wpseo_title", "rank_math_title"),
    (
        "description",
        "_yoast_wpseo_metadesc",
        "rank_math_description",
    ),
    ("focus", "_yoast_wpseo_focuskw", "rank_math_focus_keyword"),
    (
        "canonical",
        "_yoast_wpseo_canonical",
        "rank_math_canonical_url",
    ),
    (
        "noindex",
        "_yoast_wpseo_meta-robots-noindex",
        "rank_math_robots",
    ),
];
const PLUGINS: [&str; 2] = ["yoast", "rankmath"];

fn key(plugin: &str, field: &str) -> Option<&'static str> {
    let (_, y, r) = KEYS.iter().find(|k| k.0 == field)?;
    match plugin {
        "yoast" => Some(y),
        "rankmath" => Some(r),
        _ => None,
    }
}
fn parse(raw: &Value) -> Result<Seo> {
    if raw.is_null() {
        return Ok(Seo::default());
    }
    let seo: Seo = serde_json::from_value(raw.clone()).map_err(|_| "seo")?;
    if !matches!(seo.plugin.as_str(), "" | "none" | "yoast" | "rankmath")
        || !matches!(seo.kind.as_str(), "" | "posts" | "pages")
    {
        return Err("seo");
    }
    Ok(seo)
}
fn kind(seo: &Seo) -> &str {
    if seo.kind.is_empty() {
        "posts"
    } else {
        &seo.kind
    }
}
fn text(v: &str, max: usize) -> Result<Option<Value>> {
    let v = v.trim();
    if v.chars().any(char::is_control) || v.chars().count() > max {
        return Err("seo");
    }
    Ok((!v.is_empty()).then(|| Value::String(v.to_owned())))
}
/// Validated logical values the user asked to write, in [`KEYS`] order.
fn wanted(seo: &Seo) -> Result<Vec<(&'static str, Value)>> {
    if !PLUGINS.contains(&seo.plugin.as_str()) {
        return Ok(vec![]);
    }
    let mut out = vec![];
    for (field, value) in [
        ("title", text(&seo.title, 300)?),
        ("description", text(&seo.description, 1000)?),
        ("focus", text(&seo.focus, 200)?),
        ("canonical", text(&seo.canonical, 2048)?),
        ("noindex", seo.noindex.map(Value::Bool)),
    ] {
        if let Some(v) = value {
            out.push((field, v));
        }
    }
    if let Some((_, Value::String(c))) = out.iter().find(|(f, _)| *f == "canonical") {
        let url = Url::parse(c).map_err(|_| "seo")?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err("seo");
        }
    }
    Ok(out)
}
/// The REST type a schema property accepts for our encoding, if it is writable.
fn writable<'a>(meta: &'a Value, key: &str) -> Vec<&'a str> {
    let prop = &meta[key];
    if !prop.is_object() || prop["readonly"] == true {
        return vec![];
    }
    match &prop["type"] {
        Value::String(t) => vec![t.as_str()],
        Value::Array(list) => list.iter().filter_map(Value::as_str).collect(),
        _ => vec![],
    }
}
/// Encode one logical value for the schema's declared type(s).
fn encode(plugin: &str, field: &str, value: &Value, types: &[&str]) -> Option<Value> {
    let has = |t| types.contains(&t);
    match (field, value) {
        ("noindex", Value::Bool(no)) if plugin == "yoast" => {
            // Yoast: "1" = noindex, "2" = index ("0" = post type default).
            let n = if *no { 1 } else { 2 };
            if has("string") {
                Some(json!(n.to_string()))
            } else if has("integer") || has("number") {
                Some(json!(n))
            } else {
                None
            }
        }
        ("noindex", Value::Bool(no)) => {
            has("array").then(|| json!([if *no { "noindex" } else { "index" }]))
        }
        (_, Value::String(_)) if has("string") => Some(value.clone()),
        _ => None,
    }
}
/// Pure: build the `meta` object, or `seo_schema` when anything is not writable.
fn plan(seo: &Seo, meta: &Value) -> Result<Map<String, Value>> {
    let mut out = Map::new();
    for (field, value) in wanted(seo)? {
        let key = key(&seo.plugin, field).ok_or("seo")?;
        let v = encode(&seo.plugin, field, &value, &writable(meta, key)).ok_or("seo_schema")?;
        out.insert(key.to_owned(), v);
    }
    Ok(out)
}
/// Read-only: the `meta` properties of the collection schema (`Null` if none).
fn schema(c: &Settings, kind: &str) -> Result<Value> {
    if !matches!(kind, "posts" | "pages") {
        return Err("seo");
    }
    let site = super::validate(c)?;
    let url = site
        .join(&format!("wp-json/wp/v2/{kind}"))
        .map_err(|_| "url")?;
    let r = response(
        client()?
            .request(Method::OPTIONS, url)
            .basic_auth(&c.user, Some(&c.password))
            .send()
            .map_err(|_| "network")?,
    )?;
    if !r["schema"].is_object() {
        return Err("response");
    }
    Ok(r["schema"]["properties"]["meta"]["properties"].clone())
}
/// Merge SEO meta into the WordPress REST `payload` before the post write.
/// No-op (and no request) when `seo` is empty, `{}` or `plugin` is none.
pub fn apply(c: &Settings, seo: &Value, payload: &mut Value) -> Result<()> {
    let s = parse(seo)?;
    if wanted(&s)?.is_empty() {
        return Ok(());
    }
    let meta = plan(&s, &schema(c, kind(&s))?)?;
    merge(payload, meta)
}
fn merge(payload: &mut Value, meta: Map<String, Value>) -> Result<()> {
    let obj = payload.as_object_mut().ok_or("seo")?;
    let slot = obj.entry("meta").or_insert_with(|| json!({}));
    if slot.is_null() || slot.as_array().is_some_and(Vec::is_empty) {
        *slot = json!({});
    }
    slot.as_object_mut().ok_or("seo")?.extend(meta);
    Ok(())
}
/// Which SEO fields each plugin can write on this site (read-only discovery).
fn describe(meta: &Value) -> Value {
    let mut out = Map::new();
    let mut detected = vec![];
    for plugin in PLUGINS {
        let mut fields = Map::new();
        let mut present = false;
        for (field, ..) in KEYS {
            let key = key(plugin, field).unwrap();
            present |= meta.get(key).is_some();
            let probe = if field == "noindex" {
                json!(true)
            } else {
                json!("x")
            };
            let ok = encode(plugin, field, &probe, &writable(meta, key)).is_some();
            fields.insert(field.to_owned(), Value::Bool(ok));
        }
        if present {
            detected.push(plugin);
        }
        out.insert(plugin.to_owned(), Value::Object(fields));
    }
    out.insert("detected".into(), json!(detected));
    Value::Object(out)
}
pub fn fields(root: &Path, account: Option<&str>, raw: Value, kind: &str) -> Result<Value> {
    let c = super::resolve(root, account, raw)?;
    Ok(describe(&schema(&c, kind)?))
}
/// Tauri command `seo_schema` (JS: `invoke('seo_schema',{settings,accountId,kind})`).
#[tauri::command]
pub async fn seo_schema(
    dir: tauri::State<'_, crate::Directory>,
    settings: Value,
    account_id: Option<String>,
    kind: Option<String>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        fields(
            &root,
            account_id.as_deref(),
            settings,
            kind.as_deref().unwrap_or("posts"),
        )
    })
    .await
    .map_err(|_| "network")?
}

// ---- Broken link check (explicit opt-in) ---------------------------------------------------

pub const MAX_LINKS: usize = 100;
const MAX_HOPS: usize = 5;
const WORKERS: usize = 6;

/// Which targets may be contacted. Production: public unicast IPs, ports 80/443.
#[derive(Clone, Copy)]
pub struct Reach {
    pub ip: fn(IpAddr) -> bool,
    pub any_port: bool,
}
pub const PUBLIC: Reach = Reach {
    ip: public,
    any_port: false,
};

fn v4(v: Ipv4Addr) -> bool {
    let o = v.octets();
    !(v.is_private()
        || v.is_loopback()
        || v.is_link_local()
        || v.is_broadcast()
        || v.is_documentation()
        || v.is_unspecified()
        || v.is_multicast()
        || o[0] == 0
        || (o[0] == 100 && o[1] & 0xc0 == 64)
        || (o[0] == 192 && o[1] == 0 && o[2] == 0)
        || (o[0] == 198 && o[1] & 0xfe == 18)
        || o[0] >= 240)
}
/// Globally routable unicast address (no loopback/private/link-local/reserved,
/// with embedded IPv4 in mapped, 6to4 and NAT64 forms checked as IPv4).
pub fn public(ip: IpAddr) -> bool {
    let v = match ip {
        IpAddr::V4(v) => return v4(v),
        IpAddr::V6(v) => v,
    };
    if let Some(m) = v.to_ipv4_mapped() {
        return v4(m);
    }
    let s = v.segments();
    let embedded = |a: u16, b: u16| Ipv4Addr::new((a >> 8) as u8, a as u8, (b >> 8) as u8, b as u8);
    if s[0] == 0x2002 {
        return v4(embedded(s[1], s[2]));
    }
    if s[0] == 0x64 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
        return v4(embedded(s[6], s[7]));
    }
    !(v.is_multicast()
        || (s[0] == 0x2001 && s[1] < 0x0200) // Teredo, benchmarking, ORCHID, etc.
        || (s[0] == 0x2001 && s[1] == 0x0db8))
        && s[0] & 0xe000 == 0x2000
}
/// Internal or reserved names that must never be resolved or contacted.
fn internal(host: &str) -> bool {
    const SUFFIXES: [&str; 13] = [
        "localhost",
        "local",
        "internal",
        "intranet",
        "lan",
        "home",
        "corp",
        "private",
        "home.arpa",
        "test",
        "invalid",
        "example",
        "onion",
    ];
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    !h.contains('.')
        || SUFFIXES
            .iter()
            .any(|s| h == *s || h.ends_with(&format!(".{s}")))
}
enum Host<'a> {
    Ip(IpAddr),
    Name(&'a str),
}
fn host(url: &Url) -> Option<Host<'_>> {
    let h = url.host_str().filter(|h| !h.is_empty())?;
    let bare = h.trim_start_matches('[').trim_end_matches(']');
    Some(match bare.parse::<IpAddr>() {
        Ok(ip) => Host::Ip(ip),
        Err(_) => Host::Name(h),
    })
}
/// Validate a link target; `Err` is the skip reason.
fn target(raw: &str, reach: Reach) -> std::result::Result<Url, &'static str> {
    let raw = raw.trim();
    if raw.len() > 2048 {
        return Err("length");
    }
    let mut url = Url::parse(raw).map_err(|_| "url")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("scheme");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials");
    }
    if !reach.any_port && !matches!(url.port_or_known_default(), Some(80 | 443)) {
        return Err("port");
    }
    match host(&url) {
        Some(Host::Name(d)) if internal(d) => return Err("private"),
        Some(Host::Ip(ip)) if !(reach.ip)(ip) => return Err("private"),
        None => return Err("url"),
        _ => {}
    }
    url.set_fragment(None);
    Ok(url)
}
/// Resolve once; every address must be allowed (defeats mixed/rebinding answers).
fn pin(url: &Url, reach: Reach) -> std::result::Result<SocketAddr, &'static str> {
    let port = url.port_or_known_default().ok_or("url")?;
    let addrs: Vec<SocketAddr> = match host(url) {
        Some(Host::Ip(ip)) => vec![SocketAddr::new(ip, port)],
        Some(Host::Name(d)) => (d, port).to_socket_addrs().map_err(|_| "dns")?.collect(),
        None => return Err("url"),
    };
    if addrs.is_empty() {
        return Err("dns");
    }
    if addrs.iter().any(|a| !(reach.ip)(a.ip())) {
        return Err("private");
    }
    Ok(addrs[0])
}
fn fetch(
    url: &Url,
    addr: SocketAddr,
    get: bool,
) -> std::result::Result<(u16, Option<String>), &'static str> {
    let mut b = Client::builder()
        .redirect(Policy::none())
        .no_proxy()
        .referer(false)
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(6))
        .user_agent("Mozilla/5.0 (compatible; WriterLinkCheck/1.0)");
    if let Some(Host::Name(d)) = host(url) {
        b = b.resolve(d, addr);
    }
    let client = b.build().map_err(|_| "network")?;
    let mut req = client
        .request(if get { Method::GET } else { Method::HEAD }, url.clone())
        .header(header::ACCEPT, "*/*");
    if get {
        req = req.header(header::RANGE, "bytes=0-0");
    }
    let r = req
        .send()
        .map_err(|e| if e.is_timeout() { "timeout" } else { "network" })?;
    let location = r
        .headers()
        .get(header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    Ok((r.status().as_u16(), location))
}
fn check(raw: &str, reach: Reach) -> Value {
    let mut url = match target(raw, reach) {
        Ok(u) => u,
        Err(reason) => return json!({"url": raw, "status": "skipped", "reason": reason}),
    };
    let mut hops = 0;
    loop {
        let addr = match pin(&url, reach) {
            Ok(a) => a,
            Err("private") => return json!({"url": raw, "status": "skipped", "reason": "private"}),
            Err(reason) => return json!({"url": raw, "status": "error", "reason": reason}),
        };
        let mut res = fetch(&url, addr, false);
        if matches!(res, Ok((403 | 405 | 501, _))) {
            res = fetch(&url, addr, true);
        }
        let (code, location) = match res {
            Ok(r) => r,
            Err(reason) => return json!({"url": raw, "status": "error", "reason": reason}),
        };
        if (300..400).contains(&code) && code != 304 {
            let Some(next) = location.and_then(|l| url.join(&l).ok()) else {
                return json!({"url": raw, "status": "broken", "code": code, "reason": "location"});
            };
            hops += 1;
            if hops > MAX_HOPS {
                return json!({"url": raw, "status": "error", "code": code, "reason": "redirects"});
            }
            url = match target(next.as_str(), reach) {
                Ok(u) => u,
                Err(reason) => {
                    return json!({"url": raw, "status": "skipped", "code": code, "reason": reason, "final": next.as_str()})
                }
            };
            continue;
        }
        let status = match code {
            200..=299 | 304 if hops > 0 => "redirect",
            200..=299 | 304 => "ok",
            401 | 403 | 429 | 500..=599 => "warn",
            _ => "broken",
        };
        let mut out = json!({"url": raw, "status": status, "code": code});
        if hops > 0 {
            out["final"] = json!(url.as_str());
        }
        return out;
    }
}
/// Check unique links in parallel, preserving the caller's order.
pub fn check_links(urls: &[String], reach: Reach) -> Result<Vec<Value>> {
    if urls.len() > MAX_LINKS {
        return Err("links");
    }
    let mut unique: Vec<&str> = vec![];
    for u in urls {
        if !unique.contains(&u.as_str()) {
            unique.push(u);
        }
    }
    let next = AtomicUsize::new(0);
    let out = Mutex::new(vec![Value::Null; unique.len()]);
    std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(unique.len()) {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(u) = unique.get(i) else { break };
                let v = check(u, reach);
                out.lock().unwrap()[i] = v;
            });
        }
    });
    Ok(out.into_inner().unwrap())
}
/// Tauri command `seo_check_links` (JS: `invoke('seo_check_links',{urls,consent:true})`).
/// Refuses without explicit consent; only public hosts on ports 80/443 are contacted.
#[tauri::command]
pub async fn seo_check_links(urls: Vec<String>, consent: bool) -> Result<Vec<Value>> {
    if !consent {
        return Err("consent");
    }
    tauri::async_runtime::spawn_blocking(move || check_links(&urls, PUBLIC))
        .await
        .map_err(|_| "network")?
}

#[cfg(test)]
#[path = "seo_tests.rs"]
mod tests;

/// Reuse the public-link rules and pin a single resolution for an opt-in image GET.
pub(super) fn thumbnail_client(raw: &str) -> Result<Client> {
    let url=target(raw,PUBLIC)?;
    if url.scheme() != "https" {return Err("url")}
    let addr=pin(&url,PUBLIC)?;
    let mut b=Client::builder().no_proxy().referer(false).redirect(Policy::none()).timeout(Duration::from_secs(8));
    if let Some(Host::Name(d))=host(&url){b=b.resolve(d,addr);}
    b.build().map_err(|_|"network")
}

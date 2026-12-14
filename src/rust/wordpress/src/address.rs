//! REST root validation and route building, mirroring `WordPressRestClient.NormalizeRestRoot`
//! and `BuildRestUri` in the C# client.
//! REST 根位址驗證與路由組合，與 C# 用戶端的 `NormalizeRestRoot`、`BuildRestUri` 相同規則。

use crate::Error;
use reqwest::Url;

const NAMESPACE: &str = "wp/v2";
const ROUTE_PARAMETER: &str = "rest_route";

/// A validated HTTPS REST root. Every request URL built from it stays on the same origin.
/// 已驗證的 HTTPS REST 根位址；由它組出的每個請求網址都保持同源。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RestRoot {
    path: String,
    query: Vec<String>,
    route_index: Option<usize>,
    origin: (String, String, u16),
}

impl RestRoot {
    /// Accepts an absolute HTTPS address without credentials or a fragment, such as
    /// `https://example.org/wp-json/` or `https://example.org/index.php?rest_route=/`.
    /// 只接受不含帳密與片段的 HTTPS 絕對位址。
    pub fn parse(raw: &str) -> Result<Self, Error> {
        let url = Url::parse(raw.trim()).map_err(|_| Error::Address)?;
        let secure = url.scheme() == "https";
        let loopback_test = cfg!(test) && url.scheme() == "http" && url.host_str() == Some("127.0.0.1");
        if !(secure || loopback_test)
            || url.host_str().map_or(true, str::is_empty)
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || url.cannot_be_a_base()
        {
            return Err(Error::Address);
        }
        let (query, route_index) = read_query(url.query().unwrap_or(""), true)?;
        let mut base = url.clone();
        base.set_query(None);
        base.set_fragment(None);
        let origin = origin_of(&url)?;
        Ok(RestRoot { path: base.as_str().to_owned(), query, route_index, origin })
    }

    /// Builds `<root>/wp/v2/<resource>?<query>` exactly as the C# client does.
    /// `resource` and `query` are produced internally and never come from the server.
    pub(crate) fn resource(&self, resource: &str, query: &str) -> Result<Url, Error> {
        if resource.is_empty()
            || !resource.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'/')
        {
            return Err(Error::Request);
        }
        let (extra, _) = read_query(query, false)?;
        let mut parameters = self.query.clone();
        let mut path = self.path.clone();
        let target = format!("{NAMESPACE}/{resource}");
        match self.route_index {
            Some(index) => parameters[index] = format!("{ROUTE_PARAMETER}=/{target}"),
            None => {
                let trimmed = path.trim_end_matches('/').len();
                path.truncate(trimmed);
                path.push('/');
                path.push_str(&target);
            }
        }
        parameters.extend(extra);
        let text = if parameters.is_empty() { path } else { format!("{path}?{}", parameters.join("&")) };
        let url = Url::parse(&text).map_err(|_| Error::Address)?;
        // Never send the credentials anywhere but the configured origin.
        if origin_of(&url)? != self.origin || url.fragment().is_some() {
            return Err(Error::Address);
        }
        Ok(url)
    }
}

fn origin_of(url: &Url) -> Result<(String, String, u16), Error> {
    Ok((
        url.scheme().to_owned(),
        url.host_str().ok_or(Error::Address)?.to_ascii_lowercase(),
        url.port_or_known_default().ok_or(Error::Address)?,
    ))
}

fn read_query(query: &str, is_root: bool) -> Result<(Vec<String>, Option<usize>), Error> {
    if query.contains(';') || query.contains('#') {
        return Err(Error::Address);
    }
    let mut parameters = Vec::new();
    let mut route_index = None;
    for parameter in query.split('&').filter(|p| !p.is_empty()) {
        let (raw_name, raw_value) = match parameter.split_once('=') {
            Some((n, v)) => (n, Some(v)),
            None => (parameter, None),
        };
        let name = decode(raw_name).ok_or(Error::Address)?;
        if !valid_name(&name) {
            return Err(Error::Address);
        }
        let scalar = name.split('[').next().unwrap_or("");
        if scalar.eq_ignore_ascii_case("_method") {
            return Err(Error::Address);
        }
        if scalar.eq_ignore_ascii_case(ROUTE_PARAMETER) {
            let value = raw_value.and_then(decode);
            if !is_root || name != ROUTE_PARAMETER || route_index.is_some() || value.as_deref() != Some("/") {
                return Err(Error::Address);
            }
            route_index = Some(parameters.len());
        }
        parameters.push(parameter.to_owned());
    }
    Ok((parameters, route_index))
}

/// `[A-Za-z0-9_]+(\[[A-Za-z0-9_]*\])*`
fn valid_name(name: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let head_len = name.find('[').unwrap_or(name.len());
    if head_len == 0 || !name[..head_len].chars().all(word) {
        return false;
    }
    let mut rest = &name[head_len..];
    while !rest.is_empty() {
        let Some(inner) = rest.strip_prefix('[') else { return false };
        let Some(close) = inner.find(']') else { return false };
        if !inner[..close].chars().all(word) {
            return false;
        }
        rest = &inner[close + 1..];
    }
    true
}

/// Percent-decoding compatible with `HttpUtility.UrlDecode` for the characters that matter here.
fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' => {
                let hex = text.get(i + 1..i + 3)?;
                if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 2;
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_pretty_and_plain_routes_on_the_same_origin() {
        let pretty = RestRoot::parse(" https://Example.org/blog/wp-json ").unwrap();
        assert_eq!(
            pretty.resource("posts", "context=edit&status=any&per_page=50&page=2").unwrap().as_str(),
            "https://example.org/blog/wp-json/wp/v2/posts?context=edit&status=any&per_page=50&page=2"
        );
        let plain = RestRoot::parse("https://example.org/index.php?site=2&rest_route=%2F").unwrap();
        assert_eq!(
            plain.resource("categories", "context=view&include=5,7&per_page=2&page=1").unwrap().as_str(),
            "https://example.org/index.php?site=2&rest_route=/wp/v2/categories&context=view&include=5,7&per_page=2&page=1"
        );
    }

    #[test]
    fn rejects_unsafe_roots() {
        for raw in [
            "http://example.org/wp-json/",
            "https://user:secret@example.org/wp-json/",
            "https://example.org/wp-json/#x",
            "file:///C:/wp-json/",
            "https://example.org/?_method=POST",
            "https://example.org/?rest_route=/wp/v2/posts",
            "https://example.org/?rest_route=/&rest_route=/",
            "https://example.org/?a=1;b=2",
            "https://example.org/?bad%20name=1",
            "mailto:writer@example.org",
            "not a url",
        ] {
            assert_eq!(RestRoot::parse(raw).unwrap_err(), Error::Address, "{raw}");
        }
    }

    #[test]
    fn route_building_rejects_injection() {
        let root = RestRoot::parse("https://example.org/wp-json/").unwrap();
        assert!(root.resource("../posts", "").is_err());
        assert!(root.resource("posts", "_method=DELETE").is_err());
        assert!(root.resource("posts", "rest_route=/").is_err());
        assert!(root.resource("posts", "a=1#frag").is_err());
    }

    #[test]
    fn decodes_names() {
        assert_eq!(decode("rest%5Froute").as_deref(), Some("rest_route"));
        assert_eq!(decode("%2F").as_deref(), Some("/"));
        assert_eq!(decode("%2"), None);
        assert_eq!(decode("%+5"), None);
        assert!(valid_name("a[b][]"));
        assert!(!valid_name("a[b"));
        assert!(!valid_name("[a]"));
    }
}

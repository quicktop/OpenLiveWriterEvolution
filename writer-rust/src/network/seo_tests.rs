use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv6Addr, TcpListener};
use std::thread;

fn settings(site: &str) -> Settings {
    serde_json::from_value(json!({"site":site,"user":"u","password":"p","route":"wp"})).unwrap()
}
fn yoast_schema(ty: &str) -> Value {
    json!({
        "_yoast_wpseo_title":{"type":"string"},
        "_yoast_wpseo_metadesc":{"type":"string"},
        "_yoast_wpseo_focuskw":{"type":"string"},
        "_yoast_wpseo_canonical":{"type":"string"},
        "_yoast_wpseo_meta-robots-noindex":{"type":ty}
    })
}
fn seo(v: Value) -> Seo {
    parse(&v).unwrap()
}

/// Minimal HTTP/1.1 mock: handles `n` connections, returns the request heads.
fn serve(n: usize, handler: fn(&str) -> String) -> (String, thread::JoinHandle<Vec<String>>) {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
    let h = thread::spawn(move || {
        let mut seen = vec![];
        for _ in 0..n {
            let (mut s, _) = server.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut head = String::new();
            let mut r = BufReader::new(&mut s);
            loop {
                let mut line = String::new();
                if r.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
                head.push_str(&line);
            }
            let reply = handler(&head);
            write!(s, "{reply}").unwrap();
            seen.push(head);
        }
        seen
    });
    (base, h)
}
fn http(code: u16, extra: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {code} X\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}\r\n{body}",
        body.len()
    )
}
const LOOPBACK: Reach = Reach {
    ip: |ip| ip.is_loopback(),
    any_port: true,
};

#[test]
fn empty_values_are_noop_without_network() {
    // Default settings are invalid: any network attempt would fail with "settings"/"url".
    let c = Settings::default();
    for v in [
        Value::Null,
        json!({}),
        json!({"plugin":"none","title":"x"}),
        json!({"plugin":"yoast","title":"  ","description":""}),
    ] {
        let mut payload = json!({"title":"t"});
        apply(&c, &v, &mut payload).unwrap();
        assert_eq!(payload, json!({"title":"t"}));
    }
}
#[test]
fn invalid_values_are_rejected() {
    let c = Settings::default();
    for v in [
        json!({"plugin":"other","title":"x"}),
        json!({"plugin":"yoast","kind":"media","title":"x"}),
        json!({"plugin":"yoast","title":"a\u{0}b"}),
        json!({"plugin":"yoast","title":"line\nbreak"}),
        json!({"plugin":"yoast","title":"x".repeat(301)}),
        json!({"plugin":"yoast","canonical":"javascript:alert(1)"}),
        json!({"plugin":"yoast","canonical":"https://u:p@example.org/"}),
        json!({"plugin":"yoast","title":5}),
        json!("text"),
    ] {
        assert_eq!(apply(&c, &v, &mut json!({})), Err("seo"), "{v}");
    }
}
#[test]
fn yoast_plan_uses_writable_schema_only() {
    let s = seo(
        json!({"plugin":"yoast","title":" SEO 標題 ","description":"描述","focus":"關鍵字","canonical":"https://example.org/a","noindex":true}),
    );
    let meta = plan(&s, &yoast_schema("string")).unwrap();
    assert_eq!(
        Value::Object(meta),
        json!({"_yoast_wpseo_title":"SEO 標題","_yoast_wpseo_metadesc":"描述","_yoast_wpseo_focuskw":"關鍵字","_yoast_wpseo_canonical":"https://example.org/a","_yoast_wpseo_meta-robots-noindex":"1"})
    );
    let index = seo(json!({"plugin":"yoast","noindex":false}));
    assert_eq!(
        plan(&index, &yoast_schema("integer")).unwrap()["_yoast_wpseo_meta-robots-noindex"],
        json!(2)
    );
    // Read-only, missing or incompatible fields stop publishing instead of being dropped.
    let mut ro = yoast_schema("string");
    ro["_yoast_wpseo_title"]["readonly"] = json!(true);
    assert_eq!(plan(&s, &ro), Err("seo_schema"));
    assert_eq!(plan(&s, &Value::Null), Err("seo_schema"));
    assert_eq!(plan(&s, &yoast_schema("boolean")), Err("seo_schema"));
}
#[test]
fn rank_math_plan_and_type_union() {
    let schema = json!({
        "rank_math_title":{"type":["string","null"]},
        "rank_math_description":{"type":"string"},
        "rank_math_robots":{"type":"array","items":{"type":"string"}}
    });
    let s = seo(json!({"plugin":"rankmath","title":"T","description":"D","noindex":true}));
    assert_eq!(
        Value::Object(plan(&s, &schema).unwrap()),
        json!({"rank_math_title":"T","rank_math_description":"D","rank_math_robots":["noindex"]})
    );
    let focus = seo(json!({"plugin":"rankmath","focus":"k"}));
    assert_eq!(plan(&focus, &schema), Err("seo_schema"));
    let robots_string = json!({"rank_math_robots":{"type":"string"}});
    assert_eq!(
        plan(
            &seo(json!({"plugin":"rankmath","noindex":false})),
            &robots_string
        ),
        Err("seo_schema")
    );
}
#[test]
fn merge_preserves_payload_and_existing_meta() {
    let mut p = json!({"title":"t","meta":{"other":1}});
    let mut m = Map::new();
    m.insert("rank_math_title".into(), json!("x"));
    merge(&mut p, m.clone()).unwrap();
    assert_eq!(
        p,
        json!({"title":"t","meta":{"other":1,"rank_math_title":"x"}})
    );
    let mut p = json!({"meta":[]});
    merge(&mut p, m.clone()).unwrap();
    assert_eq!(p["meta"]["rank_math_title"], "x");
    assert_eq!(merge(&mut json!({"meta":"bad"}), m.clone()), Err("seo"));
    assert_eq!(merge(&mut json!([]), m), Err("seo"));
}
#[test]
fn describe_reports_fields_and_detection() {
    let mut schema = yoast_schema("string");
    schema["rank_math_title"] = json!({"type":"string","readonly":true});
    let d = describe(&schema);
    assert_eq!(d["detected"], json!(["yoast", "rankmath"]));
    assert_eq!(d["yoast"]["noindex"], true);
    assert_eq!(d["rankmath"]["title"], false);
    assert_eq!(describe(&Value::Null)["detected"], json!([]));
}
#[test]
fn apply_reads_schema_with_options_then_merges() {
    let (base, h) = serve(1, |_| {
        http(
            200,
            "",
            &json!({"schema":{"properties":{"meta":{"properties":yoast_schema("string")}}}})
                .to_string(),
        )
    });
    let mut payload = json!({"title":"t","content":"c","status":"draft"});
    apply(
        &settings(&base),
        &json!({"plugin":"yoast","title":"S","description":"D"}),
        &mut payload,
    )
    .unwrap();
    assert_eq!(
        payload["meta"],
        json!({"_yoast_wpseo_title":"S","_yoast_wpseo_metadesc":"D"})
    );
    assert_eq!(payload["title"], "t");
    let heads = h.join().unwrap();
    assert!(
        heads[0].starts_with("OPTIONS /wp-json/wp/v2/posts HTTP/1.1"),
        "{}",
        heads[0]
    );
    assert!(heads[0].to_lowercase().contains("authorization: basic"));
}
#[test]
fn apply_pages_and_schema_errors() {
    let (base, h) = serve(1, |_| http(200, "", r#"{"schema":{"properties":{}}}"#));
    let mut payload = json!({});
    let r = apply(
        &settings(&base),
        &json!({"plugin":"rankmath","kind":"pages","title":"S"}),
        &mut payload,
    );
    assert_eq!(r, Err("seo_schema"));
    assert_eq!(payload, json!({}));
    assert!(h.join().unwrap()[0].starts_with("OPTIONS /wp-json/wp/v2/pages "));
    let (base, h) = serve(1, |_| http(403, "", r#"{"code":"rest_forbidden_context"}"#));
    assert_eq!(
        apply(
            &settings(&base),
            &json!({"plugin":"yoast","title":"S"}),
            &mut json!({})
        ),
        Err("auth")
    );
    h.join().unwrap();
}
#[test]
fn public_addresses() {
    for ip in [
        "93.184.216.34",
        "1.1.1.1",
        "2606:4700::1111",
        "2002:5db8:d822::1",
        "64:ff9b::5db8:d822",
        "::ffff:8.8.8.8",
    ] {
        assert!(public(ip.parse().unwrap()), "{ip}");
    }
    for ip in [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",
        "100.64.0.1",
        "0.0.0.0",
        "255.255.255.255",
        "224.0.0.1",
        "240.0.0.1",
        "192.0.2.1",
        "198.18.0.1",
        "::1",
        "::",
        "fe80::1",
        "fc00::1",
        "fd12::1",
        "ff02::1",
        "2001:db8::1",
        "2001::1",
        "::ffff:127.0.0.1",
        "::ffff:10.0.0.1",
        "2002:7f00:1::",
        "64:ff9b::a00:1",
        "::7f00:1",
    ] {
        assert!(!public(ip.parse().unwrap()), "{ip}");
    }
    assert!(!public(IpAddr::V6(Ipv6Addr::LOCALHOST)));
}
#[test]
fn targets_are_filtered_before_any_request() {
    let skip = |u: &str| target(u, PUBLIC).err();
    assert_eq!(
        skip("attachments/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.png"),
        Some("url")
    );
    assert_eq!(skip("mailto:a@example.org"), Some("scheme"));
    assert_eq!(skip("file:///C:/x.png"), Some("scheme"));
    assert_eq!(skip("https://user:pw@example.org/"), Some("credentials"));
    assert_eq!(skip("https://example.org:8443/"), Some("port"));
    for u in [
        "http://localhost/",
        "http://LOCALHOST./",
        "http://intranet/",
        "http://nas.local/",
        "http://asset.localhost/attachments/a.png",
        "http://router.home.arpa/",
        "http://a.internal/",
        "http://127.0.0.1/",
        "http://[::1]/",
        "http://0x7f.1/",
        "http://2130706433/",
        "http://169.254.169.254/latest",
    ] {
        assert_eq!(skip(u), Some("private"), "{u}");
    }
    assert_eq!(
        target("https://Example.org/a#frag", PUBLIC)
            .unwrap()
            .as_str(),
        "https://example.org/a"
    );
}
#[test]
fn private_link_is_never_contacted() {
    // Production policy: a loopback mock must not receive any request.
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    server.set_nonblocking(true).unwrap();
    let url = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
    let r = check_links(&[url.clone()], PUBLIC).unwrap();
    assert_eq!(r[0]["status"], "skipped");
    assert!(server.accept().is_err());
    assert_eq!(
        check_links(
            &vec!["https://example.org/".to_owned(); MAX_LINKS + 1],
            PUBLIC
        ),
        Err("links")
    );
}
#[test]
fn link_statuses_with_local_mock() {
    let (base, h) = serve(8, |head| {
        let line = head.lines().next().unwrap();
        let lower = head.to_lowercase();
        assert!(
            !lower.contains("cookie")
                && !lower.contains("referer")
                && !lower.contains("authorization")
        );
        match line.split(' ').take(2).collect::<Vec<_>>()[..] {
            [_, "/ok"] => http(200, "", ""),
            [_, "/gone"] => http(404, "", ""),
            ["HEAD", "/nohead"] => http(405, "", ""),
            ["GET", "/nohead"] => {
                assert!(lower.contains("range: bytes=0-0"));
                http(206, "", "x")
            }
            [_, "/moved"] => http(301, "Location: /ok\r\n", ""),
            [_, "/escape"] => http(302, "Location: http://10.0.0.1/admin\r\n", ""),
            _ => http(500, "", ""),
        }
    });
    let urls: Vec<String> = ["ok", "gone", "nohead", "moved", "escape", "ok#x"]
        .iter()
        .map(|p| format!("{base}{p}"))
        .collect();
    let r = check_links(&urls, LOOPBACK).unwrap();
    assert_eq!(r.len(), 6);
    assert_eq!(
        (r[0]["status"].as_str(), r[0]["code"].as_u64()),
        (Some("ok"), Some(200))
    );
    assert_eq!(r[1]["status"], "broken");
    assert_eq!(
        (r[2]["status"].as_str(), r[2]["code"].as_u64()),
        (Some("ok"), Some(206))
    );
    assert_eq!(r[3]["status"], "redirect");
    assert_eq!(r[3]["final"], format!("{base}ok"));
    assert_eq!(
        (r[4]["status"].as_str(), r[4]["reason"].as_str()),
        (Some("skipped"), Some("private"))
    );
    assert_eq!(r[5]["status"], "ok");
    assert_eq!(r[5]["url"], format!("{base}ok#x"));
    // 6 links + GET retry for /nohead + one redirect hop; the private hop is never contacted.
    assert_eq!(h.join().unwrap().len(), 8);
}
#[test]
fn duplicate_links_are_checked_once() {
    let (base, h) = serve(1, |_| http(200, "", ""));
    let u = format!("{base}a");
    let r = check_links(&[u.clone(), u.clone(), u], LOOPBACK).unwrap();
    assert_eq!(r.len(), 1);
    assert_eq!(h.join().unwrap().len(), 1);
}

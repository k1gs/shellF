use regex::Regex;
use scraper::{Html, Selector};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

pub fn category_for(host: &str) -> &'static str {
    static SHOP: OnceLock<Regex> = OnceLock::new();
    static ANIME: OnceLock<Regex> = OnceLock::new();
    if SHOP
        .get_or_init(|| Regex::new(r"(?i)(^|\.)(ozon\.(ru|kz|by)|wildberries\.(ru|kz|by))$").unwrap())
        .is_match(host)
    {
        return "Товары";
    }
    if ANIME
        .get_or_init(|| {
            Regex::new(r"(?i)(^|\.)(shikimori\.(one|me|org|io)|myanimelist\.net|anilist\.co)$").unwrap()
        })
        .is_match(host)
    {
        return "Аниме";
    }
    "Ссылки"
}

pub fn product_from_url(source: &str) -> Option<Value> {
    let u = Url::parse(source).ok()?;
    if !matches!(u.scheme(), "http" | "https")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
    {
        return None;
    }
    let host = u.host_str()?;
    static OZON_HOST: OnceLock<Regex> = OnceLock::new();
    static SLUG_RE: OnceLock<Regex> = OnceLock::new();
    static PREFIX_RE: OnceLock<Regex> = OnceLock::new();
    static CODE_RE: OnceLock<Regex> = OnceLock::new();

    if !OZON_HOST
        .get_or_init(|| Regex::new(r"(?i)(^|\.)ozon\.(kz|ru|by)$").unwrap())
        .is_match(host)
    {
        return None;
    }
    let decoded = percent_decode(u.path());
    let caps = SLUG_RE
        .get_or_init(|| Regex::new(r"(?iu)^/product/([\p{L}\d_-]+)-\d+/?$").unwrap())
        .captures(&decoded)?;
    let slug = caps.get(1)?.as_str();
    if !slug.chars().any(|c| c.is_alphabetic()) {
        return None;
    }
    let title: String = slug
        .split(|c| c == '-' || c == '_')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(180)
        .collect();
    let stripped = PREFIX_RE
        .get_or_init(|| {
            Regex::new(r"(?i)^(?:konstruktor|smartfon|planshet|naushniki|noutbuk|televizor|monitor|fotoapparat|chasy|igra|kolonka|klaviatura|mysh) ").unwrap()
        })
        .replace(&title, "");
    let tokens: Vec<&str> = stripped.split(' ').filter(|s| !s.is_empty()).collect();
    let code_re = CODE_RE.get_or_init(|| Regex::new(r"^\d{4,8}$").unwrap());
    let year_re = Regex::new(r"^20[012]\d$").unwrap();
    let code = tokens
        .iter()
        .rev()
        .copied()
        .find(|t| code_re.is_match(t) && !year_re.is_match(t));
    let query = match code {
        Some(c) if tokens.first().copied() != Some(c) => {
            let mut q = Vec::new();
            for t in tokens.iter().take(2) {
                if !q.contains(t) {
                    q.push(*t);
                }
            }
            if !q.contains(&c) {
                q.push(c);
            }
            q.join(" ")
        }
        _ => tokens.into_iter().take(7).collect::<Vec<_>>().join(" "),
    };
    Some(json!({ "title": title, "query": query, "category": "Товары" }))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(s) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(b) = u8::from_str_radix(s, 16) {
                    out.push(b);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn metadata(html: &str, host: &str) -> Result<Value, &'static str> {
    let doc = Html::parse_document(html);
    let mut meta: HashMap<String, String> = HashMap::new();

    if let Ok(sel) = Selector::parse("title") {
        if let Some(el) = doc.select(&sel).next() {
            let text: String = el.text().collect();
            meta.insert("title".into(), text);
        }
    }
    if let Ok(sel) = Selector::parse("meta") {
        for el in doc.select(&sel) {
            let val = el.value();
            if let Some(content) = val.attr("content") {
                let key = val
                    .attr("property")
                    .or_else(|| val.attr("name"))
                    .unwrap_or("")
                    .to_lowercase();
                if !key.is_empty() {
                    meta.insert(key, content.to_string());
                }
            }
        }
    }

    let pick = |names: &[&str]| -> String {
        for n in names {
            if let Some(v) = meta.get(*n) {
                let cleaned = v.split_whitespace().collect::<Vec<_>>().join(" ");
                if !cleaned.is_empty() {
                    return cleaned;
                }
            }
        }
        String::new()
    };

    let type_map = |t: &str| -> Option<&'static str> {
        match t {
            "Product" => Some("Товары"),
            "Book" => Some("Книги"),
            "VideoGame" => Some("Игры"),
            "MusicAlbum" | "MusicRecording" => Some("Музыка"),
            "Movie" | "TVSeries" => Some("Фильмы и сериалы"),
            "SoftwareApplication" => Some("Софт"),
            "HowTo" => Some("Полезное"),
            _ => None,
        }
    };

    let mut structured: Option<Value> = None;
    if let Ok(sel) = Selector::parse(r#"script[type="application/ld+json"]"#) {
        for el in doc.select(&sel).take(10) {
            let raw: String = el.text().collect();
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let list: Vec<Value> = match val {
                    Value::Array(arr) => arr,
                    Value::Object(ref map) => map
                        .get("@graph")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_else(|| vec![val]),
                    _ => Vec::new(),
                };
                if let Some(found) = list.into_iter().find(|x| {
                    x.get("name").and_then(Value::as_str).is_some()
                        && x.get("@type")
                            .and_then(Value::as_str)
                            .and_then(type_map)
                            .is_some()
                }) {
                    structured = Some(found);
                    break;
                }
            }
        }
    }

    let title: String = structured
        .as_ref()
        .and_then(|s| s.get("name").and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| pick(&["og:title", "twitter:title", "title"]))
        .chars()
        .take(180)
        .collect();

    let mut desc = pick(&["og:description", "twitter:description", "description"]);
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    if let Some(sdesc) = structured
        .as_ref()
        .and_then(|s| s.get("description").and_then(Value::as_str))
    {
        desc = TAG_RE
            .get_or_init(|| Regex::new(r"<[^>]*>").unwrap())
            .replace_all(sdesc, " ")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
    }
    if let Some(ref s) = structured {
        if s.get("@type").and_then(Value::as_str) == Some("Product") {
            if let Some(offer) = s.get("offers") {
                let price_str = match offer.get("price") {
                    Some(Value::String(p)) => p.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    _ => String::new(),
                };
                let cur = offer.get("priceCurrency").and_then(Value::as_str).unwrap_or("");
                static P_RE: OnceLock<Regex> = OnceLock::new();
                static C_RE: OnceLock<Regex> = OnceLock::new();
                if P_RE
                    .get_or_init(|| Regex::new(r"^\d+(?:[.,]\d+)?$").unwrap())
                    .is_match(&price_str)
                    && C_RE
                        .get_or_init(|| Regex::new(r"^[A-Z]{3}$").unwrap())
                        .is_match(cur)
                {
                    let extra = format!("Цена на странице: {price_str} {cur}");
                    desc = if desc.is_empty() {
                        extra
                    } else {
                        format!("{desc} · {extra}")
                    };
                }
            }
        }
    }
    let desc: String = desc.chars().take(1200).collect();

    static BLOCKED: OnceLock<Regex> = OnceLock::new();
    if (title.is_empty() && desc.is_empty())
        || BLOCKED
            .get_or_init(|| {
                Regex::new(r"(?i)captcha|access denied|just a moment|доступ ограничен|проверка браузера|подтвердите, что вы").unwrap()
            })
            .is_match(&title)
    {
        return Err("No metadata");
    }

    let category = structured
        .as_ref()
        .and_then(|s| s.get("@type").and_then(Value::as_str))
        .and_then(type_map)
        .unwrap_or_else(|| {
            if pick(&["og:type"]).to_lowercase().contains("product") {
                "Товары"
            } else {
                category_for(host)
            }
        });

    Ok(json!({ "title": title, "desc": desc, "category": category }))
}

pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_v4(mapped);
            }
            let seg = v6.segments();
            !v6.is_loopback()
                && !v6.is_unspecified()
                && !v6.is_multicast()
                && (seg[0] & 0xfe00) != 0xfc00 // fc00::/7 ULA
                && (seg[0] & 0xffc0) != 0xfe80 // fe80::/10 link-local
                && !(seg[0] == 0x2001 && seg[1] == 0x0db8) // documentation
        }
    }
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    !v4.is_private()
        && !v4.is_loopback()
        && !v4.is_link_local()
        && !v4.is_broadcast()
        && !v4.is_documentation()
        && !v4.is_unspecified()
        && !v4.is_multicast()
        && !(o[0] == 100 && (64..=127).contains(&o[1])) // 100.64.0.0/10 CGNAT
        && !(o[0] == 192 && o[1] == 0 && o[2] == 0)
        && !(o[0] == 198 && matches!(o[1], 18 | 19)) // benchmark
        && o[0] < 240
}

pub async fn resolve_public(u: &Url) -> Result<IpAddr, &'static str> {
    if !matches!(u.scheme(), "http" | "https")
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
    {
        return Err("Invalid URL");
    }
    let host = u.host_str().ok_or("Invalid URL")?;
    if !host.contains('.')
        || host.parse::<IpAddr>().is_ok()
        || !host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
    {
        return Err("Invalid URL");
    }
    static LOCAL_TLD: OnceLock<Regex> = OnceLock::new();
    if LOCAL_TLD
        .get_or_init(|| Regex::new(r"(?i)\.(localhost|local|internal|lan|home|arpa)\.?$").unwrap())
        .is_match(host)
    {
        return Err("Invalid URL");
    }
    let port = if u.scheme() == "https" { 443 } else { 80 };
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "DNS failed")?
        .collect();
    if addrs.is_empty() || addrs.iter().any(|a| !is_public_ip(a.ip())) {
        return Err("Non-public address");
    }
    Ok(addrs
        .iter()
        .find(|a| a.ip().is_ipv4())
        .unwrap_or(&addrs[0])
        .ip())
}

pub async fn read_page(source: &str) -> Result<Value, &'static str> {
    let mut url = Url::parse(source).map_err(|_| "Invalid URL")?;
    for _ in 0..4 {
        let ip = resolve_public(&url).await?;
        let host = url.host_str().ok_or("Invalid URL")?.to_string();
        let port = if url.scheme() == "https" { 443 } else { 80 };
        let pinned = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_millis(8500))
            .resolve(&host, SocketAddr::new(ip, port))
            .build()
            .map_err(|_| "Client error")?;

        let mut res = pinned
            .get(url.as_str())
            .header("Accept", "text/html,application/xhtml+xml")
            .header("Accept-Encoding", "identity")
            .header("User-Agent", "shellF/1.0")
            .send()
            .await
            .map_err(|_| "Fetch failed")?;

        let status = res.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if let Some(loc) = res.headers().get("location").and_then(|v| v.to_str().ok()) {
                url = url.join(loc).map_err(|_| "Invalid redirect")?;
                continue;
            }
        }
        let ct = res
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();
        if status != 200 || !(ct.starts_with("text/html") || ct.starts_with("application/xhtml+xml")) {
            return Err("No HTML");
        }
        let mut buf = Vec::new();
        while let Some(chunk) = res.chunk().await.map_err(|_| "Read failed")? {
            let take = chunk.len().min(524_288 - buf.len());
            buf.extend_from_slice(&chunk[..take]);
            if buf.len() >= 524_288 {
                break;
            }
        }
        let html = String::from_utf8_lossy(&buf);
        return metadata(&html, &host);
    }
    Err("Redirect limit")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_ip_and_ozon_url_parsing() {
        assert!(!is_public_ip("127.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("10.0.0.1".parse().unwrap()));
        assert!(!is_public_ip("169.254.169.254".parse().unwrap()));
        assert!(!is_public_ip("::1".parse().unwrap()));
        assert!(!is_public_ip("fc00::1".parse().unwrap()));
        assert!(is_public_ip("8.8.8.8".parse().unwrap()));

        let listing = product_from_url(
            "https://ozon.kz/product/konstruktor-lego-creator-3in1-cherepaha-s-kuvshinkoy-31377-3254762068/?at=private",
        )
        .unwrap();
        assert_eq!(listing["query"], "lego creator 31377");
        assert!(product_from_url("https://ozon.ru/product/12345/").is_none());
        assert!(product_from_url("https://fakeozon.kz/product/name-123/").is_none());
    }

    #[test]
    fn metadata_extracts_json_ld_and_og() {
        let html = r#"<title>Fallback</title><meta property="og:title" content="A &amp; B"><meta name="description" content="Details">"#;
        let m = metadata(html, "www.ozon.ru").unwrap();
        assert_eq!(m["title"], "A & B");
        assert_eq!(m["category"], "Товары");
        assert!(metadata("<title>Access Denied</title>", "example.com").is_err());
    }
}

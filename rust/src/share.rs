use chrono::{TimeZone, Utc};
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::sync::OnceLock;
use url::Url;

pub fn esc_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub fn expired_page_html() -> &'static str {
    r#"<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ссылка устарела — shellF</title><body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#071310;color:#eff7f3;font:600 16px system-ui,sans-serif;padding:24px;text-align:center"><div><p style="font:700 20px ui-monospace,Consolas,monospace;color:#3df2b4">› shellF_</p><p>Ссылка устарела или карточка удалена.</p></div></body></html>"#
}

pub fn share_page_html(it: &Value, token: &str, has_shot: bool, expires_ms: i64) -> String {
    let title = it.get("title").and_then(Value::as_str).unwrap_or("");
    let category = it.get("category").and_then(Value::as_str).unwrap_or("Карточка");
    let meta = it.get("meta").and_then(Value::as_str).unwrap_or("");
    let price = it.get("price").and_then(Value::as_str).unwrap_or("");
    let desc = it.get("desc").and_then(Value::as_str).unwrap_or("");
    let cover = it.get("cover").and_then(Value::as_str).unwrap_or("");
    let img_src = if !cover.is_empty() {
        cover.to_string()
    } else if has_shot {
        format!("/s/{token}/shot")
    } else {
        String::new()
    };

    static PRIVATE_TG: OnceLock<Regex> = OnceLock::new();
    let tg_re = PRIVATE_TG
        .get_or_init(|| Regex::new(r"(?i)(?:t\.me|telegram\.me)/(?:c/\d+|joinchat/|\+)").unwrap());

    let mut links = Vec::new();
    let mut seen = HashSet::new();
    for field in ["productUrl", "url", "repository", "catalog"] {
        let Some(raw) = it.get(field).and_then(Value::as_str) else {
            continue;
        };
        if raw.is_empty() || tg_re.is_match(raw) {
            continue;
        }
        if let Ok(u) = Url::parse(raw) {
            if matches!(u.scheme(), "http" | "https")
                && u.username().is_empty()
                && u.password().is_none()
                && seen.insert(u.as_str().to_string())
            {
                let host = u.host_str().unwrap_or("").trim_start_matches("www.");
                links.push((u.as_str().to_string(), host.to_string()));
            }
        }
    }

    let og_desc: String = [category, price, desc]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ")
        .chars()
        .take(220)
        .collect();

    let until = Utc
        .timestamp_millis_opt(expires_ms)
        .single()
        .map(|dt| dt.format("%d.%m.%Y").to_string())
        .unwrap_or_default();

    let tags_html = it
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            let items: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(|t| format!("<span>#{}</span>", esc_html(t)))
                .collect();
            if items.is_empty() {
                String::new()
            } else {
                format!("<div class=\"tags\">{}</div>", items.join(""))
            }
        })
        .unwrap_or_default();

    let links_html = if links.is_empty() {
        String::new()
    } else {
        let inner: Vec<String> = links
            .into_iter()
            .map(|(href, label)| {
                format!(
                    r#"<a href="{}" target="_blank" rel="noopener noreferrer">{} ↗</a>"#,
                    esc_html(&href),
                    esc_html(&label)
                )
            })
            .collect();
        format!("<div class=\"links\">{}</div>", inner.join(""))
    };

    let og_desc_meta = if og_desc.is_empty() {
        String::new()
    } else {
        format!(r#"<meta property="og:description" content="{}">"#, esc_html(&og_desc))
    };
    let og_img_meta = if cover.is_empty() {
        String::new()
    } else {
        format!(r#"<meta property="og:image" content="{}">"#, esc_html(cover))
    };
    let media_html = if img_src.is_empty() {
        String::new()
    } else {
        format!(
            r#"<div class="media"><img referrerpolicy="no-referrer" src="{}" alt="{}"></div>"#,
            esc_html(&img_src),
            esc_html(title)
        )
    };
    let meta_html = if meta.is_empty() {
        String::new()
    } else {
        format!(r#"<div class="meta">{}</div>"#, esc_html(meta))
    };
    let price_html = if price.is_empty() {
        String::new()
    } else {
        format!(r#"<p class="price">{}</p>"#, esc_html(price))
    };
    let desc_html = if desc.is_empty() {
        String::new()
    } else {
        format!(r#"<p class="desc">{}</p>"#, esc_html(desc))
    };

    format!(
        r#"<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta property="og:title" content="{title_esc}">
{og_desc_meta}
{og_img_meta}
<title>{title_esc} — shellF</title>
<link rel="icon" href="/favicon.svg">
<style>
*{{box-sizing:border-box}}
body{{margin:0;min-height:100dvh;background:#071310;color:#eff7f3;font:500 15px/1.6 system-ui,-apple-system,Segoe UI,sans-serif;padding:24px 16px 48px;display:flex;justify-content:center}}
main{{width:min(680px,100%);background:#0c1e19;border:1px solid #1b3830;border-radius:20px;overflow:hidden;align-self:start}}
.top{{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #1b3830;font:700 13px ui-monospace,Consolas,monospace;color:#8fb0a5}}
.brand{{color:#eff7f3;font-size:16px}}.brand b{{color:#3df2b4}}
.media{{background:#050d0b;display:flex;justify-content:center;max-height:420px;overflow:hidden}}
.media img{{max-width:100%;max-height:420px;object-fit:contain;display:block}}
.body{{padding:22px 24px 26px}}
.meta{{font:600 12px ui-monospace,Consolas,monospace;color:#8fb0a5;margin-bottom:6px}}
h1{{margin:0 0 12px;font-size:clamp(22px,4vw,28px);line-height:1.25}}
.price{{font:700 16px ui-monospace,Consolas,monospace;color:#3df2b4;margin:0 0 12px}}
.desc{{margin:0 0 16px;white-space:pre-wrap;color:#d6e7e0}}
.tags{{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 16px}}
.tags span{{font:600 12px ui-monospace,Consolas,monospace;padding:5px 10px;border-radius:999px;background:#112922;border:1px solid #1b3830;color:#3df2b4}}
.links{{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 18px}}
.links a{{display:inline-flex;align-items:center;gap:6px;padding:9px 14px;border-radius:10px;background:#112922;border:1px solid #1f443a;color:#3df2b4;text-decoration:none;font-weight:700;font-size:14px}}
.links a:hover{{border-color:#3df2b4}}
.foot{{padding:12px 24px;border-top:1px solid #1b3830;font:500 12px ui-monospace,Consolas,monospace;color:#729186}}
</style>
</head>
<body>
<main>
<div class="top"><span class="brand">› shell<b>F</b>_</span><span>{cat_esc}</span></div>
{media_html}
<div class="body">
{meta_html}
<h1>{title_esc}</h1>
{price_html}
{desc_html}
{tags_html}
{links_html}
</div>
<div class="foot">Временная ссылка shellF · действует до {until_esc}</div>
</main>
</body>
</html>"#,
        title_esc = esc_html(title),
        cat_esc = esc_html(category),
        until_esc = esc_html(&until),
    )
}

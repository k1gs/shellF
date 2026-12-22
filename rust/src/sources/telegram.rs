use crate::static_files::safe_cover;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use serde_json::{Value, json};
use std::sync::OnceLock;
use std::time::Duration;

pub fn telegram_link(source: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s(<])(?:https?://)?(?:t\.me|telegram\.me)/(?:s/)?([a-z]\w{2,31})/([1-9]\d{0,12})(?:[?#\s)>.,!]|/?$)").unwrap()
    });
    let caps = re.captures(source)?;
    Some(format!("{}/{}", &caps[1], &caps[2]))
}

fn extract_text(el: ElementRef) -> String {
    let mut out = String::new();
    for child in el.children() {
        match child.value() {
            Node::Text(t) => out.push_str(t),
            Node::Element(e) => {
                let name = e.name();
                if name == "br" {
                    out.push('\n');
                } else if name == "img" {
                    if let Some(alt) = e.attr("alt") {
                        out.push_str(alt);
                    }
                } else if !matches!(name, "script" | "style") {
                    if let Some(child_el) = ElementRef::wrap(child) {
                        out.push_str(&extract_text(child_el));
                    }
                }
            }
            _ => {}
        }
    }
    out
}

pub fn parse_telegram(html: &str, id: &str) -> Option<Value> {
    let doc = Html::parse_document(html);
    let sel_post = Selector::parse("[data-post]").ok()?;
    let root = doc.select(&sel_post).find(|el| {
        el.value()
            .attr("data-post")
            .is_some_and(|v| v.eq_ignore_ascii_case(id))
    })?;

    let msg_sel = Selector::parse(".tgme_widget_message_text").ok()?;
    let photo_sel =
        Selector::parse(".tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb").ok()?;
    let a_sel = Selector::parse("a").ok()?;

    let message = root.select(&msg_sel).next();
    let media = root.select(&photo_sel).next();

    static BG_URL: OnceLock<Regex> = OnceLock::new();
    let preview = media
        .and_then(|el| el.value().attr("style"))
        .and_then(|st| {
            BG_URL
                .get_or_init(|| Regex::new(r#"url\(['"]?(https://[^'")\s]+)"#).unwrap())
                .captures(st)
        })
        .map(|c| safe_cover(&c[1]))
        .unwrap_or_default();

    let text: String = message
        .map(extract_text)
        .unwrap_or_default()
        .replace('\u{00a0}', " ")
        .trim()
        .chars()
        .take(12_000)
        .collect();

    if text.is_empty() && preview.is_empty() {
        return None;
    }

    static GH_RE: OnceLock<Regex> = OnceLock::new();
    let gh_re = GH_RE
        .get_or_init(|| Regex::new(r"(?i)^https?://github\.com/([\w-]+/[\w.-]+)(?:[/?#]|$)").unwrap());
    let mut candidates: Vec<String> = message
        .map(|m| {
            m.select(&a_sel)
                .filter_map(|a| a.value().attr("href").map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    candidates.extend(text.split_whitespace().map(str::to_string));

    let repo = candidates
        .iter()
        .find_map(|link| gh_re.captures(link).map(|c| c[1].trim_end_matches(".git").to_string()))
        .unwrap_or_default();

    let first = text.split('\n').next().unwrap_or("").trim();
    let slug = repo.split('/').nth(1).unwrap_or("");
    let title_raw = if !slug.is_empty() {
        let lower_first = first.to_lowercase();
        let lower_slug = slug.to_lowercase();
        if let Some(pos) = lower_first.find(&lower_slug) {
            first.get(pos..pos + slug.len()).unwrap_or(slug).to_string()
        } else {
            slug.to_string()
        }
    } else if !first.is_empty() {
        first.to_string()
    } else {
        format!("Telegram · {id}")
    };

    let body = text
        .strip_prefix(first)
        .unwrap_or(&text)
        .trim();
    let body = if body.is_empty() { text.as_str() } else { body };
    let paragraph = body.split("\n\n").next().unwrap_or(body);
    let short = if paragraph.chars().count() >= 80 {
        paragraph
    } else {
        body
    };
    let excerpt = if short.chars().count() <= 550 {
        short.to_string()
    } else {
        let cut: String = short.chars().take(547).collect();
        let trimmed = cut.rfind(char::is_whitespace).map(|i| &cut[..i]).unwrap_or(&cut);
        format!("{trimmed}…")
    };

    Some(json!({
        "url": format!("https://t.me/{id}"),
        "title": title_raw.chars().take(160).collect::<String>(),
        "text": text,
        "desc": excerpt,
        "preview": preview,
        "repo": repo,
    }))
}

pub async fn telegram_post(client: &reqwest::Client, source: &str) -> Result<Option<Value>, &'static str> {
    let Some(id) = telegram_link(source) else {
        return Ok(None);
    };
    let mut res = client
        .get(format!("https://t.me/{id}?embed=1"))
        .timeout(Duration::from_secs(9))
        .send()
        .await
        .map_err(|_| "Telegram")?;
    if !res.status().is_success() {
        return Err("Telegram");
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "Telegram")? {
        if buf.len() + chunk.len() > 524_288 {
            return Err("Telegram size");
        }
        buf.extend_from_slice(&chunk);
    }
    let html = String::from_utf8_lossy(&buf);
    Ok(parse_telegram(&html, &id))
}

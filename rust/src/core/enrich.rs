use crate::core::classify::classify;
use crate::sources::anime::anime_info;
use crate::static_files::safe_cover;
use regex::Regex;
use scraper::Html;
use serde_json::{Value, json};
use std::sync::OnceLock;
use std::time::Duration;

pub async fn steam_listing(client: &reqwest::Client, source: &str) -> Option<Value> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let id = RE
        .get_or_init(|| Regex::new(r"(?i)^https?://store\.steampowered\.com/app/(\d{1,10})(?:[/?#]|$)").unwrap())
        .captures(source)?
        .get(1)?
        .as_str();
    let res = client
        .get(format!(
            "https://store.steampowered.com/api/appdetails?appids={id}&l=russian"
        ))
        .header("User-Agent", "shellF/1.0")
        .timeout(Duration::from_millis(5500))
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let data: Value = res.json().await.ok()?;
    let d = data.pointer(&format!("/{id}/data"))?;
    if d.get("steam_appid").and_then(Value::as_i64).map(|x| x.to_string()).as_deref() != Some(id) {
        return None;
    }
    let name = d.get("name").and_then(Value::as_str)?;
    let raw_desc = d.get("short_description").and_then(Value::as_str).unwrap_or("");
    let doc = Html::parse_fragment(raw_desc);
    let desc: String = doc
        .root_element()
        .text()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(500)
        .collect();
    let header = d.get("header_image").and_then(Value::as_str).map(safe_cover).unwrap_or_default();
    let preview = if !header.is_empty() {
        header
    } else {
        d.get("capsule_image").and_then(Value::as_str).map(safe_cover).unwrap_or_default()
    };
    let tags: Vec<Value> = d
        .get("genres")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|g| g.get("description").and_then(Value::as_str))
                .take(4)
                .map(|s| Value::String(s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    let year = d
        .pointer("/release_date/date")
        .and_then(Value::as_str)
        .and_then(|s| YEAR_RE.get_or_init(|| Regex::new(r"\b(?:19|20)\d{2}\b").unwrap()).find(s))
        .map(|m| m.as_str())
        .unwrap_or("");
    let dev = d
        .pointer("/developers/0")
        .and_then(Value::as_str)
        .unwrap_or("");
    let meta = [year, dev]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    let category = if d.get("type").and_then(Value::as_str) == Some("software") {
        "Софт"
    } else {
        "Игры"
    };

    Some(json!({
        "title": name,
        "desc": desc,
        "preview": preview,
        "tags": tags,
        "meta": meta,
        "provider": "Steam",
        "category": category,
    }))
}

pub async fn enrich(client: &reqwest::Client, card: Value) -> Value {
    let had_cat = card.get("category").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
    let inferred = classify(card, false);
    if !inferred.is_object() {
        return inferred;
    }
    let enriched = anime_info(client, inferred.clone()).await;
    let mut result = if enriched == inferred {
        inferred
    } else {
        classify(enriched, false)
    };
    if let Some(obj) = result.as_object_mut() {
        let t = obj.get("title").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
        let d = obj.get("desc").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
        if !t.is_empty() && !d.is_empty() && t == d {
            obj.insert("desc".into(), Value::String(String::new()));
            obj.insert("status".into(), Value::String("Только название · добавь описание".into()));
        }
        if t.is_empty() && !had_cat {
            obj.remove("category");
        }
    }
    result
}

use regex::Regex;
use serde_json::{Value, json};
use std::sync::OnceLock;
use std::time::Duration;

fn normal(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

async fn read_shiki(client: &reqwest::Client, kind: &str, path: &str) -> Result<Value, &'static str> {
    let res = client
        .get(format!("https://shikimori.io/api/{kind}{path}"))
        .header("User-Agent", "shellF/1.0")
        .timeout(Duration::from_millis(6500))
        .send()
        .await
        .map_err(|_| "catalog")?;
    if !res.status().is_success() {
        return Err("catalog");
    }
    res.json().await.map_err(|_| "catalog")
}

pub async fn anime_info(client: &reqwest::Client, card: Value) -> Value {
    static DIRECT_RE: OnceLock<Regex> = OnceLock::new();
    static BAD_TITLE: OnceLock<Regex> = OnceLock::new();
    static YEAR_SFX: OnceLock<Regex> = OnceLock::new();
    static BB_RE: OnceLock<Regex> = OnceLock::new();
    static HTML_RE: OnceLock<Regex> = OnceLock::new();

    let url = card.get("url").and_then(Value::as_str).unwrap_or("");
    let direct = DIRECT_RE
        .get_or_init(|| {
            Regex::new(r"(?i)^https://(?:www\.)?shikimori\.(?:one|io|me|org)/(animes|mangas)/[a-z]?(\d{1,9})(?:[-/?#]|$)").unwrap()
        })
        .captures(url);
    let kind = direct
        .as_ref()
        .map(|c| c[1].to_lowercase())
        .unwrap_or_else(|| {
            if card.get("category").and_then(Value::as_str) == Some("Манга") {
                "mangas".into()
            } else {
                "animes".into()
            }
        });
    let cat = card.get("category").and_then(Value::as_str).unwrap_or("");
    let raw_title = card.get("title").and_then(Value::as_str).unwrap_or("");

    if direct.is_none()
        && (!matches!(cat, "Аниме" | "Манга")
            || raw_title.is_empty()
            || BAD_TITLE
                .get_or_init(|| Regex::new(r"(?i)неизвест|не определ|unknown|https?:|@").unwrap())
                .is_match(raw_title))
    {
        return card;
    }

    let title = YEAR_SFX
        .get_or_init(|| Regex::new(r"\s*\(\d{4}\)$").unwrap())
        .replace(raw_title, "")
        .trim()
        .to_string();
    let q = normal(&title);
    if direct.is_none() && (q.is_empty() || q == "аниме" || q == "манга" || q.chars().count() > 130) {
        return card;
    }

    let run = async {
        let hits: Vec<Value> = if direct.is_some() {
            Vec::new()
        } else {
            let encoded = url::form_urlencoded::byte_serialize(title.as_bytes()).collect::<String>();
            read_shiki(client, &kind, &format!("?limit=6&search={encoded}"))
                .await?
                .as_array()
                .cloned()
                .unwrap_or_default()
        };
        let hit_id: i64 = if let Some(ref c) = direct {
            c[2].parse().map_err(|_| "id")?
        } else {
            let matches: Vec<&Value> = hits
                .iter()
                .filter(|h| {
                    ["name", "russian"]
                        .into_iter()
                        .filter_map(|k| h.get(k).and_then(Value::as_str))
                        .any(|n| normal(n) == q)
                })
                .collect();
            if matches.len() > 1 {
                return Err("ambiguous");
            }
            let picked = matches.first().copied().or_else(|| hits.first()).ok_or("none")?;
            picked.get("id").and_then(Value::as_i64).ok_or("id")?
        };

        let d = read_shiki(client, &kind, &format!("/{hit_id}")).await?;
        if d.get("id").and_then(Value::as_i64) != Some(hit_id) {
            return Err("mismatch");
        }
        let mut names = Vec::new();
        for k in ["name", "russian"] {
            if let Some(s) = d.get(k).and_then(Value::as_str) {
                names.push(normal(s));
            }
        }
        for k in ["english", "synonyms", "japanese"] {
            if let Some(arr) = d.get(k).and_then(Value::as_array) {
                for v in arr {
                    if let Some(s) = v.as_str() {
                        names.push(normal(s));
                    }
                }
            }
        }
        let short = q.chars().count() >= 5
            && names.iter().any(|n| n.starts_with(&format!("{q} ")))
            && !hits.iter().skip(1).any(|h| {
                ["name", "russian"]
                    .into_iter()
                    .filter_map(|k| h.get(k).and_then(Value::as_str))
                    .any(|n| normal(n).starts_with(&format!("{q} ")))
            });
        if direct.is_none() && !names.contains(&q) && !short {
            return Err("mismatch");
        }

        let path = d.pointer("/image/original").and_then(Value::as_str).unwrap_or("");
        let expected_re = Regex::new(&format!(
            r"^/system/{kind}/original/{hit_id}\.(jpg|png|webp)(\?[0-9]+)?$"
        ))
        .unwrap();
        let preview = if expected_re.is_match(path) {
            format!("https://shikimori.io{path}")
        } else {
            String::new()
        };
        let category = if kind == "mangas" { "Манга" } else { "Аниме" };
        let mut tags: Vec<Value> = d
            .get("genres")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|g| g.get("russian").and_then(Value::as_str))
                    .take(3)
                    .map(|s| Value::String(s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        if let Some(old_tags) = card.get("tags").and_then(Value::as_array) {
            tags.extend(old_tags.iter().cloned());
        }
        let year = d
            .get("aired_on")
            .and_then(Value::as_str)
            .and_then(|s| s.get(..4))
            .unwrap_or("");
        let kind_label = match d.get("kind").and_then(Value::as_str) {
            Some("tv") => "Сериал",
            Some("movie") => "Фильм",
            _ => "",
        };
        let eps = d.get("episodes").and_then(Value::as_i64).unwrap_or(0);
        let ep_str = if eps > 1 {
            format!("{eps} эп.")
        } else {
            String::new()
        };
        let meta = [year, kind_label, ep_str.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");

        let mut info = card.clone();
        if let Some(obj) = info.as_object_mut() {
            obj.insert("category".into(), Value::String(category.into()));
            let best_title = d
                .get("russian")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| d.get("name").and_then(Value::as_str).filter(|s| !s.is_empty()))
                .unwrap_or(&title);
            obj.insert("title".into(), Value::String(best_title.to_string()));
            obj.insert("tags".into(), Value::Array(tags));
            obj.insert("catalog".into(), Value::String(format!("https://shikimori.io/{kind}/{hit_id}")));
            obj.insert("meta".into(), Value::String(meta));
            if !preview.is_empty() {
                obj.insert("preview".into(), Value::String(preview));
                obj.insert("provider".into(), Value::String("Shikimori".into()));
            }
            obj.insert("status".into(), Value::String("Совпадение · Shikimori".into()));

            let raw_desc = d.get("description").and_then(Value::as_str).unwrap_or("");
            let no_spoiler = raw_desc.split("[spoiler").next().unwrap_or(raw_desc);
            let no_bb = BB_RE
                .get_or_init(|| Regex::new(r"\[[^\]]+\]").unwrap())
                .replace_all(no_spoiler, "");
            let clean = HTML_RE
                .get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
                .replace_all(&no_bb, " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if clean.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c)) {
                let mut desc = clean.chars().take(365).collect::<String>();
                if clean.chars().count() > 370 {
                    if let Some(idx) = desc.rfind(' ') {
                        desc.truncate(idx);
                    }
                    desc.push('…');
                }
                obj.insert("desc".into(), Value::String(desc));
                obj.insert("status".into(), Value::String("Краткое описание · Shikimori".into()));
            }
        }
        Ok(info)
    }
    .await;

    match run {
        Ok(v) => v,
        Err(_) => {
            let mut out = card;
            if let Some(obj) = out.as_object_mut() {
                obj.insert(
                    "status".into(),
                    json!("Не удалось подтвердить описание в Shikimori. Проверь название."),
                );
            }
            out
        }
    }
}

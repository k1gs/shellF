use crate::static_files::safe_cover;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::OnceLock;
use std::time::Duration;

pub fn film_link(input: &str) -> Option<(String, String)> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"(?i)(?:^|[\s(<])(?:https?://)?(?:(?:www|m)\.)?kinopoisk\.ru/(film|series)/(\d{1,10})(?:[/?#\s),.]|$)").unwrap()
    });
    let c = re.captures(input)?;
    let kind = c[1].to_lowercase();
    let id = c[2].to_string();
    let url = format!("https://www.kinopoisk.ru/{kind}/{id}/");
    Some((id, url))
}

async fn wiki_json(
    client: &reqwest::Client,
    domain: &str,
    params: &[(&str, &str)],
) -> Result<Value, &'static str> {
    let mut all = vec![("format", "json")];
    all.extend_from_slice(params);
    let res = client
        .get(format!("https://{domain}/w/api.php"))
        .header("User-Agent", "shellF/0.1 (personal film library)")
        .timeout(Duration::from_millis(7500))
        .query(&all)
        .send()
        .await
        .map_err(|_| "Каталог недоступен")?;
    if !res.status().is_success() {
        return Err("Каталог недоступен");
    }
    res.json().await.map_err(|_| "Каталог недоступен")
}

fn norm_movie(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

pub async fn movie(
    client: &reqwest::Client,
    source: &str,
    title: &str,
) -> Result<Option<Value>, &'static str> {
    let link = film_link(source);
    let qid: Option<String> = if let Some((ref id, _)) = link {
        let sr = format!("haswbstatement:P2603={id}");
        let found = wiki_json(
            client,
            "www.wikidata.org",
            &[("action", "query"), ("list", "search"), ("srsearch", &sr), ("srlimit", "1")],
        )
        .await?;
        found
            .pointer("/query/search/0/title")
            .and_then(Value::as_str)
            .map(str::to_string)
    } else {
        let q: String = title.trim().chars().take(120).collect();
        if q.is_empty() {
            return Ok(None);
        }
        let is_ru = q.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c) || c == 'ё' || c == 'Ё');
        let lang = if is_ru { "ru" } else { "en" };
        let gsr = format!("{q} {}", if is_ru { "фильм" } else { "film" });
        let domain = format!("{lang}.wikipedia.org");
        let search = wiki_json(
            client,
            &domain,
            &[
                ("action", "query"),
                ("generator", "search"),
                ("gsrsearch", &gsr),
                ("gsrlimit", "8"),
                ("prop", "pageprops"),
                ("ppprop", "wikibase_item"),
            ],
        )
        .await?;
        let mut pages: Vec<&Value> = search
            .pointer("/query/pages")
            .and_then(Value::as_object)
            .map(|m| m.values().collect())
            .unwrap_or_default();
        pages.sort_by_key(|p| p.get("index").and_then(Value::as_i64).unwrap_or(999));
        let nq = norm_movie(&q);
        pages
            .into_iter()
            .find(|p| {
                p.get("title")
                    .and_then(Value::as_str)
                    .map(|t| norm_movie(t.split(" (").next().unwrap_or(t)) == nq)
                    .unwrap_or(false)
            })
            .and_then(|p| p.pointer("/pageprops/wikibase_item").and_then(Value::as_str))
            .map(str::to_string)
    };

    let Some(qid) = qid else {
        return Ok(None);
    };
    if !qid.starts_with('Q') || !qid[1..].chars().all(|c| c.is_ascii_digit()) {
        return Ok(None);
    }

    let ent_data = wiki_json(
        client,
        "www.wikidata.org",
        &[
            ("action", "wbgetentities"),
            ("ids", &qid),
            ("props", "labels|sitelinks|claims"),
            ("languages", "ru|en"),
            ("sitefilter", "ruwiki|enwiki"),
        ],
    )
    .await?;
    let Some(entity) = ent_data.pointer(&format!("/entities/{qid}")) else {
        return Ok(None);
    };

    let claims = |prop: &str| -> Vec<&Value> {
        entity
            .pointer(&format!("/claims/{prop}"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|c| c.pointer("/mainsnak/datavalue/value"))
                    .collect()
            })
            .unwrap_or_default()
    };

    let kp_claims: Vec<&str> = claims("P2603").into_iter().filter_map(Value::as_str).collect();
    if let Some((ref id, _)) = link {
        if !kp_claims.iter().any(|&x| x == id.as_str()) {
            return Ok(None);
        }
    }
    let kp = kp_claims
        .iter()
        .copied()
        .find(|x| !x.is_empty() && x.chars().all(|c| c.is_ascii_digit()));
    if link.is_none() && kp.is_none() {
        let is_film = claims("P31").into_iter().any(|v| {
            matches!(
                v.get("id").and_then(Value::as_str),
                Some("Q11424" | "Q5398426" | "Q506240" | "Q202866" | "Q29168811")
            )
        });
        if !is_film {
            return Ok(None);
        }
    }

    let Some(name) = entity
        .pointer("/labels/ru/value")
        .or_else(|| entity.pointer("/labels/en/value"))
        .and_then(Value::as_str)
    else {
        return Ok(None);
    };

    let mut years: Vec<String> = claims("P577")
        .into_iter()
        .filter_map(|v| v.get("time").and_then(Value::as_str))
        .filter_map(|t| t.strip_prefix('+').and_then(|s| s.get(..4)))
        .filter(|y| y.chars().all(|c| c.is_ascii_digit()))
        .map(str::to_string)
        .collect();
    years.sort();
    let meta = years.into_iter().next().unwrap_or_default();

    let lang = if entity.pointer("/sitelinks/ruwiki/title").is_some() {
        "ru"
    } else {
        "en"
    };
    let article = entity
        .pointer(&format!("/sitelinks/{lang}wiki/title"))
        .and_then(Value::as_str);

    let mut page_obj: Option<Value> = None;
    if let Some(art) = article {
        let domain = format!("{lang}.wikipedia.org");
        let data = wiki_json(
            client,
            &domain,
            &[
                ("action", "query"),
                ("titles", art),
                ("prop", "extracts|pageimages"),
                ("exintro", "1"),
                ("explaintext", "1"),
                ("exchars", "1200"),
                ("piprop", "thumbnail"),
                ("pithumbsize", "600"),
                ("pilicense", "any"),
            ],
        )
        .await?;
        page_obj = data
            .pointer("/query/pages")
            .and_then(Value::as_object)
            .and_then(|m| m.values().next())
            .cloned();
    }

    let intro = page_obj
        .as_ref()
        .and_then(|p| p.get("extract").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    static PAREN: OnceLock<Regex> = OnceLock::new();
    let no_paren = PAREN
        .get_or_init(|| Regex::new(r"\s*\([^()]{1,110}\)").unwrap())
        .replace_all(intro, "");
    let first: String = no_paren
        .split('\n')
        .next()
        .unwrap_or("")
        .chars()
        .take(340)
        .collect();
    let preview = page_obj
        .as_ref()
        .and_then(|p| p.pointer("/thumbnail/source").and_then(Value::as_str))
        .map(safe_cover)
        .unwrap_or_default();
    let url = link
        .map(|(_, u)| u)
        .or_else(|| kp.map(|id| format!("https://www.kinopoisk.ru/film/{id}/")))
        .unwrap_or_default();
    let catalog = article
        .map(|a| format!("https://{lang}.wikipedia.org/wiki/{}", a.replace(' ', "_")))
        .unwrap_or_else(|| format!("https://www.wikidata.org/wiki/{qid}"));
    let mut status_parts = vec![name.to_string()];
    if !meta.is_empty() {
        status_parts.push(meta.clone());
    }
    status_parts.push("Wikidata".into());
    if page_obj.is_some() {
        status_parts.push("Википедия".into());
    }

    Ok(Some(json!({
        "title": name,
        "meta": meta,
        "category": "Фильмы и сериалы",
        "desc": first,
        "url": url,
        "catalog": catalog,
        "preview": preview,
        "status": status_parts.join(" · "),
    })))
}

use regex::Regex;
use scraper::{Html, Selector};
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

pub fn product_name(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    let trimmed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    RE.get_or_init(|| {
        Regex::new(r"(?i)\s+(?:(?:MR|VR) )?(?:смешанная реальность|виртуальная реальность|一体机|混合现实|虚拟现实).*$").unwrap()
    })
    .replace(&trimmed, "")
    .to_string()
}

fn words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(str::to_string)
        .collect()
}

fn exclusions() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        "compatible case strap cover protector replacement adapter charger cable bundle pro ultra max plus lite mini enterprise accessories accessory ремешок чехол кабель адаптер зарядка обзор review comparison vs"
            .split(' ')
            .collect()
    })
}

fn stop_words() -> &'static HashSet<&'static str> {
    static SET: OnceLock<HashSet<&'static str>> = OnceLock::new();
    SET.get_or_init(|| {
        "для с со и на в во из по от под без к при ароматом запахом вкусом упаковка набор комплект шт штук мл л г гр кг мг см мм капсул капсулы таблеток таблетки with and the of in pack pcs ml kg"
            .split(' ')
            .collect()
    })
}

pub fn simplify_product_query(title: &str) -> String {
    static PAREN: OnceLock<Regex> = OnceLock::new();
    static UNITS: OnceLock<Regex> = OnceLock::new();
    let base = product_name(title);
    let base = PAREN
        .get_or_init(|| Regex::new(r"\([^)]{1,60}\)").unwrap())
        .replace_all(&base, " ");
    let base = UNITS
        .get_or_init(|| {
            Regex::new(r"(?iu)\b\d+(?:[.,]\d+)?\s*(?:шт\.?|штук|мл|л|г|гр|кг|мг|см|мм|капсул[аы]?|таблет(?:ок|ки))\b").unwrap()
        })
        .replace_all(&base, " ");
    let sw = stop_words();
    let tokens: Vec<String> = words(&base)
        .into_iter()
        .filter(|t| !sw.contains(t.as_str()) && !(t.len() <= 3 && t.chars().all(|c| c.is_ascii_digit())))
        .collect();
    if tokens.is_empty() {
        return String::new();
    }
    let chosen: Vec<String> = if tokens.len() <= 6 {
        tokens
    } else {
        let latin: Vec<String> = tokens
            .iter()
            .filter(|t| t.chars().any(|c| c.is_ascii_alphabetic()) || t.chars().filter(|c| c.is_ascii_digit()).count() >= 3)
            .cloned()
            .collect();
        let other: Vec<String> = tokens.iter().filter(|t| !latin.contains(t)).cloned().collect();
        let mut out = Vec::new();
        for t in latin.iter().take(4).chain(other.iter().take(6usize.saturating_sub(latin.len().min(4)).max(2))) {
            if !out.contains(t) {
                out.push(t.clone());
                if out.len() >= 6 {
                    break;
                }
            }
        }
        out
    };
    chosen.join(" ").chars().take(85).collect::<String>().trim().to_string()
}

fn brand_query(title: &str) -> String {
    let sw = stop_words();
    let tokens: Vec<String> = words(&product_name(title))
        .into_iter()
        .filter(|t| t.len() >= 2 && t.chars().any(|c| c.is_ascii_alphabetic()) && !sw.contains(t.as_str()))
        .collect();
    if tokens.len() < 2 {
        return String::new();
    }
    tokens.into_iter().take(4).collect::<Vec<_>>().join(" ").chars().take(60).collect()
}

pub fn matches_product(title: &str, name: &str, relaxed: bool) -> bool {
    let terms = words(title);
    let candidate = words(name);
    if terms.is_empty() || candidate.is_empty() {
        return false;
    }
    let excl = exclusions();
    let has_bad = candidate.iter().any(|t| {
        !terms.contains(t) && (excl.contains(t.as_str()) || (!relaxed && matches!(t.as_str(), "for" | "для")))
    });
    if has_bad {
        return false;
    }
    if !relaxed {
        return terms.iter().all(|t| candidate.contains(t));
    }
    let sw = stop_words();
    let sig: Vec<&String> = terms
        .iter()
        .filter(|t| !sw.contains(t.as_str()) && !(t.len() <= 3 && t.chars().all(|c| c.is_ascii_digit())))
        .collect();
    let pool = if sig.is_empty() {
        terms.iter().collect::<Vec<_>>()
    } else {
        sig
    };
    let required: Vec<&String> = pool
        .iter()
        .copied()
        .filter(|t| t.chars().any(|c| c.is_ascii_alphabetic()) || t.chars().filter(|c| c.is_ascii_digit()).count() >= 3)
        .collect();
    if !required.is_empty() && !required.iter().all(|t| candidate.contains(t)) {
        return false;
    }
    let matched = pool.iter().filter(|t| candidate.contains(t)).count();
    let min_needed = if pool.len() <= 2 {
        pool.len()
    } else {
        ((pool.len() as f64 * 0.55).ceil() as usize).max(2)
    };
    matched >= min_needed
}

pub struct ImageHit {
    pub title: String,
    pub src: String,
}

pub fn image_hits(name: &str, html: &str, relaxed: bool) -> Vec<ImageHit> {
    let doc = Html::parse_document(html);
    let Ok(sel) = Selector::parse("img") else {
        return Vec::new();
    };
    let imgs: Vec<(String, String)> = doc
        .select(&sel)
        .filter_map(|el| {
            let v = el.value();
            Some((v.attr("alt")?.to_string(), v.attr("src")?.to_string()))
        })
        .collect();

    let query = words(name).join(" ");
    let sw = stop_words();
    let terms: Vec<String> = words(name).into_iter().filter(|t| !sw.contains(t.as_str())).collect();

    let collect = |soft: bool| -> Vec<ImageHit> {
        let mut results: Vec<(usize, ImageHit)> = Vec::new();
        for (alt, src) in &imgs {
            if alt.is_empty()
                || !src.starts_with("https://imgs.search.brave.com/")
                || src.len() > 2048
                || !matches_product(name, alt, soft)
            {
                continue;
            }
            let alt_words = words(alt);
            let label = alt_words.join(" ");
            let hits = terms.iter().filter(|t| alt_words.contains(t)).count();
            let score = if label == query {
                0
            } else if label.starts_with(&format!("{query} ")) {
                1
            } else if label.contains(&query) {
                2
            } else {
                3 + terms.len().saturating_sub(hits)
            };
            results.push((
                score,
                ImageHit {
                    title: alt.chars().take(180).collect(),
                    src: src.clone(),
                },
            ));
        }
        results.sort_by_key(|(s, _)| *s);
        results.into_iter().take(10).map(|(_, h)| h).collect()
    };

    let strict = collect(false);
    if !strict.is_empty() || !relaxed {
        strict
    } else {
        collect(true)
    }
}

pub async fn search_brave_images(
    client: &reqwest::Client,
    search_query: &str,
    title: &str,
    relaxed: bool,
) -> Result<Vec<ImageHit>, &'static str> {
    let encoded = url::form_urlencoded::byte_serialize(search_query.as_bytes()).collect::<String>();
    let mut res = client
        .get(format!("https://search.brave.com/images?q={encoded}"))
        .header("Accept", "text/html")
        .timeout(Duration::from_millis(6500))
        .send()
        .await
        .map_err(|_| "Image search unavailable")?;
    let ct = res
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !res.status().is_success() || !ct.contains("text/html") {
        return Err("Image search unavailable");
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "Read failed")? {
        let take = chunk.len().min(2_500_000 - buf.len());
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= 2_500_000 {
            break;
        }
    }
    let html = String::from_utf8_lossy(&buf);
    Ok(image_hits(title, &html, relaxed))
}

pub async fn product_covers<F>(client: &reqwest::Client, title: &str, mut add: F)
where
    F: FnMut(&str, &str, &str),
{
    let name = product_name(title);
    if name.is_empty() || name.contains("http:") || name.contains("https:") || name.contains('@') || name.contains("sk-or-") {
        return;
    }
    let mut queries: Vec<(String, bool)> = Vec::new();
    if name.chars().count() <= 95 {
        queries.push((name.clone(), words(&name).len() > 3));
    }
    let short = simplify_product_query(&name);
    if !short.is_empty() && words(&short).join(" ") != words(&name).join(" ") {
        queries.push((short.clone(), true));
    }
    let brand = brand_query(&name);
    if !brand.is_empty() && !queries.iter().any(|(q, _)| words(q).join(" ") == brand) {
        queries.push((brand, true));
    }
    let mut tried = HashSet::new();
    for (q, relaxed) in queries {
        let key = words(&q).join(" ");
        if key.is_empty() || !tried.insert(key) {
            continue;
        }
        if let Ok(hits) = search_brave_images(client, &q, &q, relaxed).await {
            if !hits.is_empty() {
                for hit in hits {
                    add(&hit.title, &hit.src, "Brave Images");
                }
                return;
            }
        }
    }
}

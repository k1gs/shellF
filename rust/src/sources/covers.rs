use crate::sources::anime::anime_info;
use crate::sources::products::{product_covers, search_brave_images};
use crate::static_files::safe_cover;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::OnceLock;
use std::time::Duration;

fn game_words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .map(|w| match w {
            "ii" => "2",
            "iii" => "3",
            "iv" => "4",
            "v" => "5",
            "vi" => "6",
            other => other,
        })
        .map(str::to_string)
        .collect()
}

pub fn matches_game(query: &str, name: &str) -> bool {
    let q = game_words(query).join(" ");
    let candidate = game_words(name).join(" ");
    !q.is_empty() && format!(" {candidate} ").contains(&format!(" {q} "))
}

async fn get_json(client: &reqwest::Client, url: &str) -> Result<Value, &'static str> {
    let res = client
        .get(url)
        .header("User-Agent", "Polka/0.1 (personal library)")
        .timeout(Duration::from_millis(6500))
        .send()
        .await
        .map_err(|_| "catalog")?;
    if !res.status().is_success() {
        return Err("catalog");
    }
    res.json().await.map_err(|_| "catalog")
}

async fn github_preview(client: &reqwest::Client, repo: &str) -> String {
    let Ok(mut res) = client
        .get(format!("https://github.com/{repo}"))
        .header("Accept", "text/html")
        .header("User-Agent", "shellF/1.0")
        .timeout(Duration::from_secs(4))
        .send()
        .await
    else {
        return String::new();
    };
    if !res.status().is_success() {
        return String::new();
    }
    let mut buf = Vec::new();
    while let Ok(Some(chunk)) = res.chunk().await {
        buf.extend_from_slice(&chunk);
        if buf.len() >= 32_000 || buf.windows(7).any(|w| w == b"</head>") {
            break;
        }
    }
    let html = String::from_utf8_lossy(&buf);
    static OG_RE: OnceLock<Regex> = OnceLock::new();
    OG_RE
        .get_or_init(|| {
            Regex::new(r#"(?i)<meta[^>]+property=["']og:image["'][^>]+content=["'](https://(?:repository-images\.githubusercontent\.com|opengraph\.githubassets\.com)/[^"']+)["']"#).unwrap()
        })
        .captures(&html)
        .map(|c| safe_cover(&c[1]))
        .unwrap_or_default()
}

pub async fn covers(
    client: &reqwest::Client,
    title: &str,
    category: &str,
    source: &str,
) -> Result<Vec<Value>, &'static str> {
    let query: String = title.trim().chars().take(150).collect();
    let text = format!("{source} {query}");
    static GH_RE: OnceLock<Regex> = OnceLock::new();
    static STEAM_RE: OnceLock<Regex> = OnceLock::new();

    let gh = GH_RE
        .get_or_init(|| Regex::new(r"(?i)(?:^|\s|\()(?:https?://)?github\.com/([\w.-]+)/([\w.-]+)").unwrap())
        .captures(&text);
    let steam = STEAM_RE
        .get_or_init(|| Regex::new(r"(?i)store\.steampowered\.com/app/(\d+)").unwrap())
        .captures(&text);

    let mut result: Vec<Value> = Vec::new();
    fn add_cover(result: &mut Vec<Value>, name: &str, url: &str, provider: &str) {
        let src = safe_cover(url);
        if !src.is_empty()
            && !result
                .iter()
                .any(|x| x.get("src").and_then(Value::as_str) == Some(src.as_str()))
        {
            result.push(json!({ "name": name, "src": src, "provider": provider }));
        }
    }

    if category == "Товары" {
        product_covers(client, &query, |n, u, p| add_cover(&mut result, n, u, p)).await;
        result.truncate(5);
        return Ok(result);
    }

    if let Some(c) = gh {
        let owner = &c[1];
        let repo_name = c[2].trim_end_matches(|ch| ch == '.' || ch == ',').trim_end_matches(".git");
        let gh_repo = format!("{owner}/{repo_name}");
        let og = github_preview(client, &gh_repo).await;
        if !og.is_empty() {
            add_cover(&mut result, &gh_repo, &og, "GitHub · превью");
        } else {
            add_cover(&mut result, &gh_repo, &format!("https://opengraph.githubassets.com/1/{gh_repo}"), "GitHub · превью");
        }
        add_cover(&mut result, owner, &format!("https://avatars.githubusercontent.com/{owner}?s=160"), "GitHub · автор");
    } else if let Some(c) = steam {
        let id = &c[1];
        if let Ok(data) = get_json(client, &format!("https://store.steampowered.com/api/appdetails?appids={id}")).await {
            if let Some(d) = data.pointer(&format!("/{id}/data")) {
                let name = d.get("name").and_then(Value::as_str).unwrap_or("");
                if let Some(h) = d.get("header_image").and_then(Value::as_str) {
                    add_cover(&mut result, name, h, "Steam");
                }
                if let Some(cap) = d.get("capsule_image").and_then(Value::as_str) {
                    add_cover(&mut result, name, cap, "Steam");
                }
            }
        }
    } else if !query.is_empty() && !query.to_lowercase().starts_with("http") {
        let q = url::form_urlencoded::byte_serialize(query.as_bytes()).collect::<String>();
        if matches!(category, "Аниме" | "Манга") {
            let info = anime_info(client, json!({ "category": category, "title": query })).await;
            if let Some(prev) = info.get("preview").and_then(Value::as_str) {
                let t = info.get("title").and_then(Value::as_str).unwrap_or(&query);
                add_cover(&mut result, t, prev, "Shikimori");
            }
        }
        if category == "Игры" {
            if let Ok(data) = get_json(
                client,
                &format!("https://store.steampowered.com/api/storesearch/?term={q}&l=russian&cc=kz"),
            )
            .await
            {
                let games: Vec<&Value> = data
                    .get("items")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter(|g| {
                                g.get("type").and_then(Value::as_str) == Some("app")
                                    && g.get("name")
                                        .and_then(Value::as_str)
                                        .is_some_and(|n| matches_game(&query, n))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let q_norm = game_words(&query).join(" ");
                if let Some(exact) = games.iter().find(|g| {
                    g.get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|n| game_words(n).join(" ") == q_norm)
                }) {
                    if let Some(id) = exact.get("id").and_then(Value::as_i64) {
                        if let Ok(ad) = get_json(client, &format!("https://store.steampowered.com/api/appdetails?appids={id}")).await {
                            if let Some(d) = ad.pointer(&format!("/{id}/data")) {
                                let name = d.get("name").and_then(Value::as_str).unwrap_or("");
                                if let Some(h) = d.get("header_image").and_then(Value::as_str) {
                                    add_cover(&mut result, name, h, "Steam");
                                }
                            }
                        }
                    }
                }
                for g in games.into_iter().take(5) {
                    if let (Some(n), Some(img)) = (
                        g.get("name").and_then(Value::as_str),
                        g.get("tiny_image").and_then(Value::as_str),
                    ) {
                        add_cover(&mut result, n, img, "Steam");
                    }
                }
            }
        }
        if category == "Музыка" {
            if let Ok(data) = get_json(
                client,
                &format!("https://itunes.apple.com/search?term={q}&entity=album&limit=5"),
            )
            .await
            {
                if let Some(arr) = data.get("results").and_then(Value::as_array) {
                    for a in arr {
                        let artist = a.get("artistName").and_then(Value::as_str).unwrap_or("");
                        let col = a.get("collectionName").and_then(Value::as_str).unwrap_or("");
                        if let Some(art) = a.get("artworkUrl100").and_then(Value::as_str) {
                            add_cover(&mut result, &format!("{artist} — {col}"), &art.replace("100x100bb", "600x600bb"), "Apple Music");
                        }
                    }
                }
            }
        }
        if result.is_empty() && matches!(category, "Книги" | "Манга") {
            if let Ok(data) = get_json(
                client,
                &format!("https://openlibrary.org/search.json?fields=title,cover_i&q={q}&limit=6"),
            )
            .await
            {
                if let Some(docs) = data.get("docs").and_then(Value::as_array) {
                    for b in docs {
                        if let (Some(t), Some(cid)) = (
                            b.get("title").and_then(Value::as_str),
                            b.get("cover_i").and_then(Value::as_i64),
                        ) {
                            add_cover(&mut result, t, &format!("https://covers.openlibrary.org/b/id/{cid}-M.jpg"), "Open Library");
                        }
                    }
                }
            }
        }
        if result.is_empty() {
            let is_ru = query.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c));
            let lang = if is_ru { "ru" } else { "en" };
            if let Ok(data) = get_json(
                client,
                &format!("https://{lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch={q}&gsrlimit=7&prop=pageimages&piprop=thumbnail&pithumbsize=600&pilicense=any&format=json"),
            )
            .await
            {
                let mut pages: Vec<&Value> = data
                    .pointer("/query/pages")
                    .and_then(Value::as_object)
                    .map(|m| m.values().collect())
                    .unwrap_or_default();
                pages.sort_by_key(|p| p.get("index").and_then(Value::as_i64).unwrap_or(999));
                for p in pages {
                    if let (Some(t), Some(src)) = (
                        p.get("title").and_then(Value::as_str),
                        p.pointer("/thumbnail/source").and_then(Value::as_str),
                    ) {
                        add_cover(&mut result, t, src, "Википедия");
                    }
                }
            }
        }
        if result.is_empty()
            && query.chars().count() <= 95
            && !query.contains("http:")
            && !query.contains("https:")
            && !query.contains('@')
            && !query.contains("sk-or-")
        {
            let hint = match category {
                "Игры" => " game cover",
                "Фильмы и сериалы" => " poster",
                "Аниме" => " anime",
                "Манга" => " manga",
                "Книги" => " book cover",
                "Музыка" => " album cover",
                _ => "",
            };
            if let Ok(hits) = search_brave_images(client, &format!("{query}{hint}"), &query, true).await {
                for hit in hits {
                    add_cover(&mut result, &hit.title, &hit.src, "Brave Images");
                }
            }
        }
    }

    result.truncate(5);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contiguous_game_matching() {
        assert!(!matches_game("Alan Wake 2", r#"Beat Saber - Monstercat Mixtape 2 - Alan Walker - "Wake Up""#));
        assert!(matches_game("Alan Wake 2", "Alan Wake II"));
        assert!(matches_game("Elden Ring", "ELDEN RING"));
    }
}

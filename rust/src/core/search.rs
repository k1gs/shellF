use serde_json::Value;

fn norm(s: &str) -> String {
    s.to_lowercase().replace('ё', "е")
}

fn stem_ru(term: &str) -> String {
    let chars: Vec<char> = term.chars().collect();
    let all_ru = chars.iter().all(|c| ('а'..='я').contains(c));
    if chars.len() >= 5 && all_ru {
        let cut = if chars.len() >= 7 { 2 } else { 1 };
        chars[..chars.len() - cut].iter().collect()
    } else {
        term.to_string()
    }
}

/// Unified multi-word search matching `public/js/search.js` (`searchShelf`).
pub fn search_items(items: Vec<Value>, raw_query: &str, max: usize) -> Vec<Value> {
    let q = norm(raw_query.trim());
    if q.is_empty() {
        return items.into_iter().take(max).collect();
    }
    if let Some(cat) = q.strip_prefix("cat:") {
        return items
            .into_iter()
            .filter(|it| norm(it.get("category").and_then(Value::as_str).unwrap_or("")) == cat)
            .take(max)
            .collect();
    }
    let terms: Vec<&str> = q.split_whitespace().filter(|s| !s.is_empty()).collect();
    if terms.is_empty() {
        return items.into_iter().take(max).collect();
    }

    let mut scored: Vec<(i32, usize, Value)> = Vec::new();
    for (idx, it) in items.into_iter().enumerate() {
        let title = norm(it.get("title").and_then(Value::as_str).unwrap_or(""));
        let tags: Vec<String> = it
            .get("tags")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(norm).collect())
            .unwrap_or_default();
        let mut parts = vec![title.clone()];
        for k in [
            "desc",
            "note",
            "category",
            "price",
            "source",
            "url",
            "productUrl",
            "repository",
            "catalog",
            "postText",
        ] {
            if let Some(s) = it.get(k).and_then(Value::as_str) {
                if !s.is_empty() {
                    parts.push(norm(s));
                }
            }
        }
        parts.extend(tags.iter().cloned());
        let hay = parts.join(" ");

        let mut score = 0i32;
        let mut ok = true;
        for term in &terms {
            if let Some(tag_prefix) = term.strip_prefix('#') {
                if tag_prefix.is_empty() || !tags.iter().any(|t| t.starts_with(tag_prefix)) {
                    ok = false;
                    break;
                }
                score += 2;
            } else {
                let stem = stem_ru(term);
                if !hay.contains(&stem) {
                    ok = false;
                    break;
                }
                score += if title.contains(term) {
                    4
                } else if title.contains(&stem) {
                    3
                } else if hay.contains(term) {
                    2
                } else {
                    1
                };
            }
        }
        if ok {
            scored.push((score, idx, it));
        }
    }
    // Higher score first; keep original recency order on ties
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    scored.into_iter().take(max).map(|(_, _, it)| it).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn multiword_stem_and_tag_search() {
        let items = vec![
            json!({ "id": 1, "title": "Шпаргалка по моделям Anthropic", "desc": "Экономия токенов", "tags": ["нейросети", "инструкции"], "category": "Полезное" }),
            json!({ "id": 2, "title": "phon-fw", "desc": "Прошивка для наушников", "tags": ["софт", "github"], "category": "Софт" }),
        ];
        assert_eq!(search_items(items.clone(), "токены anthropic", 5).len(), 1);
        assert_eq!(search_items(items.clone(), "#софт прошивка", 5)[0]["id"], 2);
        assert_eq!(search_items(items.clone(), "cat:софт", 5)[0]["id"], 2);
        assert_eq!(search_items(items, "несуществующее", 5).len(), 0);
    }
}

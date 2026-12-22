use regex::Regex;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::OnceLock;

pub const CATEGORIES: &[&str] = &[
    "Аниме",
    "Манга",
    "Фильмы и сериалы",
    "Книги",
    "Музыка",
    "Товары",
    "Игры",
    "Софт",
    "Полезное",
    "Ссылки",
];

pub fn tags_of(value: Option<&Value>) -> Vec<String> {
    let list: Vec<String> = match value {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(s)) => s
            .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
            .map(str::to_string)
            .collect(),
        _ => Vec::new(),
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in list {
        let s = raw
            .to_lowercase()
            .trim_start_matches('#')
            .trim()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-");
        let len = s.chars().count();
        let valid = (1..=32).contains(&len)
            && s.chars().next().is_some_and(|c| c.is_alphanumeric())
            && s.chars()
                .all(|c| c.is_alphanumeric() || matches!(c, '_' | '+' | '-'));
        if valid && seen.insert(s.clone()) {
            out.push(s);
            if out.len() >= 12 {
                break;
            }
        }
    }
    out
}

fn topic_patterns() -> &'static Vec<(&'static str, Regex)> {
    static PATTERNS: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            ("домены", r"(?i)домен|domain\s+(?:name|registration)"),
            (
                "халява",
                r"(?i)дарит|в подарок|бесплатн.{0,20}(?:домен|кредит|месяц|год|подписк|доступ)|free (?:domain|trial|credit)|раздач",
            ),
            ("промокоды", r"(?i)промо.?код|купон|promo code"),
            ("инструкции", r"(?i)инструкци|пошагов|руководств|tutorial|гайд"),
            ("vps", r"(?i)\bvps\b"),
            ("selfhosted", r"(?i)self[- ]?host|на сво[её]м сервере"),
            ("android", r"(?i)\bandroid\b"),
            ("linux", r"(?i)\blinux\b"),
            ("docker", r"(?i)\bdocker\b"),
            ("конструкторы", r"(?i)конструктор (?:детский|из деталей)|\blego\b"),
            ("фантастика", r"(?i)фантастик|sci-fi"),
            ("комедия", r"(?i)комеди"),
            ("приключения", r"(?i)приключени"),
            ("фэнтези", r"(?i)фэнтези|фентези|fantasy"),
            ("драма", r"(?i)драм[аыу]|драматическ"),
            ("триллер", r"(?i)триллер|thriller"),
            ("история", r"(?i)историческ"),
            ("космос", r"(?i)космическ|космос"),
            ("нейросети", r"(?i)нейросет|языковая модель|\bllm\b"),
            ("перевод", r"(?i)переводчик|машинн.{1,5}перевод"),
            ("vr", r"(?i)\b(?:vr|mr)\b|виртуальн.{1,5}реальност"),
            ("смартфоны", r"(?i)смартфон|smartphone"),
            ("симулятор", r"(?i)симулятор"),
            ("визуальная-новелла", r"(?i)визуальн.{1,5}новелл"),
            ("сладости", r"(?i)пастила|шоколад|конфеты"),
        ]
        .into_iter()
        .map(|(tag, pat)| (tag, Regex::new(pat).unwrap()))
        .collect()
    })
}

fn infer(card: &Value, text: &str, repo: bool) -> (&'static str, &'static str) {
    let raw_cat = card.get("category").and_then(Value::as_str).unwrap_or("");
    let current = CATEGORIES
        .iter()
        .copied()
        .find(|&c| c == raw_cat)
        .unwrap_or("Ссылки");
    let url = card.get("url").and_then(Value::as_str).unwrap_or("");
    let provider = card.get("provider").and_then(Value::as_str).unwrap_or("");

    static STEAM_RE: OnceLock<Regex> = OnceLock::new();
    static KP_RE: OnceLock<Regex> = OnceLock::new();
    static SHOP_RE: OnceLock<Regex> = OnceLock::new();
    static GUIDE_RE: OnceLock<Regex> = OnceLock::new();
    static OFFER_RE: OnceLock<Regex> = OnceLock::new();
    static ONLINE_RE: OnceLock<Regex> = OnceLock::new();
    static SOFT_RE: OnceLock<Regex> = OnceLock::new();
    static PREFIX_RES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();

    if STEAM_RE
        .get_or_init(|| Regex::new(r"(?i)^https?://store\.steampowered\.com/app/\d+").unwrap())
        .is_match(url)
    {
        return (
            if provider == "Steam" && current == "Софт" {
                "Софт"
            } else {
                "Игры"
            },
            "Карточка Steam",
        );
    }
    if KP_RE
        .get_or_init(|| Regex::new(r"(?i)^https?://(?:www\.)?kinopoisk\.ru/(?:film|series)/").unwrap())
        .is_match(url)
    {
        return ("Фильмы и сериалы", "Карточка Кинопоиска");
    }
    if SHOP_RE
        .get_or_init(|| {
            Regex::new(r"(?i)^https?://(?:www\.)?(?:ozon\.(?:ru|kz|by)/product|wildberries\.(?:ru|kz|by)/catalog)/").unwrap()
        })
        .is_match(url)
    {
        return ("Товары", "Карточка товара");
    }

    let guide = GUIDE_RE
        .get_or_init(|| {
            Regex::new(r"(?i)^(?:как\s|гайд|инструкция|подборка|руководство|tutorial|список ресурсов)|пошагов[а-яё]* (?:инструкци|руководств)|подборка (?:сервисов|утилит|программ)|(?:^|\s)(?:гайд по|инструкция по|руководство по|как настроить)").unwrap()
        })
        .is_match(text);
    let offer = OFFER_RE
        .get_or_init(|| {
            Regex::new(r"(?i)промо.?код|скидк[аиу]|купон|бонус.{0,18}(?:регистрац|покупк)|в подарок|дарит|раздач[аи]|бесплатн.{0,30}(?:домен|регистрац|кредит|хостинг)|free (?:domain|credit)|регистрац.{0,15}домен").unwrap()
        })
        .is_match(text);

    if (guide || offer) && matches!(current, "Полезное" | "Ссылки" | "Софт") {
        return (
            "Полезное",
            if guide {
                "Инструкция или подборка"
            } else {
                "Бонус, акция или промокод"
            },
        );
    }
    if !matches!(current, "Ссылки" | "Полезное" | "Софт") {
        return (current, "Тип материала");
    }
    if ONLINE_RE
        .get_or_init(|| {
            Regex::new(r"(?i)(?:онлайн[- ](?:сервис|конвертер|редактор)|сервис для|без установки)").unwrap()
        })
        .is_match(text)
        && !repo
    {
        return ("Полезное", "Онлайн-инструмент");
    }
    if repo
        || SOFT_RE
            .get_or_init(|| {
                Regex::new(r"(?i)утилит[ауы]|приложение для|программа для|open.source (?:tool|app)|командной строки").unwrap()
            })
            .is_match(text)
    {
        return (
            "Софт",
            if repo {
                "Репозиторий проекта"
            } else {
                "Приложение или утилита"
            },
        );
    }
    let prefixes = PREFIX_RES.get_or_init(|| {
        [
            ("Манга", r"(?i)^(?:манга|манхва|маньхуа)\s"),
            ("Аниме", r"(?i)^(?:аниме[: ]|аниме-сериал)"),
            ("Фильмы и сериалы", r"(?i)^(?:фильм|сериал|кинофильм)[: ]"),
            ("Игры", r"(?i)^(?:видеоигра|игра)[: ]"),
            ("Книги", r"(?i)^(?:книга|роман|аудиокнига)[: ]"),
            ("Музыка", r"(?i)^(?:альбом|песня|трек)[: ]"),
        ]
        .into_iter()
        .map(|(cat, pat)| (cat, Regex::new(pat).unwrap()))
        .collect()
    });
    for (cat, re) in prefixes {
        if re.is_match(text) {
            return (cat, "Тип из текста");
        }
    }
    (
        current,
        if current == "Ссылки" {
            "Нет точных признаков другой коллекции"
        } else {
            "По содержанию"
        },
    )
}

pub fn classify(mut card: Value, legacy: bool) -> Value {
    if !card.is_object() {
        return card;
    }
    if legacy && card.get("tags").is_some_and(Value::is_array) {
        return card;
    }
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    static REPO_RE: OnceLock<Regex> = OnceLock::new();

    let joined = ["title", "desc", "postText"]
        .into_iter()
        .filter_map(|k| card.get(k).and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let text = URL_RE
        .get_or_init(|| Regex::new(r"https?://\S+").unwrap())
        .replace_all(&joined, " ")
        .trim()
        .to_string();

    let repo_url = card
        .get("repository")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| card.get("url").and_then(Value::as_str))
        .unwrap_or("");
    let repo = REPO_RE
        .get_or_init(|| Regex::new(r"(?i)^https?://github\.com/[\w.-]+/[\w.-]+").unwrap())
        .is_match(repo_url);

    let (category, reason) = infer(&card, &text, repo);
    let mut hints: Vec<String> = topic_patterns()
        .iter()
        .filter(|(_, re)| re.is_match(&text))
        .map(|(tag, _)| (*tag).to_string())
        .collect();
    if repo {
        hints.push("github".into());
    }
    let steam_src = card
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .or_else(|| card.get("catalog").and_then(Value::as_str))
        .unwrap_or("");
    if category == "Игры" && steam_src.contains("store.steampowered.com") {
        hints.push("steam".into());
    }

    let existing = tags_of(card.get("tags"));
    let mut combined = Vec::new();
    combined.extend(existing.iter().take(3).cloned());
    combined.extend(hints);
    combined.extend(existing);
    let combined_val = json!(combined);
    let tags: Vec<String> = tags_of(Some(&combined_val))
        .into_iter()
        .filter(|t| !CATEGORIES.iter().any(|c| c.to_lowercase() == *t))
        .take(6)
        .collect();

    if let Some(obj) = card.as_object_mut() {
        obj.insert("category".into(), Value::String(category.into()));
        obj.insert("tags".into(), json!(tags));
        obj.insert("reason".into(), Value::String(reason.into()));
    }
    card
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classification_rules_match_node() {
        let repo = "https://github.com/example/project";
        let cases = [
            ("Как настроить Docker на сервере", "Софт", "Полезное", Some(repo), None),
            ("Подборка утилит для Linux", "Ссылки", "Полезное", Some(repo), None),
            ("Промокод на VPS", "Софт", "Полезное", None, None),
            ("Регистрация домена с бонусом", "Ссылки", "Полезное", None, None),
            ("Онлайн-конвертер изображений", "Ссылки", "Полезное", None, None),
            ("Бесплатная утилита для Linux", "Полезное", "Софт", Some(repo), None),
            ("Программа для передачи файлов", "Ссылки", "Софт", None, None),
            ("Как приручить дракона", "Фильмы и сериалы", "Фильмы и сериалы", None, None),
            ("Игра в стиле аниме", "Аниме", "Игры", None, Some("https://store.steampowered.com/app/456/")),
            ("Скидка на смартфон", "Ссылки", "Товары", None, Some("https://ozon.kz/product/abc-123/")),
            ("Просто блог", "Ссылки", "Ссылки", None, None),
            ("Манга Берсерк", "Ссылки", "Манга", None, None),
            ("Альбом музыканта", "Ссылки", "Музыка", None, None),
            ("Книга про Docker", "Ссылки", "Книги", None, None),
            ("Аниме про путешествия", "Ссылки", "Аниме", None, None),
        ];
        for (title, cat, expected, repository, url) in cases {
            let mut card = json!({ "title": title, "category": cat });
            if let Some(r) = repository {
                card["repository"] = json!(r);
            }
            if let Some(u) = url {
                card["url"] = json!(u);
            }
            let res = classify(card, false);
            assert_eq!(res["category"].as_str().unwrap(), expected, "failed on {title}");
        }
    }

    #[test]
    fn tags_and_legacy_override() {
        let deal = classify(
            json!({ "category": "Ссылки", "desc": "Бесплатный домен и промокод на регистрацию" }),
            false,
        );
        assert_eq!(deal["category"], "Полезное");
        assert_eq!(deal["tags"], json!(["домены", "халява", "промокоды"]));
        assert_eq!(
            tags_of(Some(&json!(["#Linux", "linux", "open source", "<x>"]))),
            vec!["linux", "open-source"]
        );
        let manual = classify(json!({ "category": "Ссылки", "tags": [] }), true);
        assert_eq!(manual["category"], "Ссылки");
    }
}

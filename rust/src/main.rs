mod auth;
mod bot;
mod core;
mod db;
mod share;
mod sources;
mod static_files;
mod vault;

use auth::{RateLimiter, derive_password, eq_hash, parse_session_cookie, random_hex, valid_username};
use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, DefaultBodyLimit, State};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::{Engine, engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}};
use bot::BotManager;
use chrono::Utc;
use core::classify::{classify, tags_of};
use core::enrich::{enrich, steam_listing};
use core::recognize::{
    ai_provider, gemini_api_base, openrouter_api_base, recognize, router_error, vertex_api_base,
};
use core::search::search_items;
use db::{Db, User};
use rand::RngCore;
use regex::Regex;
use serde_json::{Map, Value, json};
use share::{expired_page_html, share_page_html};
use sources::covers::covers;
use sources::movie::{film_link, movie};
use sources::page::{category_for, product_from_url, read_page};
use sources::telegram::{telegram_link, telegram_post};
use static_files::{StaticAssets, content_type_for, csp_header, safe_cover};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use url::Url;

const SHARE_TTL_MS: i64 = 7 * 86_400_000;
const SESSION_TTL_MS: i64 = 30 * 86_400_000;
const INVITE_TTL_MS: i64 = 86_400_000;

struct AppState {
    db: Db,
    data_dir: PathBuf,
    assets: StaticAssets,
    http: reqwest::Client,
    limiter: RateLimiter,
    csp: String,
    secure_cookie: bool,
    preview: bool,
    saved_key: Mutex<String>,
    saved_model: Mutex<String>,
    saved_endpoint: Mutex<String>,
    key_version: Mutex<u64>,
    env_key: String,
    env_model: String,
    unreadable: Mutex<bool>,
    last_origin: Mutex<String>,
    public_url_env: String,
    bot: OnceLock<BotManager>,
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }
    fn with(status: StatusCode, msg: impl Into<String>) -> Self {
        Self {
            status,
            message: msg.into(),
        }
    }
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn current_key(state: &AppState, user: Option<&User>) -> String {
    if user.is_some_and(|u| u.id == 1) {
        let saved = state.saved_key.lock().unwrap().clone();
        if !saved.is_empty() {
            return saved;
        }
        return state.env_key.clone();
    }
    String::new()
}

fn current_model(state: &AppState, user: Option<&User>) -> String {
    if user.is_some_and(|u| u.id == 1) {
        let saved = state.saved_model.lock().unwrap().clone();
        if !saved.is_empty() {
            return saved;
        }
        return state.env_model.clone();
    }
    String::new()
}

fn current_endpoint(state: &AppState, user: Option<&User>) -> String {
    if user.is_some_and(|u| u.id == 1) {
        return state.saved_endpoint.lock().unwrap().clone();
    }
    String::new()
}

fn base_headers(res: &mut Response, csp: &str) {
    let h = res.headers_mut();
    h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    if let Ok(v) = HeaderValue::from_str(csp) {
        h.insert(header::CONTENT_SECURITY_POLICY, v);
    }
    if !h.contains_key(header::CACHE_CONTROL) {
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
}

fn json_res(status: StatusCode, body: Value, csp: &str) -> Response {
    let mut res = (status, body.to_string()).into_response();
    res.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    base_headers(&mut res, csp);
    res
}

fn decode_screenshot(value: &str) -> Result<Vec<u8>, ApiError> {
    let Some(b64) = value.strip_prefix("data:image/jpeg;base64,") else {
        return Err(ApiError::bad("Нужен JPEG до 1 МБ"));
    };
    if value.len() > 1_400_000 {
        return Err(ApiError::bad("Нужен JPEG до 1 МБ"));
    }
    let bytes = STANDARD
        .decode(b64)
        .map_err(|_| ApiError::bad("Нужен JPEG до 1 МБ"))?;
    if bytes.len() < 32 || bytes[0] != 255 || bytes[1] != 216 {
        return Err(ApiError::bad("Некорректное изображение"));
    }
    let eoi = bytes
        .windows(2)
        .rposition(|w| w == [255, 217])
        .ok_or_else(|| ApiError::bad("Некорректное изображение"))?;
    if eoi < 30 || bytes.len() - eoi > 64 {
        return Err(ApiError::bad("Некорректное изображение"));
    }
    Ok(bytes[..eoi + 2].to_vec())
}

fn clamp_str(v: Option<&Value>, max: usize) -> String {
    v.and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(max)
        .collect()
}

fn save_item(db: &Db, body: &Value, user: &User) -> Result<i64, ApiError> {
    let mut item = Map::new();
    item.insert("tags".into(), json!(tags_of(body.get("tags"))));
    for key in [
        "title",
        "desc",
        "source",
        "url",
        "productUrl",
        "note",
        "category",
        "state",
        "postText",
        "repository",
        "meta",
        "catalog",
    ] {
        let max = if key == "title" { 180 } else { 16_000 };
        item.insert(key.into(), Value::String(clamp_str(body.get(key), max)));
    }
    if item
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .is_empty()
    {
        return Err(ApiError::bad("Введи название"));
    }
    let is_product = item.get("category").and_then(Value::as_str) == Some("Товары");
    let price = if is_product {
        clamp_str(body.get("price"), 40).trim().to_string()
    } else {
        String::new()
    };
    item.insert("price".into(), Value::String(price));
    item.insert(
        "fav".into(),
        Value::Bool(body.get("fav").and_then(Value::as_bool).unwrap_or(false)),
    );
    let cover = safe_cover(body.get("cover").and_then(Value::as_str).unwrap_or(""));
    let provider = if cover.is_empty() {
        String::new()
    } else {
        clamp_str(body.get("provider"), 50)
    };
    item.insert("cover".into(), Value::String(cover));
    item.insert("provider".into(), Value::String(provider));

    let shot_action: Option<Option<Vec<u8>>> = match body.get("shot") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(s)) => Some(Some(decode_screenshot(s)?)),
        Some(_) => return Err(ApiError::bad("Нужен JPEG до 1 МБ")),
    };
    let json_text = Value::Object(item).to_string();
    let existing_id = body.get("id").and_then(Value::as_i64).filter(|&id| id > 0);
    let shot_ref = shot_action.as_ref().map(|o| o.as_deref());
    match db.save_item(user.id, existing_id, &json_text, shot_ref) {
        Ok(Some(id)) => Ok(id),
        Ok(None) => Err(ApiError::with(StatusCode::NOT_FOUND, "Нет записи")),
        Err(_) => Err(ApiError::with(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Не удалось сохранить запись",
        )),
    }
}

fn create_share_link(state: &AppState, uid: i64, item_id: i64) -> Result<(String, i64, String), ApiError> {
    let mut raw = [0u8; 18];
    rand::thread_rng().fill_bytes(&mut raw);
    let tok = URL_SAFE_NO_PAD.encode(raw);
    let now = now_ms();
    let expires = now + SHARE_TTL_MS;
    let created = state
        .db
        .create_share(uid, item_id, &tok, now, expires)
        .map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
    if !created {
        return Err(ApiError::with(StatusCode::NOT_FOUND, "Нет записи"));
    }
    let origin = state.last_origin.lock().unwrap().clone();
    let full = if origin.is_empty() {
        format!("/s/{tok}")
    } else {
        format!("{origin}/s/{tok}")
    };
    Ok((tok, expires, full))
}

fn remember_origin(state: &AppState, headers: &HeaderMap) {
    if !state.public_url_env.is_empty() {
        return;
    }
    if let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) {
        if (origin.starts_with("http://") || origin.starts_with("https://")) && !origin.contains(' ') {
            *state.last_origin.lock().unwrap() = origin.trim_end_matches('/').to_string();
            return;
        }
    }
    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get(header::HOST))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .unwrap_or("");
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .unwrap_or(if state.secure_cookie { "https" } else { "http" });
    if !host.is_empty()
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | ':' | '-'))
    {
        *state.last_origin.lock().unwrap() = format!("{proto}://{host}");
    }
}

async fn fetch_github_readme(client: &reqwest::Client, repo: &str) -> Result<String, &'static str> {
    let mut res = client
        .get(format!("https://api.github.com/repos/{repo}/readme"))
        .header("Accept", "application/vnd.github.raw+json")
        .header("User-Agent", "shellF-library")
        .timeout(Duration::from_secs(7))
        .send()
        .await
        .map_err(|_| "github")?;
    if !res.status().is_success() {
        return Err("github");
    }
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "github")? {
        let take = chunk.len().min(12_000 - buf.len());
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= 12_000 {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).chars().take(12_000).collect())
}

struct ProbeResult {
    status: u16,
    ok: bool,
    info: Option<Value>,
    valid: bool,
}

async fn probe_key(
    client: &reqwest::Client,
    candidate: &str,
    target_provider: &str,
    check_model: &str,
) -> Result<ProbeResult, reqwest::Error> {
    let resp = if target_provider == "vertex" {
        let encoded: String = url::form_urlencoded::byte_serialize(check_model.as_bytes()).collect();
        let url = format!("{}/models/{encoded}:countTokens", vertex_api_base());
        client
            .post(&url)
            .header("x-goog-api-key", candidate)
            .header("Content-Type", "application/json")
            .json(&json!({ "contents": [{ "role": "user", "parts": [{ "text": "ping" }] }] }))
            .timeout(Duration::from_secs(10))
            .send()
            .await?
    } else if target_provider == "gemini" {
        let url = format!("{}/models?pageSize=1", gemini_api_base());
        client
            .get(&url)
            .header("x-goog-api-key", candidate)
            .timeout(Duration::from_secs(10))
            .send()
            .await?
    } else {
        let url = format!("{}/key", openrouter_api_base());
        client
            .get(&url)
            .header("Authorization", format!("Bearer {candidate}"))
            .timeout(Duration::from_secs(10))
            .send()
            .await?
    };
    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let info: Option<Value> = resp.json().await.ok();
    let valid = if !ok {
        false
    } else if target_provider == "vertex" {
        info.as_ref()
            .and_then(|v| v.get("totalTokens"))
            .and_then(Value::as_i64)
            .is_some()
    } else if target_provider == "gemini" {
        info.as_ref()
            .and_then(|v| v.get("models"))
            .and_then(Value::as_array)
            .is_some()
    } else {
        info.as_ref().and_then(|v| v.get("data")).is_some()
    };
    Ok(ProbeResult {
        status,
        ok,
        info,
        valid,
    })
}

async fn configure_router(state: &AppState, body: &Value, user: Option<&User>) -> Result<Value, ApiError> {
    if !user.is_some_and(|u| u.id == 1) {
        return Err(ApiError::with(StatusCode::FORBIDDEN, "Только для владельца"));
    }
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    if action == "model" {
        let m = body
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if !m.is_empty()
            && (!(2..=120).contains(&m.len())
                || !m
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'/' | b'-')))
        {
            return Err(ApiError::bad("Проверь формат названия модели"));
        }
        if !m.is_empty() {
            let _ = state.db.set_setting("ai_model", &m);
        } else {
            let _ = state.db.delete_setting("ai_model");
        }
        *state.saved_model.lock().unwrap() = m;
        let ck = current_key(state, user);
        let ce = current_endpoint(state, user);
        return Ok(json!({
            "configured": !ck.is_empty(),
            "provider": ai_provider(&ck, &ce),
            "model": current_model(state, user),
        }));
    }
    if action == "remove" {
        *state.key_version.lock().unwrap() += 1;
        let _ = state.db.delete_router_secret();
        let _ = state.db.delete_setting("ai_endpoint");
        *state.unreadable.lock().unwrap() = false;
        state.saved_key.lock().unwrap().clear();
        state.saved_endpoint.lock().unwrap().clear();
        return Ok(json!({
            "configured": !state.env_key.is_empty(),
            "provider": ai_provider(&state.env_key, ""),
            "model": current_model(state, user),
        }));
    }
    if !state.limiter.check("router-check", 8, now_ms()) {
        return Err(ApiError::with(
            StatusCode::TOO_MANY_REQUESTS,
            "Слишком много запросов. Попробуй через минуту.",
        ));
    }
    let candidate = if action == "check" {
        current_key(state, user)
    } else {
        body.get("key")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let check_ep = if action == "check" {
        current_endpoint(state, user)
    } else {
        String::new()
    };
    let mut provider = ai_provider(&candidate, &check_ep);
    if provider.is_empty() {
        return Err(ApiError::bad(
            "Проверь формат ключа (AIza… / AQ.… для Gemini или sk-or-… для OpenRouter)",
        ));
    }
    let cur_model = current_model(state, user);
    let check_model = if cur_model.is_empty() {
        "gemini-3.5-flash-lite".to_string()
    } else {
        cur_model.clone()
    };
    let ver = {
        let mut v = state.key_version.lock().unwrap();
        *v += 1;
        *v
    };
    let net_err = |p: &str| {
        ApiError::with(
            StatusCode::SERVICE_UNAVAILABLE,
            if p == "gemini" || p == "vertex" {
                "Не удалось связаться с Google AI. Проверь соединение."
            } else {
                "Не удалось связаться с OpenRouter. Проверь соединение."
            },
        )
    };
    let mut result = probe_key(&state.http, &candidate, provider, &check_model)
        .await
        .map_err(|_| net_err(provider))?;
    if !result.valid
        && candidate.starts_with("AQ.")
        && matches!(result.status, 400 | 401 | 403)
    {
        let alt = if provider == "gemini" { "vertex" } else { "gemini" };
        let retry = probe_key(&state.http, &candidate, alt, &check_model)
            .await
            .map_err(|_| net_err(alt))?;
        if retry.valid {
            result = retry;
            provider = alt;
        }
    }
    if !result.ok {
        let base_msg = router_error(result.status, provider);
        let detail = result
            .info
            .as_ref()
            .and_then(|v| v.pointer("/error/message"))
            .and_then(Value::as_str)
            .filter(|s| s.chars().count() < 180);
        let msg = match detail {
            Some(d) => format!("{base_msg} · {d}"),
            None => base_msg.to_string(),
        };
        return Err(ApiError::bad(msg));
    }
    let cur_ver = *state.key_version.lock().unwrap();
    if !result.valid || ver != cur_ver {
        return Err(ApiError::bad("Проверка отменена. Повтори попытку."));
    }
    if action != "check" {
        let sealed = vault::protect_key(&candidate, &state.data_dir).map_err(|_| {
            ApiError::with(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Не удалось сохранить ключ на сервере. Проверь доступ к хранилищу.",
            )
        })?;
        state.db.set_router_secret(&sealed).map_err(|_| {
            ApiError::with(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Не удалось сохранить ключ на сервере. Проверь доступ к хранилищу.",
            )
        })?;
        if provider == "vertex" || provider == "gemini" {
            let _ = state.db.set_setting("ai_endpoint", provider);
            *state.saved_endpoint.lock().unwrap() = provider.to_string();
        } else {
            let _ = state.db.delete_setting("ai_endpoint");
            state.saved_endpoint.lock().unwrap().clear();
        }
        *state.saved_key.lock().unwrap() = candidate;
        *state.unreadable.lock().unwrap() = false;
    }
    let left = if provider == "openrouter" {
        result
            .info
            .as_ref()
            .and_then(|v| v.pointer("/data/free_model_daily_requests/remaining"))
            .and_then(Value::as_i64)
    } else {
        None
    };
    Ok(json!({
        "configured": true,
        "provider": provider,
        "model": current_model(state, user),
        "remaining": left,
    }))
}

async fn analyze_card(state: &AppState, body: &Value, user: Option<&User>) -> Result<Value, ApiError> {
    let cat = body.get("category").and_then(Value::as_str).unwrap_or("");
    if user.is_some() && matches!(cat, "Аниме" | "Манга") {
        if let Some(ct) = body.get("catalogTitle").and_then(Value::as_str) {
            return Ok(json!({
                "title": ct.trim().chars().take(130).collect::<String>(),
                "category": cat,
                "status": "Поиск по названию"
            }));
        }
    }
    let ai = body.get("ai").and_then(Value::as_bool).unwrap_or(false);
    let key = current_key(state, user);
    if ai && key.is_empty() {
        return Err(ApiError::bad("Сначала подключи OpenRouter в настройках"));
    }
    let mut image = String::new();
    if ai && !key.is_empty() {
        if let Some(u) = user {
            if let Some(shot) = body.get("shot").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                decode_screenshot(shot)?;
                image = shot.to_string();
            } else if let Some(sid) = body.get("shotId").and_then(Value::as_i64) {
                let jpeg = state
                    .db
                    .own_shot(u.id, sid)
                    .ok()
                    .flatten()
                    .ok_or_else(|| ApiError::with(StatusCode::NOT_FOUND, "Скриншот не найден"))?;
                image = format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg));
            }
        }
    }

    let original: String = body
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .chars()
        .take(16_000)
        .collect();

    static PRIV_TG: OnceLock<Regex> = OnceLock::new();
    let priv_re = PRIV_TG.get_or_init(|| {
        Regex::new(r"(?i)(?:https?://)?(?:t\.me|telegram\.me)/(?:c/\d+/\d+|joinchat/[\w-]+|\+[\w-]+)[^\s<>]*").unwrap()
    });
    let private_link = priv_re.find(&original).map(|m| m.as_str().to_string());
    let supplied = if private_link.is_some() {
        priv_re.replace_all(&original, "").trim().to_string()
    } else {
        original.clone()
    };
    if private_link.is_some() && supplied.is_empty() && image.is_empty() {
        return Ok(json!({
            "status": "Закрытый Telegram. Ссылка остаётся в форме. Добавь ниже текст поста или приложи скриншот и нажми «Разобрать». Можно сохранить только ссылку во входящие."
        }));
    }
    if private_link.is_none() && film_link(&original).is_some() {
        return Ok(match movie(&state.http, &original, "").await {
            Ok(Some(m)) => m,
            Ok(None) => json!({
                "category": "Фильмы и сериалы",
                "status": "Нет записи для этого ID. Введи название и нажми «Найти фильм»."
            }),
            Err(_) => json!({
                "category": "Фильмы и сериалы",
                "status": "Каталог временно недоступен. Повтори поиск позже."
            }),
        });
    }

    let mut telegram: Option<Value> = None;
    static ANY_TG: OnceLock<Regex> = OnceLock::new();
    if private_link.is_none() && telegram_link(&original).is_some() {
        telegram = telegram_post(&state.http, &original).await.ok().flatten();
        if telegram.is_none() {
            return Ok(json!({ "status": "Пост Telegram недоступен или без текста. Вставь текст или скриншот." }));
        }
    } else if private_link.is_none()
        && ANY_TG
            .get_or_init(|| Regex::new(r"(?i)^(?:https?://)?(?:t\.me|telegram\.me)/").unwrap())
            .is_match(&original)
    {
        return Ok(json!({ "status": "Нужна ссылка на публичный пост. Для закрытого чата вставь текст или скриншот." }));
    }

    let mut post = telegram
        .as_ref()
        .and_then(|t| t.get("text").and_then(Value::as_str))
        .map(str::to_string)
        .unwrap_or_else(|| supplied.clone());
    let mut extra = Map::new();
    if let Some(ref t) = telegram {
        if let Some(p) = t.get("preview") {
            extra.insert("preview".into(), p.clone());
        }
        let r = t.get("repo").and_then(Value::as_str).unwrap_or("");
        extra.insert(
            "repository".into(),
            Value::String(if r.is_empty() { String::new() } else { format!("https://github.com/{r}") }),
        );
        extra.insert("postText".into(), Value::String(post.clone()));
        extra.insert("provider".into(), Value::String("Telegram".into()));
    }

    static GH_RE: OnceLock<Regex> = OnceLock::new();
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let repo = telegram
        .as_ref()
        .and_then(|t| t.get("repo").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            GH_RE
                .get_or_init(|| Regex::new(r"(?i)(?:^|\s|\()(?:https?://)?github\.com/([\w.-]+/[\w.-]+)").unwrap())
                .captures(&post)
                .map(|c| {
                    c[1].trim_end_matches(|ch| ch == '.' || ch == ',')
                        .trim_end_matches(".git")
                        .to_string()
                })
        })
        .unwrap_or_default();

    let url = if let Some(ref pl) = private_link {
        static TG_NORM: OnceLock<Regex> = OnceLock::new();
        TG_NORM
            .get_or_init(|| Regex::new(r"(?i)^(?:https?://)?(?:t\.me|telegram\.me)/").unwrap())
            .replace(pl, "https://t.me/")
            .to_string()
    } else if let Some(u) = telegram.as_ref().and_then(|t| t.get("url").and_then(Value::as_str)) {
        u.to_string()
    } else if !repo.is_empty() {
        format!("https://github.com/{repo}")
    } else {
        URL_RE
            .get_or_init(|| Regex::new(r"(?i)https?://[^\s<>]+").unwrap())
            .find(&post)
            .map(|m| m.as_str().to_string())
            .unwrap_or_default()
    };

    let mut page: Option<Value> = None;
    let mut from_address = false;
    static SINGLE_URL: OnceLock<Regex> = OnceLock::new();
    static SHIKI_URL: OnceLock<Regex> = OnceLock::new();
    if user.is_some()
        && private_link.is_none()
        && telegram.is_none()
        && repo.is_empty()
        && SINGLE_URL
            .get_or_init(|| Regex::new(r"(?i)^https?://\S+$").unwrap())
            .is_match(&original)
    {
        if SHIKI_URL
            .get_or_init(|| Regex::new(r"(?i)^https://(?:www\.)?shikimori\.(?:one|io|me|org)/(?:animes|mangas)/[a-z]?\d+").unwrap())
            .is_match(&original)
        {
            return Ok(json!({ "url": url, "status": "Поиск по ID" }));
        }
        let listing = product_from_url(&original);
        if let Some(steam) = steam_listing(&state.http, &original).await {
            let sdesc = steam.get("desc").and_then(Value::as_str).unwrap_or("");
            let has_ru = sdesc.chars().any(|c| ('а'..='я').contains(&c) || ('А'..='Я').contains(&c));
            if let Some(obj) = steam.as_object() {
                for (k, v) in obj {
                    extra.insert(k.clone(), v.clone());
                }
            }
            page = Some(steam.clone());
            if !ai || sdesc.is_empty() || has_ru {
                let mut out = steam;
                out["url"] = Value::String(url);
                out["status"] = Value::String("Карточка Steam".into());
                return Ok(out);
            }
        }
        if page.is_none() {
            match read_page(&original).await {
                Ok(p) => page = Some(p),
                Err(_) if listing.is_none() => {
                    let cat = Url::parse(&original)
                        .ok()
                        .and_then(|u| u.host_str().map(category_for))
                        .unwrap_or("Ссылки");
                    if image.is_empty() {
                        return Ok(json!({
                            "url": url,
                            "category": cat,
                            "status": "Не удалось прочитать страницу. Вставь скриншот или текст."
                        }));
                    }
                    post.clear();
                }
                Err(_) => {}
            }
        }
        if let Some(ref l) = listing {
            static BLOCKED_OZON: OnceLock<Regex> = OnceLock::new();
            let pt = page
                .as_ref()
                .and_then(|p| p.get("title").and_then(Value::as_str))
                .unwrap_or("");
            if pt.is_empty()
                || BLOCKED_OZON
                    .get_or_init(|| Regex::new(r"(?i)доступ ограничен|проверка браузера|вы не робот|^ozon(?:\s|$)|подождите").unwrap())
                    .is_match(pt)
            {
                page = Some(l.clone());
                from_address = true;
                if let Some(q) = l.get("query") {
                    extra.insert("coverQuery".into(), q.clone());
                }
            }
        }
        if let Some(ref p) = page {
            if let Some(c) = p.get("category") {
                extra.insert("category".into(), c.clone());
            }
            let pt = p.get("title").and_then(Value::as_str).unwrap_or("");
            let pd = p.get("desc").and_then(Value::as_str).unwrap_or("");
            post = [pt, pd]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
        }
    }

    let mut status_parts: Vec<String> = if telegram.is_some() {
        vec!["Пост Telegram загружен".into()]
    } else if from_address {
        vec!["Название из ссылки Ozon · проверь транслитерацию".into()]
    } else if page.is_some() {
        vec!["Страница загружена".into()]
    } else {
        Vec::new()
    };

    let mut readme = String::new();
    if (telegram.is_none() || ai)
        && !repo.is_empty()
        && repo.split('/').all(|seg| !seg.is_empty() && seg.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-')))
    {
        match fetch_github_readme(&state.http, &repo).await {
            Ok(doc) => {
                readme = doc;
                status_parts.push("README загружен".into());
            }
            Err(_) => status_parts.push("README недоступен".into()),
        }
    }

    static CLEAN_RE: OnceLock<Regex> = OnceLock::new();
    let clean = |s: &str| -> String {
        let stripped = CLEAN_RE
            .get_or_init(|| Regex::new(r"<[^>]*>|!\[.*?\]\(.*?\)|https?://\S+").unwrap())
            .replace_all(s, " ");
        stripped
            .chars()
            .filter(|c| !matches!(c, '#' | '*' | '_' | '|' | '`' | '>'))
            .collect::<String>()
            .trim()
            .to_string()
    };

    let desc = if let Some(ref t) = telegram {
        t.get("desc").and_then(Value::as_str).unwrap_or("").to_string()
    } else {
        readme
            .split('\n')
            .map(clean)
            .find(|x| x.chars().count() > 45 && !x.starts_with('['))
            .unwrap_or_else(|| clean(&post))
    };

    let mut diagnostics: Option<Vec<Value>> = None;
    if ai && !key.is_empty() && (!desc.is_empty() || !readme.is_empty() || !image.is_empty()) {
        let prompt_post = if from_address {
            format!("Название товара из адреса магазина в транслитерации. Восстанови русский текст, сохрани бренд, серию и номер модели. В описании укажи только сведения из названия. {post}")
        } else {
            post.clone()
        };
        let model = current_model(state, user);
        let endpoint = current_endpoint(state, user);
        let key_check = key.clone();
        let res = recognize(
            &state.http,
            &prompt_post,
            &readme,
            &image,
            &key,
            &model,
            &endpoint,
            || current_key(state, user) == key_check,
        )
        .await;
        if let Some(card) = res.card {
            let ai_name = if matches!(ai_provider(&key, &endpoint), "gemini" | "vertex") {
                "Gemini"
            } else {
                "OpenRouter"
            };
            let mut out = Map::new();
            for (k, v) in extra {
                out.insert(k, v);
            }
            if let Some(cobj) = card.as_object() {
                for (k, v) in cobj {
                    out.insert(k.clone(), v.clone());
                }
            }
            if let Some(pcat) = page
                .as_ref()
                .and_then(|p| p.get("category").and_then(Value::as_str))
                .filter(|&c| c != "Ссылки")
            {
                out.insert("category".into(), Value::String(pcat.into()));
            }
            let is_steam = page.as_ref().and_then(|p| p.get("provider").and_then(Value::as_str)) == Some("Steam");
            if is_steam {
                if let Some(pt) = page.as_ref().and_then(|p| p.get("title")) {
                    out.insert("title".into(), pt.clone());
                }
            } else if original.to_lowercase().starts_with("https://github.com/") && !repo.is_empty() {
                if let Some(slug) = repo.split('/').nth(1) {
                    out.insert("title".into(), Value::String(slug.into()));
                }
            }
            out.insert("url".into(), Value::String(url));
            let st = if is_steam {
                format!("Steam · перевод {ai_name}")
            } else if from_address {
                "По названию из ссылки · проверь модель и описание".to_string()
            } else if res.diagnostics.len() > 1 {
                format!("Описание от {ai_name} со второй попытки")
            } else {
                format!("Описание от {ai_name}")
            };
            out.insert("diagnostics".into(), Value::Array(res.diagnostics));
            out.insert("status".into(), Value::String(st));
            return Ok(Value::Object(out));
        }
        let last_issue = res
            .diagnostics
            .last()
            .and_then(|d| d.get("issue").and_then(Value::as_str))
            .unwrap_or("Разбор отменён")
            .to_string();
        status_parts.push(last_issue);
        diagnostics = Some(res.diagnostics);
    }

    let title = page
        .as_ref()
        .and_then(|p| p.get("title").and_then(Value::as_str))
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            telegram
                .as_ref()
                .and_then(|t| t.get("title").and_then(Value::as_str))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| repo.split('/').nth(1).map(str::to_string))
        .unwrap_or_else(|| clean(&post).split('\n').next().unwrap_or("").chars().take(65).collect());

    let final_desc: String = page
        .as_ref()
        .and_then(|p| p.get("desc").and_then(Value::as_str))
        .unwrap_or(&desc)
        .chars()
        .take(550)
        .collect();

    let tail = if page.is_some() && final_desc.is_empty() {
        "Только название"
    } else if !desc.is_empty() {
        "Выдержка без ИИ"
    } else if telegram.is_some() {
        "Только медиа, без текста"
    } else {
        "Добавь описание вручную"
    };
    status_parts.push(tail.into());

    let mut out = extra;
    out.insert("title".into(), Value::String(title));
    out.insert("desc".into(), Value::String(final_desc));
    out.insert("url".into(), Value::String(url));
    if let Some(d) = diagnostics {
        out.insert("diagnostics".into(), Value::Array(d));
    }
    out.insert("status".into(), Value::String(status_parts.join(" · ")));
    Ok(Value::Object(out))
}

fn handle_get(state: &AppState, path: &str, query: &str, user: Option<&User>) -> Response {
    if let Some(id_str) = path.strip_prefix("/shot/") {
        if !id_str.is_empty() && id_str.chars().all(|c| c.is_ascii_digit()) {
            let jpeg = user
                .and_then(|u| id_str.parse::<i64>().ok().map(|id| (u.id, id)))
                .and_then(|(uid, id)| state.db.own_shot(uid, id).ok().flatten());
            let Some(bytes) = jpeg else {
                return json_res(StatusCode::NOT_FOUND, json!({ "error": "Нет изображения" }), &state.csp);
            };
            let mut res = (StatusCode::OK, bytes).into_response();
            let h = res.headers_mut();
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
            h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
            h.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
            base_headers(&mut res, &state.csp);
            return res;
        }
    }

    if let Some(rest) = path.strip_prefix("/s/") {
        let (tok, is_shot) = match rest.strip_suffix("/shot") {
            Some(t) => (t, true),
            None => (rest, false),
        };
        let valid_tok = (16..=64).contains(&tok.len())
            && tok.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'));
        if valid_tok {
            let row = state.db.get_share(tok, now_ms()).ok().flatten();
            let Some(row) = row else {
                if is_shot {
                    return json_res(StatusCode::NOT_FOUND, json!({ "error": "Нет изображения" }), &state.csp);
                }
                let mut res = (StatusCode::NOT_FOUND, expired_page_html()).into_response();
                res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
                base_headers(&mut res, &state.csp);
                return res;
            };
            if is_shot {
                let Some(bytes) = state.db.shot_by_item(row.item_id).ok().flatten() else {
                    return json_res(StatusCode::NOT_FOUND, json!({ "error": "Нет изображения" }), &state.csp);
                };
                let mut res = (StatusCode::OK, bytes).into_response();
                let h = res.headers_mut();
                h.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg"));
                h.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
                h.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
                base_headers(&mut res, &state.csp);
                return res;
            }
            let item = classify(serde_json::from_str(&row.body).unwrap_or(json!({})), true);
            let html = share_page_html(&item, tok, row.attached, row.expires);
            let mut res = (StatusCode::OK, html).into_response();
            res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
            base_headers(&mut res, &state.csp);
            return res;
        }
    }

    if let Some(file_path) = state.assets.ocr_files.get(path) {
        if let Ok(bytes) = std::fs::read(file_path) {
            let mut res = (StatusCode::OK, bytes).into_response();
            let h = res.headers_mut();
            let ct = if path.ends_with(".js") { "text/javascript" } else { "application/octet-stream" };
            h.insert(header::CONTENT_TYPE, HeaderValue::from_static(ct));
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("private,max-age=86400"));
            if path == "/ocr/worker.js" {
                h.insert(
                    header::CONTENT_SECURITY_POLICY,
                    HeaderValue::from_static("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data:"),
                );
            } else if let Ok(v) = HeaderValue::from_str(&state.csp) {
                h.insert(header::CONTENT_SECURITY_POLICY, v);
            }
            h.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
            return res;
        }
    }

    let target = if path == "/" { "/index.html" } else { path };
    if let Some(bytes) = state.assets.get_public(target) {
        let mut res = (StatusCode::OK, bytes).into_response();
        let h = res.headers_mut();
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type_for(target)));
        let cache = if target == "/index.html" {
            "no-store"
        } else if (target.ends_with(".css") || target.ends_with(".js")) && !state.assets.preview && query.contains("v=") {
            "public,max-age=31536000,immutable"
        } else if target.ends_with(".css") || target.ends_with(".js") {
            "no-cache"
        } else {
            "private,max-age=3600"
        };
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        base_headers(&mut res, &state.csp);
        return res;
    }

    json_res(StatusCode::NOT_FOUND, json!({ "error": "Нет страницы" }), &state.csp)
}

async fn handle_post(
    state: &AppState,
    path: &str,
    headers: &HeaderMap,
    remote: SocketAddr,
    session: &str,
    user: Option<&User>,
    raw_body: Bytes,
) -> Result<Response, ApiError> {
    if path == "/share" {
        let mut res = StatusCode::SEE_OTHER.into_response();
        res.headers_mut().insert(header::LOCATION, HeaderValue::from_static("/#share-error"));
        base_headers(&mut res, &state.csp);
        return Ok(res);
    }

    let ct = headers.get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let sec_fetch = headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()).unwrap_or("");
    if ct != "application/json" || sec_fetch == "cross-site" {
        return Err(ApiError::with(StatusCode::FORBIDDEN, "Запрос отклонён"));
    }

    let max_body = if user.is_some() && matches!(path, "/save" | "/analyze") {
        1_600_000
    } else {
        128_000
    };
    if raw_body.len() > max_body {
        return Err(ApiError::bad("Запись слишком большая"));
    }
    let body: Value = serde_json::from_slice(&raw_body).map_err(|_| ApiError::bad("Неверный JSON"))?;

    match path {
        "/bot" => {
            if !user.is_some_and(|u| u.id == 1) {
                return Err(ApiError::with(StatusCode::FORBIDDEN, "Только владелец"));
            }
            if !state.limiter.check("bot-settings", 10, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let bot = state.bot.get().ok_or_else(|| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Бот не готов"))?;
            let res = bot.configure(&body).await.map_err(ApiError::bad)?;
            Ok(json_res(StatusCode::OK, res, &state.csp))
        }
        "/router" => {
            let res = configure_router(state, &body, user).await?;
            Ok(json_res(StatusCode::OK, res, &state.csp))
        }
        "/state" => {
            let setup = !state.db.owner_exists().map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
            let is_owner = user.is_some_and(|u| u.id == 1);
            let saved = !state.saved_key.lock().unwrap().is_empty();
            let ai = is_owner && (saved || !state.env_key.is_empty());
            let unreadable = is_owner && *state.unreadable.lock().unwrap();
            let items: Vec<Value> = match user {
                Some(u) => state
                    .db
                    .list_items(u.id)
                    .map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?
                    .into_iter()
                    .map(|r| {
                        let mut v = classify(serde_json::from_str(&r.body).unwrap_or(json!({})), true);
                        if let Some(obj) = v.as_object_mut() {
                            obj.insert("id".into(), json!(r.id));
                            obj.insert("attached".into(), json!(r.attached));
                        }
                        v
                    })
                    .collect(),
                None => Vec::new(),
            };
            let cur_key = current_key(state, user);
            let cur_ep = current_endpoint(state, user);
            let mut payload = json!({
                "setup": setup,
                "ai": ai,
                "aiProvider": ai_provider(&cur_key, &cur_ep),
                "aiModel": current_model(state, user),
                "saved": is_owner && saved,
                "unreadable": unreadable,
                "items": items,
            });
            if let Some(u) = user {
                payload["user"] = json!({ "id": u.id, "name": u.name });
            }
            if is_owner {
                if let Some(bot) = state.bot.get() {
                    payload["bot"] = bot.state();
                }
            }
            Ok(json_res(StatusCode::OK, payload, &state.csp))
        }
        "/login" | "/register" => {
            if !state.limiter.check(&format!("auth:{}", remote.ip()), 15, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let name = body.get("name").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
            let pass = body.get("pass").and_then(Value::as_str).unwrap_or("");
            if !valid_username(&name) || pass.len() < 10 || pass.len() > 256 {
                return Err(ApiError::bad("Логин от 2 до 32 символов, пароль от 10 до 256."));
            }
            let old = state.db.user_by_name(&name).map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
            let salt = old.as_ref().map(|u| u.salt.clone()).unwrap_or_else(|| random_hex(24));
            let pass_owned = pass.to_string();
            let salt_task = salt.clone();
            let hash = tokio::task::spawn_blocking(move || derive_password(&pass_owned, &salt_task))
                .await
                .map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка хеширования"))?
                .map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка хеширования"))?;
            let now = now_ms();
            let uid = if path == "/register" {
                let code = body.get("code").and_then(Value::as_str).unwrap_or("");
                match state.db.register_user(&name, &salt, &hash, code, now).map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))? {
                    Ok(id) => id,
                    Err(msg) => return Err(ApiError::bad(msg)),
                }
            } else {
                match old {
                    Some(rec) if eq_hash(&rec.hash, &hash) => rec.id,
                    _ => return Err(ApiError::bad("Неверный логин или пароль")),
                }
            };
            let sid = random_hex(24);
            state.db.create_session(session, &sid, uid, now, now + SESSION_TTL_MS).map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
            let mut res = json_res(StatusCode::OK, json!({}), &state.csp);
            let cookie = format!(
                "polka={sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000{}",
                if state.secure_cookie { "; Secure" } else { "" }
            );
            if let Ok(v) = HeaderValue::from_str(&cookie) {
                res.headers_mut().insert(header::SET_COOKIE, v);
            }
            Ok(res)
        }
        "/movie" if user.is_some() || state.preview => {
            if !state.limiter.check("movie", 20, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let src = body.get("source").and_then(Value::as_str).unwrap_or("");
            let ttl = body.get("title").and_then(Value::as_str).unwrap_or("");
            let res = movie(&state.http, src, ttl)
                .await
                .map_err(|_| ApiError::with(StatusCode::SERVICE_UNAVAILABLE, "Не удалось получить данные фильма. Попробуй ещё раз."))?;
            let out = res
                .map(|m| classify(m, false))
                .unwrap_or_else(|| json!({ "status": "Фильм не найден. Уточни название или вставь ссылку Кинопоиска." }));
            Ok(json_res(StatusCode::OK, out, &state.csp))
        }
        "/covers" if user.is_some() || state.preview => {
            if !state.limiter.check("covers", 25, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let title = body.get("title").and_then(Value::as_str).unwrap_or("");
            let cat = body.get("category").and_then(Value::as_str).unwrap_or("");
            let src = body.get("source").and_then(Value::as_str).unwrap_or("");
            let list = covers(&state.http, title, cat, src)
                .await
                .map_err(|_| ApiError::with(StatusCode::SERVICE_UNAVAILABLE, "Каталог временно недоступен"))?;
            Ok(json_res(StatusCode::OK, Value::Array(list), &state.csp))
        }
        "/analyze" => {
            let owner_exists = state.db.owner_exists().unwrap_or(true);
            let src = body.get("source").and_then(Value::as_str).unwrap_or("");
            let ai = body.get("ai").and_then(Value::as_bool).unwrap_or(false);
            let allowed = user.is_some()
                || (state.preview && !ai && telegram_link(src).is_some())
                || (!owner_exists && state.preview && state.env_key.is_empty());
            if !allowed {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            }
            if !state.limiter.check("analyze", 15, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let analyzed = analyze_card(state, &body, user).await?;
            let enriched = enrich(&state.http, analyzed).await;
            Ok(json_res(StatusCode::OK, enriched, &state.csp))
        }
        "/logout" => {
            if user.is_none() {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            }
            let _ = state.db.delete_session(session);
            Ok(json_res(StatusCode::OK, json!({}), &state.csp))
        }
        "/invite" => {
            let Some(u) = user else {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            };
            if u.id != 1 {
                return Err(ApiError::with(StatusCode::FORBIDDEN, "Нет доступа"));
            }
            let code = random_hex(24);
            state.db.create_invite(&code, now_ms() + INVITE_TTL_MS).map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
            Ok(json_res(StatusCode::OK, json!({ "code": code }), &state.csp))
        }
        "/share-link" => {
            let Some(u) = user else {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            };
            if !state.limiter.check("share-link", 30, now_ms()) {
                return Err(ApiError::with(StatusCode::TOO_MANY_REQUESTS, "Слишком много запросов. Попробуй через минуту."));
            }
            let item_id = body.get("id").and_then(Value::as_i64).unwrap_or(0);
            let (tok, expires, _) = create_share_link(state, u.id, item_id)?;
            Ok(json_res(StatusCode::OK, json!({ "path": format!("/s/{tok}"), "expires": expires }), &state.csp))
        }
        "/save" => {
            let Some(u) = user else {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            };
            save_item(&state.db, &body, u)?;
            Ok(json_res(StatusCode::OK, json!({}), &state.csp))
        }
        "/delete" => {
            let Some(u) = user else {
                return Err(ApiError::with(StatusCode::UNAUTHORIZED, "Войди в аккаунт"));
            };
            let id = body.get("id").and_then(Value::as_i64).unwrap_or(0);
            state.db.delete_item(u.id, id).map_err(|_| ApiError::with(StatusCode::INTERNAL_SERVER_ERROR, "Ошибка БД"))?;
            Ok(json_res(StatusCode::OK, json!({}), &state.csp))
        }
        _ => Err(ApiError::with(
            if user.is_none() { StatusCode::UNAUTHORIZED } else { StatusCode::FORBIDDEN },
            if user.is_none() { "Войди в аккаунт" } else { "Нет доступа" },
        )),
    }
}

async fn fallback_handler(
    State(state): State<Arc<AppState>>,
    ConnectInfo(remote): ConnectInfo<SocketAddr>,
    req: Request<Body>,
) -> Response {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let headers = req.headers().clone();
    let cookie_header = headers.get(header::COOKIE).and_then(|v| v.to_str().ok());
    let session = parse_session_cookie(cookie_header);
    let user = state.db.user_by_session(&session, now_ms()).ok().flatten();
    if user.as_ref().is_some_and(|u| u.id == 1) {
        remember_origin(&state, &headers);
    }

    if method == Method::GET {
        return handle_get(&state, &path, &query, user.as_ref());
    }
    if method != Method::POST {
        return json_res(StatusCode::FORBIDDEN, json!({ "error": "Запрос отклонён" }), &state.csp);
    }

    let bytes = match axum::body::to_bytes(req.into_body(), 1_700_000).await {
        Ok(b) => b,
        Err(_) => return json_res(StatusCode::BAD_REQUEST, json!({ "error": "Запись слишком большая" }), &state.csp),
    };

    match handle_post(&state, &path, &headers, remote, &session, user.as_ref(), bytes).await {
        Ok(res) => res,
        Err(e) => json_res(e.status, json!({ "error": e.message }), &state.csp),
    }
}

fn find_root_dir() -> PathBuf {
    if let Ok(p) = std::env::var("SHELLF_ROOT") {
        let path = PathBuf::from(p);
        if path.join("public").is_dir() {
            return path;
        }
    }
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    if cwd.join("public").is_dir() {
        return cwd;
    }
    if let Some(parent) = cwd.parent() {
        if parent.join("public").is_dir() {
            return parent.to_path_buf();
        }
    }
    cwd
}

#[tokio::main]
async fn main() {
    let root_dir = find_root_dir();
    let data_dir = std::env::var("DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| root_dir.join("data"));
    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".into());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(4173);
    let preview = std::env::var("PREVIEW").as_deref() == Ok("1");
    let secure_cookie = std::env::var("SECURE_COOKIE").as_deref() == Ok("1");
    let env_key = std::env::var("GEMINI_API_KEY")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            std::env::var("OPENROUTER_API_KEY")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_default();
    let env_model = std::env::var("AI_MODEL")
        .unwrap_or_default()
        .trim()
        .to_string();
    let public_url_env = std::env::var("PUBLIC_URL")
        .unwrap_or_default()
        .trim()
        .trim_end_matches('/')
        .to_string();

    let db = Db::open(&data_dir).expect("Failed to open SQLite database");
    let saved_model = db.get_setting("ai_model").ok().flatten().unwrap_or_default();
    let saved_endpoint = db.get_setting("ai_endpoint").ok().flatten().unwrap_or_default();
    let mut saved_key = String::new();
    let mut unreadable = false;
    if let Ok(Some(sealed)) = db.get_router_secret() {
        match vault::restore_key(&sealed, &data_dir) {
            Ok(k) => saved_key = k,
            Err(_) => {
                unreadable = true;
                eprintln!("OpenRouter: не удалось открыть сохранённый ключ");
            }
        }
    }

    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("HTTP client");
    let assets = StaticAssets::load(&root_dir, preview).expect("Failed to load public/ assets");

    let state = Arc::new(AppState {
        db: db.clone(),
        data_dir: data_dir.clone(),
        assets,
        http: http.clone(),
        limiter: RateLimiter::default(),
        csp: csp_header(),
        secure_cookie,
        preview,
        saved_key: Mutex::new(saved_key),
        saved_model: Mutex::new(saved_model),
        saved_endpoint: Mutex::new(saved_endpoint),
        key_version: Mutex::new(0),
        env_key,
        env_model,
        unreadable: Mutex::new(unreadable),
        last_origin: Mutex::new(public_url_env.clone()),
        public_url_env,
        bot: OnceLock::new(),
    });

    let owner = User { id: 1, name: "owner".into() };
    let st_proc = state.clone();
    let owner_proc = owner.clone();
    let process_card: bot::ProcessCardFn = Arc::new(move |source, shot| {
        let st = st_proc.clone();
        let u = owner_proc.clone();
        Box::pin(async move {
            let ai = !current_key(&st, Some(&u)).is_empty();
            if source.is_empty() && !ai {
                return json!({ "status": "Без ИИ · укажи название ответом на карточку" });
            }
            let body = json!({ "source": source, "shot": shot, "ai": ai });
            let analyzed = analyze_card(&st, &body, Some(&u))
                .await
                .unwrap_or_else(|e| json!({ "status": e.message }));
            let mut card = enrich(&st.http, analyzed).await;
            let gh_src = card
                .get("repository")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| card.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()))
                .unwrap_or(&source)
                .to_string();
            let has_prev = card.get("preview").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
            let title = card.get("title").and_then(Value::as_str).unwrap_or("").to_string();
            let cat = card.get("category").and_then(Value::as_str).unwrap_or("").to_string();
            if !has_prev && !title.is_empty() && (matches!(cat.as_str(), "Игры" | "Товары") || gh_src.contains("github.com/")) {
                let q = card.get("coverQuery").and_then(Value::as_str).unwrap_or(&title);
                if let Ok(list) = covers(&st.http, q, &cat, &gh_src).await {
                    if let Some(choice) = list.into_iter().find(|c| {
                        cat == "Товары"
                            || c.get("provider").and_then(Value::as_str).is_some_and(|p| p.starts_with("GitHub"))
                            || c.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(&title))
                    }) {
                        card["preview"] = choice["src"].clone();
                        card["provider"] = choice["provider"].clone();
                    }
                }
            }
            card
        })
    });

    let st_save = state.clone();
    let owner_save = owner.clone();
    let save_card: bot::SaveCardFn = Arc::new(move |card| {
        save_item(&st_save.db, card, &owner_save).map_err(|e| e.message)
    });

    let st_search = state.clone();
    let search_cards: bot::SearchCardsFn = Arc::new(move |q, max| {
        let rows = st_search.db.list_items(1).unwrap_or_default();
        let items: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                let mut v = classify(serde_json::from_str(&r.body).unwrap_or(json!({})), true);
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("id".into(), json!(r.id));
                    obj.insert("attached".into(), json!(r.attached));
                }
                v
            })
            .collect();
        search_items(items, q, max)
    });

    let st_share = state.clone();
    let share_card: bot::ShareCardFn = Arc::new(move |id| {
        create_share_link(&st_share, 1, id)
            .map(|(_, _, full)| full)
            .map_err(|e| e.message)
    });

    let bot_mgr = BotManager::new(
        db,
        data_dir,
        http,
        process_card,
        save_card,
        search_cards,
        share_card,
    );
    let _ = state.bot.set(bot_mgr);

    let app = Router::new()
        .fallback(fallback_handler)
        .layer(DefaultBodyLimit::max(1_700_000))
        .with_state(state);

    let addr: SocketAddr = format!("{host}:{port}").parse().expect("Invalid HOST:PORT");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind address");
    println!("shellF (rust) http://{host}:{port}");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .expect("Server error");
}

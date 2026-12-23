use crate::db::Db;
use crate::vault;
use base64::{Engine, engine::general_purpose::STANDARD};
use rand::RngCore;
use regex::Regex;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

const BOT_CATEGORIES: &[&str] = &[
    "Фильмы и сериалы",
    "Аниме",
    "Игры",
    "Музыка",
    "Книги",
    "Манга",
    "Товары",
    "Софт",
    "Полезное",
    "Ссылки",
];

fn draft_markup() -> Value {
    json!({
        "inline_keyboard": [[
            { "text": "Сохранить", "callback_data": "save" },
            { "text": "Коллекция", "callback_data": "cat" },
            { "text": "Отмена", "callback_data": "cancel" }
        ]]
    })
}

fn category_markup() -> Value {
    let mut rows: Vec<Value> = BOT_CATEGORIES
        .chunks(2)
        .enumerate()
        .map(|(i, chunk)| {
            Value::Array(
                chunk
                    .iter()
                    .enumerate()
                    .map(|(j, label)| json!({ "text": label, "callback_data": format!("cat:{}", i * 2 + j) }))
                    .collect(),
            )
        })
        .collect();
    rows.push(json!([{ "text": "← Назад", "callback_data": "cat:back" }]));
    json!({ "inline_keyboard": rows })
}

fn browse_menu_markup() -> Value {
    let mut rows = vec![json!([
        { "text": "Последние", "callback_data": "browse:recent" },
        { "text": "🔍 Поиск (inline)", "switch_inline_query_current_chat": "" }
    ])];
    for (i, chunk) in BOT_CATEGORIES.chunks(2).enumerate() {
        rows.push(Value::Array(
            chunk
                .iter()
                .enumerate()
                .map(|(j, label)| json!({ "text": label, "callback_data": format!("browse:cat:{}", i * 2 + j) }))
                .collect(),
        ));
    }
    json!({ "inline_keyboard": rows })
}

fn browse_back_markup() -> Value {
    json!({
        "inline_keyboard": [[
            { "text": "← Коллекции", "callback_data": "browse:menu" },
            { "text": "🔍 Поиск (inline)", "switch_inline_query_current_chat": "" }
        ]]
    })
}

fn format_hits(hits: &[Value], empty_text: &str) -> String {
    if hits.is_empty() {
        return empty_text.to_string();
    }
    hits.iter()
        .map(|it| {
            let title = it.get("title").and_then(Value::as_str).unwrap_or("");
            let cat = it.get("category").and_then(Value::as_str).unwrap_or("");
            let state = it.get("state").and_then(Value::as_str).unwrap_or("");
            let meta = [cat, state]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" · ");
            let mut lines = vec![format!("• {title} ({meta})")];
            if let Some(p) = it.get("price").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                lines.push(format!("  Цена: {p}"));
            }
            if let Some(n) = it.get("note").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                let short: String = n.chars().take(120).collect();
                lines.push(format!("  Заметка: {short}"));
            }
            if let Some(u) = it
                .get("productUrl")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| it.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()))
            {
                lines.push(format!("  {u}"));
            }
            lines.join("\n")
        })
        .collect::<Vec<_>>()
        .join("\n\n")
        .chars()
        .take(3500)
        .collect()
}

fn draft_summary(d: &Value) -> String {
    let mut parts = Vec::new();
    for k in ["title", "category"] {
        if let Some(s) = d.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()) {
            parts.push(s.to_string());
        }
    }
    if let Some(p) = d.get("price").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        parts.push(format!("Цена на скриншоте · {p}"));
    }
    if let Some(desc) = d.get("desc").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        parts.push(desc.to_string());
    }
    if let Some(tags) = d.get("tags").and_then(Value::as_array) {
        let joined = tags
            .iter()
            .filter_map(Value::as_str)
            .map(|t| format!("#{t}"))
            .collect::<Vec<_>>()
            .join(" ");
        if !joined.is_empty() {
            parts.push(joined);
        }
    }
    if let Some(n) = d.get("note").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        parts.push(format!("Заметка · {n}"));
    }
    if let Some(st) = d.get("status").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        parts.push(st.to_string());
    }
    parts.join("\n").chars().take(3500).collect()
}

pub type ProcessCardFn = Arc<
    dyn Fn(String, Option<String>) -> Pin<Box<dyn Future<Output = Value> + Send>> + Send + Sync,
>;
pub type SaveCardFn = Arc<dyn Fn(&Value) -> Result<i64, String> + Send + Sync>;
pub type SearchCardsFn = Arc<dyn Fn(&str, usize) -> Vec<Value> + Send + Sync>;
pub type ShareCardFn = Arc<dyn Fn(i64) -> Result<String, String> + Send + Sync>;

#[derive(Clone)]
struct BotConfig {
    name: String,
    chat: Option<i64>,
    offset: i64,
}

#[derive(Clone)]
struct PinState {
    code: String,
    expires: i64,
}

struct BotInner {
    config: Option<BotConfig>,
    pin: Option<PinState>,
    issue: String,
    stop: Option<Arc<AtomicBool>>,
    version: u64,
}

#[derive(Clone)]
pub struct BotManager {
    db: Db,
    data_dir: PathBuf,
    client: reqwest::Client,
    inner: Arc<Mutex<BotInner>>,
    process_card: ProcessCardFn,
    save_card: SaveCardFn,
    search_cards: SearchCardsFn,
    share_card: ShareCardFn,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

async fn tg_call(
    client: &reqwest::Client,
    token: &str,
    method: &str,
    body: Value,
) -> Result<Value, String> {
    let timeout = Duration::from_secs(if method == "getUpdates" { 35 } else { 12 });
    let res = client
        .post(format!("https://api.telegram.org/bot{token}/{method}"))
        .timeout(timeout)
        .json(&body)
        .send()
        .await
        .map_err(|_| "Telegram network".to_string())?;
    if !res.status().is_success() {
        return Err(format!("Telegram HTTP {}", res.status().as_u16()));
    }
    let data: Value = res.json().await.map_err(|_| "Telegram JSON".to_string())?;
    if data.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err("Telegram API".into());
    }
    let result = data.get("result").cloned().unwrap_or(Value::Null);
    if method != "getFile" {
        return Ok(result);
    }
    let path = result.get("file_path").and_then(Value::as_str).unwrap_or("");
    let size = result.get("file_size").and_then(Value::as_u64).unwrap_or(0);
    static PHOTO_RE: OnceLock<Regex> = OnceLock::new();
    if !PHOTO_RE
        .get_or_init(|| Regex::new(r"(?i)^photos/[\w.-]+\.jpe?g$").unwrap())
        .is_match(path)
        || size == 0
        || size > 1_048_000
    {
        return Err("Photo size".into());
    }
    let file = client
        .get(format!("https://api.telegram.org/file/bot{token}/{path}"))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| "Photo".to_string())?;
    if !file.status().is_success() {
        return Err("Photo".into());
    }
    let bytes = file.bytes().await.map_err(|_| "Photo".to_string())?;
    if bytes.len() as u64 != size || bytes.len() < 2 || bytes[0] != 255 || bytes[1] != 216 {
        return Err("JPEG".into());
    }
    Ok(Value::String(format!(
        "data:image/jpeg;base64,{}",
        STANDARD.encode(&bytes)
    )))
}

impl BotManager {
    pub fn new(
        db: Db,
        data_dir: PathBuf,
        client: reqwest::Client,
        process_card: ProcessCardFn,
        save_card: SaveCardFn,
        search_cards: SearchCardsFn,
        share_card: ShareCardFn,
    ) -> Self {
        let _ = db.exec_raw(
            "CREATE TABLE IF NOT EXISTS telegram_bot(id INTEGER PRIMARY KEY, sealed BLOB NOT NULL, name TEXT, chat INTEGER, offset INTEGER DEFAULT 0)",
        );
        let existing = db.load_bot_row().ok().flatten();
        let mut issue = String::new();
        let mut cfg = None;
        let mut start_token = None;
        if let Some((sealed, name, chat, offset)) = existing {
            cfg = Some(BotConfig {
                name: name.unwrap_or_default(),
                chat,
                offset,
            });
            match vault::restore_key(&sealed, &data_dir) {
                Ok(tok) => start_token = Some(tok),
                Err(_) => issue = "Не удалось прочитать токен. Подключи заново.".into(),
            }
        }
        let mgr = Self {
            db,
            data_dir,
            client,
            inner: Arc::new(Mutex::new(BotInner {
                config: cfg,
                pin: None,
                issue,
                stop: None,
                version: 0,
            })),
            process_card,
            save_card,
            search_cards,
            share_card,
        };
        if let Some(tok) = start_token {
            mgr.start_polling(tok);
        }
        mgr
    }

    pub fn state(&self) -> Value {
        let guard = self.inner.lock().unwrap();
        let mut out = json!({
            "linked": guard.config.as_ref().and_then(|c| c.chat).is_some(),
            "issue": guard.issue,
        });
        if let Some(name) = guard.config.as_ref().map(|c| &c.name).filter(|s| !s.is_empty()) {
            out["name"] = Value::String(name.clone());
        }
        out
    }

    pub async fn configure(&self, body: &Value) -> Result<Value, String> {
        let action = body.get("action").and_then(Value::as_str).unwrap_or("");
        if action == "remove" {
            let mut guard = self.inner.lock().unwrap();
            guard.version += 1;
            if let Some(flag) = guard.stop.take() {
                flag.store(true, Ordering::SeqCst);
            }
            guard.pin = None;
            guard.config = None;
            guard.issue.clear();
            let _ = self.db.exec_raw("DELETE FROM telegram_bot");
            drop(guard);
            return Ok(self.state());
        }

        if action == "set" {
            let token = body.get("token").and_then(Value::as_str).unwrap_or("");
            static TOK_RE: OnceLock<Regex> = OnceLock::new();
            if !TOK_RE
                .get_or_init(|| Regex::new(r"^\d{5,16}:[\w-]{30,100}$").unwrap())
                .is_match(token)
            {
                return Err("Проверь формат токена".into());
            }
            let run = {
                let mut g = self.inner.lock().unwrap();
                g.version += 1;
                g.version
            };
            let me = tg_call(&self.client, token, "getMe", json!({}))
                .await
                .map_err(|_| "Telegram не подтвердил токен".to_string())?;
            let hook = tg_call(&self.client, token, "getWebhookInfo", json!({}))
                .await
                .map_err(|_| "Telegram не подтвердил токен".to_string())?;
            if me.get("is_bot").and_then(Value::as_bool) != Some(true) {
                return Err("Подключение отменено".into());
            }
            if !hook.get("url").and_then(Value::as_str).unwrap_or("").is_empty() {
                return Err("Бот уже использует webhook. Создай отдельного бота для shellF.".into());
            }
            let username = me
                .get("username")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let sealed = vault::protect_key(token, &self.data_dir)
                .map_err(|_| "Не удалось сохранить токен".to_string())?;
            {
                let mut g = self.inner.lock().unwrap();
                if g.version != run {
                    return Err("Подключение отменено".into());
                }
                self.db
                    .save_bot_row(&sealed, &username)
                    .map_err(|_| "Не удалось сохранить токен".to_string())?;
                g.config = Some(BotConfig {
                    name: username,
                    chat: None,
                    offset: 0,
                });
                g.issue.clear();
            }
            self.start_polling(token.to_string());
        }

        let name = {
            let g = self.inner.lock().unwrap();
            let Some(cfg) = g.config.as_ref() else {
                return Err("Проверь подключение".into());
            };
            if cfg.chat.is_some() || !matches!(action, "set" | "pair") {
                return Err("Проверь подключение".into());
            }
            cfg.name.clone()
        };

        let mut raw = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut raw);
        let code = hex::encode(raw);
        {
            let mut g = self.inner.lock().unwrap();
            g.pin = Some(PinState {
                code: code.clone(),
                expires: now_ms() + 600_000,
            });
        }
        let mut st = self.state();
        st["link"] = Value::String(format!("https://t.me/{name}?start={code}"));
        Ok(st)
    }

    fn start_polling(&self, token: String) {
        let stop = Arc::new(AtomicBool::new(false));
        {
            let mut g = self.inner.lock().unwrap();
            if let Some(old) = g.stop.replace(stop.clone()) {
                old.store(true, Ordering::SeqCst);
            }
        }
        let mgr = self.clone();
        tokio::spawn(async move {
            let _ = tg_call(
                &mgr.client,
                &token,
                "setMyCommands",
                json!({
                    "commands": [
                        { "command": "shelf", "description": "Открыть полку и коллекции" },
                        { "command": "recent", "description": "Последние сохранённые карточки" },
                        { "command": "find", "description": "Поиск по полке" },
                        { "command": "share", "description": "Создать временную ссылку на карточку" },
                        { "command": "help", "description": "Справка" }
                    ]
                }),
            )
            .await;

            let drafts: Arc<Mutex<HashMap<i64, Value>>> = Arc::new(Mutex::new(HashMap::new()));
            while !stop.load(Ordering::SeqCst) {
                let offset = mgr
                    .inner
                    .lock()
                    .unwrap()
                    .config
                    .as_ref()
                    .map(|c| c.offset)
                    .unwrap_or(0);
                let res = tg_call(
                    &mgr.client,
                    &token,
                    "getUpdates",
                    json!({
                        "offset": offset,
                        "timeout": 25,
                        "limit": 5,
                        "allowed_updates": ["message", "callback_query", "inline_query"]
                    }),
                )
                .await;
                if stop.load(Ordering::SeqCst) {
                    return;
                }
                match res {
                    Ok(Value::Array(updates)) => {
                        mgr.inner.lock().unwrap().issue.clear();
                        for u in updates {
                            if stop.load(Ordering::SeqCst) {
                                return;
                            }
                            if let Some(uid) = u.get("update_id").and_then(Value::as_i64) {
                                let next_off = uid + 1;
                                if let Some(cfg) = mgr.inner.lock().unwrap().config.as_mut() {
                                    cfg.offset = next_off;
                                }
                                let _ = mgr.db.update_bot_offset(next_off);
                            }
                            mgr.handle_update(&token, &drafts, &stop, u).await;
                        }
                    }
                    _ => {
                        if stop.load(Ordering::SeqCst) {
                            return;
                        }
                        mgr.inner.lock().unwrap().issue =
                            "Ошибка Telegram. Проверь токен и убедись, что запущен один экземпляр бота.".into();
                        tokio::time::sleep(Duration::from_secs(5)).await;
                    }
                }
            }
        });
    }

    async fn handle_update(
        &self,
        token: &str,
        drafts: &Arc<Mutex<HashMap<i64, Value>>>,
        stop: &Arc<AtomicBool>,
        update: Value,
    ) {
        let owner_chat = self
            .inner
            .lock()
            .unwrap()
            .config
            .as_ref()
            .and_then(|c| c.chat);

        if let Some(iq) = update.get("inline_query") {
            let from_id = iq.pointer("/from/id").and_then(Value::as_i64);
            let allowed = owner_chat.is_some() && from_id == owner_chat;
            let query = iq.get("query").and_then(Value::as_str).unwrap_or("");
            let hits = if allowed {
                (self.search_cards)(query, 20)
            } else {
                Vec::new()
            };
            let results: Vec<Value> = hits
                .into_iter()
                .enumerate()
                .map(|(idx, it)| {
                    let id = it.get("id").and_then(Value::as_i64);
                    let title = it.get("title").and_then(Value::as_str).unwrap_or("Без названия");
                    let cat = it.get("category").and_then(Value::as_str).unwrap_or("");
                    let price = it.get("price").and_then(Value::as_str).unwrap_or("");
                    let desc = it.get("desc").and_then(Value::as_str).unwrap_or("");
                    let cover = it.get("cover").and_then(Value::as_str).unwrap_or("");
                    let share_url = id.and_then(|i| (self.share_card)(i).ok()).unwrap_or_default();
                    let link = it
                        .get("productUrl")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .or_else(|| it.get("url").and_then(Value::as_str).filter(|s| !s.is_empty()))
                        .unwrap_or("");
                    let mut lines = vec![title.to_string()];
                    let sub = [cat, price].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
                    if !sub.is_empty() {
                        lines.push(sub);
                    }
                    if !desc.is_empty() {
                        lines.push(desc.to_string());
                    }
                    if !share_url.is_empty() && share_url.starts_with("http") {
                        lines.push(share_url.clone());
                    } else if !link.is_empty() {
                        lines.push(link.to_string());
                    }
                    let desc_preview: String = [cat, price, desc]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(" · ")
                        .chars()
                        .take(180)
                        .collect();
                    let mut art = json!({
                        "type": "article",
                        "id": id.map(|x| x.to_string()).unwrap_or_else(|| idx.to_string()),
                        "title": title.chars().take(120).collect::<String>(),
                        "description": desc_preview,
                        "input_message_content": { "message_text": lines.join("\n").chars().take(3500).collect::<String>() }
                    });
                    if !cover.is_empty() {
                        art["thumbnail_url"] = Value::String(cover.to_string());
                    }
                    art
                })
                .collect();
            let _ = tg_call(
                &self.client,
                token,
                "answerInlineQuery",
                json!({
                    "inline_query_id": iq.get("id").and_then(Value::as_str).unwrap_or(""),
                    "results": results,
                    "cache_time": 0,
                    "is_personal": true
                }),
            )
            .await;
            return;
        }

        let cb = update.get("callback_query");
        let m = cb
            .and_then(|c| c.get("message"))
            .or_else(|| update.get("message"));
        let Some(m) = m else {
            return;
        };
        let chat = m.pointer("/chat/id").and_then(Value::as_i64);
        let chat_type = m.pointer("/chat/type").and_then(Value::as_str);
        let from_id = cb
            .and_then(|c| c.pointer("/from/id"))
            .or_else(|| m.pointer("/from/id"))
            .and_then(Value::as_i64);
        let (Some(chat), Some(from_id)) = (chat, from_id) else {
            return;
        };
        if stop.load(Ordering::SeqCst) || chat_type != Some("private") || chat != from_id {
            return;
        }

        let text = m
            .get("text")
            .or_else(|| m.get("caption"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();

        if owner_chat.is_none() {
            if cb.is_none() {
                if let Some(code) = text.strip_prefix("/start ") {
                    let paired = {
                        let mut g = self.inner.lock().unwrap();
                        let ok = g
                            .pin
                            .as_ref()
                            .is_some_and(|p| p.expires >= now_ms() && p.code == code);
                        if ok {
                            g.pin = None;
                            if let Some(cfg) = g.config.as_mut() {
                                cfg.chat = Some(chat);
                            }
                            let _ = self.db.update_bot_chat(chat);
                        }
                        ok
                    };
                    if paired {
                        let _ = tg_call(
                            &self.client,
                            token,
                            "sendMessage",
                            json!({ "chat_id": chat, "text": "Связь с shellF установлена. Перешли пост, ссылку или фото." }),
                        )
                        .await;
                    }
                }
            }
            return;
        }
        if Some(chat) != owner_chat {
            return;
        }
        if cb.is_none() && m.get("via_bot").is_some() {
            return;
        }
        if text.starts_with("/start ") {
            let _ = tg_call(
                &self.client,
                token,
                "sendMessage",
                json!({ "chat_id": chat, "text": "Аккаунт уже привязан. /help" }),
            )
            .await;
            return;
        }

        // Purge expired drafts
        {
            let now = now_ms();
            drafts
                .lock()
                .unwrap()
                .retain(|_, d| d.get("expires").and_then(Value::as_i64).unwrap_or(0) >= now);
        }

        if let Some(cb) = cb {
            let cb_id = cb.get("id").and_then(Value::as_str).unwrap_or("");
            let data = cb.get("data").and_then(Value::as_str).unwrap_or("");
            let msg_id = m.get("message_id").and_then(Value::as_i64).unwrap_or(0);

            if let Some(id_str) = data.strip_prefix("share:") {
                let _ = tg_call(&self.client, token, "answerCallbackQuery", json!({ "callback_query_id": cb_id })).await;
                if let Ok(item_id) = id_str.parse::<i64>() {
                    let msg = match (self.share_card)(item_id) {
                        Ok(url) if url.starts_with("http") => {
                            format!("Временная ссылка на 7 дней (без личной заметки):\n{url}")
                        }
                        Ok(url) => format!("Открой сайт один раз или задай PUBLIC_URL в .env. Ссылка: {url}"),
                        Err(_) => "Карточка не найдена или удалена.".into(),
                    };
                    let _ = tg_call(&self.client, token, "sendMessage", json!({ "chat_id": chat, "text": msg })).await;
                }
                return;
            }

            if data.starts_with("browse:") {
                let _ = tg_call(&self.client, token, "answerCallbackQuery", json!({ "callback_query_id": cb_id })).await;
                if data == "browse:menu" {
                    let _ = tg_call(&self.client, token, "editMessageText", json!({
                        "chat_id": chat,
                        "message_id": msg_id,
                        "text": "Полка shellF · выбери коллекцию или используй inline-поиск:",
                        "reply_markup": browse_menu_markup()
                    })).await;
                } else if data == "browse:recent" {
                    let hits = (self.search_cards)("", 8);
                    let _ = tg_call(&self.client, token, "editMessageText", json!({
                        "chat_id": chat,
                        "message_id": msg_id,
                        "text": format!("Последние записи\n\n{}", format_hits(&hits, "На полке пока пусто.")),
                        "reply_markup": browse_back_markup()
                    })).await;
                } else if let Some(idx_s) = data.strip_prefix("browse:cat:") {
                    if let Some(&cat) = idx_s.parse::<usize>().ok().and_then(|i| BOT_CATEGORIES.get(i)) {
                        let hits = (self.search_cards)(&format!("cat:{cat}"), 8);
                        let _ = tg_call(&self.client, token, "editMessageText", json!({
                            "chat_id": chat,
                            "message_id": msg_id,
                            "text": format!("{cat}\n\n{}", format_hits(&hits, &format!("В коллекции «{cat}» пока пусто."))),
                            "reply_markup": browse_back_markup()
                        })).await;
                    }
                }
                return;
            }

            let draft_opt = drafts.lock().unwrap().get(&msg_id).cloned();
            let _ = tg_call(
                &self.client,
                token,
                "answerCallbackQuery",
                json!({
                    "callback_query_id": cb_id,
                    "text": if draft_opt.is_some() { "" } else { "Черновик уже закрыт или устарел" }
                }),
            )
            .await;
            let Some(mut draft) = draft_opt else {
                return;
            };
            if data == "cat" {
                let _ = tg_call(&self.client, token, "editMessageText", json!({
                    "chat_id": chat,
                    "message_id": msg_id,
                    "text": format!("{}\n\nОтветь заметкой или исправлением. /help", draft_summary(&draft)),
                    "reply_markup": category_markup()
                })).await;
                return;
            }
            if data == "cat:back" {
                let _ = tg_call(&self.client, token, "editMessageText", json!({
                    "chat_id": chat,
                    "message_id": msg_id,
                    "text": format!("{}\n\nОтветь заметкой или исправлением. /help", draft_summary(&draft)),
                    "reply_markup": draft_markup()
                })).await;
                return;
            }
            if let Some(idx_s) = data.strip_prefix("cat:") {
                if let Some(&picked) = idx_s.parse::<usize>().ok().and_then(|i| BOT_CATEGORIES.get(i)) {
                    draft["category"] = Value::String(picked.into());
                    drafts.lock().unwrap().insert(msg_id, draft.clone());
                    let _ = tg_call(&self.client, token, "editMessageText", json!({
                        "chat_id": chat,
                        "message_id": msg_id,
                        "text": format!("{}\n\nОтветь заметкой или исправлением. /help", draft_summary(&draft)),
                        "reply_markup": draft_markup()
                    })).await;
                }
                return;
            }
            if !matches!(data, "save" | "cancel") {
                return;
            }
            let mut saved_id = None;
            if data == "save" {
                match (self.save_card)(&draft) {
                    Ok(id) => saved_id = Some(id),
                    Err(err) => {
                        let _ = tg_call(&self.client, token, "sendMessage", json!({
                            "chat_id": chat,
                            "text": format!("Не удалось сохранить: {err}")
                        })).await;
                        return;
                    }
                }
            }
            drafts.lock().unwrap().remove(&msg_id);
            let kb = if data == "save" && saved_id.is_some() {
                json!({ "inline_keyboard": [[{ "text": "🔗 Поделиться ссылкой", "callback_data": format!("share:{}", saved_id.unwrap()) }]] })
            } else {
                json!({ "inline_keyboard": [] })
            };
            let _ = tg_call(&self.client, token, "editMessageText", json!({
                "chat_id": chat,
                "message_id": msg_id,
                "text": if data == "save" { format!("Сохранено в shellF\n{}", draft_summary(&draft)) } else { "Добавление отменено".into() },
                "reply_markup": kb
            })).await;
            return;
        }

        if text == "/start" || text == "/help" {
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Перешли текст, ссылку или фото — соберу черновик. Ответь на карточку заметкой или правкой «Название: …», «Описание: …», «Цена: …», «Коллекция: …».\n\nБыстрый доступ к полке: /shelf, /recent, /find запрос, /share запрос или inline-поиск через @имя_бота в любом чате.",
                "reply_markup": browse_menu_markup()
            })).await;
            return;
        }
        if text == "/shelf" {
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Полка shellF · выбери коллекцию или используй inline-поиск:",
                "reply_markup": browse_menu_markup()
            })).await;
            return;
        }
        if text == "/recent" {
            let hits = (self.search_cards)("", 8);
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": format!("Последние записи\n\n{}", format_hits(&hits, "На полке пока пусто.")),
                "reply_markup": browse_back_markup()
            })).await;
            return;
        }
        if let Some(rest) = text.strip_prefix("/share") {
            let q = rest.trim();
            if q.is_empty() {
                let _ = tg_call(&self.client, token, "sendMessage", json!({
                    "chat_id": chat,
                    "text": "Напиши название или #тег после команды, например: /share дюна"
                })).await;
                return;
            }
            let hits = (self.search_cards)(q, 5);
            if hits.is_empty() {
                let _ = tg_call(&self.client, token, "sendMessage", json!({
                    "chat_id": chat,
                    "text": format!("Ничего не нашлось по запросу «{}».", q.chars().take(80).collect::<String>())
                })).await;
                return;
            }
            if hits.len() == 1 {
                if let Some(id) = hits[0].get("id").and_then(Value::as_i64) {
                    let title = hits[0].get("title").and_then(Value::as_str).unwrap_or("");
                    let msg = match (self.share_card)(id) {
                        Ok(u) if u.starts_with("http") => format!("{title}\nВременная ссылка на 7 дней (без личной заметки):\n{u}"),
                        Ok(u) => format!("{title}\nОткрой сайт один раз или задай PUBLIC_URL в .env. Ссылка: {u}"),
                        Err(_) => "Не удалось создать ссылку.".into(),
                    };
                    let _ = tg_call(&self.client, token, "sendMessage", json!({ "chat_id": chat, "text": msg })).await;
                    return;
                }
            }
            let rows: Vec<Value> = hits
                .iter()
                .filter_map(|it| {
                    let id = it.get("id").and_then(Value::as_i64)?;
                    let t = it.get("title").and_then(Value::as_str).unwrap_or("");
                    let c = it.get("category").and_then(Value::as_str).unwrap_or("");
                    Some(json!([{ "text": format!("{t} · {c}").chars().take(60).collect::<String>(), "callback_data": format!("share:{id}") }]))
                })
                .collect();
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Выбери карточку для временной ссылки (7 дней):",
                "reply_markup": { "inline_keyboard": rows }
            })).await;
            return;
        }
        if let Some(rest) = text.strip_prefix("/find").or_else(|| text.strip_prefix("/search")) {
            let q = rest.trim();
            if q.is_empty() {
                let _ = tg_call(&self.client, token, "sendMessage", json!({
                    "chat_id": chat,
                    "text": "Напиши запрос после команды, например: /find дюна или /find #халява"
                })).await;
                return;
            }
            let hits = (self.search_cards)(q, 5);
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": format_hits(&hits, &format!("Ничего не нашлось по запросу «{}».", q.chars().take(80).collect::<String>()))
            })).await;
            return;
        }
        static SECRET_RE: OnceLock<Regex> = OnceLock::new();
        if SECRET_RE
            .get_or_init(|| Regex::new(r"(?-u)(?:sk-or-[\w.-]{12,}|AIza[\w-]{20,}|AQ\.[\w.-]{20,}|\d{6,}:[\w-]{30,})").unwrap())
            .is_match(&text)
        {
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Похоже на ключ. Не пересылай секреты боту."
            })).await;
            return;
        }

        // Reply to draft
        if let Some(reply_id) = m.pointer("/reply_to_message/message_id").and_then(Value::as_i64) {
            if !text.is_empty() && m.get("forward_origin").is_none() {
                let updated = {
                    let mut guard = drafts.lock().unwrap();
                    if let Some(d) = guard.get_mut(&reply_id) {
                        static EDIT_RE: OnceLock<Regex> = OnceLock::new();
                        if let Some(c) = EDIT_RE
                            .get_or_init(|| Regex::new(r"(?is)^(название|описание|цена|коллекция)\s*:\s*(.+)$").unwrap())
                            .captures(&text)
                        {
                            let field = c[1].to_lowercase();
                            let val = c[2].trim();
                            match field.as_str() {
                                "коллекция" => {
                                    let low = val.to_lowercase();
                                    if let Some(&matched) = BOT_CATEGORIES
                                        .iter()
                                        .find(|c| c.to_lowercase() == low || c.to_lowercase().starts_with(&low))
                                    {
                                        d["category"] = Value::String(matched.into());
                                    }
                                }
                                "название" => {
                                    d["title"] = Value::String(val.chars().take(180).collect());
                                }
                                "описание" => {
                                    d["desc"] = Value::String(val.chars().take(1300).collect());
                                }
                                "цена" => {
                                    d["price"] = Value::String(val.chars().take(40).collect());
                                    d["category"] = Value::String("Товары".into());
                                }
                                _ => {}
                            }
                        } else {
                            d["note"] = Value::String(text.chars().take(1000).collect());
                        }
                        Some(draft_summary(d))
                    } else {
                        None
                    }
                };
                let msg = updated
                    .map(|s| format!("Обновлено\n{s}"))
                    .unwrap_or_else(|| "Ответь на активный черновик.".into());
                let _ = tg_call(&self.client, token, "sendMessage", json!({ "chat_id": chat, "text": msg })).await;
                return;
            }
        }

        let photos = m.get("photo").and_then(Value::as_array);
        if text.is_empty() && photos.is_none() {
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Пришли текст, ссылку или изображение как фото."
            })).await;
            return;
        }
        if drafts.lock().unwrap().len() >= 20 {
            let _ = tg_call(&self.client, token, "sendMessage", json!({
                "chat_id": chat,
                "text": "Сохрани или отмени один из 20 черновиков."
            })).await;
            return;
        }

        let shot = if let Some(arr) = photos {
            let picked = arr
                .iter()
                .filter(|x| {
                    let sz = x.get("file_size").and_then(Value::as_u64).unwrap_or(0);
                    sz > 0 && sz <= 1_048_000
                })
                .last();
            match picked.and_then(|p| p.get("file_id").and_then(Value::as_str)) {
                Some(fid) => tg_call(&self.client, token, "getFile", json!({ "file_id": fid }))
                    .await
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string)),
                None if text.is_empty() => {
                    let _ = tg_call(&self.client, token, "sendMessage", json!({
                        "chat_id": chat,
                        "text": "Пришли фото меньшего размера."
                    })).await;
                    return;
                }
                None => None,
            }
        } else {
            None
        };

        let card = (self.process_card)(text.clone(), shot.clone()).await;
        let origin = m.get("forward_origin");
        let fwd_link = origin
            .filter(|o| o.get("type").and_then(Value::as_str) == Some("channel"))
            .and_then(|o| {
                let u = o.pointer("/chat/username").and_then(Value::as_str)?;
                let mid = o.get("message_id").and_then(Value::as_i64)?;
                Some(format!("https://t.me/{u}/{mid}"))
            })
            .unwrap_or_default();

        let mut d = card.clone();
        if let Some(obj) = d.as_object_mut() {
            obj.remove("id");
            let cur_title = obj.get("title").and_then(Value::as_str).unwrap_or("");
            if cur_title.is_empty() {
                let fallback_t = if !text.is_empty() {
                    text.chars().take(120).collect()
                } else {
                    "Скриншот".to_string()
                };
                obj.insert("title".into(), Value::String(fallback_t));
            }
            if obj.get("category").and_then(Value::as_str).unwrap_or("").is_empty() {
                obj.insert("category".into(), Value::String("Ссылки".into()));
            }
            obj.insert("source".into(), Value::String(text.clone()));
            if obj.get("url").and_then(Value::as_str).unwrap_or("").is_empty() && !fwd_link.is_empty() {
                obj.insert("url".into(), Value::String(fwd_link));
            }
            if origin.is_some() {
                obj.insert("postText".into(), Value::String(text));
            }
            if let Some(s) = shot {
                obj.insert("shot".into(), Value::String(s));
            }
            if let Some(prev) = obj.get("preview").and_then(Value::as_str).map(str::to_string) {
                obj.insert("cover".into(), Value::String(prev));
            }
            obj.insert("state".into(), Value::String("Входящие".into()));
            obj.insert("expires".into(), json!(now_ms() + 1_800_000));
        }

        if let Ok(reply) = tg_call(&self.client, token, "sendMessage", json!({
            "chat_id": chat,
            "text": format!("{}\n\nОтветь заметкой или исправлением. /help", draft_summary(&d)),
            "reply_markup": draft_markup()
        })).await {
            if let Some(mid) = reply.get("message_id").and_then(Value::as_i64) {
                drafts.lock().unwrap().insert(mid, d);
            }
        }
    }
}

impl Db {
    pub fn exec_raw(&self, sql: &str) -> Result<(), rusqlite::Error> {
        self.conn_lock().execute_batch(sql)
    }

    pub fn load_bot_row(&self) -> Result<Option<(Vec<u8>, Option<String>, Option<i64>, i64)>, rusqlite::Error> {
        self.conn_lock()
            .query_row(
                "SELECT sealed, name, chat, offset FROM telegram_bot WHERE id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
    }

    pub fn save_bot_row(&self, sealed: &[u8], name: &str) -> Result<(), rusqlite::Error> {
        self.conn_lock().execute(
            "INSERT OR REPLACE INTO telegram_bot(id,sealed,name) VALUES(1,?1,?2)",
            params![sealed, name],
        )?;
        Ok(())
    }

    pub fn update_bot_chat(&self, chat: i64) -> Result<(), rusqlite::Error> {
        self.conn_lock()
            .execute("UPDATE telegram_bot SET chat=?1 WHERE id=1", params![chat])?;
        Ok(())
    }

    pub fn update_bot_offset(&self, offset: i64) -> Result<(), rusqlite::Error> {
        self.conn_lock()
            .execute("UPDATE telegram_bot SET offset=?1 WHERE id=1", params![offset])?;
        Ok(())
    }
}

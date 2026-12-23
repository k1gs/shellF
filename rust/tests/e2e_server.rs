use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const TEST_SHOT: &str = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==";

#[derive(Default)]
struct MockState {
    or_key: String,
    gem_key: String,
    aq_vertex_key: String,
    last_gemini_model: Mutex<String>,
    last_vertex_called: Mutex<bool>,
}

async fn mock_or_key(
    State(st): State<Arc<MockState>>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if auth == format!("Bearer {}", st.or_key) {
        (
            StatusCode::OK,
            Json(json!({ "data": { "free_model_daily_requests": { "remaining": 41 } } })),
        )
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "message": "Invalid OR key" } })),
        )
    }
}

async fn mock_or_chat(
    State(st): State<Arc<MockState>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if auth != format!("Bearer {}", st.or_key) {
        return (StatusCode::UNAUTHORIZED, Json(json!({})));
    }
    let has_img = body
        .pointer("/messages/1/content")
        .and_then(Value::as_array)
        .is_some();
    let title = if has_img { "Image" } else { "Text" };
    let card = json!({
        "title": title,
        "category": "Софт",
        "desc": "Описание от мока.",
        "tags": ["тест"],
        "price": ""
    });
    (
        StatusCode::OK,
        Json(json!({
            "model": body.get("model").and_then(Value::as_str).unwrap_or("openrouter/free"),
            "choices": [{
                "finish_reason": "stop",
                "message": { "content": card.to_string() }
            }],
            "usage": { "completion_tokens": 25 }
        })),
    )
}

async fn mock_gemini_models(
    State(st): State<Arc<MockState>>,
    headers: HeaderMap,
) -> (StatusCode, Json<Value>) {
    let key = headers
        .get("x-goog-api-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if key == st.gem_key {
        (StatusCode::OK, Json(json!({ "models": [{ "name": "models/gemini-3.5-flash-lite" }] })))
    } else if key == st.aq_vertex_key {
        // Reject AQ vertex-only key on AI Studio so server auto-detects Vertex
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "message": "API keys are not supported by this API" } })),
        )
    } else {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": { "message": "API key not valid" } })),
        )
    }
}

async fn mock_gemini_generate(
    State(st): State<Arc<MockState>>,
    axum::extract::Path(model_action): axum::extract::Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let key = headers
        .get("x-goog-api-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if key != st.gem_key {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "code": 401, "message": "bad key" } })),
        );
    }
    let model = model_action
        .strip_suffix(":generateContent")
        .unwrap_or(&model_action)
        .to_string();
    *st.last_gemini_model.lock().unwrap() = model;
    let has_img = body
        .pointer("/contents/0/parts")
        .and_then(Value::as_array)
        .is_some_and(|arr| arr.iter().any(|p| p.get("inlineData").is_some()));
    let title = if has_img { "Image" } else { "Text" };
    let card = json!({
        "title": title,
        "category": "Софт",
        "desc": "Описание от Gemini.",
        "tags": ["тест"],
        "price": ""
    });
    (
        StatusCode::OK,
        Json(json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": card.to_string() }] }
            }],
            "usageMetadata": { "candidatesTokenCount": 30 }
        })),
    )
}

async fn mock_vertex_action(
    State(st): State<Arc<MockState>>,
    axum::extract::Path(model_action): axum::extract::Path<String>,
    headers: HeaderMap,
    Json(_body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let key = headers
        .get("x-goog-api-key")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if key != st.aq_vertex_key {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": { "message": "Vertex denied" } })),
        );
    }
    *st.last_vertex_called.lock().unwrap() = true;
    if model_action.ends_with(":countTokens") {
        return (StatusCode::OK, Json(json!({ "totalTokens": 2 })));
    }
    let card = json!({
        "title": "VertexCard",
        "category": "Софт",
        "desc": "Описание от Vertex.",
        "tags": ["vertex"],
        "price": ""
    });
    (
        StatusCode::OK,
        Json(json!({
            "candidates": [{
                "finishReason": "STOP",
                "content": { "parts": [{ "text": card.to_string() }] }
            }],
            "usageMetadata": { "candidatesTokenCount": 20 }
        })),
    )
}

fn free_port() -> u16 {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    l.local_addr().unwrap().port()
}

struct ServerGuard {
    child: Option<Child>,
    port: u16,
    data_dir: PathBuf,
    mock_base: String,
    root_dir: PathBuf,
}

impl ServerGuard {
    fn spawn(&mut self) {
        self.stop();
        let bin = env!("CARGO_BIN_EXE_shellf");
        let mut child = Command::new(bin)
            .env("HOST", "127.0.0.1")
            .env("PORT", self.port.to_string())
            .env("DATA_DIR", &self.data_dir)
            .env("SHELLF_ROOT", &self.root_dir)
            .env("PREVIEW", "0")
            .env("OPENROUTER_API_KEY", "")
            .env("GEMINI_API_KEY", "")
            .env("AI_MODEL", "")
            .env("OPENROUTER_API_BASE", format!("{}/or", self.mock_base))
            .env("GEMINI_API_BASE", format!("{}/gem", self.mock_base))
            .env("VERTEX_API_BASE", format!("{}/vertex", self.mock_base))
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn shellf binary");
        let stdout = child.stdout.take().unwrap();
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader.read_line(&mut line).expect("server startup line");
        assert!(line.contains("shellF"), "unexpected startup line: {line}");
        self.child = Some(child);
    }

    fn stop(&mut self) {
        if let Some(mut c) = self.child.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

impl Drop for ServerGuard {
    fn drop(&mut self) {
        self.stop();
        let _ = std::fs::remove_dir_all(&self.data_dir);
    }
}

#[tokio::test]
async fn full_server_e2e_parity() {
    let or_key = format!("sk-or-v1-{}", "x".repeat(64));
    let gem_key = format!("AIzaSy{}", "x".repeat(33));
    let aq_vertex_key = format!("AQ.{}", "v".repeat(40));

    let mock_state = Arc::new(MockState {
        or_key: or_key.clone(),
        gem_key: gem_key.clone(),
        aq_vertex_key: aq_vertex_key.clone(),
        ..Default::default()
    });
    let mock_app = Router::new()
        .route("/or/key", get(mock_or_key))
        .route("/or/chat/completions", post(mock_or_chat))
        .route("/gem/models", get(mock_gemini_models))
        .route("/gem/models/{model_action}", post(mock_gemini_generate))
        .route("/vertex/models/{model_action}", post(mock_vertex_action))
        .with_state(mock_state.clone());

    let mock_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mock_addr = mock_listener.local_addr().unwrap();
    let mock_handle = tokio::spawn(async move {
        let _ = axum::serve(mock_listener, mock_app).await;
    });

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let data_dir = std::env::temp_dir().join(format!("shellf-rust-e2e-{ts}"));
    std::fs::create_dir_all(&data_dir).unwrap();
    let root_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();

    let port = free_port();
    let base = format!("http://127.0.0.1:{port}");
    let mut srv = ServerGuard {
        child: None,
        port,
        data_dir,
        mock_base: format!("http://{mock_addr}"),
        root_dir,
    };
    srv.spawn();

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .pool_max_idle_per_host(0)
        .build()
        .unwrap();

    // 1. Static assets & cache busting
    let home = client.get(format!("{base}/")).send().await.unwrap();
    assert_eq!(home.status(), 200);
    assert_eq!(
        home.headers().get("cache-control").and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    let html = home.text().await.unwrap();
    let re = regex::Regex::new(r"/js/shot\.js\?v=([a-f0-9]+)").unwrap();
    let stamped = re.find(&html).expect("expected versioned /js/shot.js?v=...");
    let js = client.get(format!("{base}{}", stamped.as_str())).send().await.unwrap();
    assert_eq!(js.status(), 200);
    assert!(
        js.headers()
            .get("cache-control")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .contains("immutable")
    );

    let call = |path: &str, body: Value, cookie: &str, expected: u16| {
        let client = client.clone();
        let path_owned = path.to_string();
        let url = format!("{base}/{path}");
        let cookie = cookie.to_string();
        async move {
            let mut req = client
                .post(&url)
                .header("content-type", "application/json");
            if !cookie.is_empty() {
                req = req.header("cookie", &cookie);
            }
            let res = req.json(&body).send().await.unwrap();
            let status = res.status().as_u16();
            let set_cookie = res
                .headers()
                .get("set-cookie")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.split(';').next())
                .unwrap_or("")
                .to_string();
            let data: Value = res.json().await.unwrap();
            assert_eq!(status, expected, "POST /{path_owned} -> {data}");
            (data, set_cookie)
        }
    };

    // 2. Setup, registration, invites, access control
    let (st0, _) = call("state", json!({}), "", 200).await;
    assert_eq!(st0["setup"], true);
    let pass = "super-secret-pass-12345";
    let (_, owner) = call("register", json!({ "name": "owner", "pass": pass }), "", 200).await;
    assert!(!owner.is_empty());
    call("register", json!({ "name": "guest", "pass": pass }), "", 400).await;
    let (inv, _) = call("invite", json!({}), &owner, 200).await;
    let code = inv["code"].as_str().unwrap().to_string();
    let (_, guest) = call(
        "register",
        json!({ "name": "guest", "pass": pass, "code": code }),
        "",
        200,
    )
    .await;
    call(
        "register",
        json!({ "name": "extra", "pass": pass, "code": code }),
        "",
        400,
    )
    .await;
    call("invite", json!({}), &guest, 403).await;
    call("bot", json!({ "action": "pair" }), &guest, 403).await;
    call("bot", json!({ "action": "pair" }), "", 403).await;

    // 3. Save/delete item with price
    call(
        "save",
        json!({ "title": "Паста", "category": "Товары", "price": "391 ₸" }),
        &owner,
        200,
    )
    .await;
    let (st1, _) = call("state", json!({}), &owner, 200).await;
    assert_eq!(st1["items"][0]["price"], "391 ₸");
    call("delete", json!({ "id": st1["items"][0]["id"] }), &owner, 200).await;

    // 4. OpenRouter key config, persistence across restart, analyze
    call("router", json!({ "key": or_key }), "", 403).await;
    call("router", json!({ "key": or_key }), &guest, 403).await;
    let (checked, _) = call("router", json!({ "key": or_key }), &owner, 200).await;
    assert_eq!(checked["remaining"], 41);
    assert_eq!(checked["provider"], "openrouter");
    assert!(!checked.to_string().contains(&or_key));

    srv.spawn();
    let (st_after, _) = call("state", json!({}), &owner, 200).await;
    assert_eq!(st_after["saved"], true);
    assert_eq!(st_after["aiProvider"], "openrouter");
    assert!(!st_after.to_string().contains(&or_key));
    let (gst, _) = call("state", json!({}), &guest, 200).await;
    assert_eq!(gst["ai"], false);

    let (bad_or, _) = call("router", json!({ "key": format!("{or_key}z") }), &owner, 400).await;
    assert!(bad_or["error"].as_str().unwrap().contains("Invalid OR key"));
    let (chk, _) = call("router", json!({ "action": "check" }), &owner, 200).await;
    assert_eq!(chk["configured"], true);

    // Private Telegram link & text/image analyze
    let priv_link = "https://t.me/c/98765/555";
    let (only_link, _) = call("analyze", json!({ "source": priv_link, "ai": true }), &owner, 200).await;
    assert!(only_link["status"].as_str().unwrap().contains("Закрытый"));
    assert!(only_link.get("title").is_none());

    let (txt_card, _) = call(
        "analyze",
        json!({ "source": format!("Бонус на домен\n{priv_link}"), "ai": true }),
        &owner,
        200,
    )
    .await;
    assert_eq!(txt_card["title"], "Text");
    assert_eq!(txt_card["url"], priv_link);

    let (img_card, _) = call(
        "analyze",
        json!({ "source": priv_link, "shot": TEST_SHOT, "ai": true }),
        &owner,
        200,
    )
    .await;
    assert_eq!(img_card["title"], "Image");
    assert_eq!(img_card["url"], priv_link);

    // 5. Gemini AI Studio key + custom model selector + persistence
    let (gem_checked, _) = call("router", json!({ "key": gem_key }), &owner, 200).await;
    assert_eq!(gem_checked["provider"], "gemini");
    call(
        "router",
        json!({ "action": "model", "model": "gemini-3.5-flash-lite" }),
        &owner,
        200,
    )
    .await;
    srv.spawn();
    let (st_gem, _) = call("state", json!({}), &owner, 200).await;
    assert_eq!(st_gem["aiModel"], "gemini-3.5-flash-lite");
    assert_eq!(st_gem["aiProvider"], "gemini");

    let (gem_card, _) = call("analyze", json!({ "shot": TEST_SHOT, "ai": true }), &owner, 200).await;
    assert_eq!(gem_card["title"], "Image");
    assert!(gem_card["status"].as_str().unwrap().contains("Gemini"));
    assert_eq!(
        *mock_state.last_gemini_model.lock().unwrap(),
        "gemini-3.5-flash-lite"
    );

    // 6. Vertex AI Express Mode (AQ.…) auto-detect & persistence
    let (vtx_checked, _) = call("router", json!({ "key": aq_vertex_key }), &owner, 200).await;
    assert_eq!(vtx_checked["provider"], "vertex");
    assert!(*mock_state.last_vertex_called.lock().unwrap());
    srv.spawn();
    let (st_vtx, _) = call("state", json!({}), &owner, 200).await;
    assert_eq!(st_vtx["aiProvider"], "vertex");
    let (vtx_card, _) = call("analyze", json!({ "source": "Hello Vertex", "ai": true }), &owner, 200).await;
    assert_eq!(vtx_card["title"], "VertexCard");
    assert!(vtx_card["status"].as_str().unwrap().contains("Gemini"));

    // Reset model & remove key
    call("router", json!({ "action": "model", "model": "" }), &owner, 200).await;
    call("router", json!({ "action": "remove" }), &guest, 403).await;
    call("router", json!({ "action": "remove" }), &owner, 200).await;
    srv.spawn();
    let (st_off, _) = call("state", json!({}), &owner, 200).await;
    assert_eq!(st_off["ai"], false);
    assert_eq!(st_off["aiModel"], "");
    call("analyze", json!({ "shot": TEST_SHOT, "ai": true }), &owner, 400).await;

    // 7. Screenshots, isolation, logout/login, share links & cascade delete
    call(
        "save",
        json!({ "title": "Bad", "shot": "data:text/plain,hello" }),
        &owner,
        400,
    )
    .await;
    call(
        "save",
        json!({
            "title": "LocalSend",
            "note": "ПК",
            "category": "Полезное",
            "productUrl": "https://shop.example/item/123",
            "shot": TEST_SHOT
        }),
        &owner,
        200,
    )
    .await;
    let (st_items, _) = call("state", json!({}), &owner, 200).await;
    let item = st_items["items"][0].clone();
    let item_id = item["id"].as_i64().unwrap();
    assert_eq!(item["productUrl"], "https://shop.example/item/123");
    assert_eq!(item["attached"], true);
    assert!(item.get("shot").is_none());

    let shot_url = format!("{base}/shot/{item_id}");
    assert_eq!(
        client.get(&shot_url).header("cookie", &guest).send().await.unwrap().status(),
        404
    );
    assert_eq!(client.get(&shot_url).send().await.unwrap().status(), 404);
    assert_eq!(
        client.get(&shot_url).header("cookie", &owner).send().await.unwrap().status(),
        200
    );

    let mut updated = item.clone();
    updated["note"] = json!("Сервер");
    call("save", updated.clone(), &owner, 200).await;
    call("save", updated, &guest, 404).await;

    call("logout", json!({}), &owner, 200).await;
    let (st_out, _) = call("state", json!({}), &owner, 200).await;
    assert!(st_out.get("user").is_none());

    let (_, second) = call("login", json!({ "name": "owner", "pass": pass }), "", 200).await;
    let (st_in, _) = call("state", json!({}), &second, 200).await;
    assert_eq!(st_in["items"][0]["note"], "Сервер");

    call("share-link", json!({ "id": item_id }), &guest, 404).await;
    call("share-link", json!({ "id": item_id }), "", 401).await;
    let (shared, _) = call("share-link", json!({ "id": item_id }), &second, 200).await;
    let share_path = shared["path"].as_str().unwrap();
    let share_res = client.get(format!("{base}{share_path}")).send().await.unwrap();
    assert_eq!(share_res.status(), 200);
    let share_html = share_res.text().await.unwrap();
    assert!(share_html.contains("LocalSend"));
    assert!(!share_html.contains("Сервер"), "Private note leaked to share page");
    assert_eq!(
        client.get(format!("{base}{share_path}/shot")).send().await.unwrap().status(),
        200
    );

    call("delete", json!({ "id": item_id }), &second, 200).await;
    assert_eq!(
        client.get(format!("{base}{share_path}")).send().await.unwrap().status(),
        404
    );
    assert_eq!(
        client.get(&shot_url).header("cookie", &second).send().await.unwrap().status(),
        404
    );

    mock_handle.abort();
}

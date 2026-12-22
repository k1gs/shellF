use regex::Regex;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use url::Url;

pub const COVER_HOSTS: &[&str] = &[
    "shikimori.io",
    "shared.cloudflare.steamstatic.com",
    "cdn.akamai.steamstatic.com",
    "imgs.search.brave.com",
    "lf16-statics.picovr.com",
    "cdn.shopify.com",
    "upload.wikimedia.org",
    "thumb.wikimedia.org",
    "shared.akamai.steamstatic.com",
    "shared.fastly.steamstatic.com",
    "covers.openlibrary.org",
    "avatars.githubusercontent.com",
    "opengraph.githubassets.com",
    "repository-images.githubusercontent.com",
    "*.mzstatic.com",
    "*.telesco.pe",
    "*.cdn-telegram.org",
];

pub fn csp_header() -> String {
    let imgs = COVER_HOSTS
        .iter()
        .map(|h| format!("https://{h}"))
        .collect::<Vec<_>>()
        .join(" ");
    format!(
        "default-src 'self'; img-src 'self' data: {imgs}; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    )
}

pub fn safe_cover(value: &str) -> String {
    let Ok(u) = Url::parse(value.trim()) else {
        return String::new();
    };
    if u.scheme() != "https" || u.port().is_some() || !u.username().is_empty() || u.password().is_some() {
        return String::new();
    }
    let Some(host) = u.host_str() else {
        return String::new();
    };
    let path = u.path();
    static SHIKI_RE: OnceLock<Regex> = OnceLock::new();
    static TG_RE: OnceLock<Regex> = OnceLock::new();
    static MZ_RE: OnceLock<Regex> = OnceLock::new();

    if host == "shikimori.io" {
        let re = SHIKI_RE.get_or_init(|| {
            Regex::new(r"^/system/(?:animes|mangas)/original/\d+\.(jpg|png|webp)$").unwrap()
        });
        if !re.is_match(path) {
            return String::new();
        }
    }
    if host == "cdn.shopify.com" && !path.starts_with("/s/files/1/0024/9803/5810/") {
        return String::new();
    }
    if host == "lf16-statics.picovr.com"
        && !path.starts_with("/obj/pico-fe-sg/official-website/static/image/")
    {
        return String::new();
    }
    let tg_ok = TG_RE
        .get_or_init(|| Regex::new(r"^cdn\d+\.(?:telesco\.pe|cdn-telegram\.org)$").unwrap())
        .is_match(host)
        && path.starts_with("/file/");
    let mz_ok = MZ_RE
        .get_or_init(|| Regex::new(r"^is\d+-ssl\.mzstatic\.com$").unwrap())
        .is_match(host);
    if COVER_HOSTS.contains(&host) || tg_ok || mz_ok {
        u.as_str().to_string()
    } else {
        String::new()
    }
}

pub const PUBLIC_FILES: &[&str] = &[
    "app.webmanifest",
    "192.png",
    "512.png",
    "sw.js",
    "index.html",
    "favicon.svg",
    "style.css",
    "ru.woff2",
    "en.woff2",
    "js/icons.js",
    "js/demo.js",
    "js/reader.js",
    "js/shot.js",
    "js/router.js",
    "js/share.js",
    "js/app.js",
    "js/search.js",
    "js/library.js",
    "js/editor.js",
    "js/bot.js",
    "js/events.js",
];

pub struct StaticAssets {
    pub public_dir: PathBuf,
    pub files: HashMap<String, Vec<u8>>,
    pub ocr_files: HashMap<String, PathBuf>,
    pub version: String,
    pub preview: bool,
}

impl StaticAssets {
    pub fn load(root_dir: &Path, preview: bool) -> Result<Self, std::io::Error> {
        let public_dir = root_dir.join("public");
        let mut files = HashMap::new();
        let mut hasher = Sha256::new();
        for f in PUBLIC_FILES {
            let content = std::fs::read(public_dir.join(f))?;
            if *f == "style.css" || f.starts_with("js/") {
                hasher.update(&content);
            }
            files.insert(format!("/{f}"), content);
        }
        let version = hex::encode(hasher.finalize())[..10].to_string();
        if let Some(index) = files.get("/index.html").cloned() {
            files.insert("/index.html".into(), stamp_html(&index, &version));
        }

        let nm = root_dir.join("node_modules");
        let mut ocr_files = HashMap::new();
        for (route, rel) in [
            ("/ocr/tesseract.js", "tesseract.js/dist/tesseract.min.js"),
            ("/ocr/worker.js", "tesseract.js/dist/worker.min.js"),
            ("/ocr/core.wasm.js", "tesseract.js-core/tesseract-core-lstm.wasm.js"),
            ("/ocr/eng.traineddata.gz", "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
            ("/ocr/rus.traineddata.gz", "@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz"),
        ] {
            let p = nm.join(rel);
            if p.exists() {
                ocr_files.insert(route.to_string(), p);
            }
        }

        Ok(Self {
            public_dir,
            files,
            ocr_files,
            version,
            preview,
        })
    }

    pub fn get_public(&self, path: &str) -> Option<Vec<u8>> {
        let key = if path == "/" { "/index.html" } else { path };
        if !self.files.contains_key(key) {
            return None;
        }
        if self.preview && (key.ends_with(".html") || key.ends_with(".css") || key.ends_with(".js")) {
            if let Ok(raw) = std::fs::read(self.public_dir.join(&key[1..])) {
                return Some(if key == "/index.html" {
                    stamp_html(&raw, &self.version)
                } else {
                    raw
                });
            }
        }
        self.files.get(key).cloned()
    }
}

pub fn stamp_html(raw: &[u8], version: &str) -> Vec<u8> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r#"(href|src)="(\/(?:style\.css|js\/[^"]+\.js))""#).unwrap()
    });
    let text = String::from_utf8_lossy(raw);
    let stamped = re.replace_all(&text, format!(r#"$1="$2?v={version}""#));
    stamped.into_owned().into_bytes()
}

pub fn content_type_for(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "webmanifest" => "application/manifest+json",
        "svg" => "image/svg+xml",
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript",
        "css" => "text/css",
        "png" => "image/png",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

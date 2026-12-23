<div align="center">

<img src="public/favicon.svg" alt="shellF" width="76" height="76" />

# › shellF_

**Personal self-hosted library for movies, anime, games, books, music, products, software, and bookmarks**

[Русский](README.md) · **English**

[![Tests](https://github.com/k1gs/shellF/actions/workflows/test.yml/badge.svg)](https://github.com/k1gs/shellF/actions/workflows/test.yml)
[![Node.js](https://img.shields.io/badge/Node.js-22.14%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![SQLite](https://img.shields.io/badge/Storage-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![PWA](https://img.shields.io/badge/PWA-Web%20Share%20Target-10b981)](public/app.webmanifest)
[![AI](https://img.shields.io/badge/AI-Gemini%20%7C%20Vertex%20%7C%20OpenRouter-4285F4)](src/core/recognize.mjs)
[![Telegram Bot](https://img.shields.io/badge/Telegram-Inline%20Bot-26A5E4?logo=telegram&logoColor=white)](src/bot.mjs)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](compose.yaml)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

`#self-hosted` · `#personal-library` · `#pwa` · `#sqlite` · `#telegram-bot` · `#gemini` · `#openrouter` · `#ocr` · `#docker`

[Features](#-features) · [Interface](#-interface) · [Quick Start](#-quick-start) · [Docker](#-docker-compose) · [Configuration](#-detailed-configuration) · [Development](#-development--testing)

<br />

<img src="docs/preview-dark.png" alt="shellF — dark green theme" width="100%" />

</div>

---

## ✨ Features

- **10 collections, 5 statuses & tags:** *Movies & Series, Anime, Manga, Games, Music, Books, Products, Software, Useful, Links*. Statuses include **Planned**, **In Progress**, **Done**, **Inbox**, and **Reference** (for guides and cheat sheets), with quick status switching, filtering, sorting (including by price), and **Grid / List** view toggle.
- **Smart link & post parsing:** paste a URL, post text, or screenshot (`Ctrl+V`, drag-and-drop, or Android Share Sheet). Supports public Telegram posts, GitHub (with README & OpenGraph previews), Steam, Kinopoisk (via Wikidata/Wikipedia), Shikimori, Ozon, and arbitrary HTML pages.
- **Built-in screenshot cropper:** interactive cropping with auto-fit for tall mobile marketplace screenshots (Ozon / Wildberries, etc.) and `1:1`, `3:4`, `4:3` presets without resetting parsed fields.
- **Optional AI (Gemini, Vertex AI, OpenRouter):** connect a Google AI Studio (`AIza…`), Vertex AI Express Mode (`AQ.…`, with automatic endpoint detection), or OpenRouter (`sk-or-…`) key and pick a custom model right in settings. AI writes concise summaries, parses screenshots, captures the product price at the time of the screenshot (`price` with currency), and falls back to text-only parsing if a vision model fails.
- **Local OCR & offline search without AI:** in-browser OCR via `tesseract.js` (English & Russian) and perceptual matching against recently saved posters. Unified multi-word search with stemming and `#tag` filtering.
- **Automatic cover lookup:** GitHub social previews, Steam, Shikimori, Apple Music, Open Library, Wikipedia, Brave Images, and JB Hi-Fi — works without an AI key and verifies title/category matches.
- **Personal Telegram bot:** forward posts, albums, links, and photos to your private bot chat — it builds a draft, lets you switch collections with a button or edit fields by replying, browse via `/shelf` and `/recent`, and share cards in **any chat** using `@bot_name query`.
- **Temporary share links (`/s/...`):** share cards from the web UI or Telegram bot via 7-day links with rich OpenGraph previews — private notes and private Telegram links are never exposed.
- **Privacy-first & zero-framework:** the first user becomes the owner; additional accounts require single-use 24-hour invites. Pure Node.js 22 (`node:http` + `node:sqlite`), strict CSP, SSRF protection, hashed static asset cache-busting (`?v=<hash>`), and encrypted key storage (`DPAPI` on Windows, `AES-256-GCM` on Linux).

> **Experimental [`rust`](https://github.com/k1gs/shellF/tree/rust) branch:** a drop-in Rust backend rewrite (~6 MB binary, < 10 MB idle RAM) with full SQLite and API compatibility is developed in parallel.

---

## 🎨 Interface

<table>
  <tr>
    <td width="68%" valign="top">
      <img src="docs/preview-light.png" alt="shellF — light theme" width="100%" />
      <p align="center"><sub>Light theme (toggle next to search or in settings)</sub></p>
    </td>
    <td width="32%" valign="top">
      <img src="docs/preview-mobile.png" alt="shellF — mobile PWA" width="100%" />
      <p align="center"><sub>Mobile PWA interface</sub></p>
    </td>
  </tr>
</table>

---

## 🚀 Quick Start

Requires **Node.js 22.14+** (with built-in `node:sqlite`).

```sh
git clone https://github.com/k1gs/shellF.git shellf
cd shellf
npm ci
npm start
```

By default, the server listens on `http://127.0.0.1:4173`. You can override port, host, and data directory via environment variables:

```sh
# Linux / macOS
PORT=4190 DATA_DIR=./data npm start
```

```powershell
# Windows PowerShell
$env:PORT = '4190'
npm start
```

1. Open `http://127.0.0.1:4173` (or your chosen port). Before signing in, a **demo mode** with sample items in `localStorage` is available.
2. Click **Demo** and register the first account — it becomes the **owner**.
3. Complete owner registration before exposing the app behind a reverse proxy/HTTPS. Subsequent users can only sign up with a single-use invite link generated in owner settings.

---

## 🐳 Docker Compose

Copy `.env.example` to `.env` and adjust settings if needed:

```sh
cp .env.example .env
docker compose up -d --build
docker compose ps
```

- By default, the port is published on loopback only (`127.0.0.1:4190`). For initial owner registration on a remote server, forward the port over SSH: `ssh -L 4190:127.0.0.1:4190 user@host` and open `http://localhost:4190`.
- After creating the owner account, put it behind HTTPS (Caddy, Nginx, Traefik, or a tunnel) with `SECURE_COOKIE=1` and set `PUBLIC_URL` in `.env` so Telegram bot share links use your public domain.
- Without `SHELLF_DATA`, Docker creates a named volume `shellf-data`. If you bind-mount a host directory, pre-create it owned by UID `1000` (`install -d -m 700 -o 1000 -g 1000 /path/to/shellf-data`).
- To back up your data, run `sqlite3 .../polka.sqlite ".backup ..."` or stop the container (`docker compose down`) and archive the entire `/data` directory including the hidden `.shellf-master` key file.

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Bind interface (`0.0.0.0` inside Docker) |
| `PORT` | `4173` | HTTP server port (`4190` inside Docker) |
| `DATA_DIR` | `<repo>/data` | Directory storing `polka.sqlite` and the master key file |
| `PUBLIC_URL` | auto-detected | External HTTPS URL for `/s/...` share links generated by the Telegram bot |
| `SECURE_COOKIE` | `0` | `1` — sets the `Secure` cookie flag (required for HTTPS) |
| `SHELLF_MASTER_FILE` | `<DATA_DIR>/.shellf-master` | Custom path for the 32-byte Linux master key file |
| `GEMINI_API_KEY` | — | Fallback Google AI Studio (`AIza…`) or Vertex AI (`AQ.…`) API key |
| `OPENROUTER_API_KEY` | — | Fallback OpenRouter (`sk-or-…`) API key when `GEMINI_API_KEY` and UI key are unset |
| `AI_MODEL` | provider default | Custom AI model override (when not configured in web settings) |
| `PREVIEW` | `0` | `1` — local development mode (hot static reload and account-free preview) |
| `SHELLF_HOST` / `SHELLF_PORT` | `127.0.0.1` / `4190` | Published host/port in `compose.yaml` |
| `SHELLF_DATA` | `shellf-data` volume | Host path or Docker volume name mounted to `/data` |

---

## 📖 Detailed Configuration

<details>
<summary><b>🤖 AI Setup (Google Gemini, Vertex AI, OpenRouter)</b></summary>

1. Sign in as the owner over `localhost` or HTTPS and open **Settings → AI**.
2. Paste an API key from any supported provider and click **Verify & Save**:
   - **Google AI Studio:** `AIza…` key (defaults to `gemini-3.5-flash-lite` with fallback to `gemini-3.8-flash`).
   - **Vertex AI Express Mode:** `AQ.…` key — shellF automatically probes and selects the right endpoint (AI Studio vs Vertex AI).
   - **OpenRouter:** `sk-or-…` key (defaults to `openrouter/free`).
3. Optionally specify a custom model in settings — stored persistently in SQLite (`settings`).
4. Keys are encrypted at rest in SQLite (`DPAPI` on Windows, `AES-256-GCM` on Linux). Personal card notes are never sent to AI providers.

</details>

<details>
<summary><b>✈️ Personal Telegram Bot & Inline Search</b></summary>

1. Create a dedicated bot via [@BotFather](https://t.me/BotFather) (`/newbot`). Only one shellF instance should poll a given token (webhooks must be disabled).
2. In **Settings → Telegram** (as owner), paste the bot token and click **Connect Bot**.
3. Open the one-time **Link my Telegram** URL (valid for 10 minutes) and press **Start**.
4. Send or forward text, links, photos (up to 1 MB), or media albums. Reply to a draft card with a note or edit command:
   - `Название: ...` (Title)
   - `Описание: ...` (Description)
   - `Цена: 391 ₸` (Price)
   - `Коллекция: ...` (Collection — or tap the **Collection** button under the draft)
5. Bot commands: `/shelf` (browse by collection), `/recent` (latest items), `/find query`, `/share query` (create a 7-day share link).
6. **Inline mode (`@bot_name ...`):** enable `/setinline` in BotFather and set `PUBLIC_URL` in `.env` (or visit the web UI as owner after startup). Type `@bot_name query` in any chat to search and send a card with its cover and 7-day link. Personal notes are searchable but never included in shared output.

</details>

<details>
<summary><b>📱 Android PWA & System Share Target</b></summary>

1. Open your HTTPS URL in Chrome on Android and choose **Install app** (or use the install button in shellF settings).
2. Use Android's system **Share** menu to send links, text, or images (PNG, JPEG, WebP up to 12 MB — compressed in-browser to JPEG ≤ 1 MB) directly into shellF.
3. If your session is signed out, the Service Worker temporarily buffers shared content in Cache Storage for 10 minutes until login completes.
4. For local USB debugging on Android, forward `4190 → 127.0.0.1:4190` via `chrome://inspect/#devices` and open `http://localhost:4190`.

</details>

<details>
<summary><b>🖼️ Catalogs, Movies, Covers & Screenshots</b></summary>

- **Screenshots & cropping:** paste with `Ctrl+V`, drag-and-drop, or click Screenshot. When signed in as owner with an AI key, `Ctrl+V` triggers AI parsing automatically; afterward you can crop with **Crop** (including auto-fit for vertical marketplace cards).
- **GitHub:** fetches custom repository social previews / OpenGraph cards, with the author's avatar as a secondary option.
- **Movies & Series:** Kinopoisk URLs (`/film/123/` or `/series/123/`) resolve via Wikidata `P2603` with Wikipedia posters and summaries; title search is also supported.
- **Anime & Manga:** direct Shikimori links and verified title lookup.
- **Games:** direct Steam links (title, year, developer, genres, header image) and strict Steam Store title search with Wikipedia / Brave Images fallback.
- **Products:** fetches up to 5 thumbnails via Brave Images (simplifying noisy titles and filtering out accessories), with JB Hi-Fi and Wikipedia fallbacks. Unavailable Ozon pages fall back to parsing the `/product/` URL slug. Screenshot prices are preserved separately from live store prices.
- **External covers:** only validated HTTPS URLs from allowlisted hosts are saved and loaded directly by the browser, falling back to the attached screenshot on load error.

</details>

---

## 🗂️ Project Structure

```text
.
├── src/
│   ├── server.mjs          # HTTP server, SQLite, sessions, CSP, /s/<token>, and API routes
│   ├── bot.mjs             # Personal Telegram bot (long polling, drafts, /shelf, inline)
│   ├── core/               # Classification, enrichment, Gemini/Vertex/OpenRouter, key vault
│   └── sources/            # Catalog adapters (Steam, Shikimori, Wikidata, Telegram, Brave, Ozon)
├── public/                 # PWA static assets, light/dark CSS, fonts, Service Worker, JS modules
├── tests/                  # Server/unit tests, AI mock router, and mobile PWA E2E (Playwright)
├── scripts/                # Utility scripts (demo cover updater)
├── docs/                   # Interface screenshots for README
├── .github/workflows/      # GitHub Actions CI (npm test on Node 22)
├── Dockerfile
├── compose.yaml
└── LICENSE
```

---

## 🧪 Development & Testing

```sh
# Server and unit tests (isolated temp DB + mocked external APIs)
npm test

# Mobile PWA E2E suite (uses installed Microsoft Edge by default)
npm run test:pwa

# Code formatting
npm run format
```

For `test:pwa`, override the browser via `PLAYWRIGHT_CHANNEL` (e.g. `chrome`) or `BROWSER_EXECUTABLE`.

## 📄 License

Licensed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`).

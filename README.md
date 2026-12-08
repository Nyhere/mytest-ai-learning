# MyTest AI Learning

A personal AI-powered learning and examination platform built with a Sakura pastel anime-inspired study interface. Primarily supports Vietnamese educational content while seamlessly handling English materials.

## Architecture

- **Frontend (`frontend/`)**: Pure HTML5, CSS3, and ES Modules (no build step required — deploy directly to GitHub Pages, Cloudflare Pages, or any static host). Uses PDF.js (with a pure-JS fallback) for client-side PDF text extraction.
- **Backend (`backend/`)**: Cloudflare Workers API (`src/index.js`) integrating with OpenRouter (`OPENROUTER_API_KEY`, configurable `AI_MODEL` and `AI_PROVIDER`). Includes `backend/server.mjs` for zero-dependency local Node.js development/testing.
- **Storage**: Browser **IndexedDB** (`mytest_ai_learning_db`) stores extracted PDF text, independent question banks, exam history, and AI feedback chat logs. Lightweight preferences (`apiBaseUrl`, `uiLanguage`) are stored in `localStorage`. Data is local to the browser and not synced across devices; use **Export / Import JSON** in Question Bank for backup or transfer.

## Quick Start (Local Development)

1. **Start Backend** (with your OpenRouter API key):
   ```bash
   cd backend
   OPENROUTER_API_KEY="sk-or-v1-..." npm start
   ```
   Or run in offline mock mode for UI testing without an API key:
   ```bash
   cd backend
   npm run start:mock
   ```
2. **Serve Frontend**:
   ```bash
   cd frontend
   python3 -m http.server 4173
   ```
3. Open `http://127.0.0.1:4173` (or configure the Backend URL inside **Settings & Storage**).

## Deployment

### 1. Backend (Cloudflare Workers)
```bash
cd backend
npm install -g wrangler
wrangler login
wrangler secret put OPENROUTER_API_KEY
wrangler deploy
```
Update `ALLOWED_ORIGINS` in `backend/wrangler.toml` to your GitHub Pages / frontend domain.

### 2. Frontend (GitHub Pages)
Push the `frontend/` directory to a GitHub repository and enable **Settings → Pages** pointing to the `frontend/` folder (or `main` branch root). Open the live site, click **Cài đặt & Lưu trữ (Settings & Storage)**, and paste your deployed Cloudflare Worker URL.

## Running Tests
```bash
node --test tests/unit.test.mjs
python3 tests/e2e_test.py
```

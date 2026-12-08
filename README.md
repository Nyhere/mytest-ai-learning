# MyTest AI Learning
A personal PDF-to-question learning website.

## What it does
- Upload a text or scanned PDF.
- Send it to Gemini through a Cloudflare Worker.
- Generate MCQs and short-answer questions with explanations and page references.
- Save questions in the browser and export them as JSON.

## Architecture
- GitHub Pages hosts this static website.
- Cloudflare Workers hosts the API backend.
- Gemini API analyses the PDF. The API key is stored as a Worker secret and is never included in frontend code.

## Publish the website
1. Open repository Settings → Pages.
2. Choose Deploy from a branch, branch `main`, folder `/ (root)`, then Save.
3. Wait for the GitHub Pages URL.

## Deploy the backend
1. Create a Cloudflare account at https://dash.cloudflare.com/.
2. Install Node.js, then run: `npm install -g wrangler`.
3. In a terminal: `git clone https://github.com/Nyhere/mytest-ai-learning.git`, `cd mytest-ai-learning/worker`, `npx wrangler login`, `npx wrangler deploy`.
4. Create a Gemini API key at https://aistudio.google.com/apikey.
5. Run `npx wrangler secret put GEMINI_API_KEY` and paste the key into the terminal prompt. Never commit this key.
6. Test `https://YOUR-WORKER.workers.dev/health`.
7. Open the GitHub Pages website and paste the Worker URL into AI backend URL.

## Limits and safety
- This prototype accepts PDFs up to 12 MB.
- Gemini model configured: `gemini-3.8-flash`. Model availability and free quotas may change; if unavailable, update MODEL in `worker.js` to a currently available PDF-capable model.
- Scan quality, handwriting, dense equations and diagrams can affect accuracy. Always review answers.
- Free-tier provider terms may permit submitted content to be used to improve products. Do not upload sensitive documents.
- Question Bank uses localStorage. It stays in this browser/device; export JSON regularly for backup.
- CORS is open for initial testing. After deployment, restrict Access-Control-Allow-Origin in worker.js to your GitHub Pages origin.

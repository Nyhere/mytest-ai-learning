/**
 * Local Node.js server that runs the Cloudflare Worker handler directly.
 * Useful for local development and automated testing without Wrangler.
 */
import http from "node:http";
import worker from "./src/index.js";

const PORT = Number(process.env.PORT || 8787);
const env = {
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || "",
  AI_MODEL: process.env.AI_MODEL || "google/gemini-2.0-flash-001",
  AI_PROVIDER: process.env.AI_PROVIDER || "openrouter",
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || "*",
  REQUEST_TIMEOUT_MS: process.env.REQUEST_TIMEOUT_MS || "45000",
  MOCK_AI: process.env.MOCK_AI || "false",
  SITE_URL: process.env.SITE_URL || "http://localhost:4173"
};

const server = http.createServer(async (req, res) => {
  try {
    const protocol = "http";
    const host = req.headers.host || `localhost:${PORT}`;
    const url = `${protocol}://${host}${req.url}`;

    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const bodyBuffer = Buffer.concat(chunks);

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) {
        v.forEach((item) => headers.append(k, item));
      } else if (typeof v === "string") {
        headers.set(k, v);
      }
    }

    const requestInit = {
      method: req.method,
      headers
    };
    if (req.method !== "GET" && req.method !== "HEAD" && bodyBuffer.length > 0) {
      requestInit.body = bodyBuffer;
    }

    const webRequest = new Request(url, requestInit);
    const webResponse = await worker.fetch(webRequest, env);

    res.statusCode = webResponse.status;
    webResponse.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    const respArrayBuffer = await webResponse.arrayBuffer();
    res.end(Buffer.from(respArrayBuffer));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: { code: "LOCAL_SERVER_ERROR", message: String(err?.message || err) } }));
  }
});

const HOST = process.env.HOST || "127.0.0.1";
server.listen(PORT, HOST, () => {
  console.log(`MyTest AI Learning local API listening on http://${HOST}:${PORT} (MOCK_AI=${env.MOCK_AI})`);
});

/**
 * API Client communicating with the MyTest AI Learning Cloudflare Worker backend.
 * Never holds or exposes any AI provider API keys.
 */

const DEFAULT_CLIENT_TIMEOUT_MS = 50000;

async function postJson(baseUrl, path, payload, timeoutMs = DEFAULT_CLIENT_TIMEOUT_MS) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  if (!cleanBase) {
    throw new Error("Chưa cấu hình URL Backend API trong Cài đặt / Backend API URL is not configured.");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${cleanBase}${path}`, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = data?.error?.code || "API_ERROR";
      throw err;
    }
    return data;
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("Yêu cầu AI quá thời gian chờ. Vui lòng thử lại / AI request timed out.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBackendHealth(baseUrl) {
  const cleanBase = String(baseUrl || "").replace(/\/+$/, "");
  const res = await fetch(`${cleanBase}/health`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function generateQuestionsFromApi(baseUrl, payload) {
  return postJson(baseUrl, "/generate-questions", payload);
}

export function requestExamAnalysisFromApi(baseUrl, payload) {
  return postJson(baseUrl, "/feedback", { mode: "analyse", ...payload });
}

export function sendFeedbackChatToApi(baseUrl, payload) {
  return postJson(baseUrl, "/feedback", { mode: "chat", ...payload });
}

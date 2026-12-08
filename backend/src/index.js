/**
 * MyTest AI Learning — Cloudflare Worker Backend
 * Endpoints:
 *   GET  /health
 *   POST /generate-questions
 *   POST /feedback (mode: "analyse" | "chat")
 */

const DEFAULT_MODEL = "google/gemini-2.0-flash-001";
const DEFAULT_PROVIDER = "openrouter";
const DEFAULT_TIMEOUT_MS = 45000;
const MAX_BODY_BYTES = 350 * 1024; // 350 KB
const MAX_DOC_CHARS_GENERATE = 100000;
const MAX_DOC_CHARS_FEEDBACK = 60000;

export function getCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "*";
  const allowedRaw = env?.ALLOWED_ORIGINS || "*";
  let allowOrigin = "*";

  if (allowedRaw !== "*") {
    const allowedList = allowedRaw.split(",").map((s) => s.trim()).filter(Boolean);
    if (allowedList.includes(origin)) {
      allowOrigin = origin;
    } else if (allowedList.length > 0) {
      allowOrigin = allowedList[0];
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

export function jsonResponse(data, status = 200, corsHeaders = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
      ...extraHeaders
    }
  });
}

function errorResponse(code, message, status, corsHeaders, details = undefined, extraHeaders = {}) {
  return jsonResponse(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {})
      }
    },
    status,
    corsHeaders,
    extraHeaders
  );
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > MAX_BODY_BYTES) {
    throw { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds maximum allowed size (350 KB)." };
  }

  const rawText = await request.text();
  if (new TextEncoder().encode(rawText).length > MAX_BODY_BYTES) {
    throw { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds maximum allowed size (350 KB)." };
  }

  if (!rawText.trim()) {
    throw { status: 400, code: "EMPTY_BODY", message: "Request body must not be empty." };
  }

  try {
    return JSON.parse(rawText);
  } catch {
    throw { status: 400, code: "INVALID_JSON", message: "Request body must be valid JSON." };
  }
}

export function extractJsonFromAiText(rawText) {
  if (typeof rawText !== "string") {
    throw new Error("AI response content is not a string.");
  }
  let cleaned = rawText.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned);
}

export function validateAndNormalizeQuestions(rawQuestions, documentName) {
  if (!Array.isArray(rawQuestions)) {
    return [];
  }

  const normalized = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = rawQuestions[i];
    if (!q || typeof q !== "object") continue;

    const type = q.type === "short_answer" ? "short_answer" : q.type === "mcq" ? "mcq" : null;
    if (!type) continue;

    const questionText = typeof q.question === "string" ? q.question.trim() : "";
    const explanation = typeof q.explanation === "string" ? q.explanation.trim() : "";
    const sourceReference =
      typeof q.sourceReference === "string" && q.sourceReference.trim()
        ? q.sourceReference.trim()
        : documentName || "Uploaded PDF";
    const topic = typeof q.topic === "string" && q.topic.trim() ? q.topic.trim() : "General";

    if (!questionText || !explanation) continue;

    if (type === "mcq") {
      const opts = q.options;
      if (!opts || typeof opts !== "object") continue;
      const labels = ["A", "B", "C", "D"];
      const cleanOpts = {};
      const seenValues = new Set();
      let validOpts = true;

      for (const label of labels) {
        const val = typeof opts[label] === "string" ? opts[label].trim() : "";
        if (!val || seenValues.has(val.toLowerCase())) {
          validOpts = false;
          break;
        }
        seenValues.add(val.toLowerCase());
        cleanOpts[label] = val;
      }
      if (!validOpts) continue;

      const correct = typeof q.correctAnswer === "string" ? q.correctAnswer.trim().toUpperCase() : "";
      if (!labels.includes(correct)) continue;

      normalized.push({
        id: typeof q.id === "string" && q.id.trim() ? q.id.trim() : `q_${i + 1}`,
        type: "mcq",
        question: questionText,
        options: cleanOpts,
        correctAnswer: correct,
        explanation,
        sourceReference,
        topic
      });
    } else {
      const correct = typeof q.correctAnswer === "string" ? q.correctAnswer.trim() : "";
      if (!correct) continue;

      normalized.push({
        id: typeof q.id === "string" && q.id.trim() ? q.id.trim() : `q_${i + 1}`,
        type: "short_answer",
        question: questionText,
        options: null,
        correctAnswer: correct,
        explanation,
        sourceReference,
        topic
      });
    }
  }

  return normalized;
}

async function callOpenRouter(messages, env, options = {}) {
  const apiKey = env?.OPENROUTER_API_KEY;
  if (!apiKey) {
    throw {
      status: 500,
      code: "MISSING_API_KEY",
      message: "Backend AI credentials (OPENROUTER_API_KEY) are not configured."
    };
  }

  const model = env?.AI_MODEL || DEFAULT_MODEL;
  const timeoutMs = Number(env?.REQUEST_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": env?.SITE_URL || "https://mytest-ai-learning.pages.dev",
        "X-Title": "MyTest AI Learning"
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: options.temperature ?? 0.3,
        max_tokens: options.maxTokens ?? 4096
      })
    });

    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After") || "30";
      throw {
        status: 429,
        code: "RATE_LIMITED",
        message: "AI provider rate limit reached. Please wait a moment and try again.",
        extraHeaders: { "Retry-After": retryAfter }
      };
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw {
        status: 502,
        code: "AI_PROVIDER_ERROR",
        message: `AI provider returned HTTP ${response.status}.`,
        details: errText.slice(0, 300)
      };
    }

    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content;
    if (!content || typeof content !== "string") {
      throw {
        status: 502,
        code: "EMPTY_AI_RESPONSE",
        message: "AI provider returned an empty response."
      };
    }
    return content;
  } catch (err) {
    if (err?.name === "AbortError") {
      throw {
        status: 504,
        code: "AI_TIMEOUT",
        message: `AI request timed out after ${timeoutMs}ms.`
      };
    }
    if (err?.status && err?.code) throw err;
    throw {
      status: 502,
      code: "UPSTREAM_FETCH_FAILED",
      message: "Failed to communicate with AI provider.",
      details: String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

function generateMockQuestions({ documentText, documentName, questionCount, questionTypes, language }) {
  const sentences = documentText
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);

  const isVi =
    language === "vi" ||
    (language !== "en" && /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(documentText));

  const types = Array.isArray(questionTypes) && questionTypes.length ? questionTypes : ["mcq", "short_answer"];
  const result = [];

  for (let i = 0; i < questionCount; i++) {
    const type = types[i % types.length];
    const excerpt = sentences[i % Math.max(1, sentences.length)] || documentText.slice(0, 140);
    const shortExcerpt = excerpt.slice(0, 110);

    if (type === "mcq") {
      result.push({
        id: `q_${i + 1}`,
        type: "mcq",
        question: isVi
          ? `Theo tài liệu "${documentName}", nhận định nào sau đây phản ánh đúng nội dung: "${shortExcerpt}"?`
          : `According to "${documentName}", which statement accurately reflects: "${shortExcerpt}"?`,
        options: isVi
          ? {
              A: `Nội dung chính xác được nêu trực tiếp: ${shortExcerpt}`,
              B: `Thông tin trái ngược hoàn toàn với phần trình bày trong tài liệu`,
              C: `Chi tiết không được đề cập trong đoạn trích nguồn`,
              D: `Kết luận suy diễn không có cơ sở từ tài liệu`
            }
          : {
              A: `Directly supported by the source text: ${shortExcerpt}`,
              B: `Contradicts the statement presented in the document`,
              C: `Unrelated detail not mentioned in the source passage`,
              D: `Unsupported assumption beyond the document scope`
            },
        correctAnswer: "A",
        explanation: isVi
          ? `Đáp án A đúng vì bám sát trực tiếp nội dung gốc trong tài liệu: "${shortExcerpt}".`
          : `Option A is correct because it directly aligns with the source passage: "${shortExcerpt}".`,
        sourceReference: `${documentName} — Đoạn ${i + 1}`,
        topic: isVi ? "Kiến thức trọng tâm" : "Core Concept"
      });
    } else {
      result.push({
        id: `q_${i + 1}`,
        type: "short_answer",
        question: isVi
          ? `Dựa vào tài liệu "${documentName}", hãy tóm tắt ý chính liên quan đến: "${shortExcerpt}"`
          : `Based on "${documentName}", summarize the key idea related to: "${shortExcerpt}"`,
        options: null,
        correctAnswer: shortExcerpt,
        explanation: isVi
          ? `Câu trả lời cần nêu đúng ý cốt lõi được đề cập trong tài liệu gốc: "${shortExcerpt}".`
          : `The answer should capture the core point stated in the source document: "${shortExcerpt}".`,
        sourceReference: `${documentName} — Đoạn ${i + 1}`,
        topic: isVi ? "Tổng hợp kiến thức" : "Concept Synthesis"
      });
    }
  }
  return result;
}

function generateMockAnalysis({ documentName, questions, language }) {
  const incorrect = questions.filter((q) => !q.isCorrect);
  const correct = questions.filter((q) => q.isCorrect);
  const isVi = language === "vi" || /[àáạảãâầấậẩẫăằắặẳẵ]/i.test(JSON.stringify(questions));

  return {
    incorrectAnalyses: incorrect.map((q) => ({
      questionId: q.id,
      whatQuestionAsks: isVi
        ? `Câu hỏi kiểm tra khả năng hiểu nội dung: "${q.question}"`
        : `This question tests your understanding of: "${q.question}"`,
      userSelected: q.userAnswer || (isVi ? "(Chưa trả lời)" : "(No answer)"),
      correctAnswer: q.correctAnswer,
      whyUserWrong: isVi
        ? `Lựa chọn "${q.userAnswer || "trống"}" chưa khớp với thông tin được chứng minh trong tài liệu nguồn.`
        : `Your answer "${q.userAnswer || "blank"}" does not match the evidence in the source document.`,
      whyCorrectRight: q.explanation,
      relevantConceptFromPdf: q.sourceReference || documentName
    })),
    overallAnalysis: {
      strongAreas: correct.length
        ? [isVi ? `Nắm vững ${correct.length} câu hỏi về kiến thức nền tảng` : `Strong grasp on ${correct.length} core concept questions`]
        : [isVi ? "Đã hoàn thành bài kiểm tra và có dữ liệu để rà soát" : "Completed the full assessment for diagnostic review"],
      weakAreas: incorrect.length
        ? [isVi ? `Cần củng cố ${incorrect.length} câu hỏi trả lời sai` : `Needs review on ${incorrect.length} missed questions`]
        : [isVi ? "Chưa ghi nhận lỗ hổng lớn trong đề này" : "No major gaps detected in this attempt"],
      recurringMistakes: incorrect.length
        ? [isVi ? "Nhầm lẫn chi tiết giữa các mệnh đề gần nghĩa" : "Confusing closely worded statements from the source"]
        : [],
      misunderstoodConcepts: incorrect.map((q) => q.topic || (isVi ? "Khái niệm trọng tâm" : "Core concept")),
      knowledgeGaps: incorrect.length
        ? [isVi ? `Cần đọc kỹ lại các phần liên quan trong ${documentName}` : `Re-read the referenced sections in ${documentName}`]
        : [],
      recommendedRevisionTopics: incorrect.length
        ? [...new Set(incorrect.map((q) => q.topic || documentName))]
        : [isVi ? "Luyện tập thêm câu hỏi nâng cao" : "Practice advanced application questions"],
      actionableStudyPlan: isVi
        ? [
            "Đọc lại từng giải thích cho các câu làm sai và đối chiếu với đoạn trích PDF.",
            "Sử dụng tính năng 'Làm lại các câu sai' để kiểm tra lại mức độ ghi nhớ.",
            "Đặt câu hỏi cho AI ở khung chat bên dưới về bất kỳ khái niệm nào chưa rõ."
          ]
        : [
            "Review each incorrect question explanation alongside the PDF reference.",
            "Use 'Retry Incorrect Questions' to verify retention.",
            "Ask the AI follow-up chat below about any unclear concept."
          ]
    }
  };
}

async function handleGenerateQuestions(request, env, corsHeaders) {
  const body = await readJsonBody(request);
  const documentText = typeof body.documentText === "string" ? body.documentText.trim() : "";
  const documentName = typeof body.documentName === "string" && body.documentName.trim() ? body.documentName.trim() : "Document.pdf";
  const questionCount = Number.isInteger(body.questionCount) ? body.questionCount : 10;
  const questionTypes = Array.isArray(body.questionTypes) && body.questionTypes.length ? body.questionTypes : ["mcq", "short_answer"];
  const language = ["vi", "en", "auto"].includes(body.language) ? body.language : "auto";
  const difficulty = ["easy", "medium", "hard", "mixed"].includes(body.difficulty) ? body.difficulty : "mixed";

  if (documentText.length < 50) {
    return errorResponse(
      "INSUFFICIENT_TEXT",
      "Extracted document text is too short (minimum 50 characters required).",
      400,
      corsHeaders
    );
  }
  if (questionCount < 1 || questionCount > 30) {
    return errorResponse("INVALID_QUESTION_COUNT", "questionCount must be an integer between 1 and 30.", 400, corsHeaders);
  }
  const validTypes = questionTypes.filter((t) => t === "mcq" || t === "short_answer");
  if (validTypes.length === 0) {
    return errorResponse("INVALID_QUESTION_TYPES", "questionTypes must include 'mcq' and/or 'short_answer'.", 400, corsHeaders);
  }

  const clippedText = documentText.slice(0, MAX_DOC_CHARS_GENERATE);

  if (env?.MOCK_AI === "true") {
    const questions = generateMockQuestions({
      documentText: clippedText,
      documentName,
      questionCount,
      questionTypes: validTypes,
      language
    });
    return jsonResponse(
      {
        questions,
        meta: {
          documentName,
          generatedCount: questions.length,
          model: "mock-ai-offline",
          provider: "local-mock"
        }
      },
      200,
      corsHeaders
    );
  }

  const langInstruction =
    language === "vi"
      ? "Write all questions, options, explanations, and topics in Vietnamese."
      : language === "en"
      ? "Write all questions, options, explanations, and topics in English."
      : "Match the primary language of the source document (Vietnamese if the document is in Vietnamese, English if in English).";

  const systemPrompt = `You are an expert educational assessment designer for secondary-school and university students.
Your task is to generate high-quality examination questions strictly grounded in the provided document text.
${langInstruction}
Difficulty target: ${difficulty}.
Allowed question types: ${validTypes.join(", ")}.

STRICT RULES:
1. Every question MUST be answerable directly from the provided document text. Do not invent facts outside the document.
2. For "mcq" questions:
   - Provide EXACTLY 4 distinct, non-overlapping options labeled "A", "B", "C", "D".
   - Exactly ONE option must be correct.
   - "correctAnswer" must be one of "A", "B", "C", or "D".
3. For "short_answer" questions:
   - Set "options" to null.
   - Set "correctAnswer" to a concise, accurate model answer.
4. Every question must include "explanation" (educational, clear) and "sourceReference" (exact section/quote from the document).
5. Return ONLY valid JSON matching this exact structure (no markdown commentary outside JSON):
{
  "questions": [
    {
      "id": "q_1",
      "type": "mcq",
      "question": "...",
      "options": { "A": "...", "B": "...", "C": "...", "D": "..." },
      "correctAnswer": "A",
      "explanation": "...",
      "sourceReference": "...",
      "topic": "..."
    }
  ]
}`;

  const userPrompt = `Document Name: ${documentName}
Generate exactly ${questionCount} questions using types [${validTypes.join(", ")}].

--- SOURCE DOCUMENT START ---
${clippedText}
--- SOURCE DOCUMENT END ---`;

  const rawAi = await callOpenRouter(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt }
    ],
    env,
    { temperature: 0.25, maxTokens: 4096 }
  );

  let parsed;
  try {
    parsed = extractJsonFromAiText(rawAi);
  } catch {
    return errorResponse("INVALID_AI_RESPONSE", "AI returned malformed JSON that could not be parsed.", 502, corsHeaders);
  }

  const questions = validateAndNormalizeQuestions(parsed?.questions, documentName);
  if (questions.length === 0) {
    return errorResponse("INVALID_AI_RESPONSE", "AI response contained no valid questions matching the required schema.", 502, corsHeaders);
  }

  return jsonResponse(
    {
      questions,
      meta: {
        documentName,
        generatedCount: questions.length,
        model: env?.AI_MODEL || DEFAULT_MODEL,
        provider: env?.AI_PROVIDER || DEFAULT_PROVIDER
      }
    },
    200,
    corsHeaders
  );
}

async function handleFeedback(request, env, corsHeaders) {
  const body = await readJsonBody(request);
  const mode = body.mode;

  if (mode !== "analyse" && mode !== "chat") {
    return errorResponse("INVALID_MODE", "mode must be either 'analyse' or 'chat'.", 400, corsHeaders);
  }

  const documentName = typeof body.documentName === "string" ? body.documentName.trim() : "Document.pdf";
  const documentText = typeof body.documentText === "string" ? body.documentText.slice(0, MAX_DOC_CHARS_FEEDBACK) : "";
  const language = ["vi", "en", "auto"].includes(body.language) ? body.language : "auto";

  if (mode === "analyse") {
    const questions = Array.isArray(body.questions) ? body.questions : [];
    const examSummary = body.examSummary && typeof body.examSummary === "object" ? body.examSummary : {};
    if (questions.length === 0) {
      return errorResponse("MISSING_QUESTIONS", "questions array is required for analyse mode.", 400, corsHeaders);
    }

    if (env?.MOCK_AI === "true") {
      const analysis = generateMockAnalysis({ documentName, questions, language });
      return jsonResponse({ mode: "analyse", ...analysis }, 200, corsHeaders);
    }

    const langInstruction =
      language === "vi"
        ? "Write all feedback in clear, encouraging, educational Vietnamese suitable for secondary-school students."
        : language === "en"
        ? "Write all feedback in clear, educational English suitable for secondary-school students."
        : "Match the language of the exam questions (Vietnamese or English).";

    const systemPrompt = `You are a supportive, insightful AI tutor providing structured post-exam feedback.
${langInstruction}

STRICT RULES:
1. Do NOT change or recalculate the official score or correct/incorrect status.
2. Stage 1 ("incorrectAnalyses"): For EVERY incorrect question in the input, provide a separate object explaining:
   - questionId
   - whatQuestionAsks
   - userSelected
   - correctAnswer
   - whyUserWrong
   - whyCorrectRight
   - relevantConceptFromPdf (grounded in the source PDF)
3. Stage 2 ("overallAnalysis"): Analyse the entire exam and return:
   - strongAreas (array of strings)
   - weakAreas (array of strings)
   - recurringMistakes (array of strings)
   - misunderstoodConcepts (array of strings)
   - knowledgeGaps (array of strings)
   - recommendedRevisionTopics (array of strings)
   - actionableStudyPlan (array of concrete, actionable study steps — avoid generic fluff)
4. Return ONLY valid JSON matching:
{
  "incorrectAnalyses": [...],
  "overallAnalysis": {
    "strongAreas": [...],
    "weakAreas": [...],
    "recurringMistakes": [...],
    "misunderstoodConcepts": [...],
    "knowledgeGaps": [...],
    "recommendedRevisionTopics": [...],
    "actionableStudyPlan": [...]
  }
}`;

    const userPrompt = `Document: ${documentName}
Exam Summary: ${JSON.stringify(examSummary)}
Questions & Student Responses:
${JSON.stringify(questions, null, 2)}

Source PDF Excerpt:
${documentText || "(No source text available)"}`;

    const rawAi = await callOpenRouter(
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ],
      env,
      { temperature: 0.3, maxTokens: 4096 }
    );

    let parsed;
    try {
      parsed = extractJsonFromAiText(rawAi);
    } catch {
      return errorResponse("INVALID_AI_RESPONSE", "AI returned malformed JSON for feedback analysis.", 502, corsHeaders);
    }

    const incorrectAnalyses = Array.isArray(parsed?.incorrectAnalyses) ? parsed.incorrectAnalyses : [];
    const overall = parsed?.overallAnalysis && typeof parsed.overallAnalysis === "object" ? parsed.overallAnalysis : {};

    return jsonResponse(
      {
        mode: "analyse",
        incorrectAnalyses,
        overallAnalysis: {
          strongAreas: Array.isArray(overall.strongAreas) ? overall.strongAreas : [],
          weakAreas: Array.isArray(overall.weakAreas) ? overall.weakAreas : [],
          recurringMistakes: Array.isArray(overall.recurringMistakes) ? overall.recurringMistakes : [],
          misunderstoodConcepts: Array.isArray(overall.misunderstoodConcepts) ? overall.misunderstoodConcepts : [],
          knowledgeGaps: Array.isArray(overall.knowledgeGaps) ? overall.knowledgeGaps : [],
          recommendedRevisionTopics: Array.isArray(overall.recommendedRevisionTopics) ? overall.recommendedRevisionTopics : [],
          actionableStudyPlan: Array.isArray(overall.actionableStudyPlan) ? overall.actionableStudyPlan : []
        }
      },
      200,
      corsHeaders
    );
  }

  // mode === "chat"
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) {
    return errorResponse("MISSING_MESSAGE", "message is required for chat mode.", 400, corsHeaders);
  }

  const history = Array.isArray(body.history)
    ? body.history
        .filter((h) => h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
        .slice(-20)
    : [];
  const examContext = body.examContext ? JSON.stringify(body.examContext).slice(0, 15000) : "{}";

  if (env?.MOCK_AI === "true") {
    const hasDoc = documentText.trim().length > 0;
    const isVi = language === "vi" || /[àáạảãâầấậẩẫ]/i.test(message);
    const reply = hasDoc
      ? isVi
        ? `Dựa trên tài liệu "${documentName}" và bài làm của bạn: "${documentText.slice(0, 180)}...". Nếu bạn cần làm rõ câu hỏi cụ thể nào, hãy nêu số thứ tự câu nhé!`
        : `Based on "${documentName}" and your exam context: "${documentText.slice(0, 180)}...". Feel free to ask about a specific question number!`
      : isVi
      ? "Tài liệu nguồn hiện không có đủ thông tin để trả lời chính xác câu hỏi này."
      : "The source material does not contain enough information to answer this question accurately.";
    return jsonResponse({ mode: "chat", reply, groundedInSource: hasDoc }, 200, corsHeaders);
  }

  const systemPrompt = `You are a patient, accurate AI study tutor helping a student review their exam and understand the source PDF.
STRICT GROUNDING RULE:
- Answer using the provided Source PDF text and Exam Context whenever possible.
- If the source material does NOT contain enough information to answer the student's question, you MUST clearly state that the source document does not contain enough information rather than inventing an explanation.
- Keep explanations clear, structured, and appropriate for secondary-school students. Match the student's language (Vietnamese or English).

Document Name: ${documentName}
Exam Context:
${examContext}

Source PDF Text:
${documentText || "(No source text provided)"}`;

  const messages = [
    { role: "system", content: systemPrompt },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: message }
  ];

  const reply = await callOpenRouter(messages, env, { temperature: 0.35, maxTokens: 2048 });
  return jsonResponse({ mode: "chat", reply, groundedInSource: Boolean(documentText) }, 200, corsHeaders);
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (request.method === "GET" && path === "/health") {
        return jsonResponse(
          {
            status: "ok",
            service: "mytest-ai-learning-api",
            provider: env?.AI_PROVIDER || DEFAULT_PROVIDER,
            model: env?.AI_MODEL || DEFAULT_MODEL,
            mockMode: env?.MOCK_AI === "true",
            timestamp: new Date().toISOString()
          },
          200,
          corsHeaders
        );
      }

      if (request.method === "POST" && path === "/generate-questions") {
        return await handleGenerateQuestions(request, env, corsHeaders);
      }

      if (request.method === "POST" && path === "/feedback") {
        return await handleFeedback(request, env, corsHeaders);
      }

      return errorResponse("NOT_FOUND", `Route ${request.method} ${path} not found.`, 404, corsHeaders);
    } catch (err) {
      if (err?.status && err?.code) {
        return errorResponse(err.code, err.message, err.status, corsHeaders, err.details, err.extraHeaders || {});
      }
      return errorResponse("INTERNAL_ERROR", "An unexpected server error occurred.", 500, corsHeaders);
    }
  }
};

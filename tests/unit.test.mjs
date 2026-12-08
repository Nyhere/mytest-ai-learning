import test from "node:test";
import assert from "node:assert/strict";

import worker, { validateAndNormalizeQuestions, extractJsonFromAiText } from "../backend/src/index.js";
import { buildQuizQuestions, shuffleMcqOptions, gradeExam } from "../frontend/js/quizEngine.js";
import { escapeHtml, renderSafeMarkdown } from "../frontend/js/sanitize.js";

const mockEnv = {
  MOCK_AI: "true",
  AI_MODEL: "google/gemini-2.0-flash-001",
  AI_PROVIDER: "openrouter",
  ALLOWED_ORIGINS: "*"
};

test("GET /health returns 200 ok with provider and model", async () => {
  const req = new Request("http://localhost/health", { method: "GET" });
  const res = await worker.fetch(req, mockEnv);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, "ok");
  assert.equal(data.provider, "openrouter");
});

test("POST /generate-questions validates short text (400)", async () => {
  const req = new Request("http://localhost/generate-questions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ documentText: "Too short", questionCount: 5 })
  });
  const res = await worker.fetch(req, mockEnv);
  assert.equal(res.status, 400);
  const data = await res.json();
  assert.equal(data.error.code, "INSUFFICIENT_TEXT");
});

test("POST /generate-questions returns structured MCQ and short-answer questions", async () => {
  const sampleText =
    "Quang hợp là quá trình thực vật sử dụng năng lượng ánh sáng mặt trời để tổng hợp chất hữu cơ từ khí CO2 và nước. Diệp lục đóng vai trò hấp thụ ánh sáng.";
  const req = new Request("http://localhost/generate-questions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      documentText: sampleText,
      documentName: "SinhHoc11.pdf",
      questionCount: 4,
      questionTypes: ["mcq", "short_answer"],
      language: "vi"
    })
  });
  const res = await worker.fetch(req, mockEnv);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.questions.length, 4);
  assert.equal(data.questions[0].type, "mcq");
  assert.ok(data.questions[0].options.A);
  assert.ok(data.questions[0].options.D);
  assert.equal(data.questions[1].type, "short_answer");
});

test("validateAndNormalizeQuestions rejects duplicate MCQ options and invalid correctAnswer", () => {
  const raw = [
    {
      id: "q1",
      type: "mcq",
      question: "Valid?",
      options: { A: "One", B: "Two", C: "Three", D: "Four" },
      correctAnswer: "B",
      explanation: "Because B.",
      sourceReference: "Page 1"
    },
    {
      id: "q2",
      type: "mcq",
      question: "Duplicate options?",
      options: { A: "Same", B: "Same", C: "Three", D: "Four" },
      correctAnswer: "A",
      explanation: "Invalid"
    },
    {
      id: "q3",
      type: "mcq",
      question: "Bad answer key?",
      options: { A: "1", B: "2", C: "3", D: "4" },
      correctAnswer: "E",
      explanation: "Invalid"
    }
  ];
  const valid = validateAndNormalizeQuestions(raw, "Test.pdf");
  assert.equal(valid.length, 1);
  assert.equal(valid[0].id, "q1");
});

test("extractJsonFromAiText parses fenced JSON blocks", () => {
  const parsed = extractJsonFromAiText('```json\n{"questions": []}\n```');
  assert.deepEqual(parsed, { questions: [] });
});

test("POST /feedback supports analyse and chat modes", async () => {
  const analyseReq = new Request("http://localhost/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "analyse",
      documentName: "VatLy.pdf",
      documentText: "Định luật II Newton phát biểu gia tốc tỷ lệ thuận với lực tác dụng.",
      examSummary: { score: 5, totalQuestions: 2, correctCount: 1, incorrectCount: 1, accuracy: 50 },
      questions: [
        { id: "q1", question: "Câu 1", userAnswer: "A", correctAnswer: "A", isCorrect: true, explanation: "Đúng" },
        { id: "q2", question: "Câu 2", userAnswer: "B", correctAnswer: "C", isCorrect: false, explanation: "Sai" }
      ]
    })
  });
  const analyseRes = await worker.fetch(analyseReq, mockEnv);
  assert.equal(analyseRes.status, 200);
  const analyseData = await analyseRes.json();
  assert.equal(analyseData.incorrectAnalyses.length, 1);
  assert.ok(Array.isArray(analyseData.overallAnalysis.actionableStudyPlan));

  const chatReq = new Request("http://localhost/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      mode: "chat",
      documentName: "VatLy.pdf",
      documentText: "Định luật II Newton: F = m * a.",
      message: "Công thức là gì?"
    })
  });
  const chatRes = await worker.fetch(chatReq, mockEnv);
  assert.equal(chatRes.status, 200);
  const chatData = await chatRes.json();
  assert.ok(chatData.reply.length > 0);
});

test("shuffleMcqOptions remaps correctAnswer accurately and gradeExam scores correctly", () => {
  const original = {
    id: "q_remap",
    type: "mcq",
    question: "Thủ đô của Việt Nam là?",
    options: {
      A: "Đà Nẵng",
      B: "Hà Nội",
      C: "Huế",
      D: "Cần Thơ"
    },
    correctAnswer: "B",
    explanation: "Hà Nội là thủ đô."
  };

  // Run 20 shuffles to verify invariant: options[correctAnswer] === "Hà Nội"
  for (let i = 0; i < 20; i++) {
    const shuffled = shuffleMcqOptions(original);
    assert.equal(shuffled.options[shuffled.correctAnswer], "Hà Nội");
    const gradeRight = gradeExam([shuffled], { q_remap: shuffled.correctAnswer });
    assert.equal(gradeRight.correctCount, 1);
    assert.equal(gradeRight.accuracy, 100);
  }
});

test("buildQuizQuestions selects exact subset when count < available", () => {
  const pool = Array.from({ length: 10 }, (_, i) => ({
    id: `q_${i + 1}`,
    type: "short_answer",
    question: `Q${i + 1}`,
    options: null,
    correctAnswer: `A${i + 1}`,
    explanation: "Exp"
  }));
  const subset = buildQuizQuestions(pool, { count: 4, shuffleQuestions: true, shuffleOptions: false });
  assert.equal(subset.length, 4);
  const uniqueIds = new Set(subset.map((q) => q.id));
  assert.equal(uniqueIds.size, 4);
});

test("sanitize.js prevents HTML/script injection", () => {
  const malicious = `<script>alert('xss')</script><img src=x onerror=alert(1)> **bold**`;
  const escaped = escapeHtml(malicious);
  assert.ok(!escaped.includes("<script>"));
  const mdHtml = renderSafeMarkdown(malicious);
  assert.ok(!mdHtml.includes("<script>"));
  assert.ok(!mdHtml.includes("<img"));
  assert.ok(mdHtml.includes("<strong>bold</strong>"));
});

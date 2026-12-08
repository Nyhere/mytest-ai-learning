/**
 * IndexedDB + localStorage persistence layer for MyTest AI Learning.
 * Large PDF extracted text, question banks, exam history, and AI chat logs
 * are stored in IndexedDB. Lightweight preferences are stored in localStorage.
 */

const DB_NAME = "mytest_ai_learning_db";
const DB_VERSION = 1;
const SETTINGS_KEY = "mytest_settings_v1";

const DEFAULT_SETTINGS = {
  apiBaseUrl: "https://mytest-ai-api.nynek1147.workers.dev",
  uiLanguage: "vi",
  defaultQuestionCount: 10,
  defaultTimeLimit: 15
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(partial) {
  const next = { ...loadSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("documents")) {
        db.createObjectStore("documents", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("questionBanks")) {
        db.createObjectStore("questionBanks", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("examHistory")) {
        db.createObjectStore("examHistory", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("feedbackChats")) {
        db.createObjectStore("feedbackChats", { keyPath: "examId" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(storeName, mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = operation(store);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Documents
export const saveDocument = (doc) => withStore("documents", "readwrite", (s) => s.put(doc));
export const getDocument = (id) => withStore("documents", "readonly", (s) => s.get(id));
export const listDocuments = async () => {
  const items = await withStore("documents", "readonly", (s) => s.getAll());
  return (items || []).sort((a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0));
};
export const deleteDocument = (id) => withStore("documents", "readwrite", (s) => s.delete(id));

// Question Banks
export const saveQuestionBank = (bank) => withStore("questionBanks", "readwrite", (s) => s.put(bank));
export const getQuestionBank = (id) => withStore("questionBanks", "readonly", (s) => s.get(id));
export const listQuestionBanks = async () => {
  const items = await withStore("questionBanks", "readonly", (s) => s.getAll());
  return (items || []).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
};
export const deleteQuestionBank = (id) => withStore("questionBanks", "readwrite", (s) => s.delete(id));

// Exam History
export const saveExamAttempt = (attempt) => withStore("examHistory", "readwrite", (s) => s.put(attempt));
export const getExamAttempt = (id) => withStore("examHistory", "readonly", (s) => s.get(id));
export const listExamHistory = async () => {
  const items = await withStore("examHistory", "readonly", (s) => s.getAll());
  return (items || []).sort((a, b) => (b.submittedAt || 0) - (a.submittedAt || 0));
};

// Feedback Chats
export const saveFeedbackChat = (chatRecord) => withStore("feedbackChats", "readwrite", (s) => s.put(chatRecord));
export const getFeedbackChat = (examId) => withStore("feedbackChats", "readonly", (s) => s.get(examId));

export async function clearAllUserData() {
  const db = await openDatabase();
  const stores = ["documents", "questionBanks", "examHistory", "feedbackChats"];
  await Promise.all(
    stores.map(
      (name) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(name, "readwrite");
          const req = tx.objectStore(name).clear();
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
        })
    )
  );
}

/**
 * Validates and normalizes an imported question bank JSON object.
 */
export function parseImportedBankJson(rawJsonText) {
  let parsed;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error("Tệp JSON không hợp lệ / Invalid JSON file.");
  }

  const banksToImport = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.questionBanks)
    ? parsed.questionBanks
    : [parsed];

  const validBanks = [];
  for (const item of banksToImport) {
    if (!item || typeof item !== "object" || !Array.isArray(item.questions) || item.questions.length === 0) {
      continue;
    }
    const cleanQuestions = item.questions.filter(
      (q) =>
        q &&
        typeof q.question === "string" &&
        q.question.trim() &&
        typeof q.correctAnswer === "string" &&
        q.correctAnswer.trim() &&
        (q.type === "short_answer" ||
          (q.type === "mcq" && q.options && q.options.A && q.options.B && q.options.C && q.options.D))
    );
    if (cleanQuestions.length === 0) continue;

    validBanks.push({
      id: `bank_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      documentId: item.documentId || null,
      documentName: String(item.documentName || item.title || "Imported.pdf"),
      title: String(item.title || item.documentName || "Imported Question Bank"),
      language: item.language || "auto",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      questions: cleanQuestions.map((q, idx) => ({
        id: q.id || `q_${idx + 1}`,
        type: q.type,
        question: q.question.trim(),
        options: q.type === "mcq" ? q.options : null,
        correctAnswer: q.correctAnswer.trim(),
        explanation: String(q.explanation || "").trim() || "—",
        sourceReference: String(q.sourceReference || item.documentName || "Imported"),
        topic: String(q.topic || "General")
      }))
    });
  }

  if (validBanks.length === 0) {
    throw new Error("Không tìm thấy bộ câu hỏi hợp lệ trong tệp JSON / No valid question bank found in JSON.");
  }
  return validBanks;
}

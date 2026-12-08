import { escapeHtml, renderSafeMarkdown } from "./sanitize.js";
import { t } from "./i18n.js";
import {
  loadSettings,
  saveSettings,
  saveDocument,
  getDocument,
  listDocuments,
  deleteDocument,
  saveQuestionBank,
  getQuestionBank,
  listQuestionBanks,
  deleteQuestionBank,
  saveExamAttempt,
  getExamAttempt,
  listExamHistory,
  saveFeedbackChat,
  getFeedbackChat,
  clearAllUserData,
  parseImportedBankJson
} from "./storage.js";
import { extractTextFromPdfFile } from "./pdfExtractor.js";
import { buildQuizQuestions, gradeExam } from "./quizEngine.js";
import {
  checkBackendHealth,
  generateQuestionsFromApi,
  requestExamAnalysisFromApi,
  sendFeedbackChatToApi
} from "./apiClient.js";

// Configure PDF.js worker if loaded from CDN
if (typeof window !== "undefined" && window.pdfjsLib) {
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
}

const state = {
  settings: loadSettings(),
  documents: [],
  banks: [],
  history: [],
  activeExam: null, // { bankId, bankTitle, documentId, documentName, questions, answers, currentIndex, timeLimitSeconds, remainingSeconds, timerId, startedAt, isSubmitted }
  currentResult: null,
  currentChatMessages: []
};

const $ = (id) => document.getElementById(id);

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function applyTranslations() {
  const lang = state.settings.uiLanguage || "vi";
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    if (key) el.textContent = t(lang, key);
  });
}

function navigateTo(sectionName) {
  document.querySelectorAll(".section-view").forEach((el) => el.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach((el) => el.classList.remove("active"));

  const target = $(`section-${sectionName}`);
  if (target) target.classList.add("active");
  const navBtn = document.querySelector(`.nav-item[data-section="${sectionName}"]`);
  if (navBtn) navBtn.classList.add("active");

  $("sidebar")?.classList.remove("open");

  if (sectionName === "chat") renderChatBoxes();
  if (sectionName === "feedback") renderFeedbackSection();
  if (sectionName === "results") renderResultsSection();
}

async function refreshAllData() {
  const [docs, banks, history] = await Promise.all([
    listDocuments(),
    listQuestionBanks(),
    listExamHistory()
  ]);
  state.documents = docs;
  state.banks = banks;
  state.history = history;

  if (!state.currentResult && history.length > 0) {
    state.currentResult = history[0];
    const chatRec = await getFeedbackChat(state.currentResult.id);
    state.currentChatMessages = chatRec?.messages || [];
  }

  $("navDocsCount").textContent = String(docs.length);
  $("navBanksCount").textContent = String(banks.length);

  renderDashboard();
  renderUploadList();
  renderBanks();
  renderQuizConfig();
  renderResultsSection();
  renderFeedbackSection();
  renderChatBoxes();
}

/* ==================== 1. DASHBOARD ==================== */
function renderDashboard() {
  const totalQuestions = state.banks.reduce((sum, b) => sum + (b.questions?.length || 0), 0);
  const avgAcc =
    state.history.length > 0
      ? Math.round(
          (state.history.reduce((sum, h) => sum + (h.accuracy || 0), 0) / state.history.length) * 10
        ) / 10
      : 0;

  $("statBanksVal").textContent = String(state.banks.length);
  $("statQuestionsVal").textContent = String(totalQuestions);
  $("statExamsVal").textContent = String(state.history.length);
  $("statAccuracyVal").textContent = `${avgAcc}%`;

  const banksEl = $("dashRecentBanks");
  if (state.banks.length === 0) {
    banksEl.innerHTML = `<p class="muted">Chưa có bộ câu hỏi nào. Hãy tải lên một tệp PDF để bắt đầu!</p>`;
  } else {
    banksEl.innerHTML = state.banks
      .slice(0, 4)
      .map(
        (b) => `
      <div class="file-item" style="margin-bottom:10px;">
        <div>
          <strong>${escapeHtml(b.title)}</strong>
          <div class="muted">${b.questions.length} câu hỏi · ${escapeHtml(b.documentName)}</div>
        </div>
        <button class="btn btn-secondary btn-sm" data-launch-bank="${escapeHtml(b.id)}">Làm bài</button>
      </div>`
      )
      .join("");
  }

  const examsEl = $("dashRecentExams");
  if (state.history.length === 0) {
    examsEl.innerHTML = `<p class="muted">Chưa có bài thi nào được hoàn thành.</p>`;
  } else {
    examsEl.innerHTML = state.history
      .slice(0, 4)
      .map(
        (h) => `
      <div class="file-item" style="margin-bottom:10px;">
        <div>
          <strong>${escapeHtml(h.bankTitle)}</strong>
          <div class="muted">Điểm: ${h.score}/10 (${h.accuracy}%) · ${new Date(h.submittedAt).toLocaleString()}</div>
        </div>
        <button class="btn btn-ghost btn-sm" data-view-attempt="${escapeHtml(h.id)}">Xem</button>
      </div>`
      )
      .join("");
  }
}

/* ==================== 2. PDF UPLOAD & AI GENERATION ==================== */
async function handlePdfFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  for (const file of files) {
    const docId = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const record = {
      id: docId,
      name: file.name,
      size: file.size,
      pageCount: 0,
      extractedText: "",
      status: "processing",
      error: null,
      uploadedAt: Date.now()
    };
    await saveDocument(record);
    await refreshAllData();

    try {
      const result = await extractTextFromPdfFile(file);
      record.pageCount = result.pageCount;
      record.extractedText = result.text;
      record.status = "ready";
      record.error = null;
    } catch (err) {
      record.status = "error";
      record.error = err?.message || "Không thể trích xuất nội dung từ PDF.";
    }
    await saveDocument(record);
    await refreshAllData();
  }
}

function renderUploadList() {
  const container = $("uploadFileList");
  if (state.documents.length === 0) {
    container.innerHTML = "";
    return;
  }

  const container.innerHTML = state.documents
    .map((doc) => {
      let badge = `<span class="pill pill-lavender">Đang xử lý...</span>`;
      if (doc.status === "ready") {
        badge = `<span class="pill pill-success">Sẵn sàng (${doc.pageCount} trang · ${doc.extractedText.length.toLocaleString()} ký tự)</span>`;
      } else if (doc.status === "error") {
        badge = `<span class="pill pill-danger">Lỗi trích xuất</span>`;
      }

      return `
      <div class="file-item">
        <div style="flex:1; min-width:220px;">
          <strong>📄 ${escapeHtml(doc.name)}</strong>
          <div class="muted">${formatBytes(doc.size)} · ${badge}</div>
          ${doc.error ? `<div class="alert alert-danger mt-2" style="margin-bottom:0;">${escapeHtml(doc.error)}</div>` : ""}
        </div>
        <div class="flex-gap">
          ${
            doc.status === "ready"
              ? `<button class="btn btn-primary btn-sm" data-generate-doc="${escapeHtml(doc.id)}">✨ Tạo câu hỏi AI</button>`
              : ""
          }
          <button class="btn btn-danger btn-sm" data-delete-doc="${escapeHtml(doc.id)}">Xóa</button>
        </div>
      </div>`;
    })
    .join("");
}

async function generateQuestionsForDocument(docId) {
  const doc = await getDocument(docId);
  const alertEl = $("genStatusAlert");
  if (!doc || doc.status !== "ready" || !doc.extractedText) {
    alertEl.className = "alert alert-danger";
    alertEl.textContent = "Không thể tạo câu hỏi vì tài liệu PDF chưa được trích xuất thành công.";
    alertEl.style.display = "block";
    return;
  }

  const count = Math.max(1, Math.min(30, Number($("genCountInput").value) || 8));
  const typeVal = $("genTypeSelect").value;
  const questionTypes = typeVal === "both" ? ["mcq", "short_answer"] : [typeVal];
  const language = $("genLangSelect").value;

  alertEl.className = "alert alert-info";
  alertEl.textContent = `🌸 Đang phân tích "${doc.name}" và tạo ${count} câu hỏi bằng AI...`;
  alertEl.style.display = "block";

  try {
    const res = await generateQuestionsFromApi(state.settings.apiBaseUrl, {
      documentText: doc.extractedText,
      documentName: doc.name,
      questionCount: count,
      questionTypes,
      language
    });

    const bank = {
      id: `bank_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      documentId: doc.id,
      documentName: doc.name,
      title: doc.name.replace(/\.pdf$/i, ""),
      language,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      questions: res.questions
    };
    await saveQuestionBank(bank);
    await refreshAllData();

    alertEl.className = "alert alert-success";
    alertEl.textContent = `✅ Đã tạo thành công bộ câu hỏi "${bank.title}" với ${bank.questions.length} câu hỏi!`;
  } catch (err) {
    alertEl.className = "alert alert-danger";
    alertEl.textContent = `❌ Tạo câu hỏi thất bại: ${err.message}`;
  }
}

/* ==================== 3. QUESTION BANKS ==================== */
function renderBanks() {
  const grid = $("banksGrid");
  if (state.banks.length === 0) {
    grid.innerHTML = `<div class="card muted">Chưa có bộ câu hỏi nào. Hãy tải lên PDF hoặc nhập tệp JSON.</div>`;
    return;
  }

  grid.innerHTML = state.banks
    .map((bank) => {
      const mcqCount = bank.questions.filter((q) => q.type === "mcq").length;
      const saCount = bank.questions.filter((q) => q.type === "short_answer").length;
      return `
      <div class="card">
        <div class="flex-between mb-2">
          <h3 style="margin:0;">${escapeHtml(bank.title)}</h3>
          <span class="pill pill-sakura">${bank.questions.length} câu</span>
        </div>
        <div class="muted mb-3">
          Nguồn: ${escapeHtml(bank.documentName)} · ${mcqCount} Trắc nghiệm, ${saCount} Tự luận ngắn
        </div>
        <div class="flex-gap">
          <button class="btn btn-primary btn-sm" data-launch-bank="${escapeHtml(bank.id)}">🚀 Làm bài</button>
          <button class="btn btn-secondary btn-sm" data-preview-bank="${escapeHtml(bank.id)}">👁️ Xem trước</button>
          <button class="btn btn-ghost btn-sm" data-export-bank="${escapeHtml(bank.id)}">📤 Xuất JSON</button>
          <button class="btn btn-danger btn-sm" data-delete-bank="${escapeHtml(bank.id)}">Xóa</button>
        </div>
      </div>`;
    })
    .join("");
}

function openPreviewModal(bankId) {
  const bank = state.banks.find((b) => b.id === bankId);
  if (!bank) return;
  $("previewModalTitle").textContent = `${bank.title} (${bank.questions.length} câu)`;
  $("previewModalBody").innerHTML = bank.questions
    .map(
      (q, i) => `
    <div class="card mb-3" style="padding:16px;">
      <div class="flex-between mb-2">
        <strong>Câu ${i + 1} (${q.type === "mcq" ? "Trắc nghiệm" : "Tự luận ngắn"})</strong>
        <span class="pill pill-lavender">${escapeHtml(q.topic || "General")}</span>
      </div>
      <p><strong>${escapeHtml(q.question)}</strong></p>
      ${
        q.type === "mcq" && q.options
          ? `<ul>${["A", "B", "C", "D"]
              .map(
                (lbl) =>
                  `<li><strong>${lbl}.</strong> ${escapeHtml(q.options[lbl])} ${
                    q.correctAnswer === lbl ? `<span class="pill pill-success">Đúng</span>` : ""
                  }</li>`
              )
              .join("")}</ul>`
          : `<p><span class="pill pill-success">Đáp án:</span> ${escapeHtml(q.correctAnswer)}</p>`
      }
      <div class="muted"><strong>Giải thích:</strong> ${escapeHtml(q.explanation)}</div>
      <div class="muted"><strong>Tham chiếu:</strong> ${escapeHtml(q.sourceReference)}</div>
    </div>`
    )
    .join("");
  $("previewModal").classList.add("open");
}

function downloadJsonFile(filename, dataObj) {
  const blob = new Blob([JSON.stringify(dataObj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ==================== 4. QUIZ CONFIGURATION ==================== */
function renderQuizConfig(preselectBankId = null) {
  const select = $("quizBankSelect");
  if (state.banks.length === 0) {
    select.innerHTML = `<option value="">-- Chưa có bộ câu hỏi --</option>`;
    $("quizAvailableHint").textContent = "Hãy tạo hoặc nhập bộ câu hỏi trước.";
    return;
  }

  const currentVal = preselectBankId || select.value || state.banks[0].id;
  select.innerHTML = state.banks
    .map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)} (${b.questions.length} câu)</option>`)
    .join("");
  if (state.banks.some((b) => b.id === currentVal)) {
    select.value = currentVal;
  }

  const chosen = state.banks.find((b) => b.id === select.value) || state.banks[0];
  $("quizCountInput").max = String(chosen.questions.length);
  if (Number($("quizCountInput").value) > chosen.questions.length) {
    $("quizCountInput").value = String(chosen.questions.length);
  }
  $("quizAvailableHint").textContent = `Bộ này có ${chosen.questions.length} câu hỏi. Nếu chọn ít hơn, hệ thống sẽ bốc ngẫu nhiên.`;
}

function startQuizFromConfig(customQuestions = null, customMeta = null) {
  const alertEl = $("quizConfigAlert");
  alertEl.style.display = "none";

  let bankTitle = customMeta?.bankTitle || "";
  let bankId = customMeta?.bankId || "";
  let documentId = customMeta?.documentId || null;
  let documentName = customMeta?.documentName || "";
  let sourceQuestions = customQuestions;

  if (!sourceQuestions) {
    const selectedId = $("quizBankSelect").value;
    const bank = state.banks.find((b) => b.id === selectedId);
    if (!bank || bank.questions.length === 0) {
      alertEl.textContent = "Vui lòng chọn một bộ câu hỏi hợp lệ.";
      alertEl.style.display = "block";
      return;
    }
    bankId = bank.id;
    bankTitle = bank.title;
    documentId = bank.documentId;
    documentName = bank.documentName;
    sourceQuestions = bank.questions;
  }

  const requestedCount = Number($("quizCountInput").value) || sourceQuestions.length;
  const timeLimitMinutes = Math.max(0, Number($("quizTimeInput").value) || 0);
  const shuffleQuestions = $("shuffleQuestionsToggle").checked;
  const shuffleOptions = $("shuffleOptionsToggle").checked;

  const quizQuestions = buildQuizQuestions(sourceQuestions, {
    count: customQuestions ? sourceQuestions.length : requestedCount,
    shuffleQuestions,
    shuffleOptions
  });

  if (state.activeExam?.timerId) {
    clearInterval(state.activeExam.timerId);
  }

  const timeLimitSeconds = timeLimitMinutes * 60;
  state.activeExam = {
    bankId,
    bankTitle,
    documentId,
    documentName,
    questions: quizQuestions,
    answers: {},
    currentIndex: 0,
    timeLimitSeconds,
    remainingSeconds: timeLimitSeconds,
    timerId: null,
    startedAt: Date.now(),
    isSubmitted: false
  };

  if (timeLimitSeconds > 0) {
    state.activeExam.timerId = setInterval(() => {
      if (!state.activeExam || state.activeExam.isSubmitted) return;
      state.activeExam.remainingSeconds -= 1;
      updateExamTimerDisplay();
      if (state.activeExam.remainingSeconds <= 0) {
        submitActiveExam(true);
      }
    }, 1000);
  }

  navigateTo("exam");
  renderExamInterface();
}

/* ==================== 5. EXAMINATION INTERFACE ==================== */
function updateExamTimerDisplay() {
  const exam = state.activeExam;
  const badge = $("examTimerBadge");
  if (!exam || !badge) return;
  if (exam.timeLimitSeconds === 0) {
    badge.textContent = `∞ ${t(state.settings.uiLanguage, "untimed")}`;
    badge.className = "pill pill-lavender";
  } else {
    badge.textContent = `⏱ ${formatDuration(exam.remainingSeconds)}`;
    badge.className = exam.remainingSeconds <= 60 ? "pill pill-danger" : "pill pill-sakura";
  }
}

function renderExamInterface() {
  const exam = state.activeExam;
  if (!exam || exam.isSubmitted) {
    $("examEmptyState").style.display = "block";
    $("examActiveContainer").style.display = "none";
    return;
  }

  $("examEmptyState").style.display = "none";
  $("examActiveContainer").style.display = "block";

  const total = exam.questions.length;
  const idx = exam.currentIndex;
  const q = exam.questions[idx];

  $("examTitleLabel").textContent = exam.bankTitle;
  $("examProgressText").textContent = `Câu ${idx + 1} / ${total}`;
  $("examProgressBar").style.width = `${Math.round(((idx + 1) / total) * 100)}%`;
  updateExamTimerDisplay();

  $("examQuestionDots").innerHTML = exam.questions
    .map((item, i) => {
      const answered = Boolean(String(exam.answers[item.id] || "").trim());
      const cls = i === idx ? "q-dot current" : answered ? "q-dot answered" : "q-dot";
      return `<button class="${cls}" data-jump-q="${i}">${i + 1}</button>`;
    })
    .join("");

  $("examQuestionTypeBadge").textContent = q.type === "mcq" ? "Trắc nghiệm (MCQ)" : "Tự luận ngắn";
  $("examQuestionTopic").textContent = q.topic || "";
  $("examQuestionText").textContent = q.question;

  const answerArea = $("examAnswerArea");
  const currentAns = exam.answers[q.id] ?? "";

  if (q.type === "mcq" && q.options) {
    answerArea.innerHTML = ["A", "B", "C", "D"]
      .map((lbl) => {
        const selected = currentAns === lbl ? "selected" : "";
        return `
        <button class="option-btn ${selected}" data-select-opt="${lbl}">
          <span class="option-letter">${lbl}</span>
          <span>${escapeHtml(q.options[lbl])}</span>
        </button>`;
      })
      .join("");
  } else {
    answerArea.innerHTML = `
      <textarea id="shortAnswerInput" class="textarea" rows="4" placeholder="Nhập câu trả lời của bạn...">${escapeHtml(currentAns)}</textarea>
    `;
    $("shortAnswerInput").addEventListener("input", (e) => {
      if (state.activeExam && !state.activeExam.isSubmitted) {
        state.activeExam.answers[q.id] = e.target.value;
      }
    });
  }

  $("prevQuestionBtn").disabled = idx === 0;
  $("nextQuestionBtn").disabled = idx === total - 1;
}

async function submitActiveExam(autoSubmitted = false) {
  const exam = state.activeExam;
  if (!exam || exam.isSubmitted) return; // Prevent multiple submissions
  exam.isSubmitted = true;

  if (exam.timerId) {
    clearInterval(exam.timerId);
    exam.timerId = null;
  }

  const submittedAt = Date.now();
  const timeTakenSeconds = Math.max(1, Math.round((submittedAt - exam.startedAt) / 1000));
  const graded = gradeExam(exam.questions, exam.answers);

  const attempt = {
    id: `exam_${submittedAt}_${Math.random().toString(36).slice(2, 7)}`,
    bankId: exam.bankId,
    bankTitle: exam.bankTitle,
    documentId: exam.documentId,
    documentName: exam.documentName,
    startedAt: exam.startedAt,
    submittedAt,
    autoSubmitted,
    timeTakenSeconds,
    timeLimitSeconds: exam.timeLimitSeconds,
    score: graded.score,
    totalQuestions: graded.totalQuestions,
    correctCount: graded.correctCount,
    incorrectCount: graded.incorrectCount,
    accuracy: graded.accuracy,
    questionsSnapshot: graded.gradedQuestions,
    feedback: null
  };

  await saveExamAttempt(attempt);
  state.currentResult = attempt;
  state.currentChatMessages = [];
  await saveFeedbackChat({ examId: attempt.id, messages: [], updatedAt: Date.now() });
  await refreshAllData();

  navigateTo("results");

  // Automatically request AI feedback upon submission
  triggerAiFeedbackAnalysis(attempt.id);
}

/* ==================== 6. RESULTS AND STATISTICS ==================== */
function renderResultsSection() {
  const res = state.currentResult;
  const historyEl = $("resultsHistoryList");

  if (state.history.length === 0) {
    historyEl.innerHTML = `<p class="muted">Chưa có lịch sử làm bài.</p>`;
  } else {
    historyEl.innerHTML = state.history
      .map(
        (h) => `
      <div class="file-item" style="margin-bottom:10px;">
        <div>
          <strong>${escapeHtml(h.bankTitle)}</strong>
          <div class="muted">Điểm: ${h.score}/10 · Đúng ${h.correctCount}/${h.totalQuestions} (${h.accuracy}%) · Thời gian: ${formatDuration(h.timeTakenSeconds)}</div>
        </div>
        <button class="btn btn-ghost btn-sm" data-view-attempt="${escapeHtml(h.id)}">Xem bài này</button>
      </div>`
      )
      .join("");
  }

  if (!res) {
    $("resultsEmptyState").style.display = "block";
    $("resultsContent").style.display = "none";
    $("retryIncorrectBtn").style.display = "none";
    $("goToFeedbackBtn").style.display = "none";
    return;
  }

  $("resultsEmptyState").style.display = "none";
  $("resultsContent").style.display = "block";
  $("goToFeedbackBtn").style.display = "inline-flex";
  $("retryIncorrectBtn").style.display = res.incorrectCount > 0 ? "inline-flex" : "none";

  $("resScoreVal").textContent = `${res.score}/10`;
  $("resCorrectVal").textContent = String(res.correctCount);
  $("resIncorrectVal").textContent = String(res.incorrectCount);
  $("resAccuracyTimeVal").textContent = `${res.accuracy}% · ${formatDuration(res.timeTakenSeconds)}`;

  $("resultsReviewList").innerHTML = res.questionsSnapshot
    .map((q, idx) => {
      const badge = q.isCorrect
        ? `<span class="pill pill-success">✓ Đúng</span>`
        : `<span class="pill pill-danger">✗ Sai</span>`;
      const userDisplay =
        q.type === "mcq" && q.userAnswer && q.options?.[q.userAnswer]
          ? `${q.userAnswer}. ${q.options[q.userAnswer]}`
          : q.userAnswer || "(Chưa trả lời)";
      const correctDisplay =
        q.type === "mcq" && q.options?.[q.correctAnswer]
          ? `${q.correctAnswer}. ${q.options[q.correctAnswer]}`
          : q.correctAnswer;

      return `
      <div class="card mb-3" style="padding:16px;">
        <div class="flex-between mb-2">
          <strong>Câu ${idx + 1}</strong>
          ${badge}
        </div>
        <p><strong>${escapeHtml(q.question)}</strong></p>
        <p class="mb-2"><strong>Bạn chọn:</strong> ${escapeHtml(userDisplay)}</p>
        <p class="mb-2"><strong>Đáp án đúng:</strong> ${escapeHtml(correctDisplay)}</p>
        <div class="muted"><strong>Giải thích:</strong> ${escapeHtml(q.explanation)}</div>
      </div>`;
    })
    .join("");
}

/* ==================== 7. AI FEEDBACK (STAGE 1 & 2) ==================== */
async function triggerAiFeedbackAnalysis(attemptId) {
  const attempt = await getExamAttempt(attemptId);
  if (!attempt) return;

  const loadingEl = $("feedbackLoading");
  const errorEl = $("feedbackError");
  loadingEl.style.display = "block";
  errorEl.style.display = "none";

  let docText = "";
  if (attempt.documentId) {
    const doc = await getDocument(attempt.documentId);
    docText = doc?.extractedText || "";
  }

  try {
    const feedback = await requestExamAnalysisFromApi(state.settings.apiBaseUrl, {
      documentName: attempt.documentName || attempt.bankTitle,
      documentText: docText,
      language: state.settings.uiLanguage || "auto",
      examSummary: {
        score: attempt.score,
        totalQuestions: attempt.totalQuestions,
        correctCount: attempt.correctCount,
        incorrectCount: attempt.incorrectCount,
        accuracy: attempt.accuracy,
        timeTakenSeconds: attempt.timeTakenSeconds
      },
      questions: attempt.questionsSnapshot
    });

    attempt.feedback = feedback;
    await saveExamAttempt(attempt);
    if (state.currentResult?.id === attempt.id) {
      state.currentResult = attempt;
    }
    await refreshAllData();
  } catch (err) {
    errorEl.textContent = `Không thể tải phân tích AI: ${err.message}`;
    errorEl.style.display = "block";
  } finally {
    loadingEl.style.display = "none";
  }
}

function renderFeedbackSection() {
  const res = state.currentResult;
  if (!res) {
    $("feedbackEmptyState").style.display = "block";
    $("feedbackContent").style.display = "none";
    $("refreshFeedbackBtn").style.display = "none";
    return;
  }

  $("feedbackEmptyState").style.display = "none";
  $("refreshFeedbackBtn").style.display = "inline-flex";

  if (!res.feedback) {
    $("feedbackContent").style.display = "none";
    return;
  }

  $("feedbackContent").style.display = "block";
  const stage1El = $("feedbackStage1List");
  const incorrectList = res.feedback.incorrectAnalyses || [];

  if (incorrectList.length === 0) {
    stage1El.innerHTML = `<div class="alert alert-success">🎉 Tuyệt vời! Bạn không có câu trả lời sai nào trong bài kiểm tra này.</div>`;
  } else {
    stage1El.innerHTML = incorrectList
      .map(
        (item, i) => `
      <div class="card mb-3" style="padding:16px;">
        <h4 style="margin-top:0;">Câu sai #${i + 1}</h4>
        <p><strong>Câu hỏi yêu cầu:</strong> ${escapeHtml(item.whatQuestionAsks)}</p>
        <p><strong>Bạn đã chọn:</strong> <span class="pill pill-danger">${escapeHtml(item.userSelected)}</span></p>
        <p><strong>Đáp án đúng:</strong> <span class="pill pill-success">${escapeHtml(item.correctAnswer)}</span></p>
        <p><strong>Vì sao lựa chọn của bạn chưa đúng:</strong> ${escapeHtml(item.whyUserWrong)}</p>
        <p><strong>Vì sao đáp án đúng là chính xác:</strong> ${escapeHtml(item.whyCorrectRight)}</p>
        <p class="muted" style="margin-bottom:0;"><strong>Kiến thức liên quan từ PDF:</strong> ${escapeHtml(item.relevantConceptFromPdf)}</p>
      </div>`
      )
      .join("");
  }

  const ov = res.feedback.overallAnalysis || {};
  const renderList = (title, items) =>
    items && items.length
      ? `<div class="mb-3"><strong>${title}</strong><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>`
      : "";

  $("feedbackStage2Body").innerHTML =
    renderList("💪 Điểm mạnh:", ov.strongAreas) +
    renderList("🎯 Điểm cần cải thiện:", ov.weakAreas) +
    renderList("🔁 Lỗi lặp lại:", ov.recurringMistakes) +
    renderList("🧩 Khái niệm còn nhầm lẫn:", ov.misunderstoodConcepts) +
    renderList("🕳️ Lỗ hổng kiến thức:", ov.knowledgeGaps) +
    renderList("📖 Chủ đề nên ôn lại:", ov.recommendedRevisionTopics) +
    renderList("🗓️ Kế hoạch ôn tập cụ thể:", ov.actionableStudyPlan);

  renderChatBoxes();
}

/* ==================== 8. AI FOLLOW-UP CHAT (STAGE 3) ==================== */
function renderChatBoxes() {
  const html =
    state.currentChatMessages.length === 0
      ? `<div class="muted">Hãy đặt câu hỏi đầu tiên cho Gia sư AI về bài thi hoặc nội dung tài liệu PDF nhé!</div>`
      : state.currentChatMessages
          .map(
            (m) => `
        <div class="chat-msg ${m.role === "user" ? "user" : "assistant"}">
          ${m.role === "user" ? escapeHtml(m.content) : renderSafeMarkdown(m.content)}
        </div>`
          )
          .join("");

  ["feedbackInlineChatBox", "mainChatBox"].forEach((id) => {
    const box = $(id);
    if (box) {
      box.innerHTML = html;
      box.scrollTop = box.scrollHeight;
    }
  });

  if (state.currentResult) {
    $("chatContextBanner").textContent = `Đang thảo luận về: ${state.currentResult.bankTitle} (Điểm: ${state.currentResult.score}/10)`;
  }
}

async function handleSendChat(inputEl) {
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = "";

  state.currentChatMessages.push({ role: "user", content: text });
  renderChatBoxes();

  const res = state.currentResult;
  let docText = "";
  if (res?.documentId) {
    const doc = await getDocument(res.documentId);
    docText = doc?.extractedText || "";
  }

  try {
    const apiRes = await sendFeedbackChatToApi(state.settings.apiBaseUrl, {
      documentName: res?.documentName || res?.bankTitle || "General",
      documentText: docText,
      language: state.settings.uiLanguage || "auto",
      examContext: res
        ? {
            score: res.score,
            questions: res.questionsSnapshot,
            feedback: res.feedback
          }
        : {},
      history: state.currentChatMessages.slice(-16),
      message: text
    });

    state.currentChatMessages.push({ role: "assistant", content: apiRes.reply });
  } catch (err) {
    state.currentChatMessages.push({
      role: "assistant",
      content: `⚠️ Không thể kết nối Gia sư AI: ${err.message}`
    });
  }

  if (res) {
    await saveFeedbackChat({
      examId: res.id,
      messages: state.currentChatMessages,
      updatedAt: Date.now()
    });
  }
  renderChatBoxes();
}

/* ==================== EVENT WIRING ==================== */
function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigateTo(btn.getAttribute("data-section")));
  });

  document.body.addEventListener("click", async (e) => {
    const gotoBtn = e.target.closest("[data-goto]");
    if (gotoBtn) {
      navigateTo(gotoBtn.getAttribute("data-goto"));
      return;
    }

    const launchBtn = e.target.closest("[data-launch-bank]");
    if (launchBtn) {
      const bankId = launchBtn.getAttribute("data-launch-bank");
      navigateTo("quiz-config");
      renderQuizConfig(bankId);
      return;
    }

    const viewAttemptBtn = e.target.closest("[data-view-attempt]");
    if (viewAttemptBtn) {
      const id = viewAttemptBtn.getAttribute("data-view-attempt");
      const attempt = await getExamAttempt(id);
      if (attempt) {
        state.currentResult = attempt;
        const chatRec = await getFeedbackChat(id);
        state.currentChatMessages = chatRec?.messages || [];
        navigateTo("results");
      }
      return;
    }

    const genDocBtn = e.target.closest("[data-generate-doc]");
    if (genDocBtn) {
      generateQuestionsForDocument(genDocBtn.getAttribute("data-generate-doc"));
      return;
    }

    const delDocBtn = e.target.closest("[data-delete-doc]");
    if (delDocBtn) {
      await deleteDocument(delDocBtn.getAttribute("data-delete-doc"));
      await refreshAllData();
      return;
    }

    const previewBtn = e.target.closest("[data-preview-bank]");
    if (previewBtn) {
      openPreviewModal(previewBtn.getAttribute("data-preview-bank"));
      return;
    }

    const exportBtn = e.target.closest("[data-export-bank]");
    if (exportBtn) {
      const bank = state.banks.find((b) => b.id === exportBtn.getAttribute("data-export-bank"));
      if (bank) downloadJsonFile(`${bank.title.replace(/\s+/g, "_")}.json`, bank);
      return;
    }

    const delBankBtn = e.target.closest("[data-delete-bank]");
    if (delBankBtn) {
      await deleteQuestionBank(delBankBtn.getAttribute("data-delete-bank"));
      await refreshAllData();
      return;
    }

    const jumpBtn = e.target.closest("[data-jump-q]");
    if (jumpBtn && state.activeExam) {
      state.activeExam.currentIndex = Number(jumpBtn.getAttribute("data-jump-q"));
      renderExamInterface();
      return;
    }

    const optBtn = e.target.closest("[data-select-opt]");
    if (optBtn && state.activeExam && !state.activeExam.isSubmitted) {
      const q = state.activeExam.questions[state.activeExam.currentIndex];
      state.activeExam.answers[q.id] = optBtn.getAttribute("data-select-opt");
      renderExamInterface();
    }
  });

  // Dropzone
  const dropzone = $("pdfDropzone");
  const fileInput = $("pdfFileInput");
  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("drag-over");
  });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag-over"));
  dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag-over");
    handlePdfFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener("change", (e) => {
    handlePdfFiles(e.target.files);
    e.target.value = "";
  });

  // Import / Export all
  $("exportAllBanksBtn").addEventListener("click", () => {
    downloadJsonFile("mytest_question_banks.json", { exportedAt: new Date().toISOString(), questionBanks: state.banks });
  });

  $("importBankInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const alertEl = $("bankAlert");
    try {
      const text = await file.text();
      const imported = parseImportedBankJson(text);
      for (const b of imported) {
        await saveQuestionBank(b);
      }
      await refreshAllData();
      alertEl.className = "alert alert-success";
      alertEl.textContent = `✅ Đã nhập thành công ${imported.length} bộ câu hỏi.`;
      alertEl.style.display = "block";
    } catch (err) {
      alertEl.className = "alert alert-danger";
      alertEl.textContent = err.message;
      alertEl.style.display = "block";
    }
    e.target.value = "";
  });

  // Quiz Config
  $("quizBankSelect").addEventListener("change", () => renderQuizConfig($("quizBankSelect").value));
  $("startQuizBtn").addEventListener("click", () => startQuizFromConfig());

  // Exam Nav
  $("prevQuestionBtn").addEventListener("click", () => {
    if (state.activeExam && state.activeExam.currentIndex > 0) {
      state.activeExam.currentIndex--;
      renderExamInterface();
    }
  });
  $("nextQuestionBtn").addEventListener("click", () => {
    if (state.activeExam && state.activeExam.currentIndex < state.activeExam.questions.length - 1) {
      state.activeExam.currentIndex++;
      renderExamInterface();
    }
  });
  $("submitExamBtn").addEventListener("click", () => submitActiveExam(false));

  // Results actions
  $("retryIncorrectBtn").addEventListener("click", () => {
    const res = state.currentResult;
    if (!res) return;
    const missed = res.questionsSnapshot.filter((q) => !q.isCorrect);
    if (missed.length === 0) return;
    startQuizFromConfig(missed, {
      bankId: res.bankId,
      bankTitle: `${res.bankTitle} (Ôn lại câu sai)`,
      documentId: res.documentId,
      documentName: res.documentName
    });
  });

  $("goToFeedbackBtn").addEventListener("click", () => navigateTo("feedback"));
  $("refreshFeedbackBtn").addEventListener("click", () => {
    if (state.currentResult) triggerAiFeedbackAnalysis(state.currentResult.id);
  });

  // Chats
  $("feedbackInlineChatSend").addEventListener("click", () => handleSendChat($("feedbackInlineChatInput")));
  $("feedbackInlineChatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleSendChat($("feedbackInlineChatInput"));
  });
  $("mainChatSendBtn").addEventListener("click", () => handleSendChat($("mainChatInput")));
  $("mainChatInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleSendChat($("mainChatInput"));
  });

  // Modals & Settings
  $("closePreviewModalBtn").addEventListener("click", () => $("previewModal").classList.remove("open"));
  $("openSettingsBtn").addEventListener("click", () => {
    $("apiBaseUrlInput").value = state.settings.apiBaseUrl || "";
    $("settingsStatusAlert").style.display = "none";
    $("settingsModal").classList.add("open");
  });
  $("closeSettingsModalBtn").addEventListener("click", () => $("settingsModal").classList.remove("open"));

  $("saveSettingsBtn").addEventListener("click", () => {
    state.settings = saveSettings({ apiBaseUrl: $("apiBaseUrlInput").value.trim() });
    const alertEl = $("settingsStatusAlert");
    alertEl.className = "alert alert-success";
    alertEl.textContent = "✅ Đã lưu URL Backend API.";
    alertEl.style.display = "block";
  });

  $("testBackendBtn").addEventListener("click", async () => {
    const alertEl = $("settingsStatusAlert");
    const url = $("apiBaseUrlInput").value.trim();
    try {
      const health = await checkBackendHealth(url);
      alertEl.className = "alert alert-success";
      alertEl.textContent = `✅ Kết nối thành công! Provider: ${health.provider}, Model: ${health.model}`;
    } catch (err) {
      alertEl.className = "alert alert-danger";
      alertEl.textContent = `❌ Kết nối thất bại: ${err.message}`;
    }
    alertEl.style.display = "block";
  });

  $("clearAllDataBtn").addEventListener("click", async () => {
    await clearAllUserData();
    state.activeExam = null;
    state.currentResult = null;
    state.currentChatMessages = [];
    await refreshAllData();
    $("settingsModal").classList.remove("open");
  });

  // Language toggle & Mobile menu
  const toggleLang = () => {
    const nextLang = state.settings.uiLanguage === "vi" ? "en" : "vi";
    state.settings = saveSettings({ uiLanguage: nextLang });
    applyTranslations();
  };
  $("langToggleBtn").addEventListener("click", toggleLang);
  $("mobileLangBtn").addEventListener("click", toggleLang);
  $("mobileMenuBtn").addEventListener("click", () => $("sidebar").classList.toggle("open"));
}

async function init() {
  applyTranslations();
  bindEvents();
  await refreshAllData();
}

init();

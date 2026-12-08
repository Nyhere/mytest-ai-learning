# MyTest AI Learning — Backend API Documentation

Base URL: `https://<your-worker>.workers.dev` (or `http://127.0.0.1:8787` locally).

## 1. `GET /health`
Returns service health and active AI provider/model metadata.

**Response `200 OK`:**
```json
{
  "status": "ok",
  "service": "mytest-ai-learning-api",
  "provider": "openrouter",
  "model": "google/gemini-2.0-flash-001",
  "mockMode": false,
  "timestamp": "2026-12-08T13:37:00.000Z"
}
```

## 2. `POST /generate-questions`
Generates structured MCQ and/or short-answer questions grounded in extracted PDF text.

**Request Body:**
```json
{
  "documentText": "Extracted text from PDF (min 50 chars, max 100,000 chars)",
  "documentName": "SinhHoc11.pdf",
  "questionCount": 10,
  "questionTypes": ["mcq", "short_answer"],
  "language": "auto",
  "difficulty": "mixed"
}
```

**Response `200 OK`:**
```json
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
  ],
  "meta": {
    "documentName": "SinhHoc11.pdf",
    "generatedCount": 10,
    "model": "google/gemini-2.0-flash-001",
    "provider": "openrouter"
  }
}
```

**Error Codes:** `400` (`INSUFFICIENT_TEXT`, `INVALID_QUESTION_COUNT`, `INVALID_JSON`), `413` (`PAYLOAD_TOO_LARGE`), `429` (`RATE_LIMITED`), `502` (`INVALID_AI_RESPONSE`, `AI_PROVIDER_ERROR`), `504` (`AI_TIMEOUT`), `500` (`MISSING_API_KEY`).

## 3. `POST /feedback`
Supports two modes: `"analyse"` (Stages 1 & 2) and `"chat"` (Stage 3).

### Mode `"analyse"`
**Request Body:**
```json
{
  "mode": "analyse",
  "documentName": "SinhHoc11.pdf",
  "documentText": "...",
  "language": "vi",
  "examSummary": { "score": 7.5, "totalQuestions": 4, "correctCount": 3, "incorrectCount": 1, "accuracy": 75, "timeTakenSeconds": 120 },
  "questions": [ ... ]
}
```

**Response `200 OK`:**
Returns `incorrectAnalyses` (per missed question) and `overallAnalysis` (`strongAreas`, `weakAreas`, `recurringMistakes`, `misunderstoodConcepts`, `knowledgeGaps`, `recommendedRevisionTopics`, `actionableStudyPlan`).

### Mode `"chat"`
**Request Body:**
```json
{
  "mode": "chat",
  "documentName": "SinhHoc11.pdf",
  "documentText": "...",
  "language": "vi",
  "examContext": { ... },
  "history": [{ "role": "user", "content": "..." }],
  "message": "Giải thích thêm về câu 2 giúp mình"
}
```

**Response `200 OK`:**
```json
{
  "mode": "chat",
  "reply": "...",
  "groundedInSource": true
}
```

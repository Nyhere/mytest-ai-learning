/**
 * Quiz configuration, randomisation with accurate answer remapping, and grading.
 */

export function fisherYatesShuffle(items, rng = Math.random) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Remaps MCQ options A/B/C/D randomly while preserving the exact correct answer mapping.
 */
export function shuffleMcqOptions(question, rng = Math.random) {
  if (!question || question.type !== "mcq" || !question.options) {
    return structuredCloneSafe(question);
  }

  const labels = ["A", "B", "C", "D"];
  const originalCorrectLabel = String(question.correctAnswer || "").toUpperCase();
  const originalEntries = labels.map((label) => ({
    originalLabel: label,
    text: question.options[label] ?? ""
  }));

  const shuffledEntries = fisherYatesShuffle(originalEntries, rng);
  const newOptions = {};
  let newCorrectLabel = originalCorrectLabel;

  shuffledEntries.forEach((entry, idx) => {
    const newLabel = labels[idx];
    newOptions[newLabel] = entry.text;
    if (entry.originalLabel === originalCorrectLabel) {
      newCorrectLabel = newLabel;
    }
  });

  return {
    ...structuredCloneSafe(question),
    options: newOptions,
    correctAnswer: newCorrectLabel,
    originalCorrectAnswer: originalCorrectLabel
  };
}

export function buildQuizQuestions(
  sourceQuestions,
  { count, shuffleQuestions = false, shuffleOptions = false, rng = Math.random } = {}
) {
  const validSource = Array.isArray(sourceQuestions) ? sourceQuestions : [];
  if (validSource.length === 0) return [];

  const targetCount = Math.max(1, Math.min(validSource.length, Number(count) || validSource.length));

  // If count < available, randomly select requested number of questions
  let selected;
  if (targetCount < validSource.length) {
    const indices = fisherYatesShuffle(
      validSource.map((_, idx) => idx),
      rng
    ).slice(0, targetCount);
    // Preserve original relative order unless shuffleQuestions is enabled
    if (!shuffleQuestions) {
      indices.sort((a, b) => a - b);
    }
    selected = indices.map((idx) => structuredCloneSafe(validSource[idx]));
  } else {
    selected = validSource.map((q) => structuredCloneSafe(q));
    if (shuffleQuestions) {
      selected = fisherYatesShuffle(selected, rng);
    }
  }

  if (shuffleOptions) {
    selected = selected.map((q) => (q.type === "mcq" ? shuffleMcqOptions(q, rng) : q));
  }

  return selected;
}

export function normalizeShortAnswer(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFC")
    .replace(/[.,;:!?'"()\[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isShortAnswerCorrect(userAnswer, correctAnswer) {
  const normUser = normalizeShortAnswer(userAnswer);
  const normCorrect = normalizeShortAnswer(correctAnswer);
  if (!normUser || !normCorrect) return false;
  if (normUser === normCorrect) return true;
  if (normUser.length >= 4 && (normCorrect.includes(normUser) || normUser.includes(normCorrect))) {
    // Check reasonable length ratio so a 1-word guess doesn't match a long sentence
    const ratio = Math.min(normUser.length, normCorrect.length) / Math.max(normUser.length, normCorrect.length);
    if (ratio >= 0.45) return true;
  }
  const correctTokens = normCorrect.split(" ").filter((w) => w.length > 2);
  if (correctTokens.length >= 3) {
    const userSet = new Set(normUser.split(" "));
    const matches = correctTokens.filter((w) => userSet.has(w)).length;
    if (matches / correctTokens.length >= 0.65) return true;
  }
  return false;
}

export function gradeExam(questions, userAnswersMap) {
  let correctCount = 0;
  const gradedQuestions = questions.map((q) => {
    const userAnswer = userAnswersMap?.[q.id] ?? "";
    let isCorrect = false;
    if (q.type === "mcq") {
      isCorrect = String(userAnswer).trim().toUpperCase() === String(q.correctAnswer).trim().toUpperCase();
    } else {
      isCorrect = isShortAnswerCorrect(userAnswer, q.correctAnswer);
    }
    if (isCorrect) correctCount++;

    return {
      ...q,
      userAnswer,
      isCorrect
    };
  });

  const totalQuestions = questions.length;
  const incorrectCount = totalQuestions - correctCount;
  const accuracy = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 1000) / 10 : 0;
  const score = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) / 10 : 0; // 10-point scale

  return {
    totalQuestions,
    correctCount,
    incorrectCount,
    accuracy,
    score,
    gradedQuestions
  };
}

function structuredCloneSafe(obj) {
  return JSON.parse(JSON.stringify(obj));
}

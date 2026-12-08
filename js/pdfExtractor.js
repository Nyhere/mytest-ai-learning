/**
 * PDF Text Extractor using PDF.js with a resilient pure-JS fallback
 * and explicit handling for empty, corrupted, large, and scanned PDFs.
 */

const MAX_FILE_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB
const MIN_TEXT_THRESHOLD = 30; // Fewer than 30 extracted chars across pages => likely scanned PDF

function isPdfHeader(uint8) {
  if (!uint8 || uint8.length < 5) return false;
  const head = new TextDecoder("latin1").decode(uint8.slice(0, 8));
  return head.includes("%PDF-");
}

function unescapePdfLiteral(str) {
  return str
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function extractTextOperatorsFromStream(streamStr) {
  const parts = [];
  // Match (...) Tj
  const tjRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g;
  let m;
  while ((m = tjRegex.exec(streamStr)) !== null) {
    parts.push(unescapePdfLiteral(m[1]));
  }
  // Match [(...) ...] TJ
  const tjArrRegex = /\[([^\]]*)\]\s*TJ/g;
  while ((m = tjArrRegex.exec(streamStr)) !== null) {
    const inner = m[1];
    const strRegex = /\(([^()\\]*(?:\\.[^()\\]*)*)\)/g;
    let s;
    const row = [];
    while ((s = strRegex.exec(inner)) !== null) {
      row.push(unescapePdfLiteral(s[1]));
    }
    if (row.length) parts.push(row.join(""));
  }
  return parts.join(" ");
}

async function tryInflateFlate(bytes) {
  if (typeof DecompressionStream === "undefined") return null;
  try {
    const ds = new DecompressionStream("deflate");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const out = await new Response(ds.readable).arrayBuffer();
    return new TextDecoder("latin1").decode(out);
  } catch {
    return null;
  }
}

async function fallbackExtractPdfText(arrayBuffer) {
  const uint8 = new Uint8Array(arrayBuffer);
  const latin1 = new TextDecoder("latin1").decode(uint8);

  const pageMatches = latin1.match(/\/Type\s*\/Page\b/g);
  const pageCount = pageMatches ? pageMatches.length : 1;

  const extractedChunks = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRegex.exec(latin1)) !== null) {
    const rawStream = match[1];
    const directText = extractTextOperatorsFromStream(rawStream);
    if (directText.trim()) {
      extractedChunks.push(directText.trim());
      continue;
    }
    const startIdx = match.index + match[0].indexOf(rawStream);
    const sliceBytes = uint8.slice(startIdx, startIdx + rawStream.length);
    const inflated = await tryInflateFlate(sliceBytes);
    if (inflated) {
      const inflatedText = extractTextOperatorsFromStream(inflated);
      if (inflatedText.trim()) {
        extractedChunks.push(inflatedText.trim());
      }
    }
  }

  return {
    pageCount,
    text: extractedChunks.join("\n").replace(/\s+\n/g, "\n").trim()
  };
}

export async function extractTextFromPdfFile(file, onProgress = () => {}) {
  if (!file) {
    throw { code: "NO_FILE", message: "Không có tệp nào được chọn / No file provided." };
  }

  if (file.size === 0) {
    throw {
      code: "EMPTY_FILE",
      message: "Tệp PDF rỗng (0 bytes). Vui lòng kiểm tra lại tệp / The uploaded PDF file is empty (0 bytes)."
    };
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw {
      code: "FILE_TOO_LARGE",
      message: "Tệp vượt quá giới hạn 25 MB. Hãy chia nhỏ tài liệu trước khi tải lên / File exceeds the 25 MB limit."
    };
  }

  const arrayBuffer = await file.arrayBuffer();
  const uint8 = new Uint8Array(arrayBuffer);
  if (!isPdfHeader(uint8)) {
    throw {
      code: "CORRUPTED_OR_UNSUPPORTED",
      message: "Tệp không đúng định dạng PDF hợp lệ hoặc bị hỏng / File is not a valid PDF or appears corrupted."
    };
  }

  let pageCount = 0;
  let fullText = "";

  if (typeof window !== "undefined" && window.pdfjsLib) {
    try {
      const loadingTask = window.pdfjsLib.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;
      pageCount = pdf.numPages;
      const pagesText = [];

      for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        onProgress(Math.round((pageNum / pageCount) * 100));
        const page = await pdf.getPage(pageNum);
        const content = await page.getTextContent();
        const pageStr = content.items.map((item) => item.str || "").join(" ").trim();
        if (pageStr) pagesText.push(pageStr);
      }
      fullText = pagesText.join("\n\n").trim();
    } catch {
      throw {
        code: "CORRUPTED_PDF",
        message: "Không thể đọc cấu trúc PDF (tệp có thể bị hỏng hoặc được mã hóa mật khẩu) / Failed to parse PDF (file may be corrupted or password-protected)."
      };
    }
  } else {
    onProgress(40);
    const res = await fallbackExtractPdfText(arrayBuffer);
    pageCount = res.pageCount;
    fullText = res.text;
    onProgress(100);
  }

  if (!fullText || fullText.replace(/\s+/g, "").length < MIN_TEXT_THRESHOLD) {
    throw {
      code: "SCANNED_PDF_OCR_REQUIRED",
      message:
        "PDF này có vẻ là tài liệu scan/ảnh (không chứa lớp văn bản). Hệ thống hiện chưa tích hợp OCR nên không thể đọc chữ từ ảnh — vui lòng dùng PDF có văn bản hoặc chuyển đổi OCR trước khi tải lên. / This appears to be a scanned/image-only PDF with no selectable text layer. OCR is required to extract text from scanned PDFs, and OCR is not currently enabled."
    };
  }

  return {
    pageCount,
    text: fullText,
    charCount: fullText.length
  };
}

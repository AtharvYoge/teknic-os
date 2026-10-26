const MAX_CHARS = 200_000;

/** Pulls literal strings from a simple text PDF. Scanned PDFs return null and go to OCR. */
export function extractPdfText(bytes: Uint8Array): string | null {
  const raw = new TextDecoder("latin1").decode(bytes);
  if (!raw.startsWith("%PDF")) return null;
  const parts = literalStrings(raw);
  const text = parts.join("\n").trim();
  return text === "" ? null : text.slice(0, MAX_CHARS);
}

const MAX_LITERAL = 4096;

/**
 * Finds `(literal) Tj` operators in one linear pass. The earlier regex backtracked
 * exponentially on runs of `\)` and quadratically on unclosed `(`, which froze the
 * Vault scan (and the app window) on some real PDFs.
 */
function literalStrings(raw: string): string[] {
  const parts: string[] = [];
  let i = raw.indexOf("(");
  while (i !== -1 && parts.length < MAX_CHARS) {
    let j = i + 1;
    let closed = false;
    while (j < raw.length && j - i <= MAX_LITERAL) {
      const char = raw[j];
      if (char === "\\") j += 2;
      else if (char === ")") {
        closed = true;
        break;
      } else j += 1;
    }
    if (!closed) {
      i = raw.indexOf("(", Math.min(j, raw.length));
      continue;
    }
    let k = j + 1;
    while (k < raw.length && /\s/.test(raw[k] ?? "")) k += 1;
    if (raw.startsWith("Tj", k)) {
      const inner = raw.slice(i + 1, j);
      parts.push(inner.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1"));
    }
    i = raw.indexOf("(", j + 1);
  }
  return parts;
}

export function extractPlainText(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0 || bytes.includes(0)) return null;
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replaceAll("\uFFFD", "").trim();
  if (text === "" || text.startsWith("%PDF")) return null;
  let printable = 0;
  let chars = 0;
  for (const char of text) {
    chars += 1;
    const code = char.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || code >= 32) printable += 1;
  }
  if (chars === 0 || printable < chars * 0.9) return null;
  return text.slice(0, MAX_CHARS);
}

export function mediaTypeFor(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".txt")) return "text/plain";
  return "application/octet-stream";
}

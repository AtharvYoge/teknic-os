const MAX_CHARS = 200_000;

/** Pulls literal strings from a simple text PDF. Scanned PDFs return null and go to OCR. */
export function extractPdfText(bytes: Uint8Array): string | null {
  const raw = new TextDecoder("latin1").decode(bytes);
  if (!raw.startsWith("%PDF")) return null;
  const parts: string[] = [];
  for (const match of raw.matchAll(/\((?:\\\)|\\.|[^\\)])*\)\s*Tj/g)) {
    const end = match[0].lastIndexOf(")");
    const inner = match[0].slice(1, end);
    parts.push(inner.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1"));
  }
  const text = parts.join("\n").trim();
  return text === "" ? null : text.slice(0, MAX_CHARS);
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

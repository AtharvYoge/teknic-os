/**
 * Page-text cleanup before label detection.
 * Repeated spaces and line endings only. Letters and digits are left as printed,
 * so an O is never rewritten as 0.
 */
export function normalizeHistoricalText(text: string): string {
  return text.normalize("NFC").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function collapseSpacing(value: string): string {
  return value.replace(/[ \t]+/g, " ").trim();
}

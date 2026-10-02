/** Unicode code points. `for...of` yields one scalar value per step, including Devanagari. */
function codePoints(text: string): string[] {
  const chars: string[] = [];
  for (const char of text) chars.push(char);
  return chars;
}

/**
 * Character trigrams over Unicode code points, plus whole tokens.
 * Devanagari is not split by SQLite's unicode61 tokenizer; these grams are the search index.
 */
export function searchGrams(text: string): readonly string[] {
  const normalized = text.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (normalized === "") return [];
  const grams = new Set<string>();
  for (const token of normalized.split(" ")) {
    if (token.length > 0 && token.length <= 80) grams.add(`t:${token}`);
  }
  const chars = codePoints(normalized.replace(/ /g, ""));
  if (chars.length < 3) {
    if (chars.length > 0) grams.add(`t:${chars.join("")}`);
    return [...grams].slice(0, 4000);
  }
  const limit = Math.min(chars.length - 2, 4000);
  for (let index = 0; index < limit; index += 1) {
    grams.add(chars.slice(index, index + 3).join(""));
  }
  return [...grams].slice(0, 4000);
}

/** Every gram of the query must match. Short queries use the token form. */
export function queryGrams(text: string): readonly string[] {
  const normalized = text.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  if (normalized === "") return [];
  const chars = codePoints(normalized.replace(/ /g, ""));
  if (chars.length < 3) return [`t:${chars.join("")}`];
  const grams: string[] = [];
  const step = chars.length > 12 ? 2 : 1;
  for (let index = 0; index <= chars.length - 3 && grams.length < 8; index += step) {
    grams.push(chars.slice(index, index + 3).join(""));
  }
  return grams;
}

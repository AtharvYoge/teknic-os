import type { NameMatch } from "./types";

export type Resolution<T> = { kind: "none" } | { kind: "one"; match: T } | { kind: "many"; matches: readonly T[] };

function normalize(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * One exact stored name, one exact id, or a single search hit may be used.
 * Several hits are never reduced to the first row.
 */
export function resolveByName<T extends NameMatch>(query: string, matches: readonly T[]): Resolution<T> {
  if (matches.length === 0) return { kind: "none" };
  const wanted = normalize(query);
  const exact = matches.filter((match) => normalize(match.name) === wanted || match.id === query.trim());
  if (exact.length === 1) {
    const match = exact[0];
    if (match) return { kind: "one", match };
  }
  if (exact.length > 1) return { kind: "many", matches: exact };
  if (matches.length === 1) {
    const match = matches[0];
    if (match) return { kind: "one", match };
  }
  return { kind: "many", matches };
}

/**
 * After a search returned several rows, a later tool may use an id only when the
 * user's own words contain that row's stored name or id.
 */
export function userNamed(userText: string, match: NameMatch): boolean {
  const text = normalize(userText);
  return text.includes(normalize(match.name)) || userText.includes(match.id);
}

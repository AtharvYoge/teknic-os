/** Trim, collapse internal whitespace, and fold ASCII case. Stored names are not translated. */
export function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** `~` is the LIKE escape, so a search for "%" does not match every row. */
export function escapeLike(value: string): string {
  return value.replace(/[~%_]/g, (character) => `~${character}`);
}

export function likeContains(value: string): string {
  return `%${escapeLike(value)}%`;
}

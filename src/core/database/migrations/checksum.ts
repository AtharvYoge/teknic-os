const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

/**
 * 64-bit FNV-1a over the UTF-8 bytes of the normalized SQL.
 * Detects accidental edits to applied migrations; it is not a security control.
 * Line endings and trailing whitespace are normalized so a CRLF checkout on Windows matches.
 */
export function migrationChecksum(sql: string): string {
  const normalized = sql
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();

  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(normalized)) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & MASK_64;
  }
  return hash.toString(16).padStart(16, "0");
}

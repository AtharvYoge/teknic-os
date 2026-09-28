/** Crockford base32, excluding I, L, O and U so a ULID cannot be misread. */
const ENCODING = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;
const MAX_TIME = 2 ** 48 - 1;

/**
 * A 26-character ULID: 48 bits of time and 80 bits of randomness.
 * Lexicographic order follows creation time. No dependency — business ids must not wait on a package.
 */
export function createUlid(now = Date.now(), random?: Uint8Array): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIME) {
    throw new Error(`ULID time is out of range: ${now}`);
  }
  const bytes = random ?? crypto.getRandomValues(new Uint8Array(10));
  if (bytes.length !== 10) throw new Error("ULID randomness must be 10 bytes.");

  let time = "";
  let value = now;
  for (let i = 0; i < TIME_LENGTH; i += 1) {
    time = (ENCODING[value % 32] ?? "") + time;
    value = Math.floor(value / 32);
  }

  let buffer = 0;
  let bits = 0;
  let entropy = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      entropy += ENCODING[(buffer >> bits) & 31] ?? "";
    }
  }

  return time + entropy.slice(0, RANDOM_LENGTH);
}

export function isUlid(value: string): boolean {
  if (value.length !== TIME_LENGTH + RANDOM_LENGTH) return false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === undefined || !ENCODING.includes(char)) return false;
  }
  return true;
}

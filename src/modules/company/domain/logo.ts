export const LOGO_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type LogoMediaType = (typeof LOGO_MEDIA_TYPES)[number];

/** Decoded logo ceiling. Base64 storage is larger; the database column allows up to 700_000 characters. */
export const MAX_LOGO_BYTES = 512 * 1024;

export interface CompanyLogo {
  mediaType: LogoMediaType;
  dataBase64: string;
}

export type LogoProblem = "logoType" | "logoSize" | "logoContent";

function decodeBase64(data: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) return null;
  try {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function matches(bytes: Uint8Array, mediaType: LogoMediaType): boolean {
  if (mediaType === "image/png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mediaType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function isLogoMediaType(value: string): value is LogoMediaType {
  return (LOGO_MEDIA_TYPES as readonly string[]).includes(value);
}

/** Checks the declared type, the size, and the file signature. Returns the decoded length on success. */
export function inspectLogo(logo: CompanyLogo): { ok: true; byteLength: number } | { ok: false; problem: LogoProblem } {
  if (!isLogoMediaType(logo.mediaType)) return { ok: false, problem: "logoType" };
  const bytes = decodeBase64(logo.dataBase64);
  if (!bytes) return { ok: false, problem: "logoContent" };
  if (bytes.length > MAX_LOGO_BYTES) return { ok: false, problem: "logoSize" };
  if (!matches(bytes, logo.mediaType)) return { ok: false, problem: "logoContent" };
  return { ok: true, byteLength: bytes.length };
}

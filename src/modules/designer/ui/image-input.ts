import { sha256HexOfBytes } from "@/core/hash";
import { base64ToBytes, bytesToBase64, checkImageBytes, dataUrl, type EditorAsset, type ImageProblem } from "../editor/images";

export type ImageResult = { ok: true; asset: EditorAsset } | { ok: false; name: string; problem: ImageProblem };

const MEASURE_TIMEOUT_MS = 2000;

/** Pixel size of an image, or null when the browser cannot decode it (tests, broken files). */
export async function measureImage(asset: Pick<EditorAsset, "mediaType" | "dataBase64">): Promise<{ widthPx: number; heightPx: number } | null> {
  if (typeof Image === "undefined") return null;
  const image = new Image();
  image.src = dataUrl(asset);
  if (typeof image.decode !== "function") return null;
  const timeout = new Promise<null>((resolve) => setTimeout(() => {
      resolve(null);
    }, MEASURE_TIMEOUT_MS));
  const decoded = image.decode().then(
    () => (image.naturalWidth > 0 && image.naturalHeight > 0 ? { widthPx: image.naturalWidth, heightPx: image.naturalHeight } : null),
    () => null,
  );
  return Promise.race([decoded, timeout]);
}

/** Checks bytes (type, size, signature), hashes them and measures the picture. */
export async function assetFromBytes(bytes: Uint8Array, declared: string | null, name: string, dataBase64?: string): Promise<ImageResult> {
  const checked = checkImageBytes(bytes, declared);
  if (!checked.ok) return { ok: false, name, problem: checked.problem };
  const base64 = dataBase64 ?? bytesToBase64(bytes);
  const asset: EditorAsset = { sha256: sha256HexOfBytes(bytes), mediaType: checked.mediaType, dataBase64: base64, name, stored: false };
  const size = await measureImage(asset);
  return { ok: true, asset: size ? { ...asset, ...size } : asset };
}

/** A file from a file picker, an HTML drop or the clipboard. */
export async function assetFromFile(file: File): Promise<ImageResult> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return { ok: false, name: file.name, problem: "unreadable" };
  }
  return assetFromBytes(bytes, file.type || null, file.name || "image");
}

/** An image the desktop host read (already checked there; checked again here). */
export function assetFromBase64(dataBase64: string, mediaType: string, name: string): Promise<ImageResult> {
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(dataBase64);
  } catch {
    return Promise.resolve({ ok: false, name, problem: "content" });
  }
  return assetFromBytes(bytes, mediaType, name, dataBase64);
}

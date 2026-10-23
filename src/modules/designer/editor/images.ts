import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, type Design, type DesignElement } from "../domain/design";
import { clampToPage, hits, type Point, type Rect } from "./geometry";

/** Same ceiling as a company logo and the `design_assets` column (migration 0021). */
export const MAX_ASSET_BYTES = 512 * 1024;
export const ASSET_MEDIA_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;
export type AssetMediaType = (typeof ASSET_MEDIA_TYPES)[number];

/** How a dropped image fills its box: inside it, covering it, or at its own size (96 dpi). */
export type ImageMode = "fit" | "fill" | "original";
/** A new image is fitted into a box this large. */
export const DEFAULT_IMAGE_BOX_MM = { w: 60, h: 40 };

/** Why an image was refused; the same codes as the Rust host (`design.image_*`). */
export type ImageProblem = "type" | "tooLarge" | "content" | "unreadable";

/** An image the editor knows, by content hash. `stored`: already in `design_assets`. */
export interface EditorAsset {
  sha256: string;
  mediaType: AssetMediaType;
  dataBase64: string;
  name: string | null;
  /** The original this cutout was made from, when this is a processed image. */
  sourceSha256?: string | null;
  stored: boolean;
  widthPx?: number;
  heightPx?: number;
}

export const isAssetMediaType = (value: string): value is AssetMediaType => (ASSET_MEDIA_TYPES as readonly string[]).includes(value);

export function mediaTypeForName(name: string): AssetMediaType | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "svg") return "image/svg+xml";
  return null;
}

/** The type the bytes really are, by signature. Mirrors `design::assets::check` in Rust. */
export function sniffMediaType(bytes: Uint8Array): AssetMediaType | null {
  const at = (i: number) => bytes[i] ?? -1;
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  const lower = text.replace(/^\uFEFF/, "").trimStart().toLowerCase();
  const active = ["<script", "<foreignobject", "javascript:"].some((needle) => lower.includes(needle));
  return lower.startsWith("<") && lower.includes("<svg") && !active ? "image/svg+xml" : null;
}

/** Checks bytes that are about to become an asset. */
export function checkImageBytes(bytes: Uint8Array, declared: string | null): { ok: true; mediaType: AssetMediaType } | { ok: false; problem: ImageProblem } {
  const claimed = declared === null || declared === "" ? null : declared;
  if (claimed !== null && !isAssetMediaType(claimed)) return { ok: false, problem: "type" };
  if (bytes.length === 0) return { ok: false, problem: "content" };
  if (bytes.length > MAX_ASSET_BYTES) return { ok: false, problem: "tooLarge" };
  const sniffed = sniffMediaType(bytes);
  if (!sniffed || (claimed !== null && sniffed !== claimed)) return { ok: false, problem: "content" };
  return { ok: true, mediaType: sniffed };
}

/** Maps a host error message (`design.image_too_large: 600000`) to a problem code. */
export function problemOfHostMessage(message: string): ImageProblem {
  if (message.includes("design.image_type")) return "type";
  if (message.includes("design.image_too_large")) return "tooLarge";
  if (message.includes("design.image_content")) return "content";
  return "unreadable";
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export const dataUrl = (asset: Pick<EditorAsset, "mediaType" | "dataBase64">): string => `data:${asset.mediaType};base64,${asset.dataBase64}`;

const MM_PER_PX = 25.4 / 96;

/**
 * The box for a new image centred on `at`. Fit and fill start with the image's own proportions in
 * the default box; original size is the pixel size at 96 dpi, scaled down only to fit the page.
 */
export function placementFor(natural: { widthPx: number; heightPx: number } | null, at: Point, mode: ImageMode): Rect {
  const [pw, ph] = natural && natural.widthPx > 0 && natural.heightPx > 0 ? [natural.widthPx, natural.heightPx] : [3, 2];
  let [w, h] = mode === "original" && natural ? [pw * MM_PER_PX, ph * MM_PER_PX] : [pw, ph];
  const box = mode === "original" && natural ? { w: PAGE_WIDTH_MM, h: PAGE_HEIGHT_MM } : DEFAULT_IMAGE_BOX_MM;
  const scale = Math.min(box.w / w, box.h / h, mode === "original" && natural ? 1 : Infinity);
  [w, h] = [w * scale, h * scale];
  return clampToPage({ x: at.x - w / 2, y: at.y - h / 2, w, h });
}

const IMAGE_SLOTS = new Set<DesignElement["type"]>(["logoEnglish", "logoMarathi"]);
export const isImageLike = (e: DesignElement): boolean => e.type === "image" || IMAGE_SLOTS.has(e.type);
export const isLogoSlot = (e: DesignElement): boolean => IMAGE_SLOTS.has(e.type);

export type DropTarget = { kind: "slot"; id: string } | { kind: "image"; id: string } | { kind: "page" };

/** Where an image dropped at `p` goes: the topmost logo slot or image under it, else the page. */
export function dropTargetAt(design: Design, p: Point): DropTarget {
  const elements = design.firstPage.elements;
  for (let i = elements.length - 1; i >= 0; i -= 1) {
    const e = elements[i];
    if (!e || e.hidden || e.locked || !isImageLike(e) || !hits(e, p)) continue;
    return isLogoSlot(e) ? { kind: "slot", id: e.id } : { kind: "image", id: e.id };
  }
  return { kind: "page" };
}

/** The asset an image element or logo slot shows, when it names one. */
export function assetOf(e: DesignElement): string | null {
  const props = e.props;
  if (props && typeof props === "object" && "asset" in props && typeof props.asset === "string") return props.asset;
  return null;
}

export function imageFitOf(e: DesignElement): ImageMode {
  const props = e.props;
  if (props && typeof props === "object" && "fit" in props && (props.fit === "fill" || props.fit === "original")) return props.fit;
  return "fit";
}

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

/** Mirrors `DroppedImage` in src-tauri/src/design/assets.rs. */
const droppedImageSchema = z.object({
  name: z.string(),
  mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
  dataBase64: z.string(),
  byteLength: z.number().int().nonnegative(),
});
export type DroppedImage = z.infer<typeof droppedImageSchema>;

/** Mirrors `SaveReport` in src-tauri/src/design/store.rs. */
const saveReportSchema = z.object({
  designJson: z.string(),
  warnings: z.array(z.object({ code: z.string(), element: z.string().optional(), detail: z.string().optional() })),
});
export type DesignSaveReport = z.infer<typeof saveReportSchema>;

export interface DesignSaveRequest {
  documentType: string;
  layout: string;
  designJson: string;
  assets: { sha256: string; mediaType: string; dataBase64: string; name?: string; sourceSha256?: string }[];
}

/** The host's message (for example `design.image_too_large: 600000`), or the error as text. */
export function hostMessage(cause: unknown): string {
  const host = hostErrorSchema.safeParse(cause);
  return host.success ? host.data.message : String(cause);
}

/** Reads an image the user dropped from the desktop; the host checks type, size and signature. */
export async function readDroppedImage(path: string): Promise<DroppedImage> {
  return droppedImageSchema.parse(await invokeCommand<unknown>("design_read_image", { path }));
}

/** Validates and stores a design in the host (Owner only, checked in Rust). */
export async function saveDesignOnHost(request: DesignSaveRequest): Promise<DesignSaveReport> {
  return saveReportSchema.parse(await invokeCommand<unknown>("design_save", { request }));
}

/** A file drag from the desktop, in CSS pixels of the window. */
export type FileDragEvent =
  | { type: "over"; x: number; y: number }
  | { type: "drop"; x: number; y: number; paths: string[] }
  | { type: "leave" };

/**
 * Desktop file drags. With Tauri's drag-drop handling on (the default), the webview never sees
 * HTML drop events for files, so this is the only way to receive them. Positions arrive in
 * physical pixels and are converted here. Outside the desktop app this does nothing.
 */
export function onFileDrag(handler: (event: FileDragEvent) => void): () => void {
  if (!isTauri()) return () => undefined;
  let stop: (() => void) | null = null;
  let stopped = false;
  void getCurrentWebview()
    .onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "leave") {
        handler({ type: "leave" });
        return;
      }
      const scale = window.devicePixelRatio || 1;
      const [x, y] = [payload.position.x / scale, payload.position.y / scale];
      if (payload.type === "drop") handler({ type: "drop", x, y, paths: payload.paths });
      else handler({ type: "over", x, y });
    })
    .then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    });
  return () => {
    stopped = true;
    stop?.();
  };
}

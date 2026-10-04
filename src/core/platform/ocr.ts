import { z } from "zod";
import { hostErrorSchema } from "./host-error";
import { invokeCommand, isTauri } from "./tauri";

const pageSchema = z.object({
  page: z.number().int().positive(),
  text: z.string(),
  confidence: z.number().int().nullable(),
});

export interface HistoricalOcrPage {
  page: number;
  text: string;
  confidence: number | null;
}

/**
 * Desktop OCR. The host reads the file and recognizes it off the UI thread.
 * `ocr_unavailable` means this computer has no local engine. Any other failure is `ocr_failed`.
 */
export async function recognizeHistoricalFile(root: string, path: string): Promise<readonly HistoricalOcrPage[]> {
  if (!isTauri()) throw new Error("ocr_unavailable");
  try {
    return z.array(pageSchema).parse(await invokeCommand<unknown>("historical_ocr", { root, path }));
  } catch (cause) {
    const host = hostErrorSchema.safeParse(cause);
    if (host.success && host.data.kind === "unavailable") throw new Error("ocr_unavailable", { cause });
    throw new Error("ocr_failed", { cause });
  }
}

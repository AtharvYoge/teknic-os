import { recognizeHistoricalFile } from "@/core/platform";
import type { OcrEngine, OcrPage } from "./engine";

/**
 * The packaged Windows engine. Tests never use this; they inject a fake engine.
 * OCR text is returned as pages and is not executed.
 */
export function desktopOcrEngine(root: string): OcrEngine {
  return {
    id: "windows-media-ocr",
    async recognize(request) {
      try {
        const pages = await recognizeHistoricalFile(root, request.sourcePath);
        const usable = pages.filter((page) => page.text.trim() !== "");
        if (usable.length === 0) return null;
        return {
          text: usable.map((page) => page.text).join("\n"),
          confidence: null,
          pages: usable.map((page): OcrPage => ({ page: page.page, text: page.text, confidence: page.confidence })),
        };
      } catch (cause) {
        if (cause instanceof Error && cause.message === "ocr_unavailable") return null;
        throw new Error("ocr_failed", { cause });
      }
    },
  };
}

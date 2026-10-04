/** Local or future OCR. The evidence tables do not change when the engine does. */
export interface OcrRequest {
  bytes: Uint8Array;
  mediaType: string;
  filename: string;
  sourcePath: string;
}

/** One page. Confidence is null when the engine does not report it. */
export interface OcrPage {
  page: number;
  text: string;
  confidence: number | null;
}

export interface OcrResult {
  text: string;
  /** Null when the engine has no document-level score. Never invented. */
  confidence: number | null;
  pages?: readonly OcrPage[];
}

export interface OcrEngine {
  readonly id: string;
  recognize(request: OcrRequest): Promise<OcrResult | null>;
}

/** Page list from an engine result. A result without pages is one page. */
export function pagesOf(result: OcrResult): readonly OcrPage[] {
  if (result.pages && result.pages.length > 0) return result.pages;
  return [{ page: 1, text: result.text, confidence: result.confidence }];
}

/** Used when no local engine is configured. Missing text stays unreadable; nothing is sent away. */
export const unavailableOcr: OcrEngine = {
  id: "none",
  recognize() {
    return Promise.resolve(null);
  },
};

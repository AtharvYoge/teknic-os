/** Local or future OCR. The evidence tables do not change when the engine does. */
export interface OcrRequest {
  bytes: Uint8Array;
  mediaType: string;
  filename: string;
}

export interface OcrResult {
  text: string;
  /** 0–10000. The engine's own estimate, still untrusted data. */
  confidence: number;
}

export interface OcrEngine {
  readonly id: string;
  recognize(request: OcrRequest): Promise<OcrResult | null>;
}

/** Used when no local engine is configured. Missing text stays unreadable; nothing is sent away. */
export const unavailableOcr: OcrEngine = {
  id: "none",
  recognize() {
    return Promise.resolve(null);
  },
};

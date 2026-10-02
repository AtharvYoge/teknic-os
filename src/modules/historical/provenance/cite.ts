import type { EvidenceDocument } from "../domain/model";

/** A short source line. Stored names and numbers are not translated. */
export function cite(document: EvidenceDocument, page: number | null): string {
  const place = page === null ? document.filename : `${document.filename}, page ${String(page)}`;
  return `Source: ${place}`;
}

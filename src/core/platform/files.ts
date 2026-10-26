import { z } from "zod";
import { invokeCommand, isTauri } from "./tauri";

const listedFileSchema = z.object({
  path: z.string(),
  name: z.string(),
  size: z.number().int().nonnegative(),
  modifiedAt: z.string(),
});

/** The host stops listing at this many files (MAX_FILES in src-tauri/src/commands/files.rs). */
export const VAULT_FILE_LIMIT = 10_000;

const pdfPageSchema = z.object({
  page: z.number().int().positive(),
  text: z.string(),
});

export interface ListedHistoricalFile {
  path: string;
  name: string;
  size: number;
  modifiedAt: string;
}

/** Desktop folder listing. The host refuses paths outside the selected folder. */
export async function listHistoricalFiles(root: string): Promise<ListedHistoricalFile[]> {
  if (!isTauri()) throw new Error("unavailable");
  return z.array(listedFileSchema).parse(await invokeCommand<unknown>("historical_list_files", { root }));
}

/** Desktop file read. Bytes come back as base64 and are decoded here. */
export async function readHistoricalFile(root: string, path: string): Promise<Uint8Array> {
  if (!isTauri()) throw new Error("unavailable");
  const encoded = z.string().parse(await invokeCommand<unknown>("historical_read_file", { root, path }));
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/**
 * The text layer of a PDF (compressed streams included), read by the host in a worker process.
 * An empty list means the PDF has no text and may need OCR. Any failure throws.
 */
export async function readHistoricalPdfText(root: string, path: string): Promise<{ page: number; text: string }[]> {
  if (!isTauri()) throw new Error("unavailable");
  return z.array(pdfPageSchema).parse(await invokeCommand<unknown>("historical_pdf_text", { root, path }));
}

/** Explorer's "Copy as path" wraps the path in quotes; strip them and stray whitespace. */
export function normalizeFolderPath(raw: string): string {
  const trimmed = raw.trim();
  const quoted = /^(["'])(.*)\1$/s.exec(trimmed);
  return (quoted ? (quoted[2] ?? "") : trimmed).trim();
}

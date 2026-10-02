import type { SqlDatabase } from "@/core/database";
import { createUlid } from "@/core/ids";
import { classifyDocument } from "../classification/classify";
import {
  LOW_CONFIDENCE,
  type ExtractedField,
  type HistoricalFileInfo,
  type HistoricalFileSource,
  type ImportProgress,
} from "../domain/model";
import { extractFields, pricePaise } from "../extraction/fields";
import { extractPdfText, extractPlainText, mediaTypeFor } from "../extraction/text";
import { sha256Hex } from "../evidence/hash";
import * as repo from "../evidence/repository";
import type { OcrEngine } from "../ocr/engine";
import { searchGrams } from "../search/grams";

const MAX_BYTES = 20 * 1024 * 1024;

export interface ImportClock {
  now: () => string;
  ulid: () => string;
}

export interface ImportOptions {
  ocr?: OcrEngine;
  clock?: ImportClock;
  onProgress?: (progress: ImportProgress) => void;
}

type Bucket = "imported" | "already" | "duplicate" | "changed" | "failed" | "unreadable";

interface FileRecord {
  outcome: ImportProgress["items"][number]["outcome"];
  bucket: Bucket;
  errorCode: string | null;
}

async function readText(
  bytes: Uint8Array,
  filename: string,
  ocr: OcrEngine,
): Promise<{ text: string; extractor: "text" | "pdf" | "ocr"; ocrEngine: string | null } | null> {
  const pdf = extractPdfText(bytes);
  if (pdf) return { text: pdf, extractor: "pdf", ocrEngine: null };
  const plain = extractPlainText(bytes);
  if (plain) return { text: plain, extractor: "text", ocrEngine: null };
  const recognized = await ocr.recognize({ bytes, mediaType: mediaTypeFor(filename), filename });
  if (!recognized || recognized.text.trim() === "") return null;
  return { text: recognized.text.slice(0, 200_000), extractor: "ocr", ocrEngine: ocr.id };
}

function evidenceStatus(classificationConfidence: number, fields: readonly ExtractedField[]): "IMPORTED" | "REVIEW_REQUIRED" {
  if (classificationConfidence < LOW_CONFIDENCE) return "REVIEW_REQUIRED";
  if (fields.some((field) => field.confidence < LOW_CONFIDENCE)) return "REVIEW_REQUIRED";
  return "IMPORTED";
}

async function recordFile(
  db: SqlDatabase,
  files: HistoricalFileSource,
  file: HistoricalFileInfo,
  jobId: string,
  ocr: OcrEngine,
  clock: ImportClock,
): Promise<FileRecord> {
  try {
    if (file.size > MAX_BYTES) throw new Error("too_large");
    const bytes = await files.read(file.path);
    const sha256 = await sha256Hex(bytes);
    const extracted = await readText(bytes, file.name, ocr);
    return await db.transaction(
      async (tx) => {
        const existing = await repo.findByHash(tx, sha256);
        const head = await repo.pathHead(tx, file.path);
        if (existing) {
          await repo.addSighting(tx, {
            id: clock.ulid(),
            sha256,
            sourcePath: file.path,
            filename: file.name,
            modifiedAt: file.modifiedAt,
            seenAt: clock.now(),
            jobId,
          });
          await repo.pointPath(tx, file.path, existing.id, sha256);
          const samePath = head?.sha256 === sha256;
          return { outcome: "ALREADY_IMPORTED" as const, bucket: samePath ? "already" as const : "duplicate" as const, errorCode: null };
        }
        if (!extracted) return { outcome: "UNREADABLE" as const, bucket: "unreadable" as const, errorCode: null };
        const previousDocumentId = head !== null && head.sha256 !== sha256 ? head.documentId : null;
        const changed = previousDocumentId !== null;
        const classification = classifyDocument(file.name, extracted.text);
        const fields = extractFields(extracted.text);
        const status = evidenceStatus(classification.confidence, fields);
        const number = fields.find((field) => field.key === "document_number")?.value ?? null;
        const dateField = fields.find((field) => field.key === "document_date");
        const date = dateField && /^\d{4}-\d{2}-\d{2}$/.test(dateField.value) ? dateField.value : null;
        const unit = fields.find((field) => field.key === "unit_price");
        const paise = pricePaise(unit);
        const label = fields.find((field) => field.key === "product_name")?.value ?? file.name;
        const id = clock.ulid();
        await repo.insertEvidence(tx, {
          id,
          sha256,
          filename: file.name,
          sourcePath: file.path,
          sizeBytes: file.size,
          modifiedAt: file.modifiedAt,
          importedAt: clock.now(),
          mediaType: mediaTypeFor(file.name),
          classification: classification.kind,
          classificationConfidence: classification.confidence,
          status,
          documentNumber: number,
          documentDate: date,
          previousDocumentId,
          body: extracted.text,
          extractor: extracted.extractor,
          fields: fields.map((field) => ({
            id: clock.ulid(),
            key: field.key,
            value: field.value,
            confidence: field.confidence,
            page: field.page,
            sourceSpan: field.sourceSpan,
            fieldStatus: field.confidence < LOW_CONFIDENCE ? "NEEDS_REVIEW" as const : "AUTO" as const,
          })),
          grams: searchGrams([file.name, extracted.text, number ?? "", label].join("\n")),
          price:
            paise === null
              ? null
              : {
                  id: clock.ulid(),
                  label,
                  observedOn: date,
                  pricePaise: paise,
                  confidence: unit?.confidence ?? 0,
                  evidenceStatus: status,
                },
          runId: clock.ulid(),
          ocrEngine: extracted.ocrEngine,
          jobId,
        });
        return changed
          ? { outcome: "CHANGED" as const, bucket: "changed" as const, errorCode: null }
          : { outcome: "IMPORTED" as const, bucket: "imported" as const, errorCode: null };
      },
      { label: "historical.file" },
    );
  } catch (error) {
    const errorCode = error instanceof Error && error.message === "too_large" ? "too_large" : "read_failed";
    return { outcome: "FAILED", bucket: "failed", errorCode };
  }
}

/**
 * Scans a folder outside any transaction. Each file is committed on its own.
 * One failure is recorded and the rest continue. Original files are only read.
 */
export async function importFolder(
  db: SqlDatabase,
  files: HistoricalFileSource,
  root: string,
  options: ImportOptions = {},
): Promise<ImportProgress> {
  const ocr = options.ocr ?? { id: "none", recognize: () => Promise.resolve(null) };
  const clock = options.clock ?? { now: () => new Date().toISOString(), ulid: createUlid };
  const listed = await files.list(root);
  const jobId = clock.ulid();
  const started = clock.now();
  await db.transaction(
    (tx) =>
      tx.execute(
        `INSERT INTO historical_import_jobs (id, root_path, state, started_at, found_count) VALUES (?, ?, 'RUNNING', ?, ?)`,
        [jobId, root, started, listed.length],
      ),
    { label: "historical.job" },
  );

  const progress: ImportProgress = {
    found: listed.length,
    done: 0,
    imported: 0,
    alreadyImported: 0,
    duplicates: 0,
    changed: 0,
    failed: 0,
    unreadable: 0,
    items: [],
  };

  for (const file of listed) {
    const { outcome, bucket, errorCode } = await recordFile(db, files, file, jobId, ocr, clock);
    if (bucket === "imported") progress.imported += 1;
    if (bucket === "changed") progress.changed += 1;
    if (bucket === "already") progress.alreadyImported += 1;
    if (bucket === "duplicate") progress.duplicates += 1;
    if (bucket === "failed") progress.failed += 1;
    if (bucket === "unreadable") progress.unreadable += 1;
    progress.done += 1;
    progress.items = [...progress.items, { path: file.path, filename: file.name, outcome, errorCode }];
    await db.transaction(
      (tx) =>
        tx.execute(
          `INSERT INTO historical_import_items (id, job_id, source_path, filename, outcome, error_code, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [clock.ulid(), jobId, file.path, file.name, outcome, errorCode, clock.now()],
        ),
      { label: "historical.item" },
    );
    options.onProgress?.(progress);
    if (options.onProgress) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  await db.transaction(
    (tx) =>
      tx.execute(
        `UPDATE historical_import_jobs
         SET state = 'COMPLETED', finished_at = ?, imported_count = ?, duplicate_count = ?,
             changed_count = ?, failed_count = ?, unreadable_count = ?
         WHERE id = ?`,
        [clock.now(), progress.imported, progress.duplicates, progress.changed, progress.failed, progress.unreadable, jobId],
      ),
    { label: "historical.job_finish" },
  );
  return progress;
}

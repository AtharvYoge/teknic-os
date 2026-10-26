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
import { calendarDateFromEvidence, extractDocumentFields, pricePaise } from "../extraction/fields";
import { extractPdfText, extractPlainText, mediaTypeFor } from "../extraction/text";
import { sha256Hex } from "../evidence/hash";
import * as repo from "../evidence/repository";
import { pagesOf, type OcrEngine, type OcrPage } from "../ocr/engine";
import { searchGrams } from "../search/grams";

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_CHARS = 200_000;

export interface ImportClock {
  now: () => string;
  ulid: () => string;
}

export interface ImportOptions {
  ocr?: OcrEngine;
  clock?: ImportClock;
  onProgress?: (progress: ImportProgress) => void;
  /** Stops the scan before the next file. Files already recorded stay recorded. */
  signal?: AbortSignal;
}

type Bucket = "imported" | "already" | "duplicate" | "changed" | "failed" | "unreadable";

interface FileRecord {
  outcome: ImportProgress["items"][number]["outcome"];
  bucket: Bucket;
  errorCode: string | null;
}

interface PreparedText {
  text: string;
  pages: readonly { page: number; text: string }[];
  extractor: "text" | "pdf" | "ocr";
  ocrEngine: string | null;
  fields: readonly ExtractedField[];
  classificationKind: ReturnType<typeof classifyDocument>["kind"];
  classificationConfidence: number;
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

/** The host's PDF reader handles compressed streams; a failure there falls back to OCR. */
async function hostPdfText(files: HistoricalFileSource, file: HistoricalFileInfo, bytes: Uint8Array): Promise<PreparedText | null> {
  if (!files.pdfText || !isPdf(bytes)) return null;
  try {
    const pages = await files.pdfText(file.path);
    return prepared(pages.map((page) => ({ ...page, confidence: null })), "pdf", null, file.name);
  } catch {
    return null;
  }
}

function nativeText(bytes: Uint8Array): { text: string; extractor: "text" | "pdf" } | null {
  const pdf = extractPdfText(bytes);
  if (pdf && pdf.trim() !== "") return { text: pdf, extractor: "pdf" };
  const plain = extractPlainText(bytes);
  if (plain && plain.trim() !== "") return { text: plain, extractor: "text" };
  return null;
}

/** Images and PDFs with no native text. Other files are not sent to OCR. */
function needsOcr(filename: string, bytes: Uint8Array): boolean {
  const lower = filename.toLowerCase();
  if (/\.(png|jpe?g|tif|tiff|bmp)$/.test(lower)) return true;
  return isPdf(bytes);
}

function prepared(pages: readonly OcrPage[], extractor: PreparedText["extractor"], ocrEngine: string | null, filename: string): PreparedText | null {
  const usable = pages.filter((page) => page.text.trim() !== "");
  if (usable.length === 0) return null;
  const text = usable.map((page) => page.text).join("\n").slice(0, MAX_CHARS);
  const classification = classifyDocument(filename, text);
  return {
    text,
    pages: usable.map((page) => ({ page: page.page, text: page.text })),
    extractor,
    ocrEngine,
    fields: extractDocumentFields(usable.map((page) => ({ page: page.page, text: page.text }))),
    classificationKind: classification.kind,
    classificationConfidence: classification.confidence,
  };
}

function evidenceStatus(classificationConfidence: number, fields: readonly ExtractedField[]): "IMPORTED" | "REVIEW_REQUIRED" {
  if (classificationConfidence < LOW_CONFIDENCE) return "REVIEW_REQUIRED";
  if (fields.some((field) => field.confidence < LOW_CONFIDENCE)) return "REVIEW_REQUIRED";
  return "IMPORTED";
}

async function rememberExisting(
  db: SqlDatabase,
  clock: ImportClock,
  jobId: string,
  file: HistoricalFileInfo,
  sha256: string,
  documentId: string,
): Promise<FileRecord> {
  let bucket: Bucket = "duplicate";
  await db.transaction(async (tx) => {
    const head = await repo.pathHead(tx, file.path);
    bucket = head?.sha256 === sha256 ? "already" : "duplicate";
    await repo.addSighting(tx, {
      id: clock.ulid(),
      sha256,
      sourcePath: file.path,
      filename: file.name,
      modifiedAt: file.modifiedAt,
      seenAt: clock.now(),
      jobId,
    });
    await repo.pointPath(tx, file.path, documentId, sha256);
  }, { label: "historical.duplicate" });
  return { outcome: "ALREADY_IMPORTED", bucket, errorCode: null };
}

async function storeText(
  db: SqlDatabase,
  clock: ImportClock,
  jobId: string,
  file: HistoricalFileInfo,
  sha256: string,
  content: PreparedText,
): Promise<FileRecord> {
  let outcome: FileRecord["outcome"] = "IMPORTED";
  let bucket: Bucket = "imported";
  await db.transaction(async (tx) => {
    const prior = await repo.findExtraction(tx, sha256);
    const head = await repo.pathHead(tx, file.path);
    if (prior?.usable) {
      const samePath = head?.sha256 === sha256;
      bucket = samePath ? "already" : "duplicate";
      outcome = "ALREADY_IMPORTED";
      await repo.addSighting(tx, {
        id: clock.ulid(),
        sha256,
        sourcePath: file.path,
        filename: file.name,
        modifiedAt: file.modifiedAt,
        seenAt: clock.now(),
        jobId,
      });
      await repo.pointPath(tx, file.path, prior.id, sha256);
      return;
    }
    const status = evidenceStatus(content.classificationConfidence, content.fields);
    const number = content.fields.find((field) => field.key === "document_number")?.value ?? null;
    const dateField = content.fields.find((field) => field.key === "document_date");
    const date = dateField ? calendarDateFromEvidence(dateField.value) : null;
    const unit = content.fields.find((field) => field.key === "unit_price");
    const paise = pricePaise(unit);
    const label = content.fields.find((field) => field.key === "product_name")?.value ?? file.name;
    const fields = content.fields.map((field) => ({
      id: clock.ulid(),
      key: field.key,
      value: field.value,
      confidence: field.confidence,
      page: field.page,
      sourceSpan: field.sourceSpan,
      fieldStatus: field.confidence < LOW_CONFIDENCE ? "NEEDS_REVIEW" as const : "AUTO" as const,
    }));
    const grams = searchGrams([file.name, content.text, number ?? "", label].join("\n"));
    const price = paise === null
      ? null
      : {
          id: clock.ulid(),
          label,
          observedOn: date,
          pricePaise: paise,
          confidence: unit?.confidence ?? 0,
          evidenceStatus: status,
        };
    if (prior) {
      await repo.completeExtraction(tx, prior.id, {
        classification: content.classificationKind,
        classificationConfidence: content.classificationConfidence,
        status,
        documentNumber: number,
        documentDate: date,
        body: content.text,
        extractor: content.extractor,
        fields,
        grams,
        price,
        runId: clock.ulid(),
        ocrEngine: content.ocrEngine,
        at: clock.now(),
      });
      await repo.addSighting(tx, {
        id: clock.ulid(),
        sha256,
        sourcePath: file.path,
        filename: file.name,
        modifiedAt: file.modifiedAt,
        seenAt: clock.now(),
        jobId,
      });
      await repo.pointPath(tx, file.path, prior.id, sha256);
      return;
    }
    const previousDocumentId = head !== null && head.sha256 !== sha256 ? head.documentId : null;
    outcome = previousDocumentId === null ? "IMPORTED" : "CHANGED";
    bucket = previousDocumentId === null ? "imported" : "changed";
    await repo.insertEvidence(tx, {
      id: clock.ulid(),
      sha256,
      filename: file.name,
      sourcePath: file.path,
      sizeBytes: file.size,
      modifiedAt: file.modifiedAt,
      importedAt: clock.now(),
      mediaType: mediaTypeFor(file.name),
      classification: content.classificationKind,
      classificationConfidence: content.classificationConfidence,
      status,
      documentNumber: number,
      documentDate: date,
      previousDocumentId,
      body: content.text,
      extractor: content.extractor,
      fields,
      grams,
      price,
      runId: clock.ulid(),
      ocrEngine: content.ocrEngine,
      runState: "OK",
      errorCode: null,
      jobId,
    });
  }, { label: "historical.file" });
  return { outcome, bucket, errorCode: null };
}

async function storeUnread(
  db: SqlDatabase,
  clock: ImportClock,
  jobId: string,
  file: HistoricalFileInfo,
  sha256: string,
  ocrEngine: string,
  errorCode: "ocr_failed" | "unreadable",
): Promise<FileRecord> {
  const bucket: Bucket = errorCode === "ocr_failed" ? "failed" : "unreadable";
  const outcome = errorCode === "ocr_failed" ? "FAILED" : "UNREADABLE";
  await db.transaction(async (tx) => {
    const prior = await repo.findExtraction(tx, sha256);
    const head = await repo.pathHead(tx, file.path);
    if (prior?.usable) {
      await repo.addSighting(tx, {
        id: clock.ulid(),
        sha256,
        sourcePath: file.path,
        filename: file.name,
        modifiedAt: file.modifiedAt,
        seenAt: clock.now(),
        jobId,
      });
      await repo.pointPath(tx, file.path, prior.id, sha256);
      return;
    }
    const documentId = prior?.id ?? clock.ulid();
    if (prior) {
      await repo.addFailedRun(tx, {
        id: clock.ulid(),
        documentId: prior.id,
        at: clock.now(),
        ocrEngine,
        errorCode,
      });
    } else {
      const previousDocumentId = head !== null && head.sha256 !== sha256 ? head.documentId : null;
      await repo.insertEvidence(tx, {
        id: documentId,
        sha256,
        filename: file.name,
        sourcePath: file.path,
        sizeBytes: file.size,
        modifiedAt: file.modifiedAt,
        importedAt: clock.now(),
        mediaType: mediaTypeFor(file.name),
        classification: "UNKNOWN",
        classificationConfidence: 0,
        status: "REVIEW_REQUIRED",
        documentNumber: null,
        documentDate: null,
        previousDocumentId,
        body: "",
        extractor: "ocr",
        fields: [],
        grams: [],
        price: null,
        runId: clock.ulid(),
        ocrEngine,
        runState: "FAILED",
        errorCode,
        jobId,
      });
    }
    if (prior) {
      await repo.addSighting(tx, {
        id: clock.ulid(),
        sha256,
        sourcePath: file.path,
        filename: file.name,
        modifiedAt: file.modifiedAt,
        seenAt: clock.now(),
        jobId,
      });
      await repo.pointPath(tx, file.path, documentId, sha256);
    }
  }, { label: "historical.unread" });
  return { outcome, bucket, errorCode };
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
    const native = nativeText(bytes);
    if (native) {
      const content = prepared([{ page: 1, text: native.text, confidence: null }], native.extractor, null, file.name);
      if (!content) return { outcome: "UNREADABLE", bucket: "unreadable", errorCode: null };
      return await storeText(db, clock, jobId, file, sha256, content);
    }
    const fromPdf = await hostPdfText(files, file, bytes);
    if (fromPdf) return await storeText(db, clock, jobId, file, sha256, fromPdf);
    if (!needsOcr(file.name, bytes)) return { outcome: "UNREADABLE", bucket: "unreadable", errorCode: null };
    const prior = await db.transaction((tx) => repo.findExtraction(tx, sha256), { label: "historical.prior" });
    if (prior?.usable) return await rememberExisting(db, clock, jobId, file, sha256, prior.id);
    try {
      const recognized = await ocr.recognize({
        bytes,
        mediaType: mediaTypeFor(file.name),
        filename: file.name,
        sourcePath: file.path,
      });
      const content = recognized ? prepared(pagesOf(recognized), "ocr", ocr.id, file.name) : null;
      if (!content) return await storeUnread(db, clock, jobId, file, sha256, ocr.id, "unreadable");
      return await storeText(db, clock, jobId, file, sha256, content);
    } catch {
      return await storeUnread(db, clock, jobId, file, sha256, ocr.id, "ocr_failed");
    }
  } catch (error) {
    const errorCode = error instanceof Error && error.message === "too_large" ? "too_large" : "read_failed";
    return { outcome: "FAILED", bucket: "failed", errorCode };
  }
}

/**
 * Scans a folder outside any transaction. Each file is committed on its own.
 * OCR runs only after native text extraction finds nothing, and never inside a transaction.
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

  const items: ImportProgress["items"][number][] = [];
  const progress: ImportProgress = {
    found: listed.length,
    done: 0,
    imported: 0,
    alreadyImported: 0,
    duplicates: 0,
    changed: 0,
    failed: 0,
    unreadable: 0,
    items,
  };

  for (const file of listed) {
    if (options.signal?.aborted) break;
    const { outcome, bucket, errorCode } = await recordFile(db, files, file, jobId, ocr, clock);
    if (bucket === "imported") progress.imported += 1;
    if (bucket === "changed") progress.changed += 1;
    if (bucket === "already") progress.alreadyImported += 1;
    if (bucket === "duplicate") progress.duplicates += 1;
    if (bucket === "failed") progress.failed += 1;
    if (bucket === "unreadable") progress.unreadable += 1;
    progress.done += 1;
    // Appended in place: copying the list per file was quadratic (50 million copies at the
    // 10,000-file cap).
    items.push({ path: file.path, filename: file.name, outcome, errorCode });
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

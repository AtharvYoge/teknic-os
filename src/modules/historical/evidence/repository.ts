import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor } from "@/core/database";
import {
  FIELD_REVIEW_STATUSES,
  type EvidenceDocument,
  type EvidenceFieldView,
  type EvidenceStatus,
  type ExtractionMethod,
  type FieldReviewStatus,
  type HistoricalClassification,
  type HistoricalFieldKey,
  type PriceObservation,
} from "../domain/model";
import { calendarDateFromEvidence } from "../extraction/fields";

const documentRow = z.object({
  id: column.text(),
  sha256: column.text(),
  filename: column.text(),
  source_path: column.text(),
  classification: z.enum(["QUOTATION", "PROFORMA_INVOICE", "TAX_INVOICE", "PURCHASE_ORDER", "OTHER", "UNKNOWN"]),
  classification_confidence: column.integer(),
  status: z.enum(["IMPORTED", "REVIEW_REQUIRED", "VERIFIED", "REJECTED"]),
  document_number: column.text().nullable(),
  document_date: column.text().nullable(),
  previous_document_id: column.text().nullable(),
  imported_at: column.text(),
});

const fieldRow = z.object({
  id: column.text(),
  field_key: z.string(),
  value: column.text(),
  confidence: column.integer(),
  page: column.integer().nullable(),
  source_span: column.text().nullable(),
  field_status: z.enum(FIELD_REVIEW_STATUSES),
  original_value: column.text().nullable(),
});

const headRow = z.object({ document_id: column.text(), sha256: column.text() });

function viewOf(
  row: z.infer<typeof documentRow>,
  fields: readonly EvidenceFieldView[],
  extraction: ExtractionMethod,
): EvidenceDocument {
  return {
    id: row.id,
    filename: row.filename,
    sourcePath: row.source_path,
    sha256: row.sha256,
    classification: row.classification,
    classificationConfidence: row.classification_confidence,
    status: row.status,
    documentNumber: row.document_number,
    documentDate: row.document_date,
    previousDocumentId: row.previous_document_id,
    importedAt: row.imported_at,
    fields,
    extraction,
    authoritative: false,
  };
}

const extractionRow = z.object({
  extractor: z.enum(["text", "pdf", "ocr"]).nullable(),
  state: z.enum(["OK", "FAILED"]).nullable(),
  error_code: column.text().nullable(),
});

async function extractionOf(tx: SqlExecutor, documentId: string): Promise<ExtractionMethod> {
  const row = await selectOptional(
    tx,
    extractionRow,
    `SELECT t.extractor AS extractor, r.state AS state, r.error_code AS error_code
     FROM historical_documents d
     LEFT JOIN historical_document_text t ON t.document_id = d.id
     LEFT JOIN historical_extraction_runs r ON r.document_id = d.id
     WHERE d.id = ?
     ORDER BY r.finished_at DESC, r.rowid DESC
     LIMIT 1`,
    [documentId],
  );
  if (!row || row.extractor === null || row.state !== "OK") {
    return row?.error_code === "ocr_failed" ? "failed" : "unreadable";
  }
  return row.extractor === "ocr" ? "ocr" : "native";
}

async function fieldsOf(tx: SqlExecutor, documentId: string): Promise<EvidenceFieldView[]> {
  const rows = await selectRows(
    tx,
    fieldRow,
    `SELECT id, field_key, value, confidence, page, source_span, field_status, original_value
     FROM historical_document_fields WHERE document_id = ? ORDER BY field_key`,
    [documentId],
  );
  return rows.map((row) => ({
    id: row.id,
    key: row.field_key as HistoricalFieldKey,
    value: row.value,
    originalValue: row.original_value,
    confidence: row.confidence,
    page: row.page,
    sourceSpan: row.source_span,
    fieldStatus: row.field_status,
  }));
}

export async function findByHash(tx: SqlExecutor, sha256: string): Promise<{ id: string } | null> {
  return selectOptional(tx, z.object({ id: column.text() }), "SELECT id FROM historical_documents WHERE sha256 = ?", [sha256]);
}

export async function pathHead(tx: SqlExecutor, sourcePath: string): Promise<{ documentId: string; sha256: string } | null> {
  const row = await selectOptional(tx, headRow, "SELECT document_id, sha256 FROM historical_path_heads WHERE source_path = ?", [
    sourcePath,
  ]);
  return row ? { documentId: row.document_id, sha256: row.sha256 } : null;
}

export async function insertEvidence(
  tx: SqlExecutor,
  input: {
    id: string;
    sha256: string;
    filename: string;
    sourcePath: string;
    sizeBytes: number;
    modifiedAt: string;
    importedAt: string;
    mediaType: string;
    classification: HistoricalClassification;
    classificationConfidence: number;
    status: EvidenceStatus;
    documentNumber: string | null;
    documentDate: string | null;
    previousDocumentId: string | null;
    body: string;
    extractor: "text" | "pdf" | "ocr";
    fields: readonly { id: string; key: HistoricalFieldKey; value: string; confidence: number; page: number | null; sourceSpan: string | null; fieldStatus: "AUTO" | "NEEDS_REVIEW" }[];
    grams: readonly string[];
    price: { id: string; label: string; observedOn: string | null; pricePaise: number; confidence: number; evidenceStatus: EvidenceStatus } | null;
    runId: string;
    ocrEngine: string | null;
    runState: "OK" | "FAILED";
    errorCode: string | null;
    jobId: string;
  },
): Promise<void> {
  await tx.execute(
    `INSERT INTO historical_documents (
       id, sha256, filename, source_path, size_bytes, modified_at, imported_at, media_type,
       classification, classification_confidence, status, document_number, document_date, previous_document_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      input.sha256,
      input.filename,
      input.sourcePath,
      input.sizeBytes,
      input.modifiedAt,
      input.importedAt,
      input.mediaType,
      input.classification,
      input.classificationConfidence,
      input.status,
      input.documentNumber,
      input.documentDate,
      input.previousDocumentId,
    ],
  );
  await tx.execute("INSERT INTO historical_document_text (document_id, extractor, char_count) VALUES (?, ?, ?)", [
    input.id,
    input.extractor,
    input.body.length,
  ]);
  await tx.execute("INSERT INTO historical_document_bodies (document_id, body) VALUES (?, ?)", [input.id, input.body]);
  for (const field of input.fields) {
    await tx.execute(
      `INSERT INTO historical_document_fields (id, document_id, field_key, value, confidence, page, source_span, field_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [field.id, input.id, field.key, field.value, field.confidence, field.page, field.sourceSpan, field.fieldStatus],
    );
  }
  await insertGrams(tx, input.id, input.grams);
  if (input.price) {
    await tx.execute(
      `INSERT INTO historical_price_observations (
         id, document_id, product_label, observed_on, price_paise, confidence, evidence_status
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [input.price.id, input.id, input.price.label, input.price.observedOn, input.price.pricePaise, input.price.confidence, input.price.evidenceStatus],
    );
  }
  await tx.execute(
    `INSERT INTO historical_extraction_runs (
       id, document_id, started_at, finished_at, extractor, ocr_engine, state, error_code
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.runId, input.id, input.importedAt, input.importedAt, input.extractor, input.ocrEngine, input.runState, input.errorCode],
  );
  await tx.execute(
    `INSERT INTO historical_path_heads (source_path, document_id, sha256) VALUES (?, ?, ?)
     ON CONFLICT (source_path) DO UPDATE SET document_id = excluded.document_id, sha256 = excluded.sha256`,
    [input.sourcePath, input.id, input.sha256],
  );
  await tx.execute(
    `INSERT OR IGNORE INTO historical_sightings (id, sha256, source_path, filename, modified_at, seen_at, job_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [`${input.id}:seen`, input.sha256, input.sourcePath, input.filename, input.modifiedAt, input.importedAt, input.jobId],
  );
}

export async function pointPath(tx: SqlExecutor, sourcePath: string, documentId: string, sha256: string): Promise<void> {
  await tx.execute(
    `INSERT INTO historical_path_heads (source_path, document_id, sha256) VALUES (?, ?, ?)
     ON CONFLICT (source_path) DO UPDATE SET document_id = excluded.document_id, sha256 = excluded.sha256`,
    [sourcePath, documentId, sha256],
  );
}

export async function addSighting(
  tx: SqlExecutor,
  input: { id: string; sha256: string; sourcePath: string; filename: string; modifiedAt: string; seenAt: string; jobId: string },
): Promise<void> {
  await tx.execute(
    `INSERT OR IGNORE INTO historical_sightings (id, sha256, source_path, filename, modified_at, seen_at, job_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [input.id, input.sha256, input.sourcePath, input.filename, input.modifiedAt, input.seenAt, input.jobId],
  );
}

const priorRow = z.object({
  id: column.text(),
  char_count: column.integer(),
  state: z.enum(["OK", "FAILED"]).nullable(),
});

/** The evidence row for these bytes, and whether it already holds extracted text. */
export async function findExtraction(tx: SqlExecutor, sha256: string): Promise<{ id: string; usable: boolean } | null> {
  const row = await selectOptional(
    tx,
    priorRow,
    `SELECT d.id AS id,
            COALESCE((SELECT char_count FROM historical_document_text WHERE document_id = d.id), 0) AS char_count,
            (SELECT state FROM historical_extraction_runs WHERE document_id = d.id ORDER BY finished_at DESC, rowid DESC LIMIT 1) AS state
     FROM historical_documents d
     WHERE d.sha256 = ?`,
    [sha256],
  );
  if (!row) return null;
  return { id: row.id, usable: row.state === "OK" && row.char_count > 0 };
}

/** Fills a previously unreadable row after a later OCR attempt succeeds. The id does not change. */
export async function completeExtraction(
  tx: SqlExecutor,
  documentId: string,
  input: {
    classification: HistoricalClassification;
    classificationConfidence: number;
    status: EvidenceStatus;
    documentNumber: string | null;
    documentDate: string | null;
    body: string;
    extractor: "text" | "pdf" | "ocr";
    fields: readonly { id: string; key: HistoricalFieldKey; value: string; confidence: number; page: number | null; sourceSpan: string | null; fieldStatus: "AUTO" | "NEEDS_REVIEW" }[];
    grams: readonly string[];
    price: { id: string; label: string; observedOn: string | null; pricePaise: number; confidence: number; evidenceStatus: EvidenceStatus } | null;
    runId: string;
    ocrEngine: string | null;
    at: string;
  },
): Promise<void> {
  await tx.execute(
    `UPDATE historical_documents
     SET classification = ?, classification_confidence = ?, status = ?, document_number = ?, document_date = ?
     WHERE id = ?`,
    [input.classification, input.classificationConfidence, input.status, input.documentNumber, input.documentDate, documentId],
  );
  await tx.execute("UPDATE historical_document_text SET extractor = ?, char_count = ? WHERE document_id = ?", [
    input.extractor,
    input.body.length,
    documentId,
  ]);
  await tx.execute("UPDATE historical_document_bodies SET body = ? WHERE document_id = ?", [input.body, documentId]);
  await tx.execute("DELETE FROM historical_document_fields WHERE document_id = ?", [documentId]);
  await tx.execute("DELETE FROM historical_search_grams WHERE document_id = ?", [documentId]);
  await tx.execute("DELETE FROM historical_price_observations WHERE document_id = ?", [documentId]);
  for (const field of input.fields) {
    await tx.execute(
      `INSERT INTO historical_document_fields (id, document_id, field_key, value, confidence, page, source_span, field_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [field.id, documentId, field.key, field.value, field.confidence, field.page, field.sourceSpan, field.fieldStatus],
    );
  }
  await insertGrams(tx, documentId, input.grams);
  if (input.price) {
    await tx.execute(
      `INSERT INTO historical_price_observations (
         id, document_id, product_label, observed_on, price_paise, confidence, evidence_status
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [input.price.id, documentId, input.price.label, input.price.observedOn, input.price.pricePaise, input.price.confidence, input.price.evidenceStatus],
    );
  }
  await tx.execute(
    `INSERT INTO historical_extraction_runs (
       id, document_id, started_at, finished_at, extractor, ocr_engine, state, error_code
     ) VALUES (?, ?, ?, ?, ?, ?, 'OK', NULL)`,
    [input.runId, documentId, input.at, input.at, input.extractor, input.ocrEngine],
  );
}

export async function addFailedRun(
  tx: SqlExecutor,
  input: { id: string; documentId: string; at: string; ocrEngine: string | null; errorCode: string },
): Promise<void> {
  await tx.execute(
    `INSERT INTO historical_extraction_runs (
       id, document_id, started_at, finished_at, extractor, ocr_engine, state, error_code
     ) VALUES (?, ?, ?, ?, 'ocr', ?, 'FAILED', ?)`,
    [input.id, input.documentId, input.at, input.at, input.ocrEngine, input.errorCode],
  );
}

export async function getEvidence(tx: SqlExecutor, id: string): Promise<EvidenceDocument | null> {
  const row = await selectOptional(
    tx,
    documentRow,
    `SELECT id, sha256, filename, source_path, classification, classification_confidence, status,
            document_number, document_date, previous_document_id, imported_at
     FROM historical_documents WHERE id = ?`,
    [id],
  );
  if (!row) return null;
  return viewOf(row, await fieldsOf(tx, id), await extractionOf(tx, id));
}

export async function listEvidence(tx: SqlExecutor, limit: number, offset: number): Promise<EvidenceDocument[]> {
  const rows = await selectRows(
    tx,
    documentRow,
    `SELECT id, sha256, filename, source_path, classification, classification_confidence, status,
            document_number, document_date, previous_document_id, imported_at
     FROM historical_documents ORDER BY imported_at DESC, id LIMIT ? OFFSET ?`,
    [limit, offset],
  );
  const documents: EvidenceDocument[] = [];
  for (const row of rows) documents.push(viewOf(row, await fieldsOf(tx, row.id), await extractionOf(tx, row.id)));
  return documents;
}

export async function searchIds(tx: SqlExecutor, sql: string, params: readonly (string | number | null)[]): Promise<string[]> {
  const rows = await selectRows(tx, z.object({ id: column.text() }), sql, params);
  return rows.map((row) => row.id);
}

export async function setStatus(tx: SqlExecutor, id: string, status: EvidenceStatus, reviewedAt: string): Promise<void> {
  await tx.execute("UPDATE historical_documents SET status = ?, reviewed_at = ? WHERE id = ?", [status, reviewedAt, id]);
  await tx.execute("UPDATE historical_price_observations SET evidence_status = ? WHERE document_id = ?", [status, id]);
}

export async function evidenceStatus(tx: SqlExecutor, id: string): Promise<EvidenceStatus | null> {
  const row = await selectOptional(
    tx,
    z.object({ status: z.enum(["IMPORTED", "REVIEW_REQUIRED", "VERIFIED", "REJECTED"]) }),
    "SELECT status FROM historical_documents WHERE id = ?",
    [id],
  );
  return row?.status ?? null;
}

const storedField = z.object({
  value: column.text(),
  original_value: column.text().nullable(),
  page: column.integer().nullable(),
  source_span: column.text().nullable(),
  field_status: z.enum(FIELD_REVIEW_STATUSES),
  confidence: column.integer(),
});

export interface StoredField {
  value: string;
  originalValue: string | null;
  page: number | null;
  sourceSpan: string | null;
  fieldStatus: FieldReviewStatus;
  confidence: number;
}

export async function readField(tx: SqlExecutor, documentId: string, key: HistoricalFieldKey): Promise<StoredField | null> {
  const row = await selectOptional(
    tx,
    storedField,
    `SELECT value, original_value, page, source_span, field_status, confidence
     FROM historical_document_fields WHERE document_id = ? AND field_key = ?`,
    [documentId, key],
  );
  if (!row) return null;
  return {
    value: row.value,
    originalValue: row.original_value,
    page: row.page,
    sourceSpan: row.source_span,
    fieldStatus: row.field_status,
    confidence: row.confidence,
  };
}

export async function correctField(tx: SqlExecutor, documentId: string, key: HistoricalFieldKey, value: string): Promise<void> {
  await tx.execute(
    `UPDATE historical_document_fields
     SET original_value = COALESCE(original_value, value), value = ?, field_status = 'CORRECTED', confidence = 10000
     WHERE document_id = ? AND field_key = ?`,
    [value, documentId, key],
  );
  if (key === "document_number") {
    await tx.execute("UPDATE historical_documents SET document_number = ? WHERE id = ?", [value, documentId]);
  }
  if (key === "document_date") {
    await tx.execute("UPDATE historical_documents SET document_date = ? WHERE id = ?", [calendarDateFromEvidence(value), documentId]);
  }
}

export async function acceptField(tx: SqlExecutor, documentId: string, key: HistoricalFieldKey): Promise<void> {
  await tx.execute(
    "UPDATE historical_document_fields SET field_status = 'CONFIRMED', confidence = 10000 WHERE document_id = ? AND field_key = ?",
    [documentId, key],
  );
}

export async function rejectField(tx: SqlExecutor, documentId: string, key: HistoricalFieldKey): Promise<void> {
  await tx.execute(
    "UPDATE historical_document_fields SET field_status = 'REJECTED' WHERE document_id = ? AND field_key = ?",
    [documentId, key],
  );
}

export async function replacePrice(tx: SqlExecutor, documentId: string, pricePaise: number | null, label: string): Promise<void> {
  const existing = await selectOptional(
    tx,
    z.object({ product_id: column.text().nullable(), observed_on: column.text().nullable() }),
    "SELECT product_id, observed_on FROM historical_price_observations WHERE document_id = ? LIMIT 1",
    [documentId],
  );
  await tx.execute("DELETE FROM historical_price_observations WHERE document_id = ?", [documentId]);
  if (pricePaise === null) return;
  const status = await selectOptional(tx, z.object({ status: column.text() }), "SELECT status FROM historical_documents WHERE id = ?", [
    documentId,
  ]);
  await tx.execute(
    `INSERT INTO historical_price_observations (
       id, document_id, product_label, product_id, observed_on, price_paise, confidence, evidence_status
     ) VALUES (?, ?, ?, ?, ?, ?, 10000, ?)`,
    [`price-${documentId}`, documentId, label, existing?.product_id ?? null, existing?.observed_on ?? null, pricePaise, status?.status ?? "IMPORTED"],
  );
}

export async function linkEntity(
  tx: SqlExecutor,
  input: { id: string; documentId: string; entityType: "customer" | "product"; entityId: string; linkedAt: string },
): Promise<void> {
  await tx.execute("DELETE FROM historical_document_links WHERE document_id = ? AND entity_type = ?", [
    input.documentId,
    input.entityType,
  ]);
  await tx.execute(
    `INSERT INTO historical_document_links (id, document_id, entity_type, entity_id, linked_at) VALUES (?, ?, ?, ?, ?)`,
    [input.id, input.documentId, input.entityType, input.entityId, input.linkedAt],
  );
  if (input.entityType === "product") {
    await tx.execute("UPDATE historical_price_observations SET product_id = ? WHERE document_id = ?", [input.entityId, input.documentId]);
  }
}

export async function unlinkEntity(tx: SqlExecutor, documentId: string, entityType: "customer" | "product"): Promise<string | null> {
  const row = await selectOptional(
    tx,
    z.object({ entity_id: column.text() }),
    "SELECT entity_id FROM historical_document_links WHERE document_id = ? AND entity_type = ?",
    [documentId, entityType],
  );
  if (!row) return null;
  await tx.execute("DELETE FROM historical_document_links WHERE document_id = ? AND entity_type = ?", [documentId, entityType]);
  if (entityType === "product") {
    await tx.execute("UPDATE historical_price_observations SET product_id = NULL WHERE document_id = ?", [documentId]);
  }
  return row.entity_id;
}

export async function linksOf(tx: SqlExecutor, documentId: string): Promise<readonly { entityType: "customer" | "product"; entityId: string }[]> {
  const rows = await selectRows(
    tx,
    z.object({ entity_type: z.enum(["customer", "product"]), entity_id: column.text() }),
    "SELECT entity_type, entity_id FROM historical_document_links WHERE document_id = ?",
    [documentId],
  );
  return rows.map((row) => ({ entityType: row.entity_type, entityId: row.entity_id }));
}

const priceRow = z.object({
  id: column.text(),
  document_id: column.text(),
  filename: column.text(),
  product_label: column.text(),
  product_id: column.text().nullable(),
  observed_on: column.text().nullable(),
  price_paise: column.integer(),
  confidence: column.integer(),
  evidence_status: z.enum(["IMPORTED", "REVIEW_REQUIRED", "VERIFIED", "REJECTED"]),
});

export async function pricesForLabel(tx: SqlExecutor, label: string): Promise<PriceObservation[]> {
  const needle = label.trim().toLowerCase();
  const rows = await selectRows(
    tx,
    priceRow,
    `SELECT p.id, p.document_id, d.filename, p.product_label, p.product_id, p.observed_on, p.price_paise, p.confidence, p.evidence_status
     FROM historical_price_observations p
     JOIN historical_documents d ON d.id = p.document_id
     WHERE lower(p.product_label) LIKE ? ESCAPE '~'
     ORDER BY p.observed_on DESC, p.id`,
    [`%${needle.replace(/[~%_]/g, (char) => `~${char}`)}%`],
  );
  return rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    filename: row.filename,
    productLabel: row.product_label,
    productId: row.product_id,
    observedOn: row.observed_on,
    pricePaise: row.price_paise,
    confidence: row.confidence,
    evidenceStatus: row.evidence_status,
    authoritative: false,
  }));
}

export async function countDocuments(tx: SqlExecutor): Promise<number> {
  const row = await selectOptional(tx, z.object({ n: column.integer() }), "SELECT count(*) AS n FROM historical_documents");
  return row?.n ?? 0;
}

const GRAM_BATCH = 200;

/**
 * Up to 4,000 grams per file. One statement per gram was 4,000 host round trips inside one
 * transaction, enough on Windows to pass the 10 s transaction limit; batches keep it to 20.
 */
export async function insertGrams(tx: SqlExecutor, documentId: string, grams: readonly string[]): Promise<void> {
  for (let start = 0; start < grams.length; start += GRAM_BATCH) {
    const batch = grams.slice(start, start + GRAM_BATCH);
    const values = batch.map(() => "(?, ?)").join(", ");
    await tx.execute(
      `INSERT OR IGNORE INTO historical_search_grams (gram, document_id) VALUES ${values}`,
      batch.flatMap((gram) => [gram, documentId]),
    );
  }
}

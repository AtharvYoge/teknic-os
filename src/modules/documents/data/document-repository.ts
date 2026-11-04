import { z } from "zod";
import { column, selectOptional, selectRows, type SqlExecutor } from "@/core/database";
import { AppError } from "@/core/errors";
import { isGstStateCode, type GstStateCode } from "@/core/india";
import { ADDRESS_KINDS, DOCUMENT_TYPES, TERMS_PRESENTATIONS, issuerSnapshotSchema, type AddressKind, type TermsPresentation } from "@/modules/company";
import { customerSnapshotSchema } from "@/modules/customers";
import {
  DOCUMENT_STATUSES,
  MACHINES,
  HIGHLIGHT_STYLES,
  type CommercialDocument,
  type DocumentAdvance,
  type DocumentLine,
  type DocumentListItem,
  type DocumentSearch,
  type DocumentTotals,
  type DocumentType,
  type DocumentVersion,
  type LineAmounts,
  type NormalizedAdvance,
  type NormalizedLine,
  type RelatedDocument,
  type SpiralDetails,
  type DuplicateNumber,
} from "../domain/model";
import {
  MAX_SEQUENCE,
  RESERVED_SEQUENCE_START,
  isPlaceholderDisplay,
  placeholderDisplay,
  shownNumber,
  type NumberSeries,
  type SequenceStatus,
} from "../domain/numbering";

const nullableTotal = column.paise().nonnegative().nullable();

const documentRow = z.object({
  id: column.text(),
  document_type: z.enum(DOCUMENT_TYPES),
  status: z.enum(DOCUMENT_STATUSES),
  customer_id: column.text().nullable(),
  fiscal_year: column.text().nullable(),
  sequence_number: column.integer().nullable(),
  display_number: column.text().nullable(),
  current_version_id: column.text().nullable(),
  cancelled_at: column.timestamp().nullable(),
  cancellation_reason: column.text().nullable(),
  requested_number: column.text().nullable(),
  trashed_at: column.text().nullable(),
  created_at: column.timestamp(),
  updated_at: column.timestamp(),
});

/** SQL: the layout of the current version `v` (STANDARD, SPIRAL or SLICER). */
const LAYOUT_SQL = `CASE WHEN v.spiral IS NULL THEN 'STANDARD'
  WHEN json_extract(v.spiral, '$.machine') = 'SLICER' THEN 'SLICER' ELSE 'SPIRAL' END`;

const spiralSchema = z.object({
  rows: z.array(z.object({ description: z.string(), type: z.string() })),
  note: z.string().nullable(),
  kindAttn: z.string().nullable(),
  discussionDate: z.string().nullable(),
  basicOnly: z.boolean(),
  machine: z.enum(MACHINES).optional(),
  machineName: z.string().optional(),
  highlights: z.array(z.object({ text: z.string(), style: z.enum(HIGHLIGHT_STYLES) })).optional(),
});

const versionRow = z.object({
  id: column.text(),
  version_no: column.integer(),
  is_final: column.boolean(),
  document_date: column.date(),
  valid_until: column.date().nullable(),
  due_date: column.date().nullable(),
  payment_terms: column.text().nullable(),
  customer_reference: column.text().nullable(),
  customer_reference_date: column.date().nullable(),
  internal_reference: column.text().nullable(),
  place_of_supply_state_code: column.text().nullable(),
  company_state_code: column.text().nullable(),
  tax_type: z.enum(["INTRA", "INTER"]).nullable(),
  customer_name: column.text().nullable(),
  customer_gstin: column.text().nullable(),
  issuer_snapshot: column.json(issuerSnapshotSchema).nullable(),
  customer_snapshot: column.json(customerSnapshotSchema).nullable(),
  terms: column.text().nullable(),
  declaration: column.text().nullable(),
  notes: column.text().nullable(),
  jurisdiction: column.text().nullable(),
  issuer_address_kind: z.enum(ADDRESS_KINDS).nullable(),
  show_bank_details: column.boolean().nullable(),
  terms_presentation: z.enum(TERMS_PRESENTATIONS).nullable(),
  terms_qr: column.text().nullable(),
  design_snapshot: column.text().nullable(),
  rounding_adjustment_paise: column.paise(),
  spiral: column.json(spiralSchema).nullable(),
  subtotal_paise: nullableTotal,
  discount_paise: nullableTotal,
  taxable_paise: nullableTotal,
  cgst_paise: nullableTotal,
  sgst_paise: nullableTotal,
  igst_paise: nullableTotal,
  total_tax_paise: nullableTotal,
  grand_total_paise: nullableTotal,
  total_advance_paise: nullableTotal,
  balance_due_paise: nullableTotal,
  finalized_at: column.timestamp().nullable(),
});

const lineRow = z.object({
  id: column.text(),
  line_no: column.integer(),
  product_id: column.text().nullable(),
  source_line_id: column.text().nullable(),
  product_name: column.text(),
  description: column.text().nullable(),
  hsn_sac: column.text().nullable(),
  unit: column.text().nullable(),
  approved_price_paise: column.paise().nonnegative().nullable(),
  unit_price_paise: column.paise().nonnegative(),
  quantity_milli: column.milli().positive(),
  discount_kind: z.enum(["NONE", "PERCENT", "FIXED"]),
  discount_bp: column.basisPoints().nullable(),
  discount_fixed_paise: column.paise().nonnegative().nullable(),
  gst_rate_bp: column.basisPoints(),
  gross_paise: nullableTotal,
  line_discount_paise: nullableTotal,
  taxable_paise: nullableTotal,
  cgst_paise: nullableTotal,
  sgst_paise: nullableTotal,
  igst_paise: nullableTotal,
  tax_paise: nullableTotal,
  line_total_paise: nullableTotal,
});

const advanceRow = z.object({
  id: column.text(),
  sort_order: column.integer(),
  received_on: column.date(),
  amount_paise: column.paise().positive(),
  reference: column.text().nullable(),
});

const pendingRow = z.object({ id: z.string(), revision_customer_id: z.string().nullable() });
const flagRow = z.object({ flag: column.integer() });
const duplicateRow = z.object({
  id: column.text(),
  document_type: z.enum(DOCUMENT_TYPES),
  status: z.enum(DOCUMENT_STATUSES),
  display_number: column.text().nullable(),
  document_date: column.text(),
  customer_id: column.text().nullable(),
  customer_name: column.text().nullable(),
  trashed: column.integer(),
  layout: z.enum(["STANDARD", ...MACHINES]),
});
const filedRow = z.object({ filed_at: z.string() });

const relatedRow = z.object({
  id: column.text(),
  document_type: z.enum(DOCUMENT_TYPES),
  status: z.enum(DOCUMENT_STATUSES),
  display_number: column.text().nullable(),
});

const listRow = z.object({
  id: column.text(),
  document_type: z.enum(DOCUMENT_TYPES),
  status: z.enum(DOCUMENT_STATUSES),
  display_number: column.text().nullable(),
  document_date: column.date(),
  customer_name: column.text().nullable(),
  customer_gstin: column.text().nullable(),
  grand_total_paise: nullableTotal,
  trashed_at: column.text().nullable(),
  layout: z.enum(["STANDARD", ...MACHINES]),
});

const seriesRow = z.object({
  document_type: z.enum(DOCUMENT_TYPES),
  prefix: column.text(),
  sequence_digits: column.integer().min(1).max(6),
});

const sequenceRow = z.object({
  document_type: z.enum(DOCUMENT_TYPES),
  fiscal_year: column.text(),
  next_sequence: column.integer().min(1),
});

const convertedRow = z.object({
  source_line_id: column.text(),
  converted_milli: column.milli().nonnegative(),
});

const highestRow = z.object({ highest: column.integer() });

export interface StoredLine {
  id: string;
  lineNo: number;
  line: NormalizedLine;
  amounts: LineAmounts | null;
}

export interface StoredAdvance {
  id: string;
  sortOrder: number;
  advance: NormalizedAdvance;
}

/** Draft version fields. Totals are null until the draft can be calculated. */
export interface DraftVersionWrite {
  documentDate: string;
  validUntil: string | null;
  dueDate: string | null;
  paymentTerms: string | null;
  customerReference: string | null;
  customerReferenceDate: string | null;
  internalReference: string | null;
  placeOfSupplyStateCode: GstStateCode | null;
  companyStateCode: GstStateCode | null;
  taxType: "INTRA" | "INTER" | null;
  customerName: string | null;
  customerGstin: string | null;
  terms: string | null;
  declaration: string | null;
  notes: string | null;
  jurisdiction: string | null;
  issuerAddressKind: AddressKind | null;
  showBankDetails: boolean | null;
  termsPresentation: TermsPresentation | null;
  roundingAdjustmentPaise: number;
  spiral: SpiralDetails | null;
  totals: DocumentTotals | null;
}

/** What finalization adds before sealing the version. */
export interface SealWrite {
  issuerSnapshot: string;
  customerSnapshot: string;
  customerName: string;
  customerGstin: string | null;
  companyStateCode: GstStateCode;
  placeOfSupplyStateCode: GstStateCode;
  taxType: "INTRA" | "INTER";
  totals: DocumentTotals;
  finalizedAt: string;
  /** QR mode with terms: the sealed QR text. Otherwise null. */
  termsQr: string | null;
  /** The Document Designer design in force, brand colours resolved. Null: the Classic template. */
  designSnapshot: string | null;
}

export interface DocumentRepository {
  load(id: string): Promise<CommercialDocument | null>;
  insertDocument(id: string, type: DocumentType, customerId: string | null): Promise<void>;
  insertVersion(id: string, documentId: string, versionNo: number, write: DraftVersionWrite): Promise<void>;
  setCurrentVersion(documentId: string, versionId: string): Promise<void>;
  /** Deletes an unsealed revision version (its lines and advances first). */
  deleteRevision(versionId: string): Promise<void>;
  /** Records that a finalized tax invoice was filed in a GST return (append-only). */
  markGstFiled(documentId: string, filedAt: string, userId: string | null): Promise<void>;
  updateDraftDocument(documentId: string, customerId: string | null): Promise<void>;
  /** A draft's chosen number part, or null for the next free number. Drafts only. */
  setRequestedNumber(documentId: string, part: string | null): Promise<void>;
  /** The customer a pending (unsealed) revision will carry. */
  setRevisionCustomer(versionId: string, customerId: string | null): Promise<void>;
  /**
   * Moves a finalized document to its sealed revision and the revision's customer in one write; the
   * trigger allows it only with the matching `document.revised` audit row already written.
   */
  reviseTo(documentId: string, versionId: string, customerId: string): Promise<void>;
  /** Every other document whose printed number equals this one, compared without case. */
  duplicates(displayNumber: string, exceptDocumentId: string | null): Promise<DuplicateNumber[]>;
  updateDraftVersion(versionId: string, write: DraftVersionWrite): Promise<void>;
  replaceLines(versionId: string, lines: readonly StoredLine[]): Promise<void>;
  replaceAdvances(versionId: string, advances: readonly StoredAdvance[]): Promise<void>;
  /** Writes the snapshots and totals and sets is_final. After this the triggers refuse any change. */
  sealVersion(versionId: string, write: SealWrite): Promise<void>;
  markFinalized(documentId: string, fiscalYear: string, sequence: number, displayNumber: string): Promise<void>;
  markCancelled(documentId: string, reason: string, at: string): Promise<void>;
  deleteDraft(documentId: string): Promise<void>;
  insertRelation(id: string, sourceId: string, targetId: string): Promise<void>;
  /** Quantity of each source line already taken by finalized, non-cancelled documents. */
  convertedQuantities(sourceVersionId: string, exceptDocumentId: string | null): Promise<ReadonlyMap<string, number>>;
  series(type: DocumentType): Promise<NumberSeries>;
  allSeries(): Promise<NumberSeries[]>;
  updateSeries(series: NumberSeries): Promise<void>;
  sequences(fiscalYear: string): Promise<SequenceStatus[]>;
  setNextSequence(type: DocumentType, fiscalYear: string, next: number): Promise<void>;
  /**
   * The next free number: the highest digits-only number in use for this type and fiscal year, plus 1
   * (gaps are never filled, placeholders and numbers with letters are ignored). The stored counter is
   * only raised to follow, never consulted, so a manual number never blocks it. Finalize only.
   */
  allocateSequence(type: DocumentType, fiscalYear: string): Promise<number>;
  search(filters: DocumentSearch): Promise<DocumentListItem[]>;
  trash(documentId: string, at: string, userId: string | null): Promise<void>;
  restore(documentId: string): Promise<void>;
  /** The highest digits-only real number (below the reserved range) of this type and fiscal year; 0 when none. */
  highestNumber(type: DocumentType, fiscalYear: string): Promise<number>;
  /**
   * Gives a document in Trash its placeholder in place of its number. The database trigger allows this only
   * for a document in Trash and only when the matching `document.number_released` audit row is already written.
   */
  releaseNumber(documentId: string): Promise<void>;
  /**
   * Gives a document in Trash a real number in place of its placeholder, only with the matching
   * `document.number_assigned` audit row already written (checked by the database trigger).
   */
  assignNumber(documentId: string, sequence: number, displayNumber: string): Promise<void>;
}

function badRow(detail: string): AppError {
  return new AppError("DB_ROW_INVALID", "errors.databaseFailure", { detail });
}

function stateCode(value: string | null, where: string): GstStateCode | null {
  if (value === null) return null;
  if (!isGstStateCode(value)) throw badRow(`${where}: unknown GST state code.`);
  return value;
}

function totalsOf(row: z.output<typeof versionRow>): DocumentTotals | null {
  if (
    row.grand_total_paise === null ||
    row.subtotal_paise === null ||
    row.discount_paise === null ||
    row.taxable_paise === null ||
    row.cgst_paise === null ||
    row.sgst_paise === null ||
    row.igst_paise === null ||
    row.total_tax_paise === null ||
    row.total_advance_paise === null ||
    row.balance_due_paise === null
  ) {
    return null;
  }
  return {
    subtotalPaise: row.subtotal_paise,
    discountPaise: row.discount_paise,
    taxablePaise: row.taxable_paise,
    cgstPaise: row.cgst_paise,
    sgstPaise: row.sgst_paise,
    igstPaise: row.igst_paise,
    totalTaxPaise: row.total_tax_paise,
    roundingAdjustmentPaise: row.rounding_adjustment_paise,
    grandTotalPaise: row.grand_total_paise,
    totalAdvancePaise: row.total_advance_paise,
    balanceDuePaise: row.balance_due_paise,
  };
}

function lineOf(row: z.output<typeof lineRow>): DocumentLine {
  const amounts: LineAmounts | null =
    row.line_total_paise === null ||
    row.gross_paise === null ||
    row.line_discount_paise === null ||
    row.taxable_paise === null ||
    row.cgst_paise === null ||
    row.sgst_paise === null ||
    row.igst_paise === null ||
    row.tax_paise === null
      ? null
      : {
          grossPaise: row.gross_paise,
          discountPaise: row.line_discount_paise,
          taxablePaise: row.taxable_paise,
          cgstPaise: row.cgst_paise,
          sgstPaise: row.sgst_paise,
          igstPaise: row.igst_paise,
          taxPaise: row.tax_paise,
          lineTotalPaise: row.line_total_paise,
        };
  let discount: NormalizedLine["discount"] = { kind: "none" };
  if (row.discount_kind === "PERCENT") {
    if (row.discount_bp === null) throw badRow("document_lines.discount_bp is missing.");
    discount = { kind: "percent", basisPoints: row.discount_bp };
  } else if (row.discount_kind === "FIXED") {
    if (row.discount_fixed_paise === null) throw badRow("document_lines.discount_fixed_paise is missing.");
    discount = { kind: "fixed", paise: row.discount_fixed_paise };
  }
  return {
    id: row.id,
    lineNo: row.line_no,
    productId: row.product_id,
    sourceLineId: row.source_line_id,
    productName: row.product_name,
    description: row.description,
    hsnSac: row.hsn_sac,
    unit: row.unit,
    approvedPricePaise: row.approved_price_paise,
    gstRateBp: row.gst_rate_bp,
    quantityMilli: row.quantity_milli,
    unitPricePaise: row.unit_price_paise,
    discount,
    amounts,
  };
}

function relatedOf(row: z.output<typeof relatedRow>): RelatedDocument {
  return { id: row.id, type: row.document_type, status: row.status, displayNumber: shownNumber(row.display_number) };
}

const VERSION_COLUMNS = `id, version_no, is_final, document_date, valid_until, due_date, payment_terms, customer_reference,
  customer_reference_date, internal_reference, place_of_supply_state_code, company_state_code, tax_type, customer_name,
  customer_gstin, issuer_snapshot, customer_snapshot, terms, declaration, notes, jurisdiction, issuer_address_kind,
  show_bank_details, terms_presentation, terms_qr, rounding_adjustment_paise, spiral,
  subtotal_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_tax_paise, grand_total_paise,
  total_advance_paise, balance_due_paise, finalized_at, design_snapshot`;

const LINE_COLUMNS = `id, line_no, product_id, source_line_id, product_name, description, hsn_sac, unit, approved_price_paise,
  unit_price_paise, quantity_milli, discount_kind, discount_bp, discount_fixed_paise, gst_rate_bp, gross_paise,
  line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise, line_total_paise`;

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
const SEARCH_LIMIT = 200;

/** `~` is the LIKE escape, so a search for "%" does not match every row. */
function likeContains(value: string): string {
  return `%${value.replace(/[~%_]/g, (character) => `~${character}`)}%`;
}

function draftParams(write: DraftVersionWrite): (string | number | null)[] {
  const t = write.totals;
  return [
    write.documentDate,
    write.validUntil,
    write.dueDate,
    write.paymentTerms,
    write.customerReference,
    write.customerReferenceDate,
    write.internalReference,
    write.placeOfSupplyStateCode,
    write.companyStateCode,
    write.taxType,
    write.customerName,
    write.customerGstin,
    write.terms,
    write.declaration,
    write.notes,
    write.jurisdiction,
    write.issuerAddressKind,
    write.showBankDetails === null ? null : write.showBankDetails ? 1 : 0,
    write.termsPresentation,
    write.roundingAdjustmentPaise,
    write.spiral ? JSON.stringify(write.spiral) : null,
    t?.subtotalPaise ?? null,
    t?.discountPaise ?? null,
    t?.taxablePaise ?? null,
    t?.cgstPaise ?? null,
    t?.sgstPaise ?? null,
    t?.igstPaise ?? null,
    t?.totalTaxPaise ?? null,
    t?.grandTotalPaise ?? null,
    t?.totalAdvancePaise ?? null,
    t?.balanceDuePaise ?? null,
  ];
}

const DRAFT_COLUMNS = `document_date, valid_until, due_date, payment_terms, customer_reference, customer_reference_date,
  internal_reference, place_of_supply_state_code, company_state_code, tax_type, customer_name, customer_gstin, terms,
  declaration, notes, jurisdiction, issuer_address_kind, show_bank_details, terms_presentation, rounding_adjustment_paise, spiral, subtotal_paise, discount_paise, taxable_paise, cgst_paise,
  sgst_paise, igst_paise, total_tax_paise, grand_total_paise, total_advance_paise, balance_due_paise`;

const DRAFT_NAMES = DRAFT_COLUMNS.split(",").map((name) => name.trim());
const DRAFT_ASSIGNMENTS = DRAFT_NAMES.map((name) => `${name} = ?`).join(", ");
const DRAFT_PLACEHOLDERS = DRAFT_NAMES.map(() => "?").join(", ");

export function createDocumentRepository(db: SqlExecutor): DocumentRepository {
  const loadVersion = async (versionId: string): Promise<DocumentVersion> => {
    const row = await selectOptional(db, versionRow, `SELECT ${VERSION_COLUMNS} FROM document_versions WHERE id = ?`, [versionId]);
    if (!row) throw badRow(`document_versions ${versionId} is missing.`);
    const lines = await selectRows(db, lineRow, `SELECT ${LINE_COLUMNS} FROM document_lines WHERE version_id = ? ORDER BY line_no`, [
      versionId,
    ]);
    const advances = await selectRows(
      db,
      advanceRow,
      "SELECT id, sort_order, received_on, amount_paise, reference FROM document_advances WHERE version_id = ? ORDER BY sort_order",
      [versionId],
    );
    return {
      id: row.id,
      versionNo: row.version_no,
      isFinal: row.is_final,
      documentDate: row.document_date,
      validUntil: row.valid_until,
      dueDate: row.due_date,
      paymentTerms: row.payment_terms,
      customerReference: row.customer_reference,
      customerReferenceDate: row.customer_reference_date,
      internalReference: row.internal_reference,
      placeOfSupplyStateCode: stateCode(row.place_of_supply_state_code, "document_versions.place_of_supply_state_code"),
      companyStateCode: stateCode(row.company_state_code, "document_versions.company_state_code"),
      taxType: row.tax_type,
      customerName: row.customer_name,
      customerGstin: row.customer_gstin,
      issuerSnapshot: row.issuer_snapshot,
      customerSnapshot: row.customer_snapshot,
      terms: row.terms,
      declaration: row.declaration,
      notes: row.notes,
      jurisdiction: row.jurisdiction,
      issuerAddressKind: row.issuer_address_kind,
      showBankDetails: row.show_bank_details,
      termsPresentation: row.terms_presentation,
      termsQr: row.terms_qr,
      designSnapshot: row.design_snapshot,
      roundingAdjustmentPaise: row.rounding_adjustment_paise,
      spiral: row.spiral,
      totals: totalsOf(row),
      finalizedAt: row.finalized_at,
      lines: lines.map(lineOf),
      advances: advances.map(
        (advance): DocumentAdvance => ({
          id: advance.id,
          sortOrder: advance.sort_order,
          receivedOn: advance.received_on,
          amountPaise: advance.amount_paise,
          reference: advance.reference,
        }),
      ),
    };
  };

  async function highestOf(type: DocumentType, fiscalYear: string): Promise<number> {
    const row = await selectOptional(
      db,
      highestRow,
      `SELECT COALESCE(MAX(sequence_number), 0) AS highest FROM documents
       WHERE document_type = ? AND fiscal_year = ? AND sequence_number < ?
         AND replace(display_number, rtrim(display_number, replace(display_number, '/', '')), '') NOT GLOB '*[^0-9]*'`,
      [type, fiscalYear, RESERVED_SEQUENCE_START],
    );
    return row?.highest ?? 0;
  }

  return {
    async load(id) {
      const row = await selectOptional(
        db,
        documentRow,
        `SELECT id, document_type, status, customer_id, fiscal_year, sequence_number, display_number, current_version_id,
                cancelled_at, cancellation_reason, requested_number,
                (SELECT trashed_at FROM document_trash t WHERE t.document_id = documents.id) AS trashed_at,
                created_at, updated_at
         FROM documents WHERE id = ?`,
        [id],
      );
      if (!row) return null;
      if (row.current_version_id === null) throw badRow(`documents ${id} has no current version.`);
      const version = await loadVersion(row.current_version_id);
      const pending = await selectOptional(
        db,
        pendingRow,
        `SELECT n.id, n.revision_customer_id FROM document_versions n
         WHERE n.document_id = ? AND n.is_final = 0
           AND n.version_no > (SELECT o.version_no FROM document_versions o WHERE o.id = ?)
         ORDER BY n.version_no DESC LIMIT 1`,
        [id, row.current_version_id],
      );
      const revision = pending ? await loadVersion(pending.id) : null;
      const shared = await selectOptional(
        db,
        flagRow,
        `SELECT EXISTS (SELECT 1 FROM documents e WHERE e.document_type = ?1 AND e.id <> ?2
                          AND upper(e.display_number) = upper(?3)) AS flag`,
        [row.document_type, id, row.display_number],
      );
      const filed = await selectOptional(
        db,
        filedRow,
        "SELECT filed_at FROM document_gst_filings WHERE document_id = ?",
        [id],
      );
      const sources = await selectRows(
        db,
        relatedRow,
        `SELECT d.id, d.document_type, d.status, d.display_number FROM document_relations r
         JOIN documents d ON d.id = r.source_document_id WHERE r.target_document_id = ? ORDER BY r.created_at, d.id`,
        [id],
      );
      const targets = await selectRows(
        db,
        relatedRow,
        `SELECT d.id, d.document_type, d.status, d.display_number FROM document_relations r
         JOIN documents d ON d.id = r.target_document_id WHERE r.source_document_id = ? ORDER BY r.created_at, d.id`,
        [id],
      );
      return {
        id: row.id,
        type: row.document_type,
        status: row.status,
        customerId: row.customer_id,
        fiscalYear: row.fiscal_year,
        sequenceNumber: isPlaceholderDisplay(row.display_number) ? null : row.sequence_number,
        displayNumber: shownNumber(row.display_number),
        cancelledAt: row.cancelled_at,
        cancellationReason: row.cancellation_reason,
        trashedAt: row.trashed_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        version,
        sources: sources.map(relatedOf),
        targets: targets.map(relatedOf),
        revision,
        gstFiledAt: filed?.filed_at ?? null,
        requestedNumber: row.requested_number,
        revisionCustomerId: pending?.revision_customer_id ?? null,
        fileSuffix: shared?.flag === 1 ? `_${id.slice(-6)}` : "",
      };
    },

    async insertDocument(id, type, customerId) {
      await db.execute("INSERT INTO documents (id, document_type, customer_id) VALUES (?, ?, ?)", [id, type, customerId]);
    },

    async insertVersion(id, documentId, versionNo, write) {
      await db.execute(
        `INSERT INTO document_versions (id, document_id, version_no, ${DRAFT_COLUMNS})
         VALUES (?, ?, ?, ${DRAFT_PLACEHOLDERS})`,
        [id, documentId, versionNo, ...draftParams(write)],
      );
    },

    async setCurrentVersion(documentId, versionId) {
      await db.execute(`UPDATE documents SET current_version_id = ?, updated_at = ${NOW} WHERE id = ?`, [versionId, documentId]);
    },

    async deleteRevision(versionId) {
      await db.execute(
        "DELETE FROM document_lines WHERE version_id = (SELECT id FROM document_versions WHERE id = ? AND is_final = 0)",
        [versionId],
      );
      await db.execute(
        "DELETE FROM document_advances WHERE version_id = (SELECT id FROM document_versions WHERE id = ? AND is_final = 0)",
        [versionId],
      );
      await db.execute("DELETE FROM document_versions WHERE id = ? AND is_final = 0", [versionId]);
    },

    async markGstFiled(documentId, filedAt, userId) {
      await db.execute("INSERT INTO document_gst_filings (document_id, filed_at, user_id) VALUES (?, ?, ?)", [
        documentId,
        filedAt,
        userId,
      ]);
    },

    async setRequestedNumber(documentId, part) {
      await db.execute(
        `UPDATE documents SET requested_number = ?, updated_at = ${NOW}
         WHERE id = ? AND status = 'DRAFT' AND requested_number IS NOT ?`,
        [part, documentId, part],
      );
    },

    async setRevisionCustomer(versionId, customerId) {
      await db.execute(`UPDATE document_versions SET revision_customer_id = ?, updated_at = ${NOW} WHERE id = ? AND is_final = 0`, [
        customerId,
        versionId,
      ]);
    },

    async reviseTo(documentId, versionId, customerId) {
      const result = await db.execute(
        `UPDATE documents SET current_version_id = ?, customer_id = ?, updated_at = ${NOW} WHERE id = ? AND status = 'FINALIZED'`,
        [versionId, customerId, documentId],
      );
      if (result.changes !== 1) throw badRow(`documents ${documentId} could not be revised.`);
    },

    async updateDraftDocument(documentId, customerId) {
      await db.execute(`UPDATE documents SET customer_id = ?, updated_at = ${NOW} WHERE id = ? AND status = 'DRAFT'`, [
        customerId,
        documentId,
      ]);
    },

    async updateDraftVersion(versionId, write) {
      await db.execute(`UPDATE document_versions SET ${DRAFT_ASSIGNMENTS}, updated_at = ${NOW} WHERE id = ? AND is_final = 0`, [
        ...draftParams(write),
        versionId,
      ]);
    },

    async replaceLines(versionId, lines) {
      await db.execute("DELETE FROM document_lines WHERE version_id = ?", [versionId]);
      for (const { id, lineNo, line, amounts } of lines) {
        const discount = line.discount;
        await db.execute(
          `INSERT INTO document_lines (
             id, version_id, line_no, product_id, source_line_id, product_name, description, hsn_sac, unit,
             approved_price_paise, unit_price_paise, quantity_milli, discount_kind, discount_bp, discount_fixed_paise,
             gst_rate_bp, gross_paise, line_discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, tax_paise,
             line_total_paise
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            versionId,
            lineNo,
            line.productId,
            line.sourceLineId,
            line.productName,
            line.description,
            line.hsnSac,
            line.unit,
            line.approvedPricePaise,
            line.unitPricePaise,
            line.quantityMilli,
            discount.kind === "percent" ? "PERCENT" : discount.kind === "fixed" ? "FIXED" : "NONE",
            discount.kind === "percent" ? discount.basisPoints : null,
            discount.kind === "fixed" ? discount.paise : null,
            line.gstRateBp,
            amounts?.grossPaise ?? null,
            amounts?.discountPaise ?? null,
            amounts?.taxablePaise ?? null,
            amounts?.cgstPaise ?? null,
            amounts?.sgstPaise ?? null,
            amounts?.igstPaise ?? null,
            amounts?.taxPaise ?? null,
            amounts?.lineTotalPaise ?? null,
          ],
        );
      }
    },

    async replaceAdvances(versionId, advances) {
      await db.execute("DELETE FROM document_advances WHERE version_id = ?", [versionId]);
      for (const { id, sortOrder, advance } of advances) {
        await db.execute(
          "INSERT INTO document_advances (id, version_id, sort_order, received_on, amount_paise, reference) VALUES (?, ?, ?, ?, ?, ?)",
          [id, versionId, sortOrder, advance.receivedOn, advance.amountPaise, advance.reference],
        );
      }
    },

    async sealVersion(versionId, write) {
      const t = write.totals;
      const result = await db.execute(
        `UPDATE document_versions SET
           issuer_snapshot = ?, customer_snapshot = ?, customer_name = ?, customer_gstin = ?, company_state_code = ?,
           place_of_supply_state_code = ?, tax_type = ?, rounding_adjustment_paise = ?, subtotal_paise = ?, discount_paise = ?,
           taxable_paise = ?, cgst_paise = ?, sgst_paise = ?, igst_paise = ?, total_tax_paise = ?, grand_total_paise = ?,
           total_advance_paise = ?, balance_due_paise = ?, finalized_at = ?, terms_qr = ?, design_snapshot = ?, is_final = 1, updated_at = ${NOW}
         WHERE id = ? AND is_final = 0`,
        [
          write.issuerSnapshot,
          write.customerSnapshot,
          write.customerName,
          write.customerGstin,
          write.companyStateCode,
          write.placeOfSupplyStateCode,
          write.taxType,
          t.roundingAdjustmentPaise,
          t.subtotalPaise,
          t.discountPaise,
          t.taxablePaise,
          t.cgstPaise,
          t.sgstPaise,
          t.igstPaise,
          t.totalTaxPaise,
          t.grandTotalPaise,
          t.totalAdvancePaise,
          t.balanceDuePaise,
          write.finalizedAt,
          write.termsQr,
          write.designSnapshot,
          versionId,
        ],
      );
      if (result.changes !== 1) throw badRow(`document_versions ${versionId} was not a draft.`);
    },

    async markFinalized(documentId, fiscalYear, sequence, displayNumber) {
      const result = await db.execute(
        `UPDATE documents SET status = 'FINALIZED', fiscal_year = ?, sequence_number = ?, display_number = ?, updated_at = ${NOW}
         WHERE id = ? AND status = 'DRAFT'`,
        [fiscalYear, sequence, displayNumber, documentId],
      );
      if (result.changes !== 1) throw badRow(`documents ${documentId} was not a draft.`);
    },

    async markCancelled(documentId, reason, at) {
      const result = await db.execute(
        `UPDATE documents SET status = 'CANCELLED', cancellation_reason = ?, cancelled_at = ?, updated_at = ${NOW}
         WHERE id = ? AND status = 'FINALIZED'`,
        [reason, at, documentId],
      );
      if (result.changes !== 1) throw badRow(`documents ${documentId} was not finalized.`);
    },

    async deleteDraft(documentId) {
      await db.execute("UPDATE documents SET current_version_id = NULL WHERE id = ? AND status = 'DRAFT'", [documentId]);
      const result = await db.execute("DELETE FROM documents WHERE id = ? AND status = 'DRAFT'", [documentId]);
      if (result.changes !== 1) throw badRow(`documents ${documentId} was not a draft.`);
    },

    async insertRelation(id, sourceId, targetId) {
      await db.execute(
        "INSERT INTO document_relations (id, source_document_id, target_document_id, kind) VALUES (?, ?, ?, 'CONVERTED_TO')",
        [id, sourceId, targetId],
      );
    },

    async convertedQuantities(sourceVersionId, exceptDocumentId) {
      const rows = await selectRows(
        db,
        convertedRow,
        `SELECT l.source_line_id, SUM(l.quantity_milli) AS converted_milli
         FROM document_lines l
         JOIN document_lines s ON s.id = l.source_line_id
         JOIN document_versions v ON v.id = l.version_id
         JOIN documents d ON d.id = v.document_id AND d.current_version_id = v.id
         WHERE s.version_id = ?1 AND d.status = 'FINALIZED' AND (?2 IS NULL OR d.id <> ?2)
         GROUP BY l.source_line_id`,
        [sourceVersionId, exceptDocumentId],
      );
      return new Map(rows.map((row) => [row.source_line_id, row.converted_milli]));
    },

    async series(type) {
      const row = await selectOptional(
        db,
        seriesRow,
        "SELECT document_type, prefix, sequence_digits FROM document_number_series WHERE document_type = ?",
        [type],
      );
      if (!row) throw badRow(`document_number_series ${type} is missing.`);
      return { documentType: row.document_type, prefix: row.prefix, sequenceDigits: row.sequence_digits };
    },

    async allSeries() {
      const rows = await selectRows(
        db,
        seriesRow,
        "SELECT document_type, prefix, sequence_digits FROM document_number_series ORDER BY document_type",
      );
      return rows.map((row) => ({ documentType: row.document_type, prefix: row.prefix, sequenceDigits: row.sequence_digits }));
    },

    async updateSeries(series) {
      await db.execute(
        `UPDATE document_number_series SET prefix = ?, sequence_digits = ?, updated_at = ${NOW} WHERE document_type = ?`,
        [series.prefix, series.sequenceDigits, series.documentType],
      );
    },

    async sequences(fiscalYear) {
      const rows = await selectRows(
        db,
        sequenceRow,
        "SELECT document_type, fiscal_year, next_sequence FROM document_sequences WHERE fiscal_year = ? ORDER BY document_type",
        [fiscalYear],
      );
      return rows.map((row) => ({ documentType: row.document_type, fiscalYear: row.fiscal_year, nextSequence: row.next_sequence }));
    },

    async setNextSequence(type, fiscalYear, next) {
      await db.execute(
        `INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES (?1, ?2, ?3)
         ON CONFLICT (document_type, fiscal_year) DO UPDATE SET next_sequence = ?3, updated_at = ${NOW}`,
        [type, fiscalYear, next],
      );
    },

    async allocateSequence(type, fiscalYear) {
      const next = (await highestOf(type, fiscalYear)) + 1;
      if (next > MAX_SEQUENCE) throw badRow(`documents ${type} ${fiscalYear} has no number left.`);
      await db.execute(
        `INSERT INTO document_sequences (document_type, fiscal_year, next_sequence) VALUES (?1, ?2, ?3)
         ON CONFLICT (document_type, fiscal_year)
         DO UPDATE SET next_sequence = max(next_sequence, ?3), updated_at = ${NOW}`,
        [type, fiscalYear, next + 1],
      );
      return next;
    },

    async search(filters) {
      const query = filters.query.trim();
      const pattern = query === "" ? null : likeContains(query.toLowerCase());
      const rows = await selectRows(
        db,
        listRow,
        `SELECT d.id, d.document_type, d.status, d.display_number, v.document_date, v.customer_name, v.customer_gstin,
                v.grand_total_paise, t.trashed_at, ${LAYOUT_SQL} AS layout
         FROM documents d
         JOIN document_versions v ON v.id = d.current_version_id
         LEFT JOIN document_trash t ON t.document_id = d.id
         WHERE (t.document_id IS NOT NULL) = ?6
           AND NOT EXISTS (SELECT 1 FROM trash_purged p WHERE p.entity_type = 'document' AND p.entity_id = d.id)
           AND (?1 IS NULL
                OR lower(ifnull(d.display_number, '')) LIKE ?1 ESCAPE '~'
                OR lower(ifnull(v.customer_name, '')) LIKE ?1 ESCAPE '~'
                OR lower(ifnull(v.customer_gstin, '')) LIKE ?1 ESCAPE '~')
           AND (?2 IS NULL OR d.document_type = ?2)
           AND (?3 IS NULL OR d.status = ?3)
           AND (?4 IS NULL OR v.document_date >= ?4)
           AND (?5 IS NULL OR v.document_date <= ?5)
           AND (?7 IS NULL OR d.customer_id = ?7)
           AND (?8 IS NULL OR ${LAYOUT_SQL} = ?8)
         ORDER BY v.document_date DESC, d.created_at DESC, d.id DESC
         LIMIT ${SEARCH_LIMIT}`,
        [
          pattern,
          filters.type,
          filters.status,
          filters.dateFrom.trim() === "" ? null : filters.dateFrom.trim(),
          filters.dateTo.trim() === "" ? null : filters.dateTo.trim(),
          filters.trashed ? 1 : 0,
          filters.customerId ?? null,
          filters.layout ?? (filters.spiral === undefined || filters.spiral === null ? null : filters.spiral ? "SPIRAL" : "STANDARD"),
        ],
      );
      return rows.map(
        (row): DocumentListItem => ({
          id: row.id,
          type: row.document_type,
          status: row.status,
          displayNumber: shownNumber(row.display_number),
          documentDate: row.document_date,
          customerName: row.customer_name,
          customerGstin: row.customer_gstin,
          grandTotalPaise: row.grand_total_paise,
          trashedAt: row.trashed_at,
          spiral: row.layout === "SPIRAL",
          slicer: row.layout === "SLICER",
        }),
      );
    },

    async trash(documentId, at, userId) {
      await db.execute("INSERT INTO document_trash (document_id, trashed_at, user_id) VALUES (?, ?, ?)", [documentId, at, userId]);
    },

    async restore(documentId) {
      await db.execute("DELETE FROM document_trash WHERE document_id = ?", [documentId]);
    },

    async duplicates(displayNumber, exceptDocumentId) {
      const rows = await selectRows(
        db,
        duplicateRow,
        `SELECT d.id, d.document_type, d.status, d.display_number, v.document_date, d.customer_id, v.customer_name,
                EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = d.id) AS trashed,
                ${LAYOUT_SQL} AS layout
         FROM documents d JOIN document_versions v ON v.id = d.current_version_id
         WHERE d.display_number IS NOT NULL AND upper(d.display_number) = upper(?1) AND (?2 IS NULL OR d.id <> ?2)
         ORDER BY d.id`,
        [displayNumber, exceptDocumentId],
      );
      return rows.map(
        (row): DuplicateNumber => ({
          id: row.id,
          type: row.document_type,
          status: row.status,
          displayNumber: row.display_number,
          documentDate: row.document_date,
          customerId: row.customer_id,
          customerName: row.customer_name,
          trashed: row.trashed === 1,
          spiral: row.layout === "SPIRAL",
          slicer: row.layout === "SLICER",
        }),
      );
    },

    highestNumber: highestOf,

    async releaseNumber(documentId) {
      const result = await db.execute(
        `UPDATE documents SET display_number = ?1,
           sequence_number = (SELECT COALESCE(MAX(d2.sequence_number), ?2 - 1) + 1 FROM documents d2
                              WHERE d2.document_type = documents.document_type AND d2.fiscal_year = documents.fiscal_year
                                AND d2.sequence_number >= ?2),
           updated_at = ${NOW}
         WHERE id = ?3 AND status IN ('FINALIZED', 'CANCELLED') AND sequence_number < ?2
           AND EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = documents.id)`,
        [placeholderDisplay(documentId), RESERVED_SEQUENCE_START, documentId],
      );
      if (result.changes !== 1) throw badRow(`documents ${documentId} is not an issued document in Trash with a number.`);
    },

    async assignNumber(documentId, sequence, displayNumber) {
      const result = await db.execute(
        `UPDATE documents SET sequence_number = ?, display_number = ?, updated_at = ${NOW}
         WHERE id = ? AND status IN ('FINALIZED', 'CANCELLED') AND sequence_number >= ?
           AND EXISTS (SELECT 1 FROM document_trash t WHERE t.document_id = documents.id)`,
        [sequence, displayNumber, documentId, RESERVED_SEQUENCE_START],
      );
      if (result.changes !== 1) throw badRow(`documents ${documentId} is not an issued document in Trash without a number.`);
    },
  };
}

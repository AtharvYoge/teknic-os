import type { Language } from "@/i18n";
import { resources } from "@/i18n";
import type { CommercialDocument } from "../domain/model";
import { DocumentValidationError, type DocumentValidationCode, type FieldError } from "../domain/validation";
import type { PdfPayload } from "../domain/pdf-payload";
import { issuerLogos } from "../domain/presentation";
import { designSchema, layoutIssues, loadDesignJson, type DesignDocumentType } from "@/modules/designer";
import type { DocumentDeps } from "./context";
import { finalizeWithin } from "./lifecycle";
import { designAssetsFor, fileNameFor, payloadOf, type PdfRenderer } from "./pdf";

/** One line of the read-only pre-finalize checklist. `blocking` items stop Finalize. */
export interface ChecklistItem {
  code:
    | "customerGstinMissing"
    | "hsnMissing"
    | "noLines"
    | "validation"
    | "textOverflow"
    | "unknownPlaceholder";
  blocking: boolean;
  /** Field path or line number the item points at, when there is one. */
  path: string | null;
  /** For `validation`: the validation code. */
  detail?: DocumentValidationCode;
}

export interface DraftPdfPreview {
  /** Null when the draft cannot be laid out yet (see `checklist`). */
  pages: string[] | null;
  /** The number the draft would take if finalized now. Provisional: nothing is reserved. */
  provisionalNumber: string | null;
  checklist: ChecklistItem[];
  /** Why the design was adjusted or replaced by Classic (Rust warning codes). Empty: printed as designed. */
  designWarnings: { code: string; element?: string; detail?: string }[];
}

/** Thrown inside the preview transaction so it always rolls back. */
class PreviewRollback extends Error {
  constructor() {
    super("preview rollback");
  }
}

function advisories(document: CommercialDocument, sealed: boolean): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  if (document.type === "TAX_INVOICE") {
    if (sealed && !document.version.customerGstin) items.push({ code: "customerGstinMissing", blocking: false, path: "customer" });
    document.version.lines.forEach((line, index) => {
      if (!line.hsnSac?.trim()) items.push({ code: "hsnMissing", blocking: false, path: `lines.${String(index)}.hsnSac` });
    });
  }
  return items;
}

async function layoutChecklist(deps: DocumentDeps, document: CommercialDocument): Promise<ChecklistItem[]> {
  const type: DesignDocumentType = document.type === "PROFORMA_INVOICE" || document.type === "TAX_INVOICE" ? document.type : "QUOTATION";
  const json = await loadDesignJson(deps.db, type, document.version.spiral ? "SPIRAL" : "STANDARD");
  if (json === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  const parsed = designSchema.safeParse(raw);
  if (!parsed.success) return [];
  return layoutIssues(parsed.data).map((issue) => ({ code: issue.code, blocking: false, path: issue.detail ? `${issue.element} ${issue.detail}` : issue.element }));
}

/**
 * Runs the real finalize steps in a transaction that is always rolled back, so the preview uses
 * the same snapshots, totals and next number as a finalize, and nothing is kept: no number is
 * consumed or reserved, the status stays DRAFT and no audit row is written.
 */
export async function sealedPreviewDocument(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  const held: { sealed: CommercialDocument | null } = { sealed: null };
  try {
    await deps.db.transaction(
      async (tx) => {
        held.sealed = await finalizeWithin(deps, tx, id);
        throw new PreviewRollback();
      },
      { label: "document.preview" },
    );
  } catch (error) {
    if (held.sealed !== null) return held.sealed;
    throw error;
  }
  throw new Error("unreachable: the preview transaction must roll back");
}

export function previewPayload(document: CommercialDocument, language: Language): PdfPayload & { watermark: string } {
  return { ...payloadOf(document, language), watermark: resources[language].translation.preview.watermark };
}

export async function previewDraftPdf(deps: DocumentDeps, renderer: PdfRenderer, id: string, language: Language): Promise<DraftPdfPreview> {
  let document: CommercialDocument;
  try {
    document = await sealedPreviewDocument(deps, id);
  } catch (error) {
    if (!(error instanceof DocumentValidationError)) throw error;
    const draft = await deps.db.transaction(async (tx) => deps.repositoryFor(tx).load(id), { label: "document.preview_load" });
    const fields: readonly FieldError[] = error.fields;
    const checklist: ChecklistItem[] = fields.map((field) =>
      field.code === "noLines"
        ? { code: "noLines", blocking: true, path: field.path }
        : { code: "validation", blocking: true, path: field.path, detail: field.code },
    );
    const layout = draft ? await layoutChecklist(deps, draft) : [];
    return { pages: null, provisionalNumber: null, checklist: draft ? [...checklist, ...advisories(draft, false), ...layout] : checklist, designWarnings: [] };
  }
  const checklist = [...advisories(document, true), ...(await layoutChecklist(deps, document))];
  if (!renderer.renderPreview) return { pages: null, provisionalNumber: document.displayNumber, checklist, designWarnings: [] };
  const payload = previewPayload(document, language);
  const assets = await deps.db.transaction((tx) => designAssetsFor(tx, document), { label: "document.preview_assets" });
  const rendered = await renderer.renderPreview({
    fileName: `preview-${fileNameFor(payload.number, language, false, document.fileSuffix ?? "")}`,
    data: JSON.stringify(payload),
    logos: document.version.issuerSnapshot ? issuerLogos(document.version.issuerSnapshot, language) : [],
    ...(assets.length ? { assets } : {}),
  });
  return { pages: rendered.pages, provisionalNumber: document.displayNumber, checklist, designWarnings: rendered.warnings ?? [] };
}

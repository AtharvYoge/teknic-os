import { AppError } from "@/core/errors";
import { isGstStateCode } from "@/core/india";
import { companyStateName, resources, type Language } from "@/i18n";
import { documentNotEditable } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";
import { buildPdfPayload, type PdfPayload } from "../domain/pdf-payload";
import { issuerLogos } from "../domain/presentation";
import { loadDesignAssets, referencedAssets, designSchema, type DesignAsset } from "@/modules/designer";
import type { SqlExecutor } from "@/core/database";
import { requireDocument, type DocumentDeps } from "./context";

/** What the Rust host needs to lay out one PDF. The data is already formatted text. */
export interface PdfRenderRequest {
  fileName: string;
  data: string;
  /** Printed one below the other, in this order. At most two. */
  logos: { mediaType: string; dataBase64: string }[];
  /** Images the payload's design references, by SHA-256. Absent without a design. */
  assets?: DesignAsset[];
}

/**
 * The canonical PDF under `generated/`, and its copy in the customer's folder. A failed copy is
 * reported in `exportError`; the document and the canonical PDF are complete either way.
 */
/** What a customer's Trash cleanup did, as paths relative to the data folder. */
export interface CustomerFiles {
  removed: string[];
  /** Files in the customer's folder that TEKNIC OS did not write; left in place. */
  kept: string[];
}

export interface RenderedPdf {
  path: string;
  exportPath: string | null;
  exportError: string | null;
}

/**
 * Implemented by the platform (Typst and the file system in the Rust host). Tests pass a fake.
 * The host builds every folder path from database ids; the webview never names a folder.
 */
export interface PdfRenderer {
  /** Writes the PDF under the generated-documents folder and copies it into the customer's folder. */
  render(request: PdfRenderRequest): Promise<RenderedPdf>;
  open(path: string): Promise<void>;
  /** Renders a watermarked preview into a temp folder and returns one PNG data URL per page. */
  renderPreview?(request: PdfRenderRequest): Promise<{ path: string; pages: string[]; warnings?: { code: string; element?: string; detail?: string }[] }>;
  /** Removes every preview file. */
  clearPreviews?(): Promise<void>;
  /** Creates `Customers/<name> - <id>/` and its document-type folders. Absent outside the desktop app. */
  provisionCustomerFolder?(customerId: string): Promise<string>;
  /** Opens the customer's folder in the file manager. Absent outside the desktop app. */
  openCustomerFolder?(customerId: string): Promise<void>;
  /** Removes the PDFs of a document in Trash; returns what was removed. Absent outside the desktop app. */
  removeDocumentFiles?(documentId: string): Promise<string[]>;
  /** Removes the TEKNIC OS files in the folder of a customer in Trash or deleted. */
  removeCustomerFiles?(customerId: string): Promise<CustomerFiles>;
  /** Recreates a restored customer's folder with its active documents' PDFs. */
  restoreCustomerFiles?(customerId: string): Promise<string[]>;
}

export const unavailableRenderer: PdfRenderer = {
  render: () => Promise.reject(new AppError("PDF_FAILED", "errors.pdfFailed", { detail: "No PDF renderer outside the desktop app." })),
  open: () => Promise.resolve(),
};

/**
 * `QTN_2030-31_001.pdf`, `-mr` for Marathi, `-cancelled` once cancelled (the PDF then carries the stamp).
 * `suffix` is the document's `fileSuffix` (`_<last 6 of its id>` while another document has the same
 * number), so `QTN_2026-27_012A_9ZK3QX.pdf` never takes the place of the other document's file.
 */
export function fileNameFor(displayNumber: string, language: Language, cancelled = false, suffix = ""): string {
  const base = `${displayNumber.replace(/[^A-Za-z0-9-]+/g, "_")}${suffix}`;
  return `${base}${language === "en" ? "" : `-${language}`}${cancelled ? "-cancelled" : ""}.pdf`;
}

async function loadIssued(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  const document = await deps.db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.pdf_load" });
  if (document.status === "DRAFT") throw documentNotEditable(id, document.status);
  return document;
}

export function payloadOf(document: CommercialDocument, language: Language): PdfPayload {
  const translation = resources[language].translation;
  const payload = buildPdfPayload(document, language, translation.documents.pdf, translation.products.units, (code) =>
    isGstStateCode(code) ? companyStateName(language, code) : code,
  );
  const snapshot = document.version.designSnapshot;
  if (!snapshot) return payload;
  return { ...payload, design: JSON.parse(snapshot) as unknown, documentType: document.type, placeholders: placeholderValues(document, payload, language) };
}

/** The values the whitelisted placeholders print (src-tauri/design/placeholders.json), as formatted text. */
export function placeholderValues(document: CommercialDocument, payload: PdfPayload, language: Language): Record<string, string> {
  const labels = resources[language].translation.documents.pdf;
  const meta = (label: string) => payload.meta.find((row) => row.label === label)?.value ?? "";
  const issuer = document.version.issuerSnapshot;
  return {
    "company.name": payload.issuer.name,
    "company.gstin": issuer?.gstin ?? "",
    "company.phone": issuer?.phone ?? "",
    "company.email": issuer?.email ?? "",
    "customer.name": payload.billTo.name,
    "customer.gstin": document.version.customerGstin ?? "",
    "customer.address": payload.billTo.lines.join(", "),
    "doc.title": payload.title,
    "doc.number": payload.number,
    "doc.date": payload.date,
    "doc.validUntil": meta(labels.validUntil),
    "doc.grandTotal": payload.totals.find((row) => row.label === labels.grandTotal)?.value ?? "",
    "doc.amountInWords": payload.amountInWords.value,
    "doc.placeOfSupply": meta(labels.placeOfSupply),
  };
}

/** The stored images the document's sealed design uses (none without a design). */
export async function designAssetsFor(db: SqlExecutor, document: CommercialDocument): Promise<DesignAsset[]> {
  const snapshot = document.version.designSnapshot;
  if (!snapshot) return [];
  const parsed = designSchema.safeParse(JSON.parse(snapshot));
  return parsed.success ? loadDesignAssets(db, referencedAssets(parsed.data)) : [];
}

/** Formats the finalized version only. Never reads the live company, customer or product. */
export async function pdfPayload(deps: DocumentDeps, id: string, language: Language): Promise<PdfPayload> {
  return payloadOf(await loadIssued(deps, id), language);
}

/** Renders after the read transaction has finished. Logos, sizes and bank choice come from the stored issuer snapshot. */
export async function generatePdf(deps: DocumentDeps, renderer: PdfRenderer, id: string, language: Language): Promise<RenderedPdf> {
  const document = await loadIssued(deps, id);
  const payload = payloadOf(document, language);
  const assets = await deps.db.transaction((tx) => designAssetsFor(tx, document), { label: "document.pdf_assets" });
  return renderer.render({
    fileName: fileNameFor(payload.number, language, document.status === "CANCELLED", document.fileSuffix ?? ""),
    data: JSON.stringify(payload),
    logos: document.version.issuerSnapshot ? issuerLogos(document.version.issuerSnapshot, language) : [],
    ...(assets.length ? { assets } : {}),
  });
}

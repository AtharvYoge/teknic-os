import { AppError } from "@/core/errors";
import { isGstStateCode } from "@/core/india";
import { companyStateName, resources, type Language } from "@/i18n";
import { documentNotEditable } from "../domain/errors";
import type { CommercialDocument } from "../domain/model";
import { buildPdfPayload, type PdfPayload } from "../domain/pdf-payload";
import { issuerLogo } from "../domain/presentation";
import { requireDocument, type DocumentDeps } from "./context";

/** What the Rust host needs to lay out one PDF. The data is already formatted text. */
export interface PdfRenderRequest {
  fileName: string;
  data: string;
  logo: { mediaType: string; dataBase64: string } | null;
}

/** Implemented by the platform (Typst in the Rust host). Tests pass a fake. */
export interface PdfRenderer {
  /** Writes the PDF under the generated-documents folder and returns its path. */
  render(request: PdfRenderRequest): Promise<string>;
  open(path: string): Promise<void>;
}

export const unavailableRenderer: PdfRenderer = {
  render: () => Promise.reject(new AppError("PDF_FAILED", "errors.pdfFailed", { detail: "No PDF renderer outside the desktop app." })),
  open: () => Promise.resolve(),
};

function fileNameFor(displayNumber: string, language: Language): string {
  return `${displayNumber.replace(/[^A-Za-z0-9-]+/g, "_")}${language === "en" ? "" : `-${language}`}.pdf`;
}

async function loadIssued(deps: DocumentDeps, id: string): Promise<CommercialDocument> {
  const document = await deps.db.transaction((tx) => requireDocument(deps.repositoryFor(tx), id), { label: "document.pdf_load" });
  if (document.status === "DRAFT") throw documentNotEditable(id, document.status);
  return document;
}

function payloadOf(document: CommercialDocument, language: Language): PdfPayload {
  const translation = resources[language].translation;
  return buildPdfPayload(document, language, translation.documents.pdf, translation.products.units, (code) =>
    isGstStateCode(code) ? companyStateName(language, code) : code,
  );
}

/** Formats the finalized version only. Never reads the live company, customer or product. */
export async function pdfPayload(deps: DocumentDeps, id: string, language: Language): Promise<PdfPayload> {
  return payloadOf(await loadIssued(deps, id), language);
}

/** Renders after the read transaction has finished. The logo comes from the stored issuer snapshot (Marathi logo on Marathi PDFs when one was captured). */
export async function generatePdf(deps: DocumentDeps, renderer: PdfRenderer, id: string, language: Language): Promise<string> {
  const document = await loadIssued(deps, id);
  const payload = payloadOf(document, language);
  return renderer.render({
    fileName: fileNameFor(payload.number, language),
    data: JSON.stringify(payload),
    logo: document.version.issuerSnapshot ? issuerLogo(document.version.issuerSnapshot, language) : null,
  });
}

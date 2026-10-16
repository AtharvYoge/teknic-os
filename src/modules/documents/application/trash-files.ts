import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { AppError, type ErrorMessageKey } from "@/core/errors";
import type { Language } from "@/i18n";
import type { CommercialDocument } from "../domain/model";
import { auditRecord, type DocumentDeps } from "./context";
import { generatePdf, unavailableRenderer, type CustomerFiles, type PdfRenderer } from "./pdf";

/**
 * Files of a Trash change that could not be removed or recreated. The database change itself is
 * done; `document` is the record as it now stands, so the screen can show it.
 */
export class TrashFilesError extends AppError {
  constructor(
    messageKey: ErrorMessageKey,
    readonly document: CommercialDocument | null,
    cause: unknown,
  ) {
    const reason = cause instanceof AppError ? (cause.detail ?? cause.code) : String(cause);
    super("TRASH_FILES_FAILED", messageKey, { params: { files: hostReason(reason) }, detail: reason, cause });
  }
}

/** The host's own wording after its "trashFiles:" tag: which files, and why. */
function hostReason(text: string): string {
  const tagged = /trashFiles: (.*)$/s.exec(text);
  return (tagged?.[1] ?? text).trim();
}

/**
 * Removes the document's PDFs from `generated/` and its customer's folder (Rust host; it checks
 * that the document is in Trash and builds every path). Audited either way.
 */
export async function removeDocumentFiles(deps: DocumentDeps, renderer: PdfRenderer, document: CommercialDocument): Promise<void> {
  if (!renderer.removeDocumentFiles) return;
  try {
    const removed = await renderer.removeDocumentFiles(document.id);
    await deps.db.transaction(
      (tx) =>
        deps.audit(
          tx,
          auditRecord(deps, "document.files_removed", document.id, "Removed the document's files from the data folder", null, {
            displayNumber: document.displayNumber,
            files: removed,
          }),
        ),
      { label: "document.files_removed" },
    );
  } catch (cause) {
    const error = new TrashFilesError("errors.trashFilesFailed", document, cause);
    await deps.db
      .transaction(
        (tx) =>
          deps.audit(
            tx,
            auditRecord(deps, "document.files_remove_failed", document.id, "Could not remove the document's files", null, {
              displayNumber: document.displayNumber,
              reason: error.params.files ?? "",
            }),
          ),
        { label: "document.files_remove_failed" },
      )
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Retention clean-up of a document that has been in Trash: removes whatever PDFs are still on
 * disk (the host checks the Trash row and only touches TEKNIC OS PDFs of that number). Nothing
 * to remove means nothing is written, so an hourly run leaves no trace. The record is never touched.
 */
export async function purgeDocumentFiles(deps: DocumentDeps, renderer: PdfRenderer, document: CommercialDocument): Promise<string[]> {
  if (!renderer.removeDocumentFiles) return [];
  let removed: string[];
  try {
    removed = await renderer.removeDocumentFiles(document.id);
  } catch (cause) {
    const error = new TrashFilesError("errors.trashFilesFailed", document, cause);
    const reason = error.params.files ?? "";
    const known = await deps.db.transaction(
      (tx) =>
        selectRows(
          tx,
          z.object({ n: column.integer() }),
          `SELECT count(*) AS n FROM audit_logs WHERE action = 'trash.files_purge_failed' AND entity_id = ?
             AND json_extract(new_value, '$.reason') = ?`,
          [document.id, reason],
        ),
      { label: "trash.files_purge_known" },
    );
    if ((known[0]?.n ?? 0) === 0) {
      await deps.db
        .transaction(
          (tx) =>
            deps.audit(
              tx,
              auditRecord(deps, "trash.files_purge_failed", document.id, "Could not remove the files of a document in Trash", null, {
                displayNumber: document.displayNumber,
                reason,
              }),
            ),
          { label: "trash.files_purge_failed" },
        )
        .catch(() => undefined);
    }
    throw error;
  }
  if (removed.length > 0) {
    await deps.db.transaction(
      (tx) =>
        deps.audit(
          tx,
          auditRecord(deps, "trash.files_purged", document.id, "Removed leftover files of a document in Trash after 30 days", null, {
            displayNumber: document.displayNumber,
            trashedAt: document.trashedAt,
            files: removed,
          }),
        ),
      { label: "trash.files_purged" },
    );
  }
  return removed;
}

/** Writes the restored document's PDF again (and its customer-folder copy) from the stored version. */
export async function recreateDocumentFiles(
  deps: DocumentDeps,
  renderer: PdfRenderer,
  document: CommercialDocument,
  language: Language | undefined,
): Promise<void> {
  if (!language || renderer === unavailableRenderer || document.status === "DRAFT") return;
  let failure: unknown = null;
  try {
    const rendered = await generatePdf(deps, renderer, document.id, language);
    if (rendered.exportError) failure = rendered.exportError;
  } catch (cause) {
    failure = cause;
  }
  if (failure !== null) throw new TrashFilesError("errors.restorePdfFailed", document, failure);
}

function customerRecord(deps: DocumentDeps, action: string, customerId: string, summary: string, value: unknown) {
  return { ...auditRecord(deps, action, customerId, summary, null, value), entityType: "customer" };
}

/** Removes the TEKNIC OS files in the folder of a customer in Trash (or deleted). Other files stay. */
export async function removeCustomerFiles(deps: DocumentDeps, renderer: PdfRenderer, customerId: string): Promise<CustomerFiles> {
  if (!renderer.removeCustomerFiles) return { removed: [], kept: [] };
  try {
    const result = await renderer.removeCustomerFiles(customerId);
    await deps.db.transaction(
      (tx) => deps.audit(tx, customerRecord(deps, "customer.files_removed", customerId, "Removed the customer's files from the data folder", result)),
      { label: "customer.files_removed" },
    );
    return result;
  } catch (cause) {
    const error = new TrashFilesError("errors.customerFilesFailed", null, cause);
    await deps.db
      .transaction(
        (tx) =>
          deps.audit(
            tx,
            customerRecord(deps, "customer.files_remove_failed", customerId, "Could not remove the customer's files", {
              reason: error.params.files ?? "",
            }),
          ),
        { label: "customer.files_remove_failed" },
      )
      .catch(() => undefined);
    throw error;
  }
}

/** Recreates a restored customer's folder with the PDFs of its active documents. */
export async function restoreCustomerFiles(renderer: PdfRenderer, customerId: string): Promise<string[]> {
  if (!renderer.restoreCustomerFiles) return [];
  try {
    return await renderer.restoreCustomerFiles(customerId);
  } catch (cause) {
    throw new TrashFilesError("errors.customerFilesRestoreFailed", null, cause);
  }
}

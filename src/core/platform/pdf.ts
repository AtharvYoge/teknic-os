import { z } from "zod";
import { AppError } from "@/core/errors";
import { hostErrorSchema } from "./host-error";
import { invokeCommand } from "./tauri";

export interface PdfRenderRequest {
  fileName: string;
  data: string;
  logos: { mediaType: string; dataBase64: string }[];
  /** Design images by SHA-256 (the host checks each hash). */
  assets?: { sha256: string; mediaType: string; dataBase64: string }[];
}

/** Mirrors `RenderedPdf` in src-tauri/src/commands/pdf.rs. */
const renderedPdfSchema = z.object({
  path: z.string().min(1),
  exportPath: z.string().min(1).nullable(),
  exportError: z.string().nullable(),
});

function pdfError(cause: unknown): AppError {
  const host = hostErrorSchema.safeParse(cause);
  return new AppError("PDF_FAILED", "errors.pdfFailed", {
    detail: host.success ? `${host.data.kind}: ${host.data.message}` : String(cause),
    cause,
  });
}

/** Mirrors `CustomerFiles` in src-tauri/src/filesystem/trash_files.rs. */
const customerFilesSchema = z.object({ removed: z.array(z.string()), kept: z.array(z.string()) });

/** The host message names each file that could not be removed and why; kept for the user. */
function trashError(cause: unknown): AppError {
  const host = hostErrorSchema.safeParse(cause);
  return new AppError("TRASH_FILES_FAILED", "errors.trashFilesFailed", {
    detail: host.success ? host.data.message : String(cause),
    cause,
  });
}

function folderError(cause: unknown): AppError {
  const host = hostErrorSchema.safeParse(cause);
  return new AppError("FOLDER_FAILED", "errors.customerFolderFailed", {
    detail: host.success ? `${host.data.kind}: ${host.data.message}` : String(cause),
    cause,
  });
}

/** Mirrors `PreviewFiles` in src-tauri/src/pdf/preview.rs. */
const previewFilesSchema = z.object({
  path: z.string().min(1),
  pages: z.array(z.string().startsWith("data:image/png;base64,")),
  warnings: z.array(z.object({ code: z.string(), element: z.string().optional(), detail: z.string().optional() })).default([]),
});

/** Mirrors `PurgeReport` in src-tauri/src/trash/mod.rs. */
const purgeItemSchema = z.object({
  kind: z.enum(["document", "customer"]),
  id: z.string(),
  name: z.string(),
  number: z.string().nullable(),
  customer: z.string().nullable(),
  outcome: z.enum(["purged", "inUse", "notInTrash"]),
  files: z.array(z.string()),
  bytes: z.number().int().nonnegative(),
  failedFiles: z.array(z.string()),
  referencedBy: z.array(z.string()),
});
export const purgeReportSchema = z.object({
  dryRun: z.boolean(),
  items: z.array(purgeItemSchema),
  retried: z.array(z.string()),
  stillFailing: z.array(z.string()),
});
export type PurgeReport = z.infer<typeof purgeReportSchema>;
export interface PurgeRequest {
  /** Null: everything in Trash. */
  items: { kind: "document" | "customer"; id: string }[] | null;
  dryRun: boolean;
}

/** Permanent Trash deletion; the host checks the Owner session and does it in one transaction. */
export async function purgeTrash(request: PurgeRequest): Promise<PurgeReport> {
  try {
    return purgeReportSchema.parse(await invokeCommand<unknown>("trash_purge", { request }));
  } catch (cause) {
    throw trashError(cause);
  }
}

/**
 * The Typst renderer and customer folders in the Rust host. Called only after the finalize
 * transaction committed. Only ids cross this boundary; the host builds and checks every path.
 */
export const tauriPdfRenderer = {
  async render(request: PdfRenderRequest): Promise<z.infer<typeof renderedPdfSchema>> {
    try {
      return renderedPdfSchema.parse(await invokeCommand<unknown>("render_document_pdf", { request }));
    } catch (cause) {
      throw pdfError(cause);
    }
  },
  async provisionCustomerFolder(customerId: string): Promise<string> {
    try {
      return z.string().min(1).parse(await invokeCommand<unknown>("customer_folder_provision", { customerId }));
    } catch (cause) {
      throw folderError(cause);
    }
  },
  async openCustomerFolder(customerId: string): Promise<void> {
    try {
      await invokeCommand<unknown>("customer_folder_open", { customerId });
    } catch (cause) {
      throw folderError(cause);
    }
  },
  async removeDocumentFiles(documentId: string): Promise<string[]> {
    try {
      return z.array(z.string()).parse(await invokeCommand<unknown>("document_files_remove", { documentId }));
    } catch (cause) {
      throw trashError(cause);
    }
  },
  async removeCustomerFiles(customerId: string): Promise<z.infer<typeof customerFilesSchema>> {
    try {
      return customerFilesSchema.parse(await invokeCommand<unknown>("customer_files_remove", { customerId }));
    } catch (cause) {
      throw trashError(cause);
    }
  },
  async restoreCustomerFiles(customerId: string): Promise<string[]> {
    try {
      return z.array(z.string()).parse(await invokeCommand<unknown>("customer_files_restore", { customerId }));
    } catch (cause) {
      throw trashError(cause);
    }
  },
  /** A watermarked draft preview in the system temp folder, never under generated/ or a customer folder. */
  async renderPreview(request: PdfRenderRequest, pixelPerPt = 2): Promise<z.infer<typeof previewFilesSchema>> {
    try {
      return previewFilesSchema.parse(await invokeCommand<unknown>("render_preview_pdf", { request, pixelPerPt }));
    } catch (cause) {
      throw pdfError(cause);
    }
  },
  async clearPreviews(): Promise<void> {
    try {
      await invokeCommand<unknown>("preview_clear", {});
    } catch {
      // Best effort: the host clears the folder again at the next start.
    }
  },
  async open(path: string): Promise<void> {
    try {
      await invokeCommand<unknown>("open_generated_pdf", { path });
    } catch (cause) {
      throw pdfError(cause);
    }
  },
};

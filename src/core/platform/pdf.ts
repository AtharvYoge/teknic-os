import { z } from "zod";
import { AppError } from "@/core/errors";
import { hostErrorSchema } from "./host-error";
import { invokeCommand } from "./tauri";

export interface PdfRenderRequest {
  fileName: string;
  data: string;
  logos: { mediaType: string; dataBase64: string }[];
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

function folderError(cause: unknown): AppError {
  const host = hostErrorSchema.safeParse(cause);
  return new AppError("FOLDER_FAILED", "errors.customerFolderFailed", {
    detail: host.success ? `${host.data.kind}: ${host.data.message}` : String(cause),
    cause,
  });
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
  async open(path: string): Promise<void> {
    try {
      await invokeCommand<unknown>("open_generated_pdf", { path });
    } catch (cause) {
      throw pdfError(cause);
    }
  },
};

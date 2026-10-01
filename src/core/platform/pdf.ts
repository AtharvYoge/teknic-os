import { z } from "zod";
import { AppError } from "@/core/errors";
import { hostErrorSchema } from "./host-error";
import { invokeCommand } from "./tauri";

export interface PdfRenderRequest {
  fileName: string;
  data: string;
  logo: { mediaType: string; dataBase64: string } | null;
}

function pdfError(cause: unknown): AppError {
  const host = hostErrorSchema.safeParse(cause);
  return new AppError("PDF_FAILED", "errors.pdfFailed", {
    detail: host.success ? `${host.data.kind}: ${host.data.message}` : String(cause),
    cause,
  });
}

/** The Typst renderer in the Rust host. Called only after the finalize transaction committed. */
export const tauriPdfRenderer = {
  async render(request: PdfRenderRequest): Promise<string> {
    try {
      return z.string().min(1).parse(await invokeCommand<unknown>("render_document_pdf", { request }));
    } catch (cause) {
      throw pdfError(cause);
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

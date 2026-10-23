import { AppError } from "@/core/errors";

export function documentNotFound(id: string): AppError {
  return new AppError("DOCUMENT_NOT_FOUND", "errors.documentNotFound", { detail: id });
}

/** A finalized or cancelled document is what was issued. It is not edited, deleted or re-finalized. */
export function documentNotEditable(id: string, status: string): AppError {
  return new AppError("DOCUMENT_NOT_EDITABLE", "errors.documentNotEditable", { detail: `${id} is ${status}` });
}

/** Only a finalized document that is not in Trash, and not a filed tax invoice, can be revised. */
export function documentNotRevisable(id: string, status: string): AppError {
  return new AppError("DOCUMENT_NOT_REVISABLE", "errors.documentNotRevisable", { detail: `${id} is ${status}` });
}

/** Only a finalized document can be cancelled. A draft is deleted instead; a cancelled one stays cancelled. */
export function documentCannotBeCancelled(id: string, status: string): AppError {
  return new AppError("DOCUMENT_CANNOT_BE_CANCELLED", "errors.documentCannotBeCancelled", { detail: `${id} is ${status}` });
}

export function conversionInvalid(detail: string): AppError {
  return new AppError("DOCUMENT_CONVERSION_INVALID", "errors.documentConversionInvalid", { detail });
}

export function documentNotTrashable(id: string, status: string): AppError {
  return new AppError("DOCUMENT_NOT_TRASHABLE", "errors.documentNotTrashable", { detail: `${id} is ${status}` });
}

import { AppError } from "@/core/errors";

/**
 * The normalized canonical name is already on another product. The screen offers to open it.
 * A similar name is not this error: that is a warning, and the user may still save.
 * HSN/SAC is not an identity. Two products may share a code.
 */
export class ProductDuplicateError extends AppError {
  readonly existingId: string;
  readonly existingName: string;

  constructor(existingId: string, existingName: string) {
    super("PRODUCT_DUPLICATE_NAME", "errors.productDuplicateName", {
      params: { name: existingName },
      detail: existingId,
    });
    this.name = "ProductDuplicateError";
    this.existingId = existingId;
    this.existingName = existingName;
  }
}

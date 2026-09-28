import { AppError } from "@/core/errors";

/**
 * An exact GSTIN or PAN is already on another customer. The screen offers to open that customer.
 * Similar names are not this error: those are a warning, and the user may still save.
 */
export class CustomerDuplicateError extends AppError {
  readonly field: "gstin" | "pan";
  readonly existingId: string;
  readonly existingName: string;

  constructor(field: "gstin" | "pan", existingId: string, existingName: string) {
    super(
      field === "gstin" ? "CUSTOMER_DUPLICATE_GSTIN" : "CUSTOMER_DUPLICATE_PAN",
      field === "gstin" ? "errors.customerDuplicateGstin" : "errors.customerDuplicatePan",
      { params: { name: existingName }, detail: existingId },
    );
    this.name = "CustomerDuplicateError";
    this.field = field;
    this.existingId = existingId;
    this.existingName = existingName;
  }
}

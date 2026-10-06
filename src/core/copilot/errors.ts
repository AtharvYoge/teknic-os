/** A copilot failure the user can see. `detail` is never a SQL message or a secret. */
export class CopilotError extends Error {
  readonly params: Readonly<Record<string, string | number>>;

  constructor(
    readonly code:
      | "UNKNOWN_TOOL"
      | "INVALID_ARGUMENTS"
      | "AMBIGUOUS_CUSTOMER"
      | "AMBIGUOUS_PRODUCT"
      | "NOT_FOUND"
      | "NOT_EDITABLE"
      | "NOT_ALLOWED"
      | "OVER_CONVERTED"
      | "PROVIDER_UNAVAILABLE"
      | "PROVIDER_TIMEOUT"
      | "PROVIDER_FAILED"
      | "NOT_CONFIGURED"
      | "SERVICE",
    readonly messageKey: string,
    params: Readonly<Record<string, string | number>> = {},
  ) {
    super(code);
    this.name = "CopilotError";
    this.params = params;
  }
}

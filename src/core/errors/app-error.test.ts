import { describe, expect, it } from "vitest";
import { AppError, toAppError } from ".";

describe("toAppError", () => {
  it("returns AppErrors unchanged", () => {
    const error = new AppError("VALIDATION_FAILED", "errors.validation");
    expect(toAppError(error)).toBe(error);
  });

  it.each([new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed"), "a string", 42, null])(
    "wraps %j as an unexpected error with a friendly message",
    (thrown) => {
      const error = toAppError(thrown);
      expect(error).toMatchObject({ code: "UNEXPECTED", messageKey: "errors.unexpected" });
      expect(error.cause).toBe(thrown);
    },
  );
});

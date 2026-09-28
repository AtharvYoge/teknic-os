// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installGlobalErrorHandlers } from "./global-handlers";
import { logger } from "./logger";

describe("global error handlers", () => {
  let uninstall: (() => void) | undefined;
  afterEach(() => uninstall?.());

  it("logs uncaught errors", () => {
    const logError = vi.spyOn(logger, "error");
    uninstall = installGlobalErrorHandlers(window);
    const error = new Error("thrown from a timer");

    window.dispatchEvent(new ErrorEvent("error", { error, message: error.message, filename: "app.js", lineno: 7 }));

    expect(logError).toHaveBeenCalledWith("Unhandled error", expect.objectContaining({ error, source: "app.js", line: 7 }));
  });

  it("logs unhandled promise rejections", () => {
    const logError = vi.spyOn(logger, "error");
    uninstall = installGlobalErrorHandlers(window);
    const reason = new Error("nobody awaited me");
    const event = Object.assign(new Event("unhandledrejection"), { reason });

    window.dispatchEvent(event);

    expect(logError).toHaveBeenCalledWith("Unhandled promise rejection", { reason });
  });

  it("stops logging once uninstalled", () => {
    const logError = vi.spyOn(logger, "error");
    installGlobalErrorHandlers(window)();
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "x" }));
    expect(logError).not.toHaveBeenCalled();
  });
});

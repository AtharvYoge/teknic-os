import { logger } from "./logger";

/**
 * Logs errors that escape every other handler: exceptions thrown from event handlers and timers,
 * and promise rejections nobody awaited. Installed once, before React renders.
 * Returns a function that removes the handlers (used by tests).
 */
export function installGlobalErrorHandlers(target: Window = window): () => void {
  const onError = (event: ErrorEvent) => {
    logger.error("Unhandled error", {
      error: event.error ?? event.message,
      source: event.filename,
      line: event.lineno,
      column: event.colno,
    });
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    logger.error("Unhandled promise rejection", { reason: event.reason as unknown });
  };

  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

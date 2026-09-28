export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogContext = Readonly<Record<string, unknown>>;
export type LogSink = (level: LogLevel, message: string) => void;

function serializeError(error: Error): Record<string, unknown> {
  const out: Record<string, unknown> = { name: error.name, message: error.message, stack: error.stack };
  for (const [key, value] of Object.entries(error)) out[key] = value;
  if (error.cause !== undefined) out["cause"] = error.cause instanceof Error ? serializeError(error.cause) : error.cause;
  return out;
}

export function formatLogLine(message: string, context?: LogContext): string {
  if (!context) return message;
  try {
    return `${message} ${JSON.stringify(context, (_key, value: unknown) =>
      value instanceof Error ? serializeError(value) : value,
    )}`;
  } catch {
    return `${message} [unserializable context]`;
  }
}

const consoleSink: LogSink = (level, line) => {
  console[level](line);
};

let sink: LogSink = consoleSink;

/** Replaces the log destination (the app installs the file sink at startup). */
export function setLogSink(next: LogSink): void {
  sink = next;
}

function write(level: LogLevel, message: string, context?: LogContext): void {
  try {
    sink(level, formatLogLine(message, context));
  } catch {
    // Logging must never break the application.
  }
}

export const logger = {
  debug: (message: string, context?: LogContext): void => {
    write("debug", message, context);
  },
  info: (message: string, context?: LogContext): void => {
    write("info", message, context);
  },
  warn: (message: string, context?: LogContext): void => {
    write("warn", message, context);
  },
  error: (message: string, context?: LogContext): void => {
    write("error", message, context);
  },
};

export type Logger = typeof logger;

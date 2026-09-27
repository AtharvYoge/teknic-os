import { debug, error, info, warn } from "@tauri-apps/plugin-log";
import type { LogSink } from "./logger";

/** Forwards frontend logs to the Rust log plugin, which writes the application log file. */
export const fileLogSink: LogSink = (level, line) => {
  const send = { debug, info, warn, error }[level];
  void send(line).catch(() => {
    console[level](line);
  });
};

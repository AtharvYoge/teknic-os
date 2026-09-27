import type { Migration } from "./types";

export const migration0001: Migration = {
  version: 1,
  name: "app_settings",
  sql: `
    CREATE TABLE app_settings (
      key        TEXT PRIMARY KEY CHECK (length(key) > 0),
      value      TEXT NOT NULL CHECK (json_valid(value)),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    ) STRICT;
  `,
};

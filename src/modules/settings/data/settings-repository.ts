import { z } from "zod";
import { column, selectOptional, type SqlExecutor } from "@/core/database";

/** Raw access to app_settings. Values are JSON text; validation belongs to the service. */
export interface SettingsRepository {
  getRaw(key: string): Promise<string | null>;
  setRaw(key: string, json: string): Promise<void>;
}

const valueRow = z.object({ value: column.text() });

/** Works on any executor: the outer database for reads, or a transaction's `tx` for writes. */
export function createSettingsRepository(db: SqlExecutor): SettingsRepository {
  return {
    async getRaw(key) {
      const row = await selectOptional(db, valueRow, "SELECT value FROM app_settings WHERE key = ?", [key]);
      return row?.value ?? null;
    },
    async setRaw(key, json) {
      await db.execute(
        `INSERT INTO app_settings (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE
           SET value = excluded.value,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
        [key, json],
      );
    },
  };
}

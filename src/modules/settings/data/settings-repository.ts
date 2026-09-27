import type { SqlExecutor } from "@/core/database";

/** Raw access to app_settings. Values are JSON text; validation belongs to the service. */
export interface SettingsRepository {
  getRaw(key: string): Promise<string | null>;
  setRaw(key: string, json: string): Promise<void>;
}

export function createSettingsRepository(db: SqlExecutor): SettingsRepository {
  return {
    async getRaw(key) {
      const rows = await db.select<{ value: string }>("SELECT value FROM app_settings WHERE key = ?", [key]);
      return rows[0]?.value ?? null;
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

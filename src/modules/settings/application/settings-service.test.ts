import { describe, expect, it } from "vitest";
import { createMigratedDatabase } from "@/test/database";
import { createSettingsRepository, createSettingsService, type SettingValue } from "..";

async function setup() {
  const db = await createMigratedDatabase();
  return { db, settings: createSettingsService(createSettingsRepository(db)) };
}

describe("SettingsService", () => {
  it("returns the default when nothing is stored", async () => {
    const { settings } = await setup();
    expect(await settings.get("ui.language")).toBe("en");
  });

  it("persists a valid value", async () => {
    const { db, settings } = await setup();
    await settings.set("ui.language", "mr");

    expect(await settings.get("ui.language")).toBe("mr");
    expect(await db.select("SELECT key, value FROM app_settings")).toEqual([{ key: "ui.language", value: '"mr"' }]);
  });

  it("updates an existing value and its timestamp", async () => {
    const { db, settings } = await setup();
    await settings.set("ui.language", "mr");
    const [before] = await db.select<{ updated_at: string }>("SELECT updated_at FROM app_settings");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await settings.set("ui.language", "en");

    const [after] = await db.select<{ updated_at: string; value: string }>("SELECT updated_at, value FROM app_settings");
    expect(after?.value).toBe('"en"');
    expect((after?.updated_at ?? "") > (before?.updated_at ?? "")).toBe(true);
  });

  it("rejects an invalid value without writing it", async () => {
    const { db, settings } = await setup();
    const invalid = "fr" as unknown as SettingValue<"ui.language">;

    await expect(settings.set("ui.language", invalid)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      messageKey: "errors.validation",
    });
    expect(await db.select("SELECT * FROM app_settings")).toEqual([]);
  });

  it("falls back to the default when the stored value is damaged", async () => {
    const { db, settings } = await setup();
    await db.execute("INSERT INTO app_settings (key, value) VALUES ('ui.language', '\"klingon\"')");
    expect(await settings.get("ui.language")).toBe("en");
  });
});

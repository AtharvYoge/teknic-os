import { describe, expect, it } from "vitest";
import { z } from "zod";
import { column, selectRows } from "@/core/database";
import { createMigratedDatabase } from "@/test/database";
import { fixedAccess } from "@/modules/identity/access";
import { createSettingsService, type SettingValue } from "..";

function setup() {
  const db = createMigratedDatabase();
  return { db, settings: createSettingsService(db) };
}

const settingRow = z.object({ key: column.text(), value: column.text(), updated_at: column.timestamp() });
const allSettings = (db: ReturnType<typeof setup>["db"]) =>
  selectRows(db, settingRow, "SELECT key, value, updated_at FROM app_settings ORDER BY key");

describe("SettingsService", () => {
  it("returns the default when nothing is stored", async () => {
    const { settings } = setup();
    expect(await settings.get("ui.language")).toBe("en");
  });

  it("persists a valid value", async () => {
    const { db, settings } = setup();
    await settings.set("ui.language", "mr");

    expect(await settings.get("ui.language")).toBe("mr");
    expect(await allSettings(db)).toEqual([expect.objectContaining({ key: "ui.language", value: '"mr"' })]);
  });

  it("updates an existing value and its timestamp", async () => {
    const { db, settings } = setup();
    await settings.set("ui.language", "mr");
    const [before] = await allSettings(db);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await settings.set("ui.language", "en");

    const [after] = await allSettings(db);
    expect(after?.value).toBe('"en"');
    expect((after?.updated_at ?? "") > (before?.updated_at ?? "")).toBe(true);
  });

  it("writes through a transaction opened by the service", async () => {
    const { db } = setup();
    const labels: (string | undefined)[] = [];
    const spy = {
      ...db,
      transaction: <T>(fn: Parameters<typeof db.transaction<T>>[0], options?: { label?: string }) => {
        labels.push(options?.label);
        return db.transaction(fn, options);
      },
    };
    await createSettingsService(spy).set("ui.language", "mr");
    expect(labels).toEqual(["settings.set"]);
  });

  it("rejects an invalid value without writing it", async () => {
    const { db, settings } = setup();
    const invalid = "fr" as unknown as SettingValue<"ui.language">;

    await expect(settings.set("ui.language", invalid)).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      messageKey: "errors.validation",
    });
    expect(await allSettings(db)).toEqual([]);
  });

  it("falls back to the default when the stored value is damaged", async () => {
    const { db, settings } = setup();
    await db.execute("INSERT INTO app_settings (key, value) VALUES ('ui.language', '\"klingon\"')");
    expect(await settings.get("ui.language")).toBe("en");
  });

  it("lets only the owner change the AI provider settings, while staff can still change the language", async () => {
    const db = createMigratedDatabase();
    const staff = createSettingsService(db, undefined, fixedAccess({ id: "s", displayName: "Staff", role: "STAFF", active: true }));
    const owner = createSettingsService(db, undefined, fixedAccess({ id: "o", displayName: "Owner", role: "OWNER", active: true }));

    await expect(staff.set("ai.baseUrl", "https://provider.example.com/v1")).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(await staff.get("ai.baseUrl")).toBe("");
    await staff.set("ui.language", "mr");
    expect(await staff.get("ui.language")).toBe("mr");

    await owner.set("ai.baseUrl", "https://provider.example.com/v1");
    expect(await staff.get("ai.baseUrl")).toBe("https://provider.example.com/v1");
  });
});

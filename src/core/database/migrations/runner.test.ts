import { describe, expect, it } from "vitest";
import { createTestDatabase } from "@/test/database";
import { getSchemaVersion, migrationChecksum, migrations, runMigrations, validateMigrations, type Migration } from ".";

const m = (version: number, name: string, sql: string): Migration => ({ version, name, sql });

const FIXTURE: readonly Migration[] = [
  m(1, "create_a", "CREATE TABLE a (id INTEGER PRIMARY KEY);"),
  m(2, "create_b", "CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id));"),
];

const tables = async (db: ReturnType<typeof createTestDatabase>["db"]) =>
  (await db.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((r) => r.name);

describe("runMigrations", () => {
  it("applies all migrations to an empty database in order", async () => {
    const { db } = createTestDatabase();
    const report = await runMigrations(db, FIXTURE);

    expect(report.currentVersion).toBe(2);
    expect(report.applied.map((x) => x.version)).toEqual([1, 2]);
    expect(await tables(db)).toEqual(["a", "b", "schema_migrations"]);
    expect(await getSchemaVersion(db)).toBe(2);
  });

  it("is idempotent", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, FIXTURE);
    const second = await runMigrations(db, FIXTURE);
    expect(second.applied).toEqual([]);
    expect(second.currentVersion).toBe(2);
  });

  it("applies only pending migrations on an existing database", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, FIXTURE.slice(0, 1));
    const report = await runMigrations(db, FIXTURE);
    expect(report.applied.map((x) => x.version)).toEqual([2]);
  });

  it("records name and checksum of every applied migration", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, FIXTURE);
    const rows = await db.select("SELECT version, name, checksum FROM schema_migrations ORDER BY version");
    expect(rows).toEqual(FIXTURE.map((x) => ({ version: x.version, name: x.name, checksum: migrationChecksum(x.sql) })));
  });

  it("rolls back a failing migration completely and does not record it", async () => {
    const { db } = createTestDatabase();
    const broken = [
      ...FIXTURE,
      m(3, "broken", "CREATE TABLE c (id INTEGER PRIMARY KEY); INSERT INTO nowhere VALUES (1);"),
    ];

    await expect(runMigrations(db, broken)).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      messageKey: "errors.migrationFailed",
      params: { version: 3 },
    });
    expect(await tables(db)).toEqual(["a", "b", "schema_migrations"]);
    expect(await getSchemaVersion(db)).toBe(2);
  });

  it("refuses to start when an applied migration was edited", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, FIXTURE);
    const edited = [FIXTURE[0], m(2, "create_b", "CREATE TABLE b (id INTEGER PRIMARY KEY, extra TEXT);")] as Migration[];

    await expect(runMigrations(db, edited)).rejects.toMatchObject({ code: "MIGRATION_CHECKSUM_MISMATCH" });
  });

  it("refuses to open a database created by a newer version", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, FIXTURE);
    await expect(runMigrations(db, FIXTURE.slice(0, 1))).rejects.toMatchObject({
      code: "MIGRATION_SCHEMA_NEWER",
      params: { databaseVersion: 2, appVersion: 1 },
    });
  });

  it("treats line-ending and trailing-whitespace differences as the same migration", () => {
    const sql = "CREATE TABLE a (\n  id INTEGER\n);";
    expect(migrationChecksum(sql.replace(/\n/g, "\r\n"))).toBe(migrationChecksum(sql));
    expect(migrationChecksum(`${sql}   \n\n`)).toBe(migrationChecksum(sql));
    expect(migrationChecksum(sql)).not.toBe(migrationChecksum(sql.replace("id", "key")));
  });
});

describe("validateMigrations", () => {
  it.each([
    ["a gap", [m(1, "a", "SELECT 1"), m(3, "c", "SELECT 1")]],
    ["a duplicate", [m(1, "a", "SELECT 1"), m(1, "b", "SELECT 1")]],
    ["not starting at 1", [m(2, "a", "SELECT 1")]],
    ["an invalid name", [m(1, "Create Table", "SELECT 1")]],
    ["empty SQL", [m(1, "a", "   ")]],
  ])("rejects %s", (_label, list) => {
    expect(() => validateMigrations(list)).toThrow(expect.objectContaining({ code: "MIGRATION_INVALID_SEQUENCE" }));
  });
});

describe("application migrations", () => {
  it("form a valid sequence", () => {
    expect(() => validateMigrations(migrations)).not.toThrow();
  });

  it("migrate an empty database to the latest schema", async () => {
    const { db } = createTestDatabase();
    const report = await runMigrations(db, migrations);
    expect(report.currentVersion).toBe(migrations.length);
    expect(await tables(db)).toContain("app_settings");
  });

  it("enforce foreign keys on the migrated database", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, migrations);
    expect(await db.select("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  });

  it("app_settings only accepts valid JSON", async () => {
    const { db } = createTestDatabase();
    await runMigrations(db, migrations);
    await expect(db.execute("INSERT INTO app_settings (key, value) VALUES ('x', 'not json')")).rejects.toMatchObject({
      code: "DB_CHECK_VIOLATION",
    });
  });
});

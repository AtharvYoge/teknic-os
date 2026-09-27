import { describe, expect, it } from "vitest";
import { createI18n, resources, SUPPORTED_LANGUAGES } from ".";
import { en } from "./locales/en";

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
const reference = flatten(en);

describe.each(SUPPORTED_LANGUAGES)("%s translations", (language) => {
  const entries = flatten(resources[language].translation);

  it("have exactly the same keys as English", () => {
    expect([...entries.keys()].sort()).toEqual([...reference.keys()].sort());
  });

  it("have no empty values", () => {
    const empty = [...entries].filter(([, value]) => value.trim() === "").map(([key]) => key);
    expect(empty).toEqual([]);
  });

  it("use the same interpolation placeholders as English", () => {
    const mismatched = [...reference]
      .filter(([key, text]) => JSON.stringify(placeholders(text)) !== JSON.stringify(placeholders(entries.get(key) ?? "")))
      .map(([key]) => key);
    expect(mismatched).toEqual([]);
  });
});

describe("Marathi resources", () => {
  it("are actually translated (Devanagari) for navigation", () => {
    const nav = flatten(resources.mr.translation.nav);
    const untranslated = [...nav].filter(([, text]) => !/[\u0900-\u097F]/.test(text)).map(([key]) => key);
    expect(untranslated).toEqual([]);
  });
});

describe("createI18n", () => {
  it("translates and interpolates in the requested language", async () => {
    const i18n = await createI18n("mr");
    expect(i18n.t("nav.customers")).toBe("ग्राहक");
    expect(i18n.t("status.schemaVersion", { version: 3 })).toBe("स्कीमा v3");
  });

  it("switches language at runtime", async () => {
    const i18n = await createI18n("en");
    expect(i18n.t("nav.invoices")).toBe("Tax Invoices");
    await i18n.changeLanguage("mr");
    expect(i18n.t("nav.invoices")).toBe("टॅक्स इनव्हॉइस");
  });
});

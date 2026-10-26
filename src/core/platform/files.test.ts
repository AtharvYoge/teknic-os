import { describe, expect, it } from "vitest";
import { normalizeFolderPath } from "./files";

describe("normalizeFolderPath", () => {
  it("strips quotes from Explorer's Copy as path and whitespace", () => {
    expect(normalizeFolderPath(' "D:\\Old Quotations\\2019" \n')).toBe("D:\\Old Quotations\\2019");
    expect(normalizeFolderPath("'/Users/a/Docs'")).toBe("/Users/a/Docs");
    expect(normalizeFolderPath("C:\\")).toBe("C:\\");
    expect(normalizeFolderPath('""')).toBe("");
  });
});

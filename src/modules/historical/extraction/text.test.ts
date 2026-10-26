import { describe, expect, it } from "vitest";
import { extractPdfText } from "./text";

const pdf = (body: string) => new TextEncoder().encode(`%PDF-1.4\n${body}`);

describe("extractPdfText", () => {
  it("reads literal Tj strings with escapes", () => {
    expect(extractPdfText(pdf("BT (Hello \\(Teknic\\)) Tj (Line) Tj ET"))).toBe(
      "Hello (Teknic)\nLine",
    );
  });

  it("returns null when there is no text", () => {
    expect(extractPdfText(pdf("stream x endstream"))).toBeNull();
  });

  it("stays fast on hostile bytes that froze the old regex", () => {
    const started = Date.now();
    extractPdfText(pdf(`(${"\\)".repeat(60)} x`));
    extractPdfText(pdf("(".repeat(300_000)));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

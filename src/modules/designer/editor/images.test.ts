import { describe, expect, it } from "vitest";
import { CLASSIC_DESIGN } from "../domain/design";
import {
  MAX_ASSET_BYTES,
  base64ToBytes,
  bytesToBase64,
  checkImageBytes,
  dropTargetAt,
  mediaTypeForName,
  placementFor,
  problemOfHostMessage,
  sniffMediaType,
} from "./images";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const svg = (text: string) => new TextEncoder().encode(text);

describe("image checks", () => {
  it("sniffs PNG, JPEG, WebP and SVG by signature, like the Rust host", () => {
    expect(sniffMediaType(PNG)).toBe("image/png");
    expect(sniffMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffMediaType(svg("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffMediaType(svg('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe("image/svg+xml");
    expect(sniffMediaType(svg("<svg><script>alert(1)</script></svg>"))).toBeNull();
    expect(sniffMediaType(svg("GIF89a"))).toBeNull();
  });

  it("refuses wrong types, mismatches, empty and oversized files with friendly codes", () => {
    expect(checkImageBytes(PNG, "image/png")).toEqual({ ok: true, mediaType: "image/png" });
    expect(checkImageBytes(PNG, "")).toEqual({ ok: true, mediaType: "image/png" });
    expect(checkImageBytes(PNG, "image/gif")).toEqual({ ok: false, problem: "type" });
    expect(checkImageBytes(PNG, "image/jpeg")).toEqual({ ok: false, problem: "content" });
    expect(checkImageBytes(new Uint8Array(), "image/png")).toEqual({ ok: false, problem: "content" });
    const big = new Uint8Array(MAX_ASSET_BYTES + 1);
    big.set(PNG);
    expect(checkImageBytes(big, "image/png")).toEqual({ ok: false, problem: "tooLarge" });
    expect(problemOfHostMessage("invalidArgument: design.image_too_large: 600000")).toBe("tooLarge");
    expect(problemOfHostMessage("design.image_type: a.gif")).toBe("type");
    expect(problemOfHostMessage("os error 5")).toBe("unreadable");
    expect(mediaTypeForName("Logo.JPG")).toBe("image/jpeg");
    expect(mediaTypeForName("logo.gif")).toBeNull();
  });

  it("round-trips base64", () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 251);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
});

describe("image placement", () => {
  it("fits and fills in the default box with the image's proportions", () => {
    expect(placementFor({ widthPx: 300, heightPx: 100 }, { x: 105, y: 100 }, "fit")).toEqual({ x: 75, y: 90, w: 60, h: 20 });
    expect(placementFor({ widthPx: 100, heightPx: 200 }, { x: 105, y: 100 }, "fill")).toEqual({ x: 95, y: 80, w: 20, h: 40 });
  });

  it("places the original size at 96 dpi, scaled down only to fit the page, and clamped on it", () => {
    const r = placementFor({ widthPx: 96, heightPx: 48 }, { x: 105, y: 100 }, "original");
    expect(r.w).toBeCloseTo(25.4);
    expect(r.h).toBeCloseTo(12.7);
    const huge = placementFor({ widthPx: 4000, heightPx: 1000 }, { x: 0, y: 0 }, "original");
    expect(huge.w).toBeCloseTo(210);
    expect([huge.x, huge.y]).toEqual([0, 0]);
  });

  it("drops onto the topmost visible, unlocked logo slot or image", () => {
    expect(dropTargetAt(CLASSIC_DESIGN, { x: 20, y: 20 })).toEqual({ kind: "slot", id: "logo-en" });
    expect(dropTargetAt(CLASSIC_DESIGN, { x: 100, y: 100 })).toEqual({ kind: "page" });
    const locked = { ...CLASSIC_DESIGN, firstPage: { elements: CLASSIC_DESIGN.firstPage.elements.map((e) => (e.id === "logo-en" ? { ...e, locked: true } : e)) } };
    expect(dropTargetAt(locked, { x: 20, y: 20 })).toEqual({ kind: "page" });
  });
});

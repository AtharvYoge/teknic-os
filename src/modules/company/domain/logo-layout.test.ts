import { describe, expect, it } from "vitest";
import { clampPlacement, cropRect, placementOrDefault } from "./logo-layout";
import { emptyCompanyInput } from "./model";
import { CompanyValidationError, parseCompanyInput } from "./validation";

const LOGO = { mediaType: "image/png" as const, dataBase64: "iVBORw0KGgo=" };

describe("logo layout", () => {
  it("defaults to the stacked layout", () => {
    expect(placementOrDefault(null, 0, 18)).toEqual({
      xMm: 0,
      yMm: 0,
      heightMm: 18,
    });
    expect(placementOrDefault(null, 1, 18)).toEqual({
      xMm: 0,
      yMm: 21,
      heightMm: 18,
    });
    expect(placementOrDefault({ xMm: 5, yMm: 6, heightMm: 12 }, 1, 18)).toEqual(
      { xMm: 5, yMm: 6, heightMm: 12 },
    );
  });

  it("clamps a logo inside the 70 x 40 mm area in whole millimetres", () => {
    expect(clampPlacement({ xMm: -4, yMm: -2, heightMm: 5 }, 1)).toEqual({
      xMm: 0,
      yMm: 0,
      heightMm: 10,
    });
    expect(clampPlacement({ xMm: 80, yMm: 80, heightMm: 40 }, 1)).toEqual({
      xMm: 40,
      yMm: 10,
      heightMm: 30,
    });
    // A wide logo is limited to the area width, so it cannot move right.
    expect(clampPlacement({ xMm: 20, yMm: 0, heightMm: 20 }, 4).xMm).toBe(0);
    expect(clampPlacement({ xMm: 12.4, yMm: 3.6, heightMm: 15.5 }, 1)).toEqual({
      xMm: 12,
      yMm: 4,
      heightMm: 16,
    });
  });

  it("turns a crop into a pixel rectangle", () => {
    expect(cropRect(200, 100, null)).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 100,
    });
    expect(
      cropRect(200, 100, { left: 10, top: 20, right: 30, bottom: 0 }),
    ).toEqual({ x: 20, y: 20, width: 120, height: 80 });
  });

  it("saves placements, crops, the original and the description scale, and refuses invalid ones", () => {
    const base = {
      ...emptyCompanyInput(),
      legalName: "Sample Industries",
      logo: LOGO,
      logoMr: LOGO,
    };
    const parsed = parseCompanyInput({
      ...base,
      logoPlacementEn: { xMm: 10, yMm: 0, heightMm: 18 },
      logoPlacementMr: { xMm: 0, yMm: 22, heightMm: 18 },
      logoSource: LOGO,
      logoCrop: { left: 10, top: 0, right: 5, bottom: 0 },
      descriptionScalePercent: 130,
      infoGapMm: 12,
    });
    expect(parsed.logoPlacementEn).toEqual({ xMm: 10, yMm: 0, heightMm: 18 });
    expect(parsed.logoPlacementMr).toEqual({ xMm: 0, yMm: 22, heightMm: 18 });
    expect(parsed.logoSource).toEqual(LOGO);
    expect(parsed.logoCrop).toEqual({ left: 10, top: 0, right: 5, bottom: 0 });
    expect(parsed.descriptionScalePercent).toBe(130);
    expect(parsed.infoGapMm).toBe(12);
    expect(parseCompanyInput(base).infoGapMm).toBe(4);
    expect(parseCompanyInput(base).logoPlacementEn).toBeNull();
    expect(parseCompanyInput(base).descriptionScalePercent).toBe(100);
    for (const bad of [
      { logoPlacementEn: { xMm: 0, yMm: 30, heightMm: 18 } },
      { logoPlacementMr: { xMm: 71, yMm: 0, heightMm: 18 } },
      {
        logoSource: LOGO,
        logoCrop: { left: 60, top: 0, right: 40, bottom: 0 },
      },
      { descriptionScalePercent: 69 },
      { descriptionScalePercent: 131 },
      { infoGapMm: -1 },
      { infoGapMm: 41 },
    ]) {
      expect(() => parseCompanyInput({ ...base, ...bad })).toThrow(
        CompanyValidationError,
      );
    }
  });
});

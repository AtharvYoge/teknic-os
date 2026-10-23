import { describe, expect, it } from "vitest";
import { isFlatGraphic, removeFlatBackground, type Raster } from "./cutout";

function fill(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width, height, data };
}

const alpha = (image: Raster, x: number, y: number) => image.data[(y * image.width + x) * 4 + 3];

describe("flat background removal", () => {
  it("clears a white surround and keeps the mark", () => {
    const source = fill(6, 6, (x, y) => (x >= 2 && x <= 3 && y >= 2 && y <= 3 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
    const cut = removeFlatBackground(source, { tolerance: 0.08, enclosed: false });
    expect(alpha(cut, 0, 0)).toBe(0);
    expect(alpha(cut, 2, 2)).toBe(255);
    expect(isFlatGraphic(source)).toBe(true);
  });

  it("keeps an enclosed white hole unless asked to remove it", () => {
    const source = fill(7, 7, (x, y) => {
      const edge = x === 0 || y === 0 || x === 6 || y === 6;
      const hole = x === 3 && y === 3;
      if (edge || hole) return [255, 255, 255, 255];
      return [20, 20, 20, 255];
    });
    const kept = removeFlatBackground(source, { tolerance: 0.08, enclosed: false });
    const opened = removeFlatBackground(source, { tolerance: 0.08, enclosed: true });
    expect(alpha(kept, 3, 3)).toBe(255);
    expect(alpha(opened, 3, 3)).toBe(0);
    expect(alpha(opened, 0, 0)).toBe(0);
    expect(alpha(opened, 1, 1)).toBe(255);
  });

  it("keys off a coloured background", () => {
    const source = fill(5, 5, (x, y) => (x === 2 && y === 2 ? [0, 0, 0, 255] : [0, 80, 200, 255]));
    const cut = removeFlatBackground(source, { tolerance: 0.08, enclosed: false });
    expect(alpha(cut, 0, 0)).toBe(0);
    expect(alpha(cut, 2, 2)).toBe(255);
  });
});

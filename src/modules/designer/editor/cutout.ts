/** RGBA pixels, row-major, 4 bytes each. All background removal stays on this machine. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface CutoutOptions {
  /** OKLab distance. About 0.05 is a flat white; raise it for JPEG noise. */
  tolerance: number;
  /** When set, interior holes of the background colour go too. */
  enclosed: boolean;
}

const clampByte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));

function linear(channel: number): number {
  const x = channel / 255;
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function oklab(r: number, g: number, b: number): [number, number, number] {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

const distance = (a: [number, number, number], b: [number, number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function colourAt(data: Uint8ClampedArray, index: number): [number, number, number] {
  return oklab(data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0);
}

/**
 * Removes a flat background. The key colour is the average of the four corners. Only pixels
 * connected to the edge are cleared, unless `enclosed` is set. The edge fades over a short
 * band so a hard cut does not leave a halo.
 */
export function removeFlatBackground(source: Raster, options: CutoutOptions): Raster {
  const { width, height, data } = source;
  const count = width * height;
  const labs = new Array<[number, number, number]>(count);
  for (let i = 0; i < count; i += 1) labs[i] = colourAt(data, i * 4);
  const corners = [0, width - 1, (height - 1) * width, height * width - 1].map((index) => labs[Math.max(0, index)] ?? [1, 0, 0]);
  const key: [number, number, number] = [0, 1, 2].map((channel) => corners.reduce((sum, lab) => sum + (lab[channel] ?? 0), 0) / corners.length) as [number, number, number];
  const near = (index: number) => distance(labs[index] ?? key, key) <= options.tolerance;
  const clear = new Uint8Array(count);
  if (options.enclosed) {
    for (let i = 0; i < count; i += 1) if (near(i)) clear[i] = 1;
  } else {
    const stack: number[] = [];
    const push = (index: number) => {
      if (index < 0 || index >= count || clear[index] || !near(index)) return;
      clear[index] = 1;
      stack.push(index);
    };
    for (let x = 0; x < width; x += 1) {
      push(x);
      push((height - 1) * width + x);
    }
    for (let y = 0; y < height; y += 1) {
      push(y * width);
      push(y * width + width - 1);
    }
    while (stack.length > 0) {
      const index = stack.pop();
      if (index === undefined) break;
      const x = index % width;
      if (x > 0) push(index - 1);
      if (x + 1 < width) push(index + 1);
      if (index >= width) push(index - width);
      if (index + width < count) push(index + width);
    }
  }
  const out = new Uint8ClampedArray(data);
  const band = options.tolerance * 0.35;
  for (let i = 0; i < count; i += 1) {
    let alpha = out[i * 4 + 3] ?? 255;
    if (clear[i]) alpha = 0;
    else {
      const x = i % width;
      const y = Math.floor(i / width);
      const beside = (x > 0 && clear[i - 1]) || (x + 1 < width && clear[i + 1]) || (y > 0 && clear[i - width]) || (y + 1 < height && clear[i + width]);
      const dist = distance(labs[i] ?? key, key);
      if (beside && dist < options.tolerance + band) alpha = clampByte((alpha * (dist - options.tolerance)) / Math.max(band, 0.0001));
    }
    out[i * 4 + 3] = alpha;
  }
  // Defringe: a light pixel sitting on the cut edge loses the pale halo.
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const alpha = out[i * 4 + 3] ?? 0;
      if (alpha === 0) continue;
      const touchesClear = [i - 1, i + 1, i - width, i + width].some((n) => (out[n * 4 + 3] ?? 0) === 0);
      const lab = labs[i];
      if (touchesClear && lab && lab[0] > 0.85) out[i * 4 + 3] = clampByte(alpha * 0.25);
    }
  }
  return { width, height, data: out };
}

/** A picture is flat when the corners and most edge pixels are close to one colour. */
export function isFlatGraphic(source: Raster, tolerance = 0.08): boolean {
  const { width, height, data } = source;
  if (width < 2 || height < 2) return true;
  const key = colourAt(data, 0);
  let close = 0;
  let seen = 0;
  for (let x = 0; x < width; x += 1) {
    seen += 2;
    if (distance(colourAt(data, x * 4), key) <= tolerance) close += 1;
    if (distance(colourAt(data, ((height - 1) * width + x) * 4), key) <= tolerance) close += 1;
  }
  return close / seen > 0.8;
}

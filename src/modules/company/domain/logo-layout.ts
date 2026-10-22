import {
  LOGO_AREA_MM,
  LOGO_HEIGHT_MM,
  defaultLogoPlacement,
  type LogoCrop,
  type LogoPlacement,
} from "./model";

/**
 * Keeps a logo inside the logo area: height within the allowed sizes, whole millimetres, the full
 * height above the bottom edge and the full width left of the right edge. `aspect` is width / height.
 */
export function clampPlacement(
  placement: LogoPlacement,
  aspect: number,
): LogoPlacement {
  const heightMm = Math.round(
    Math.min(
      LOGO_HEIGHT_MM.max,
      Math.max(LOGO_HEIGHT_MM.min, placement.heightMm),
    ),
  );
  const widthMm = Math.min(
    LOGO_AREA_MM.width,
    heightMm * (aspect > 0 ? aspect : 1),
  );
  const xMm = Math.round(
    Math.min(
      Math.max(0, placement.xMm),
      Math.max(0, LOGO_AREA_MM.width - widthMm),
    ),
  );
  const yMm = Math.round(
    Math.min(Math.max(0, placement.yMm), LOGO_AREA_MM.height - heightMm),
  );
  return { xMm, yMm, heightMm };
}

/** The placement a logo has now: its saved one, or the standard stacked position. */
export function placementOrDefault(
  placement: LogoPlacement | null,
  index: number,
  heightMm: number,
): LogoPlacement {
  return placement ?? defaultLogoPlacement(index, heightMm);
}

/** The crop as a pixel rectangle of an image of the given size. Always at least 1 x 1 px. */
export function cropRect(
  width: number,
  height: number,
  crop: LogoCrop | null,
): { x: number; y: number; width: number; height: number } {
  if (!crop) return { x: 0, y: 0, width, height };
  const x = Math.round((width * crop.left) / 100);
  const y = Math.round((height * crop.top) / 100);
  const w = Math.max(
    1,
    Math.round((width * (100 - crop.left - crop.right)) / 100),
  );
  const h = Math.max(
    1,
    Math.round((height * (100 - crop.top - crop.bottom)) / 100),
  );
  return {
    x,
    y,
    width: Math.min(w, width - x),
    height: Math.min(h, height - y),
  };
}

/** Largest side of a cropped logo, so the saved image stays well under the size limit. */
export const MAX_CROPPED_SIDE_PX = 1200;

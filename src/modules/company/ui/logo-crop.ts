import type { CompanyLogo } from "../domain/logo";
import { MAX_CROPPED_SIDE_PX, cropRect } from "../domain/logo-layout";
import type { LogoCrop } from "../domain/model";

/** Crops an image in the browser and returns it as a PNG logo. The original is never changed. */
export type LogoCropper = (
  source: CompanyLogo,
  crop: LogoCrop,
) => Promise<CompanyLogo>;

export const canvasCropper: LogoCropper = async (source, crop) => {
  const image = new Image();
  image.src = `data:${source.mediaType};base64,${source.dataBase64}`;
  await image.decode();
  const rect = cropRect(image.naturalWidth, image.naturalHeight, crop);
  const scale = Math.min(
    1,
    MAX_CROPPED_SIDE_PX / Math.max(rect.width, rect.height),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(rect.width * scale));
  canvas.height = Math.max(1, Math.round(rect.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas unavailable");
  context.drawImage(
    image,
    rect.x,
    rect.y,
    rect.width,
    rect.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const url = canvas.toDataURL("image/png");
  return {
    mediaType: "image/png",
    dataBase64: url.slice(url.indexOf("base64,") + "base64,".length),
  };
};

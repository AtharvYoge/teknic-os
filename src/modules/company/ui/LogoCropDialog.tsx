import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import type { CompanyLogo } from "../domain/logo";
import type { LogoCrop } from "../domain/model";
import type { LogoCropper } from "./logo-crop";

const NO_CROP: LogoCrop = { left: 0, top: 0, right: 0, bottom: 0 };
const SIDES = ["left", "top", "right", "bottom"] as const;

/**
 * Trims the uploaded original from each side and shows the result as it will print. "Zoom" trims all
 * sides evenly. Apply crops a copy; the original is kept so the logo can be cropped again later.
 */
export function LogoCropDialog({
  title,
  source,
  initial,
  cropper,
  onApply,
  onCancel,
}: {
  title: string;
  source: CompanyLogo;
  initial: LogoCrop | null;
  cropper: LogoCropper;
  onApply: (logo: CompanyLogo, crop: LogoCrop | null) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [crop, setCrop] = useState<LogoCrop>(initial ?? NO_CROP);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const url = `data:${source.mediaType};base64,${source.dataBase64}`;
  const keptW = 100 - crop.left - crop.right;
  const keptH = 100 - crop.top - crop.bottom;
  const zoom = Math.min(crop.left, crop.top, crop.right, crop.bottom);

  const set = (side: (typeof SIDES)[number], value: number) => {
    const next = { ...crop, [side]: value };
    if (next.left + next.right >= 95 || next.top + next.bottom >= 95) return;
    setCrop(next);
  };
  const apply = async () => {
    const empty = SIDES.every((side) => crop[side] === 0);
    if (empty) {
      onApply(source, null);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      onApply(await cropper(source, crop), crop);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-label={title}
      className="mt-3 rounded-md border border-zinc-300 bg-zinc-50 p-3"
    >
      <p className="mb-2 font-medium text-zinc-900">{title}</p>
      <div className="flex flex-wrap items-start gap-4">
        <div className="relative h-40 w-64 overflow-hidden rounded border border-zinc-200 bg-white">
          <img
            src={url}
            alt=""
            className="h-full w-full object-contain opacity-30"
          />
          <div
            aria-hidden
            className="absolute inset-0 bg-no-repeat"
            style={{
              backgroundImage: `url("${url}")`,
              backgroundSize: "contain",
              backgroundPosition: "center",
              clipPath: `inset(${String(crop.top)}% ${String(crop.right)}% ${String(crop.bottom)}% ${String(crop.left)}%)`,
            }}
          />
        </div>
        <div className="grid min-w-56 grid-cols-[6rem_1fr_3rem] items-center gap-x-2 gap-y-1">
          <label htmlFor="logo-crop-zoom">{t("company.fields.cropZoom")}</label>
          <input
            id="logo-crop-zoom"
            type="range"
            min={0}
            max={45}
            step={1}
            value={zoom}
            onChange={(event) => {
              const value = Number(event.target.value);
              setCrop({ left: value, top: value, right: value, bottom: value });
            }}
          />
          <span className="tabular-nums">{100 - 2 * zoom}%</span>
          {SIDES.map((side) => (
            <div key={side} className="contents">
              <label htmlFor={`logo-crop-${side}`}>
                {t(`company.fields.crop.${side}`)}
              </label>
              <input
                id={`logo-crop-${side}`}
                type="range"
                min={0}
                max={90}
                step={1}
                value={crop[side]}
                onChange={(event) => {
                  set(side, Number(event.target.value));
                }}
              />
              <span className="tabular-nums">{crop[side]}%</span>
            </div>
          ))}
          <span className="col-span-3 text-zinc-500">
            {t("company.fields.cropKept", { width: keptW, height: keptH })}
          </span>
        </div>
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-red-700">
          {t("company.fields.cropFailed")}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void apply()}>
          {t("company.fields.cropApply")}
        </Button>
        <Button
          disabled={busy}
          onClick={() => {
            setCrop(NO_CROP);
          }}
        >
          {t("company.fields.cropReset")}
        </Button>
        <Button disabled={busy} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

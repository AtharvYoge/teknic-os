import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import type { CompanyLogo } from "../domain/logo";
import { clampPlacement, placementOrDefault } from "../domain/logo-layout";
import { LOGO_AREA_MM, type LogoPlacement } from "../domain/model";

/** Screen pixels per millimetre of the preview. */
const SCALE = 4;

export interface LayoutLogo {
  slot: "en" | "mr";
  logo: CompanyLogo;
  placement: LogoPlacement | null;
}

interface Drag {
  slot: "en" | "mr";
  mode: "move" | "resize";
  startX: number;
  startY: number;
  from: LogoPlacement;
}

/**
 * The logo area of the document header (70 x 40 mm), drawn to scale. Each logo can be dragged to a
 * new position, resized from its corner handle, or moved with the arrow keys (+ and - resize).
 * Everything is clamped to the area, which the PDF keeps left of the company name and address.
 */
export function LogoLayoutEditor({
  logos,
  heightMm,
  onChange,
  onReset,
}: {
  logos: readonly LayoutLogo[];
  heightMm: number;
  onChange: (slot: "en" | "mr", placement: LogoPlacement) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const [aspects, setAspects] = useState<Partial<Record<"en" | "mr", number>>>(
    {},
  );
  const drag = useRef<Drag | null>(null);
  const aspectsRef = useRef(aspects);
  useEffect(() => {
    aspectsRef.current = aspects;
  }, [aspects]);

  const current = (item: LayoutLogo, index: number) =>
    placementOrDefault(item.placement, index, heightMm);
  const apply = (slot: "en" | "mr", next: LogoPlacement) => {
    onChange(slot, clampPlacement(next, aspectsRef.current[slot] ?? 1));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active) return;
    const dx = (event.clientX - active.startX) / SCALE;
    const dy = (event.clientY - active.startY) / SCALE;
    if (active.mode === "move")
      apply(active.slot, {
        ...active.from,
        xMm: active.from.xMm + dx,
        yMm: active.from.yMm + dy,
      });
    else
      apply(active.slot, {
        ...active.from,
        heightMm: active.from.heightMm + dy,
      });
  };
  const start = (
    event: PointerEvent<HTMLElement>,
    slot: "en" | "mr",
    mode: Drag["mode"],
    from: LogoPlacement,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    drag.current = {
      slot,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      from,
    };
  };
  const onKey = (
    event: KeyboardEvent<HTMLElement>,
    slot: "en" | "mr",
    from: LogoPlacement,
  ) => {
    const moves: Record<string, Partial<LogoPlacement>> = {
      ArrowLeft: { xMm: from.xMm - 1 },
      ArrowRight: { xMm: from.xMm + 1 },
      ArrowUp: { yMm: from.yMm - 1 },
      ArrowDown: { yMm: from.yMm + 1 },
      "+": { heightMm: from.heightMm + 1 },
      "=": { heightMm: from.heightMm + 1 },
      "-": { heightMm: from.heightMm - 1 },
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    apply(slot, { ...from, ...move });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start gap-3">
        <div
          role="group"
          aria-label={t("company.fields.logoLayout")}
          data-testid="logo-area"
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerLeave={() => {
            drag.current = null;
          }}
          className="relative shrink-0 touch-none rounded border border-dashed border-zinc-400 bg-white"
          style={{
            width: LOGO_AREA_MM.width * SCALE,
            height: LOGO_AREA_MM.height * SCALE,
          }}
        >
          {logos.map((item, index) => {
            const at = current(item, index);
            const label = t(
              item.slot === "en"
                ? "company.fields.logoPreview"
                : "company.fields.logoMrPreview",
            );
            return (
              <div
                key={item.slot}
                role="button"
                tabIndex={0}
                aria-label={t("company.fields.logoPosition", {
                  name: label,
                  x: at.xMm,
                  y: at.yMm,
                  height: at.heightMm,
                })}
                data-testid={`logo-${item.slot}`}
                onPointerDown={(event) => {
                  start(event, item.slot, "move", at);
                }}
                onKeyDown={(event) => {
                  onKey(event, item.slot, at);
                }}
                className="absolute cursor-move outline-brand-600 focus-visible:outline-2"
                style={{
                  left: at.xMm * SCALE,
                  top: at.yMm * SCALE,
                  height: at.heightMm * SCALE,
                }}
              >
                <img
                  src={`data:${item.logo.mediaType};base64,${item.logo.dataBase64}`}
                  alt=""
                  draggable={false}
                  onLoad={(event) => {
                    const image = event.currentTarget;
                    if (image.naturalHeight > 0) {
                      const ratio = image.naturalWidth / image.naturalHeight;
                      setAspects((value) => ({ ...value, [item.slot]: ratio }));
                    }
                  }}
                  className="h-full w-auto select-none"
                  style={{ maxWidth: LOGO_AREA_MM.width * SCALE }}
                />
                <span
                  aria-hidden
                  onPointerDown={(event) => {
                    start(event, item.slot, "resize", at);
                  }}
                  className="absolute -right-1 -bottom-1 h-3 w-3 cursor-nwse-resize rounded-sm border border-white bg-brand-600"
                />
              </div>
            );
          })}
        </div>
        <div className="flex flex-col gap-1 pt-1 text-[12px] text-zinc-400">
          <span className="h-2 w-28 rounded bg-zinc-300" />
          <span className="h-2 w-40 rounded bg-zinc-200" />
          <span className="h-2 w-36 rounded bg-zinc-200" />
          <span>{t("company.fields.logoLayoutText")}</span>
        </div>
      </div>
      <p className="text-zinc-500">{t("company.fields.logoLayoutHint")}</p>
      <div>
        <Button onClick={onReset}>{t("company.fields.logoLayoutReset")}</Button>
      </div>
    </div>
  );
}

import { memo } from "react";

export const RULER_PX = 20;

/** Millimetre step between ticks so that they stay at least 6 px apart. */
export function tickStep(scale: number): number {
  for (const step of [1, 2, 5, 10, 20, 50]) if (step * scale >= 6) return step;
  return 100;
}

/**
 * A ruler along the top (horizontal) or the left (vertical) edge of the canvas, in millimetres
 * from the page's top-left corner. `origin` is where the page starts within the ruler (pixels);
 * `highlight` marks the selection's extent.
 */
export const Ruler = memo(function Ruler({
  vertical,
  origin,
  scale,
  length,
  pageMm,
  highlight,
}: {
  vertical: boolean;
  origin: number;
  scale: number;
  length: number;
  pageMm: number;
  highlight: [number, number] | null;
}) {
  const step = tickStep(scale);
  const major = step * (step === 1 || step === 2 ? 5 : 2);
  const label = major < 10 ? 10 : major;
  const first = Math.max(0, Math.floor(-origin / scale / step) * step);
  const last = Math.min(pageMm, Math.ceil((length - origin) / scale / step) * step);
  const ticks: { mm: number; size: number; text: string | null }[] = [];
  for (let mm = first; mm <= last; mm += step) {
    const isLabel = mm % label === 0;
    ticks.push({ mm, size: isLabel ? RULER_PX : mm % major === 0 ? RULER_PX / 2 : RULER_PX / 4, text: isLabel ? String(mm) : null });
  }
  const at = (mm: number) => origin + mm * scale;
  return (
    <svg
      aria-hidden
      className="absolute bg-zinc-100 text-zinc-500"
      style={vertical ? { left: 0, top: RULER_PX, width: RULER_PX, height: length } : { left: RULER_PX, top: 0, width: length, height: RULER_PX }}
      width={vertical ? RULER_PX : length}
      height={vertical ? length : RULER_PX}
    >
      {highlight && (
        <rect
          className="fill-sky-200"
          {...(vertical
            ? { x: 0, y: at(highlight[0]), width: RULER_PX, height: Math.max(1, (highlight[1] - highlight[0]) * scale) }
            : { x: at(highlight[0]), y: 0, width: Math.max(1, (highlight[1] - highlight[0]) * scale), height: RULER_PX })}
        />
      )}
      {ticks.map((tick) =>
        vertical ? (
          <g key={tick.mm}>
            <line x1={RULER_PX - tick.size} x2={RULER_PX} y1={at(tick.mm)} y2={at(tick.mm)} stroke="currentColor" strokeWidth={1} />
            {tick.text && (
              <text x={2} y={at(tick.mm) + 9} fontSize={8} fill="currentColor">
                {tick.text}
              </text>
            )}
          </g>
        ) : (
          <g key={tick.mm}>
            <line x1={at(tick.mm)} x2={at(tick.mm)} y1={RULER_PX - tick.size} y2={RULER_PX} stroke="currentColor" strokeWidth={1} />
            {tick.text && (
              <text x={at(tick.mm) + 2} y={9} fontSize={8} fill="currentColor">
                {tick.text}
              </text>
            )}
          </g>
        ),
      )}
    </svg>
  );
});

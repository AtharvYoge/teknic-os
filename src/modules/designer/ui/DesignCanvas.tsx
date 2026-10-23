import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import { PAGE_HEIGHT_MM, PAGE_WIDTH_MM, isDesignType, type DesignElement } from "../domain/design";
import { NUDGE_MM, NUDGE_SHIFT_MM, type Editor, type EditorState, type Refusal } from "../editor/editor";
import { isThin } from "../editor/elements";
import { PX_PER_MM, clampDelta, clampZoom, elementBounds, rectOf, spanning, union, type Point, type Rect } from "../editor/geometry";
import { dataUrl, dropTargetAt, isImageLike } from "../editor/images";
import { guidesFor, snapAxis, snapContext, snapMove, type Gap, type Guide, type SnapContext } from "../editor/snapping";
import { HANDLES, handleVector, resizeGroup, resizeRect, rotationFor, type Handle } from "../editor/transform";
import { ElementView, type CanvasCompany } from "./ElementView";
import { RULER_PX, Ruler } from "./Rulers";

export interface CanvasHandle {
  /** Zoom so the whole page fits, and centre it. */
  fit(): void;
  /** Zoom keeping the middle of the view where it is. */
  zoomTo(zoom: number): void;
  /** The page point (mm) under a window point, or null when it is outside the canvas view. */
  pageAt(clientX: number, clientY: number): Point | null;
  /** The page point in the middle of the view. */
  centre(): Point;
  focus(): void;
}

export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export const nextZoom = (zoom: number, direction: 1 | -1): number => {
  const steps = direction > 0 ? ZOOM_STEPS : [...ZOOM_STEPS].reverse();
  return steps.find((s) => (direction > 0 ? s > zoom + 0.001 : s < zoom - 0.001)) ?? zoom;
};

/** Pixels of padding around the page inside the scroll area. */
const PAD = 48;
/** Snapping reaches this many screen pixels. */
const SNAP_PX = 6;

type Gesture =
  | { kind: "move"; key: string; from: Point; rects: Record<string, Rect>; box: Rect; ctx: SnapContext }
  | { kind: "resize"; key: string; handle: Handle; rects: Record<string, Rect>; box: Rect; single: DesignElement | null; ctx: SnapContext }
  | { kind: "rotate"; key: string; id: string; box: Rect }
  | { kind: "marquee"; from: Point; to: Point; additive: boolean }
  | { kind: "pan"; x: number; y: number; left: number; top: number };

/** jsdom has no pointer capture. */
function capturePointer(element: HTMLElement, pointerId: number, on: boolean) {
  if (!("setPointerCapture" in element)) return;
  if (on) element.setPointerCapture(pointerId);
  else if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
}

const CURSORS: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };

export function DesignCanvas({
  ref,
  editor,
  state,
  zoom,
  onZoom,
  grid,
  snapping,
  company,
  dropHint,
  onFiles,
  onRefused,
}: {
  ref?: Ref<CanvasHandle>;
  editor: Editor;
  state: EditorState;
  zoom: number;
  onZoom: (zoom: number) => void;
  grid: boolean;
  snapping: boolean;
  company: CanvasCompany;
  /** A page point an image is being dragged over (mm), to highlight where it would go. */
  dropHint: Point | null;
  /** Image files dropped or pasted onto the canvas; `at` is null for a paste. */
  onFiles: (files: File[], at: Point | null) => void;
  onRefused: (refused: { id: string; reason: Refusal }[]) => void;
}) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const artboard = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const gestureSeq = useRef(0);
  const anchor = useRef<{ mm: Point; x: number; y: number } | null>(null);
  const space = useRef(false);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [htmlDrop, setHtmlDrop] = useState<Point | null>(null);
  const [view, setView] = useState({ originX: PAD, originY: PAD, width: 800, height: 600 });
  const scale = zoom * PX_PER_MM;
  const design = state.design;
  const elements = state.surface === "continuation" ? design.continuation.elements : design.firstPage.elements;
  const pageDesign = { ...design, firstPage: { elements } };
  const readOnly = state.readOnly;

  const pageAtClient = useCallback(
    (clientX: number, clientY: number): Point => {
      const rect = artboard.current?.getBoundingClientRect();
      return { x: (clientX - (rect?.left ?? 0)) / scale, y: (clientY - (rect?.top ?? 0)) / scale };
    },
    [scale],
  );

  const syncView = useCallback(() => {
    const vp = viewport.current?.getBoundingClientRect();
    const ab = artboard.current?.getBoundingClientRect();
    if (!vp || !ab) return;
    setView((v) => {
      const next = { originX: ab.left - vp.left, originY: ab.top - vp.top, width: vp.width, height: vp.height };
      return next.originX === v.originX && next.originY === v.originY && next.width === v.width && next.height === v.height ? v : next;
    });
  }, []);

  const keepAnchor = useCallback(
    (z: number, mm: Point, x: number, y: number) => {
      anchor.current = { mm, x, y };
      onZoom(clampZoom(z));
    },
    [onZoom],
  );

  const viewCentre = useCallback((): { x: number; y: number } => {
    const vp = viewport.current?.getBoundingClientRect();
    return { x: (vp?.left ?? 0) + (vp?.width ?? 0) / 2, y: (vp?.top ?? 0) + (vp?.height ?? 0) / 2 };
  }, []);

  const fit = useCallback(() => {
    const vp = viewport.current;
    if (!vp || vp.clientWidth === 0) return;
    const z = Math.min((vp.clientWidth - 2 * PAD) / (PAGE_WIDTH_MM * PX_PER_MM), (vp.clientHeight - 2 * PAD) / (PAGE_HEIGHT_MM * PX_PER_MM));
    const c = viewCentre();
    keepAnchor(z, { x: PAGE_WIDTH_MM / 2, y: PAGE_HEIGHT_MM / 2 }, c.x, c.y);
  }, [keepAnchor, viewCentre]);

  const zoomTo = useCallback(
    (z: number) => {
      const c = viewCentre();
      keepAnchor(z, pageAtClient(c.x, c.y), c.x, c.y);
    },
    [keepAnchor, pageAtClient, viewCentre],
  );

  useImperativeHandle(
    ref,
    () => ({
      fit,
      zoomTo,
      pageAt(clientX, clientY) {
        const vp = viewport.current?.getBoundingClientRect();
        if (!vp || clientX < vp.left || clientX > vp.right || clientY < vp.top || clientY > vp.bottom) return null;
        return pageAtClient(clientX, clientY);
      },
      centre() {
        const c = viewCentre();
        const p = pageAtClient(c.x, c.y);
        return { x: Math.min(PAGE_WIDTH_MM, Math.max(0, p.x)), y: Math.min(PAGE_HEIGHT_MM, Math.max(0, p.y)) };
      },
      focus() {
        viewport.current?.focus();
      },
    }),
    [fit, zoomTo, pageAtClient, viewCentre],
  );

  // After a zoom, scroll so the anchored page point is back under the pointer (or the centre).
  useLayoutEffect(() => {
    const a = anchor.current;
    const vp = viewport.current;
    const ab = artboard.current?.getBoundingClientRect();
    if (a && vp && ab) {
      vp.scrollLeft += ab.left + a.mm.x * scale - a.x;
      vp.scrollTop += ab.top + a.mm.y * scale - a.y;
    }
    anchor.current = null;
    syncView();
  }, [scale, syncView]);

  useEffect(() => {
    const vp = viewport.current;
    if (!vp) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      keepAnchor(zoom * Math.exp(-event.deltaY / 500), pageAtClient(event.clientX, event.clientY), event.clientX, event.clientY);
    };
    vp.addEventListener("wheel", wheel, { passive: false });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncView);
    observer?.observe(vp);
    return () => {
      vp.removeEventListener("wheel", wheel);
      observer?.disconnect();
    };
  }, [keepAnchor, pageAtClient, syncView, zoom]);

  const selectedIds = new Set(state.selection);
  const selected = elements.filter((e) => selectedIds.has(e.id));
  const movable = selected.filter((e) => !e.locked);
  const threshold = SNAP_PX / scale;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const vp = viewport.current;
    if (!vp) return;
    vp.focus({ preventScroll: true });
    if (event.button === 1 || (event.button === 0 && space.current)) {
      event.preventDefault();
      gesture.current = { kind: "pan", x: event.clientX, y: event.clientY, left: vp.scrollLeft, top: vp.scrollTop };
      capturePointer(vp, event.pointerId, true);
      return;
    }
    if (event.button !== 0) return;
    const p = pageAtClient(event.clientX, event.clientY);
    const target = event.target instanceof Element ? event.target.closest("[data-handle],[data-rotate],[data-element-id]") : null;
    const handle = target?.getAttribute("data-handle") as Handle | null | undefined;
    gestureSeq.current += 1;
    const key = `gesture:${String(gestureSeq.current)}`;
    const rectsOf = (list: readonly DesignElement[]) => Object.fromEntries(list.map((e) => [e.id, rectOf(e)]));
    if (!readOnly && handle && movable.length > 0) {
      const single = movable.length === 1 && selected.length === 1 ? (movable[0] ?? null) : null;
      const box = single ? rectOf(single) : (union(movable.map(rectOf)) ?? rectOf(movable[0] as DesignElement));
      gesture.current = { kind: "resize", key, handle, rects: rectsOf(movable), box, single, ctx: snapContext(pageDesign, new Set(movable.map((e) => e.id))) };
    } else if (!readOnly && target?.hasAttribute("data-rotate") && movable.length === 1 && movable[0]) {
      gesture.current = { kind: "rotate", key, id: movable[0].id, box: rectOf(movable[0]) };
    } else if (target?.hasAttribute("data-element-id")) {
      const id = target.getAttribute("data-element-id") ?? "";
      if (event.shiftKey) {
        editor.select([id], "toggle");
        return;
      }
      if (!selectedIds.has(id)) editor.select([id]);
      const now = editor.getState();
      const ids = new Set(now.selection);
      const live = now.surface === "continuation" ? now.design.continuation.elements : now.design.firstPage.elements;
      const moving = live.filter((e) => ids.has(e.id) && !e.locked);
      if (readOnly || moving.length === 0) return;
      const box = union(moving.map(elementBounds)) ?? rectOf(moving[0] as DesignElement);
      gesture.current = { kind: "move", key, from: p, rects: rectsOf(moving), box, ctx: snapContext({ ...now.design, firstPage: { elements: live } }, ids) };
    } else {
      if (!event.shiftKey) editor.clearSelection();
      gesture.current = { kind: "marquee", from: p, to: p, additive: event.shiftKey };
    }
    capturePointer(vp, event.pointerId, true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pan") {
      const vp = viewport.current;
      if (vp) {
        vp.scrollLeft = g.left - (event.clientX - g.x);
        vp.scrollTop = g.top - (event.clientY - g.y);
      }
      return;
    }
    let p = pageAtClient(event.clientX, event.clientY);
    const snap = snapping && !event.altKey;
    if (g.kind === "marquee") {
      g.to = p;
      setMarquee(spanning(g.from, p));
      return;
    }
    if (g.kind === "move") {
      let d = { x: p.x - g.from.x, y: p.y - g.from.y };
      if (snap) {
        const r = snapMove({ ...g.box, x: g.box.x + d.x, y: g.box.y + d.y }, g.ctx, threshold);
        d = { x: d.x + r.dx, y: d.y + r.dy };
        setGuides(r.guides);
        setGaps(r.gaps);
      }
      d = clampDelta(Object.values(g.rects), d.x, d.y);
      editor.setRects(Object.fromEntries(Object.entries(g.rects).map(([id, r]) => [id, { ...r, x: r.x + d.x, y: r.y + d.y }])), g.key);
      return;
    }
    if (g.kind === "rotate") {
      editor.rotate(g.id, rotationFor(g.box, p, event.shiftKey), g.key);
      return;
    }
    const rotation = g.single?.rotationDeg ?? 0;
    if (snap && rotation === 0) {
      const { hx, hy } = handleVector(g.handle);
      p = { x: p.x + (hx ? (snapAxis([p.x], g.ctx.xs, threshold) ?? 0) : 0), y: p.y + (hy ? (snapAxis([p.y], g.ctx.ys, threshold) ?? 0) : 0) };
    }
    if (g.single) {
      const keepAspect = isImageLike(g.single) ? !event.shiftKey : event.shiftKey;
      const r = resizeRect(g.box, rotation, g.handle, p, { keepAspect, thin: isThin(g.single) });
      editor.setRects({ [g.single.id]: r }, g.key);
      if (snap && rotation === 0) setGuides(guidesFor(r, g.ctx));
    } else {
      editor.setRects(resizeGroup(g.box, g.rects, g.handle, p, event.shiftKey), g.key);
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (viewport.current) capturePointer(viewport.current, event.pointerId, false);
    if (g?.kind === "marquee") {
      const r = spanning(g.from, g.to);
      if (r.w > 0.5 || r.h > 0.5) editor.selectIn(r, g.additive);
    }
    setMarquee(null);
    setGuides([]);
    setGaps([]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const mod = event.ctrlKey || event.metaKey;
    const k = event.key.toLowerCase();
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (event.key === " ") {
      space.current = true;
      handled();
      return;
    }
    if (mod && k === "z" && !event.shiftKey) editor.undo();
    else if (mod && (k === "y" || (k === "z" && event.shiftKey))) editor.redo();
    else if (mod && k === "c") editor.copy();
    else if (mod && k === "x") onRefused(editor.cut().refused);
    else if (mod && k === "d") editor.duplicate();
    else if (mod && k === "a") editor.selectAll();
    else if (mod && (k === "=" || k === "+")) zoomTo(nextZoom(zoom, 1));
    else if (mod && k === "-") zoomTo(nextZoom(zoom, -1));
    else if (mod && k === "0") fit();
    else if (mod && k === "1") zoomTo(1);
    else if (!mod && (event.key === "Delete" || event.key === "Backspace")) onRefused(editor.deleteSelection().refused);
    else if (!mod && event.key === "Escape") editor.clearSelection();
    else if (!mod && event.key.startsWith("Arrow")) {
      const step = event.shiftKey ? NUDGE_SHIFT_MM : NUDGE_MM;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      editor.nudge(dx, dy);
    } else return;
    handled();
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    event.preventDefault();
    if (files.length > 0) onFiles(files, null);
    else editor.paste();
  };

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes("Files");
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || !hasFiles(event)) return;
    event.preventDefault();
    setHtmlDrop(pageAtClient(event.clientX, event.clientY));
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setHtmlDrop(null);
    if (readOnly || !hasFiles(event)) return;
    event.preventDefault();
    onFiles(Array.from(event.dataTransfer.files), pageAtClient(event.clientX, event.clientY));
  };

  const hint = dropHint ?? htmlDrop;
  const hintTarget = hint ? dropTargetAt(design, hint) : null;
  const hintId = hintTarget && hintTarget.kind !== "page" ? hintTarget.id : null;
  const assetUrl = useCallback(
    (sha: string) => {
      const a = state.assets[sha];
      return a ? dataUrl(a) : null;
    },
    [state.assets],
  );
  const selectionBox = union(selected.map(elementBounds));
  const single = selected.length === 1 ? selected[0] : undefined;
  const margins = design.page.marginsMm;
  const [W, H] = [PAGE_WIDTH_MM * scale, PAGE_HEIGHT_MM * scale];
  const showHandles = !readOnly && movable.length > 0 && (selected.length > 1 || (single !== undefined && !single.locked));

  const handleSquares = (w: number, h: number) =>
    HANDLES.map((handle) => {
      const { hx, hy } = handleVector(handle);
      return (
        <div
          key={handle}
          data-handle={handle}
          className="pointer-events-auto absolute h-2 w-2 border border-sky-600 bg-white"
          style={{ left: ((hx + 1) / 2) * w - 4, top: ((hy + 1) / 2) * h - 4, cursor: CURSORS[handle] }}
        />
      );
    });

  return (
    <div className="relative h-full min-h-[480px] overflow-hidden rounded border border-zinc-300 bg-zinc-200">
      <Ruler vertical={false} origin={view.originX - RULER_PX} scale={scale} length={Math.max(0, view.width)} pageMm={PAGE_WIDTH_MM} highlight={selectionBox ? [selectionBox.x, selectionBox.x + selectionBox.w] : null} />
      <Ruler vertical origin={view.originY - RULER_PX} scale={scale} length={Math.max(0, view.height)} pageMm={PAGE_HEIGHT_MM} highlight={selectionBox ? [selectionBox.y, selectionBox.y + selectionBox.h] : null} />
      <div className="absolute left-0 top-0 bg-zinc-100" style={{ width: RULER_PX, height: RULER_PX }} />
      <div
        ref={viewport}
        role="application"
        aria-label={t("designer.canvas.label")}
        aria-roledescription={t("designer.canvas.page")}
        tabIndex={0}
        data-testid="designer-viewport"
        className="absolute overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        style={{ left: RULER_PX, top: RULER_PX, right: 0, bottom: 0, touchAction: "none" }}
        onScroll={syncView}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          if (event.key === " ") space.current = false;
        }}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDragLeave={() => {
          setHtmlDrop(null);
        }}
        onDrop={onDrop}
      >
        <div className="flex items-center justify-center" style={{ minWidth: "100%", minHeight: "100%", width: W + 2 * PAD, height: H + 2 * PAD }}>
          <div ref={artboard} data-testid="designer-artboard" className="relative shrink-0 bg-white shadow-md" style={{ width: W, height: H }}>
            {grid && (
              <div
                aria-hidden
                data-testid="designer-grid"
                className="pointer-events-none absolute inset-0"
                style={{
                  backgroundImage:
                    "linear-gradient(to right, rgba(14,116,144,0.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(14,116,144,0.12) 1px, transparent 1px)",
                  backgroundSize: `${String(5 * scale)}px ${String(5 * scale)}px`,
                }}
              />
            )}
            <div
              aria-hidden
              className="pointer-events-none absolute border border-dashed border-fuchsia-300"
              style={{ left: margins.left * scale, top: margins.top * scale, width: (PAGE_WIDTH_MM - margins.left - margins.right) * scale, height: (PAGE_HEIGHT_MM - margins.top - margins.bottom) * scale }}
            />
            {elements.map((e) =>
              e.hidden ? null : <ElementView key={e.id} element={e} scale={scale} brand={design.brand} company={company} assetUrl={assetUrl} dropTarget={e.id === hintId} />,
            )}
            <div aria-hidden className="pointer-events-none absolute inset-0">
              {selected.map((e) => (
                <div
                  key={e.id}
                  className={`absolute border ${e.locked ? "border-amber-500" : "border-sky-600"}`}
                  style={{ left: e.xMm * scale, top: e.yMm * scale, width: e.wMm * scale, height: e.hMm * scale, transform: e.rotationDeg ? `rotate(${String(e.rotationDeg)}deg)` : undefined }}
                >
                  {e.locked && <span className="absolute -top-4 left-0 rounded bg-amber-500 px-1 text-[10px] text-white">{t("designer.canvas.locked")}</span>}
                </div>
              ))}
              {showHandles && single && !single.locked && (
                <div
                  className="absolute"
                  style={{ left: single.xMm * scale, top: single.yMm * scale, width: single.wMm * scale, height: single.hMm * scale, transform: single.rotationDeg ? `rotate(${String(single.rotationDeg)}deg)` : undefined }}
                >
                  {handleSquares(single.wMm * scale, single.hMm * scale)}
                  {isDesignType(single.type) && (
                    <div data-rotate className="pointer-events-auto absolute h-3 w-3 cursor-grab rounded-full border border-sky-600 bg-white" style={{ left: (single.wMm * scale) / 2 - 6, top: -24 }} />
                  )}
                </div>
              )}
              {showHandles && selected.length > 1 && selectionBox && (
                <div className="absolute border border-dashed border-sky-500" style={{ left: selectionBox.x * scale, top: selectionBox.y * scale, width: selectionBox.w * scale, height: selectionBox.h * scale }}>
                  {handleSquares(selectionBox.w * scale, selectionBox.h * scale)}
                </div>
              )}
              {guides.map((g, i) =>
                g.axis === "x" ? (
                  <div key={i} className="absolute bg-fuchsia-500" style={{ left: g.at * scale, top: g.from * scale, width: 1, height: (g.to - g.from) * scale }} />
                ) : (
                  <div key={i} className="absolute bg-fuchsia-500" style={{ top: g.at * scale, left: g.from * scale, height: 1, width: (g.to - g.from) * scale }} />
                ),
              )}
              {gaps.map((g, i) => {
                const len = (g.to - g.from) * scale;
                const style = g.axis === "x" ? { left: g.from * scale, top: g.at * scale, width: len, height: 1 } : { top: g.from * scale, left: g.at * scale, height: len, width: 1 };
                return (
                  <div key={`gap${String(i)}`} className="absolute bg-orange-500" style={style}>
                    <span className="absolute whitespace-nowrap rounded bg-orange-500 px-1 text-[10px] leading-4 text-white" style={g.axis === "x" ? { left: len / 2 - 12, top: -18 } : { top: len / 2 - 8, left: 4 }}>
                      {(g.to - g.from).toFixed(1)}
                    </span>
                  </div>
                );
              })}
              {marquee && (
                <div className="absolute border border-sky-500 bg-sky-400/10" style={{ left: marquee.x * scale, top: marquee.y * scale, width: marquee.w * scale, height: marquee.h * scale }} />
              )}
              {hint && hintTarget?.kind === "page" && hint.x >= 0 && hint.y >= 0 && hint.x <= PAGE_WIDTH_MM && hint.y <= PAGE_HEIGHT_MM && (
                <div className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-600" style={{ left: hint.x * scale, top: hint.y * scale }} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

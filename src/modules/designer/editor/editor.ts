import { TAX_INVOICE_REQUIRED, isDesignType, type Design, type DesignDocumentType, type DesignElement, type ElementType } from "../domain/design";
import { alignBoxes, applyHeaderLayout, distributeBoxes, restack, type AlignEdge, type DistributeAxis, type HeaderLayout, type StackOrder } from "./arrange";
import { createBlock, createElement, isThin, newId, type Addable } from "./elements";
import { clampDelta, clampToPage, elementBounds, intersects, normaliseAngle, rectOf, round, type Point, type Rect } from "./geometry";
import { commit, createHistory, redo, replacePresent, undo, type History } from "./history";
import { assetOf, dropTargetAt, isImageLike, isLogoSlot, placementFor, type DropTarget, type EditorAsset, type ImageMode } from "./images";
import { contentOf, normalise } from "./rich-text";
import type { RichText } from "../domain/design";

/**
 * The Document Designer editor: one design, its selection, undo history and the images it uses.
 * Every change goes through a command here, so the canvas, keyboard shortcuts and tests all drive
 * the same code. Only the first page is edited in Phase 2.
 */

export interface EditorSnapshot {
  design: Design;
  selection: readonly string[];
}

export interface EditorState extends EditorSnapshot {
  documentType: DesignDocumentType;
  assets: Readonly<Record<string, EditorAsset>>;
  canUndo: boolean;
  canRedo: boolean;
  /** Changed since it was loaded or saved. */
  dirty: boolean;
  readOnly: boolean;
  /** Which page list the canvas and commands edit. */
  surface: Surface;
}

export type Surface = "first" | "continuation";

export type SelectMode = "replace" | "add" | "toggle";

/** Why a command left an element alone. */
export type Refusal = "locked" | "required";

export interface Editor {
  getState: () => EditorState;
  subscribe: (listener: () => void) => () => void;
  /** Replaces the design (load, reset) and clears the history. */
  load(design: Design, assets?: readonly EditorAsset[]): void;
  /** The design was stored as `design` (the host may have clamped it). */
  markSaved(design: Design): void;
  setDocumentType(type: DesignDocumentType): void;

  select(ids: readonly string[], mode?: SelectMode): void;
  selectAll(): void;
  clearSelection(): void;
  /** Marquee: every visible element whose drawn box meets `rect`. */
  selectIn(rect: Rect, additive: boolean): void;

  /** Sets boxes by id (a drag or resize computes them from where it started). */
  setRects(rects: Readonly<Record<string, Rect>>, key?: string): void;
  moveSelection(dx: number, dy: number, key?: string): void;
  /** Arrow keys: 1 mm, or 10 mm with Shift. Consecutive nudges are one undo step. */
  nudge(dx: number, dy: number): void;
  /** Design elements only; data blocks never rotate. */
  rotate(id: string, degrees: number, key?: string): void;
  update(id: string, patch: Partial<Omit<DesignElement, "id" | "type">>, key?: string): void;
  deleteSelection(): { refused: { id: string; reason: Refusal }[] };

  copy(): number;
  cut(): { refused: { id: string; reason: Refusal }[] };
  paste(): string[];
  duplicate(): string[];
  hasClipboard(): boolean;

  add(type: Addable, at: Point, name: string, text?: string): string;
  addAsset(asset: EditorAsset): void;
  /** Drops an image at `at`: replaces a logo slot or image under it, or adds an image element. */
  dropImage(sha256: string, at: Point, mode: ImageMode, name: string): { target: DropTarget; id: string };
  /** Replaces the picture of an image element or logo slot; `null` puts a slot back to the company logo. */
  setAsset(id: string, sha256: string | null): void;
  setImageFit(id: string, fit: ImageMode): void;

  setSurface(surface: Surface): void;
  setRepeatHeader(on: boolean): void;
  /** Puts the selection in one group. Two or more elements. */
  group(): void;
  ungroup(): void;
  align(edge: AlignEdge): void;
  distribute(axis: DistributeAxis): void;
  reorder(order: StackOrder): void;
  /** Lock never blocks unlocking. Hiding a Tax Invoice's last required element is refused. */
  setLocked(id: string, locked: boolean): void;
  setHidden(id: string): { refused: { id: string; reason: Refusal }[] };
  addBlock(type: ElementType, at: Point, name: string): string;
  /** Rearranges the logos and company information. Always edits the first page. */
  applyHeader(layout: HeaderLayout): void;
  /** Shrink-to-fit or off. The canvas and the PDF use the same step size. */
  setTextFit(id: string, fit: { mode: "none" } | { mode: "shrink"; minSize: number; maxLines: number }): void;
  /** Replaces a text element's content. Repeated edits of the same element within a second are one undo step. */
  editText(id: string, content: RichText): void;
  /** Replaces the design in one undo step. Reset and templates use this. */
  replaceDesign(design: Design): void;
  setBrand(brand: Design["brand"]): void;

  undo(): void;
  redo(): void;
}

/** Offset of each paste or duplicate from the copied elements. */
export const PASTE_OFFSET_MM = 5;
export const NUDGE_MM = 1;
export const NUDGE_SHIFT_MM = 10;

export interface EditorOptions {
  documentType: DesignDocumentType;
  readOnly?: boolean;
  assets?: readonly EditorAsset[];
  now?: () => number;
}

const roundRect = (r: Rect): Rect => ({ x: round(r.x), y: round(r.y), w: round(r.w), h: round(r.h) });

function withRect(e: DesignElement, r: Rect): DesignElement {
  const c = roundRect(clampToPage(r, isThin(e)));
  if (c.x === e.xMm && c.y === e.yMm && c.w === e.wMm && c.h === e.hMm) return e;
  return { ...e, xMm: c.x, yMm: c.y, wMm: c.w, hMm: c.h };
}

export function pageElements(design: Design, surface: Surface): DesignElement[] {
  return surface === "first" ? design.firstPage.elements : design.continuation.elements;
}

function writePage(design: Design, surface: Surface, elements: DesignElement[]): Design {
  if (surface === "first") return { ...design, base: "free", firstPage: { elements } };
  return { ...design, base: "free", continuation: { ...design.continuation, elements } };
}

function mapElements(design: Design, surface: Surface, fn: (e: DesignElement) => DesignElement): Design {
  const before = pageElements(design, surface);
  const elements = before.map(fn);
  return elements.some((e, i) => e !== before[i]) ? writePage(design, surface, elements) : design;
}

const propsObject = (e: DesignElement): Record<string, unknown> =>
  e.props && typeof e.props === "object" && !Array.isArray(e.props) ? { ...(e.props as Record<string, unknown>) } : {};

export function createEditor(initial: Design, options: EditorOptions): Editor {
  const now = options.now ?? (() => Date.now());
  let history: History<EditorSnapshot> = createHistory({ design: initial, selection: [] });
  let saved: Design = initial;
  let documentType = options.documentType;
  let surface: Surface = "first";
  const readOnly = options.readOnly ?? false;
  let assets: Record<string, EditorAsset> = Object.fromEntries((options.assets ?? []).map((a) => [a.sha256, a]));
  let clipboard: DesignElement[] = [];
  let pastes = 0;
  const listeners = new Set<() => void>();
  let state: EditorState = build();

  function build(): EditorState {
    return {
      ...history.present,
      documentType,
      assets,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
      dirty: history.present.design !== saved,
      readOnly,
      surface,
    };
  }
  function emit() {
    state = build();
    for (const listener of listeners) listener();
  }
  const present = () => history.present;
  const movable = (e: DesignElement) => !e.locked;
  const page = () => pageElements(present().design, surface);
  const every = (design: Design) => [...design.firstPage.elements, ...design.continuation.elements];
  const selected = () => {
    const ids = new Set(present().selection);
    return page().filter((e) => ids.has(e.id));
  };
  const withGroup = (ids: readonly string[]) => {
    const groups = new Set(page().flatMap((e) => (ids.includes(e.id) && e.groupId ? [e.groupId] : [])));
    if (groups.size === 0) return [...ids];
    return page().filter((e) => ids.includes(e.id) || (e.groupId !== undefined && groups.has(e.groupId))).map((e) => e.id);
  };

  function change(design: Design, selection: readonly string[] = present().selection, key?: string) {
    if (readOnly) return;
    if (design === present().design && selection === present().selection) return;
    history = design === present().design ? replacePresent(history, { design, selection }) : commit(history, { design, selection }, key, now());
    emit();
  }
  function setSelection(selection: readonly string[]) {
    const known = new Set(page().map((e) => e.id));
    const next = [...new Set(selection)].filter((id) => known.has(id));
    const same = next.length === present().selection.length && next.every((id, i) => present().selection[i] === id);
    if (same) return;
    history = replacePresent(history, { ...present(), selection: next });
    emit();
  }
  const refusalOf = (e: DesignElement): Refusal | null => {
    if (e.locked) return "locked";
    if (documentType === "TAX_INVOICE" && TAX_INVOICE_REQUIRED.includes(e.type)) {
      const gone = new Set(selected().map((o) => o.id));
      const others = every(present().design).filter((o) => o.type === e.type && !gone.has(o.id) && !o.hidden);
      if (others.length === 0) return "required";
    }
    return null;
  };

  function insertCopies(source: readonly DesignElement[], offset: number): string[] {
    if (readOnly || source.length === 0) return [];
    const groups = new Map<string, string>();
    const groupFor = (old: string) => {
      const known = groups.get(old);
      if (known) return known;
      const fresh = newId("group");
      groups.set(old, fresh);
      return fresh;
    };
    const copies = source.map((e) => {
      const r = clampToPage({ ...rectOf(e), x: e.xMm + offset, y: e.yMm + offset }, isThin(e));
      const copy: DesignElement = { ...structuredClone(e), id: newId(e.type), xMm: round(r.x), yMm: round(r.y) };
      delete copy.locked;
      if (e.groupId) copy.groupId = groupFor(e.groupId);
      return copy;
    });
    const design = present().design;
    change(writePage(design, surface, [...pageElements(design, surface), ...copies]), copies.map((e) => e.id));
    return copies.map((e) => e.id);
  }

  function removeSelection(): { refused: { id: string; reason: Refusal }[] } {
    const refused: { id: string; reason: Refusal }[] = [];
    const removing = new Set<string>();
    for (const e of selected()) {
      const reason = refusalOf(e);
      if (reason) refused.push({ id: e.id, reason });
      else removing.add(e.id);
    }
    if (removing.size > 0) {
      const design = present().design;
      change(
        writePage(design, surface, pageElements(design, surface).filter((e) => !removing.has(e.id))),
        refused.map((r) => r.id),
      );
    }
    return { refused };
  }

  const editor: Editor = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load(design, loaded = []) {
      history = createHistory({ design, selection: [] });
      saved = design;
      for (const a of loaded) assets = { ...assets, [a.sha256]: a };
      emit();
    },
    markSaved(design) {
      const selection = present().selection;
      history = replacePresent(history, { design, selection });
      saved = design;
      assets = Object.fromEntries(Object.entries(assets).map(([k, a]) => [k, { ...a, stored: true }]));
      emit();
    },
    setDocumentType(type) {
      documentType = type;
      emit();
    },

    select(ids, mode = "replace") {
      const current = present().selection;
      if (mode === "replace") setSelection(withGroup(ids));
      else if (mode === "add") setSelection(withGroup([...current, ...ids]));
      else {
        const toggled = new Set(current);
        for (const id of ids) {
          if (toggled.has(id)) toggled.delete(id);
          else toggled.add(id);
        }
        setSelection([...toggled]);
      }
    },
    selectAll() {
      setSelection(page().filter((e) => !e.hidden).map((e) => e.id));
    },
    clearSelection() {
      setSelection([]);
    },
    selectIn(rect, additive) {
      const inside = page()
        .filter((e) => !e.hidden && intersects(elementBounds(e), rect))
        .map((e) => e.id);
      setSelection(additive ? [...present().selection, ...inside] : inside);
    },

    setRects(rects, key) {
      change(
        mapElements(present().design, surface, (e) => {
          const r = rects[e.id];
          return r && movable(e) ? withRect(e, r) : e;
        }),
        undefined,
        key,
      );
    },
    moveSelection(dx, dy, key) {
      const moving = selected().filter(movable);
      if (moving.length === 0) return;
      const d = clampDelta(moving.map(rectOf), dx, dy);
      const ids = new Set(moving.map((e) => e.id));
      change(mapElements(present().design, surface, (e) => (ids.has(e.id) ? withRect(e, { ...rectOf(e), x: e.xMm + d.x, y: e.yMm + d.y }) : e)), undefined, key);
    },
    nudge(dx, dy) {
      editor.moveSelection(dx, dy, "nudge");
    },
    rotate(id, degrees, key) {
      const deg = round(normaliseAngle(degrees));
      change(mapElements(present().design, surface, (e) => (e.id === id && movable(e) && isDesignType(e.type) && (e.rotationDeg ?? 0) !== deg ? { ...e, rotationDeg: deg } : e)), undefined, key);
    },
    update(id, patch, key) {
      change(mapElements(present().design, surface, (e) => (e.id === id ? { ...e, ...patch } : e)), undefined, key);
    },
    deleteSelection: removeSelection,

    copy() {
      clipboard = selected().map((e) => structuredClone(e));
      pastes = 0;
      return clipboard.length;
    },
    cut() {
      editor.copy();
      return removeSelection();
    },
    paste() {
      pastes += 1;
      return insertCopies(clipboard, PASTE_OFFSET_MM * pastes);
    },
    duplicate() {
      return insertCopies(selected(), PASTE_OFFSET_MM);
    },
    hasClipboard: () => clipboard.length > 0,

    add(type, at, name, text) {
      if (readOnly) return "";
      const element = createElement(type, at, name, text);
      const design = present().design;
      change(writePage(design, surface, [...pageElements(design, surface), element]), [element.id]);
      return element.id;
    },
    addAsset(asset) {
      if (assets[asset.sha256]) return;
      assets = { ...assets, [asset.sha256]: asset };
      emit();
    },
    dropImage(sha256, at, mode, name) {
      const target = dropTargetAt({ ...present().design, firstPage: { elements: page() } }, at);
      if (readOnly) return { target, id: "" };
      if (target.kind !== "page") {
        editor.setAsset(target.id, sha256);
        setSelection([target.id]);
        return { target, id: target.id };
      }
      const asset = assets[sha256];
      const natural = asset?.widthPx && asset.heightPx ? { widthPx: asset.widthPx, heightPx: asset.heightPx } : null;
      const r = roundRect(placementFor(natural, at, mode));
      const element: DesignElement = {
        id: newId("image"),
        type: "image",
        name,
        xMm: r.x,
        yMm: r.y,
        wMm: r.w,
        hMm: r.h,
        anchor: "top",
        rotationDeg: 0,
        props: { asset: sha256, fit: mode },
      };
      const design = present().design;
      change(writePage(design, surface, [...pageElements(design, surface), element]), [element.id]);
      return { target, id: element.id };
    },
    setAsset(id, sha256) {
      change(
        mapElements(present().design, surface, (e) => {
          if (e.id !== id || !isImageLike(e) || assetOf(e) === sha256) return e;
          const props = propsObject(e);
          if (sha256 === null) {
            if (!isLogoSlot(e)) return e;
            delete props["asset"];
          } else props["asset"] = sha256;
          return { ...e, props };
        }),
      );
    },
    setImageFit(id, fit) {
      change(mapElements(present().design, surface, (e) => (e.id === id && e.type === "image" ? { ...e, props: { ...propsObject(e), fit } } : e)));
    },

    setSurface(next) {
      if (next === surface) return;
      surface = next;
      history = replacePresent(history, { ...present(), selection: [] });
      emit();
    },
    setRepeatHeader(on) {
      const design = present().design;
      if (design.continuation.repeatHeader === on) return;
      change({ ...design, base: "free", continuation: { ...design.continuation, repeatHeader: on } });
    },
    group() {
      const members = selected().filter(movable);
      if (members.length < 2) return;
      const id = newId("group");
      const ids = new Set(members.map((e) => e.id));
      change(mapElements(present().design, surface, (e) => (ids.has(e.id) ? { ...e, groupId: id } : e)));
    },
    ungroup() {
      const ids = new Set(selected().map((e) => e.id));
      change(mapElements(present().design, surface, (e) => (ids.has(e.id) && e.groupId ? { ...e, groupId: undefined } : e)));
    },
    align(edge) {
      const members = selected().filter(movable);
      if (members.length < 2) return;
      const moved = alignBoxes(members.map(rectOf), edge);
      const byId = new Map(members.map((e, i) => [e.id, moved[i]]));
      change(mapElements(present().design, surface, (e) => {
        const r = byId.get(e.id);
        return r ? withRect(e, r) : e;
      }));
    },
    distribute(axis) {
      const members = selected().filter(movable);
      if (members.length < 3) return;
      const moved = distributeBoxes(members.map(rectOf), axis);
      const byId = new Map(members.map((e, i) => [e.id, moved[i]]));
      change(mapElements(present().design, surface, (e) => {
        const r = byId.get(e.id);
        return r ? withRect(e, r) : e;
      }));
    },
    reorder(order) {
      const ids = new Set(selected().filter(movable).map((e) => e.id));
      if (ids.size === 0) return;
      const design = present().design;
      const next = restack(pageElements(design, surface), ids, order);
      if (next.every((e, i) => e === pageElements(design, surface)[i])) return;
      change(writePage(design, surface, next));
    },
    setLocked(id, locked) {
      change(mapElements(present().design, surface, (e) => (e.id === id && Boolean(e.locked) !== locked ? { ...e, locked: locked || undefined } : e)));
    },
    setHidden(id) {
      const e = page().find((item) => item.id === id);
      if (!e || e.hidden) return { refused: [] };
      if (e.locked) return { refused: [{ id, reason: "locked" }] };
      if (documentType === "TAX_INVOICE" && TAX_INVOICE_REQUIRED.includes(e.type)) {
        const others = every(present().design).filter((o) => o.type === e.type && o.id !== e.id && !o.hidden);
        if (others.length === 0) return { refused: [{ id, reason: "required" }] };
      }
      change(mapElements(present().design, surface, (item) => (item.id === id ? { ...item, hidden: true } : item)), present().selection.filter((sel) => sel !== id));
      return { refused: [] };
    },
    addBlock(type, at, name) {
      if (readOnly) return "";
      const element = createBlock(type, at, name);
      const design = present().design;
      change(writePage(design, surface, [...pageElements(design, surface), element]), [element.id]);
      return element.id;
    },
    applyHeader(layout) {
      const design = applyHeaderLayout(present().design, layout);
      if (design === present().design) return;
      surface = "first";
      change(design, []);
    },
    replaceDesign(design) {
      change(design, []);
    },
    setBrand(brand) {
      const current = present().design;
      change({ ...current, base: "free", brand });
    },
    editText(id, content) {
      const next = normalise(content);
      change(
        mapElements(present().design, surface, (e) => {
          if (e.id !== id || (e.type !== "text" && !contentOf(e.props))) return e;
          return { ...e, props: { ...propsObject(e), content: next } };
        }),
        undefined,
        `text:${id}`,
      );
    },
    setTextFit(id, fit) {
      change(mapElements(present().design, surface, (e) => {
        if (e.id !== id || e.type !== "text") return e;
        const props = propsObject(e);
        if (fit.mode === "none") delete props["fit"];
        else props["fit"] = fit;
        return { ...e, props };
      }));
    },

    undo() {
      if (readOnly) return;
      history = undo(history);
      emit();
    },
    redo() {
      if (readOnly) return;
      history = redo(history);
      emit();
    },
  };
  return editor;
}

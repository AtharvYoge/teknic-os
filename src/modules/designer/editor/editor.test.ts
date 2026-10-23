import { describe, expect, it } from "vitest";
import { CLASSIC_DESIGN, checkDesign, type Design } from "../domain/design";
import { createEditor, NUDGE_SHIFT_MM, PASTE_OFFSET_MM } from "./editor";
import type { EditorAsset } from "./images";

function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing value");
  return value;
}

const PNG_SHA = "a".repeat(64);
const asset: EditorAsset = { sha256: PNG_SHA, mediaType: "image/png", dataBase64: "iVBORw0KGgo=", name: "logo.png", stored: false, widthPx: 300, heightPx: 100 };

function setup(type: "QUOTATION" | "TAX_INVOICE" = "QUOTATION", design: Design = CLASSIC_DESIGN) {
  let clock = 0;
  const editor = createEditor(design, { documentType: type, now: () => (clock += 10) });
  const el = (id: string) => editor.getState().design.firstPage.elements.find((e) => e.id === id);
  return { editor, el, advance: (ms: number) => (clock += ms) };
}

describe("editor commands", () => {
  it("selects with replace, Shift-toggle and marquee", () => {
    const { editor } = setup();
    editor.select(["bill-to"]);
    editor.select(["ship-to"], "toggle");
    expect(editor.getState().selection).toEqual(["bill-to", "ship-to"]);
    editor.select(["bill-to"], "toggle");
    expect(editor.getState().selection).toEqual(["ship-to"]);
    editor.selectIn({ x: 0, y: 0, w: 100, h: 31 }, false);
    expect(editor.getState().selection).toEqual(expect.arrayContaining(["logo-en", "company"]));
    expect(editor.getState().selection).not.toContain("items");
    editor.select(["nope"]);
    expect(editor.getState().selection).toEqual([]);
    // Selection alone is not an undo step and does not dirty the design.
    expect(editor.getState().canUndo).toBe(false);
    expect(editor.getState().dirty).toBe(false);
  });

  it("moves the selection, keeps it on the page, and switches the design to free", () => {
    const { editor, el } = setup();
    editor.select(["bill-to", "ship-to"]);
    editor.moveSelection(-100, 5);
    expect(el("bill-to")).toMatchObject({ xMm: 0, yMm: 60 });
    expect(el("ship-to")).toMatchObject({ xMm: 60, yMm: 60 });
    expect(editor.getState().design.base).toBe("free");
    expect(editor.getState().dirty).toBe(true);
    editor.undo();
    expect(el("bill-to")).toMatchObject({ xMm: 13, yMm: 55 });
    expect(editor.getState().design.base).toBe("classic");
    expect(editor.getState().dirty).toBe(false);
  });

  it("nudges 1 mm or 10 mm and makes consecutive nudges one undo step", () => {
    const { editor, el, advance } = setup();
    editor.select(["notes"]);
    editor.nudge(1, 0);
    editor.nudge(1, 0);
    editor.nudge(0, NUDGE_SHIFT_MM);
    expect(el("notes")).toMatchObject({ xMm: 15, yMm: 214 });
    editor.undo();
    expect(el("notes")).toMatchObject({ xMm: 13, yMm: 204 });
    editor.redo();
    advance(5000);
    editor.nudge(-1, 0);
    editor.undo();
    expect(el("notes")).toMatchObject({ xMm: 15, yMm: 214 });
  });

  it("makes a whole drag one undo step", () => {
    const { editor, el } = setup();
    for (let i = 1; i <= 30; i += 1) editor.setRects({ totals: { x: 117 - i, y: 124, w: 80, h: 22 } }, "gesture:7");
    expect(el("totals")?.xMm).toBe(87);
    editor.undo();
    expect(el("totals")?.xMm).toBe(117);
    expect(editor.getState().canUndo).toBe(false);
  });

  it("supports at least 100 undo steps", () => {
    const { editor, el } = setup();
    editor.select(["notes"]);
    for (let i = 0; i < 120; i += 1) editor.moveSelection(0, 0.5);
    expect(el("notes")?.yMm).toBe(264);
    for (let i = 0; i < 119; i += 1) editor.undo();
    expect(el("notes")?.yMm).toBe(204.5);
    editor.undo();
    expect(el("notes")?.yMm).toBe(204);
  });

  it("never moves, rotates or deletes a locked element", () => {
    const locked = { ...CLASSIC_DESIGN, firstPage: { elements: CLASSIC_DESIGN.firstPage.elements.map((e) => (e.id === "notes" ? { ...e, locked: true } : e)) } };
    const { editor, el } = setup("QUOTATION", locked);
    editor.select(["notes"]);
    editor.nudge(5, 5);
    editor.setRects({ notes: { x: 0, y: 0, w: 5, h: 5 } });
    expect(el("notes")).toMatchObject({ xMm: 13, yMm: 204 });
    expect(editor.deleteSelection().refused).toEqual([{ id: "notes", reason: "locked" }]);
    expect(el("notes")).toBeDefined();
  });

  it("rotates design elements only", () => {
    const { editor, el } = setup();
    const id = editor.add("rectangle", { x: 100, y: 100 }, "Box");
    editor.rotate(id, 370);
    expect(el(id)?.rotationDeg).toBe(10);
    editor.rotate("items", 45);
    expect(el("items")?.rotationDeg ?? 0).toBe(0);
  });

  it("refuses to delete the last required block of a Tax Invoice, but deletes the rest", () => {
    const { editor, el } = setup("TAX_INVOICE");
    editor.select(["hsn", "notes"]);
    const { refused } = editor.deleteSelection();
    expect(refused).toEqual([{ id: "hsn", reason: "required" }]);
    expect(el("hsn")).toBeDefined();
    expect(el("notes")).toBeUndefined();
    expect(editor.getState().selection).toEqual(["hsn"]);
    const result = checkDesign(JSON.stringify(editor.getState().design), "TAX_INVOICE");
    expect(result.ok).toBe(true);
  });

  it("copies, pastes with fresh ids and growing offsets, duplicates and cuts", () => {
    const { editor, el } = setup();
    editor.select(["ship-to"]);
    expect(editor.copy()).toBe(1);
    const [first] = editor.paste();
    const [second] = editor.paste();
    expect(first).not.toBe("ship-to");
    expect(el(need(first))).toMatchObject({ xMm: 73 + PASTE_OFFSET_MM, yMm: 55 + PASTE_OFFSET_MM, type: "shipTo" });
    expect(el(need(second))).toMatchObject({ xMm: 73 + 2 * PASTE_OFFSET_MM });
    expect(editor.getState().selection).toEqual([second]);
    const [dup] = editor.duplicate();
    expect(el(need(dup))).toMatchObject({ xMm: 73 + 3 * PASTE_OFFSET_MM });
    // Copies stay on the page.
    editor.select(["bank"]);
    let last = "bank";
    for (let i = 0; i < 3; i += 1) [last = ""] = editor.duplicate();
    expect(el(last)?.xMm).toBe(26);
    editor.select(["notes"]);
    editor.cut();
    expect(el("notes")).toBeUndefined();
    const [pasted] = editor.paste();
    expect(el(need(pasted))?.type).toBe("notes");
    // Every id is unique and the result is still a valid design.
    const ids = editor.getState().design.firstPage.elements.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(checkDesign(JSON.stringify(editor.getState().design), "QUOTATION").ok).toBe(true);
  });

  it("gives pasted group members a new shared group", () => {
    const grouped = {
      ...CLASSIC_DESIGN,
      firstPage: { elements: CLASSIC_DESIGN.firstPage.elements.map((e) => (e.id === "bill-to" || e.id === "ship-to" ? { ...e, groupId: "g1", locked: true } : e)) },
    };
    const { editor, el } = setup("QUOTATION", grouped);
    editor.select(["bill-to", "ship-to"]);
    editor.copy();
    const [a, b] = editor.paste();
    expect(el(need(a))?.groupId).toBeDefined();
    expect(el(need(a))?.groupId).not.toBe("g1");
    expect(el(need(a))?.groupId).toBe(el(need(b))?.groupId);
    expect(el(need(a))?.locked).toBeUndefined();
  });

  it("adds text, rectangle and line elements centred on the point", () => {
    const { editor, el } = setup();
    const text = editor.add("text", { x: 105, y: 150 }, "Text", "Hello");
    expect(el(text)).toMatchObject({ type: "text", xMm: 75, yMm: 145, wMm: 60, hMm: 10 });
    expect(el(text)?.props).toEqual({ content: { paragraphs: [{ runs: [{ text: "Hello" }] }] } });
    const line = editor.add("line", { x: 105, y: 150 }, "Line");
    expect(el(line)?.hMm).toBe(0.3);
    expect(checkDesign(JSON.stringify(editor.getState().design), "QUOTATION").ok).toBe(true);
  });

  it("is read-only for staff: selection works, nothing changes", () => {
    const editor = createEditor(CLASSIC_DESIGN, { documentType: "QUOTATION", readOnly: true });
    editor.select(["notes"]);
    editor.nudge(5, 0);
    editor.add("text", { x: 10, y: 10 }, "Text");
    expect(editor.deleteSelection().refused).toEqual([]);
    expect(editor.getState().design).toBe(CLASSIC_DESIGN);
    expect(editor.getState().selection).toEqual(["notes"]);
  });

  it("tracks dirty state across save and undo", () => {
    const { editor } = setup();
    editor.select(["notes"]);
    editor.nudge(1, 0);
    const saved = editor.getState().design;
    editor.markSaved(saved);
    expect(editor.getState().dirty).toBe(false);
    editor.undo();
    expect(editor.getState().dirty).toBe(true);
  });
});

describe("image drops", () => {
  it("adds an image element at the drop point on empty page", () => {
    const { editor, el } = setup();
    editor.addAsset(asset);
    const { target, id } = editor.dropImage(PNG_SHA, { x: 105, y: 260 }, "fit", "Image");
    expect(target).toEqual({ kind: "page" });
    expect(el(id)).toMatchObject({ type: "image", wMm: 60, hMm: 20, xMm: 75, yMm: 250, props: { asset: PNG_SHA, fit: "fit" } });
    expect(editor.getState().selection).toEqual([id]);
  });

  it("replaces a logo slot's picture and keeps its position and size", () => {
    const { editor, el } = setup();
    editor.addAsset(asset);
    const before = need(el("logo-mr"));
    const { target } = editor.dropImage(PNG_SHA, { x: 20, y: 40 }, "fit", "Image");
    expect(target).toEqual({ kind: "slot", id: "logo-mr" });
    expect(el("logo-mr")).toMatchObject({ xMm: before.xMm, yMm: before.yMm, wMm: before.wMm, hMm: before.hMm, props: { asset: PNG_SHA } });
    editor.setAsset("logo-mr", null);
    expect(el("logo-mr")?.props).toEqual({});
    expect(checkDesign(JSON.stringify(editor.getState().design), "QUOTATION").ok).toBe(true);
  });

  it("replaces an existing image, keeping its box and fit", () => {
    const { editor, el } = setup();
    editor.addAsset(asset);
    const { id } = editor.dropImage(PNG_SHA, { x: 105, y: 260 }, "fill", "Image");
    const other = "b".repeat(64);
    editor.addAsset({ ...asset, sha256: other });
    const before = need(el(id));
    const second = editor.dropImage(other, { x: 105, y: 260 }, "original", "Image");
    expect(second).toEqual({ target: { kind: "image", id }, id });
    expect(el(id)).toMatchObject({ xMm: before.xMm, wMm: before.wMm, props: { asset: other, fit: "fill" } });
    editor.setImageFit(id, "original");
    expect(el(id)?.props).toMatchObject({ fit: "original" });
  });
});

describe("panels, grouping and the continuation page", () => {
  it("groups so selecting one selects the group, then aligns and distributes", () => {
    const { editor, el } = setup();
    editor.select(["bill-to", "ship-to"]);
    editor.group();
    expect(el("bill-to")?.groupId).toBe(el("ship-to")?.groupId);
    editor.select(["notes"]);
    editor.select(["bill-to"]);
    expect(editor.getState().selection).toEqual(expect.arrayContaining(["bill-to", "ship-to"]));
    editor.align("left");
    expect(el("bill-to")?.xMm).toBe(el("ship-to")?.xMm);
    editor.select(["bill-to", "ship-to", "notes"]);
    editor.distribute("y");
    expect(checkDesign(JSON.stringify(editor.getState().design), "QUOTATION").ok).toBe(true);
    editor.ungroup();
    expect(el("bill-to")?.groupId).toBeUndefined();
  });

  it("brings an element to the front and refuses hiding or deleting the last Tax Invoice requirement", () => {
    const { editor } = setup();
    editor.select(["notes"]);
    editor.reorder("front");
    const ids = editor.getState().design.firstPage.elements.map((e) => e.id);
    expect(ids[ids.length - 1]).toBe("notes");

    const tax = setup("TAX_INVOICE");
    expect(tax.editor.setHidden("company").refused).toEqual([{ id: "company", reason: "required" }]);
    expect(tax.el("company")?.hidden).toBeUndefined();
    tax.editor.select(["company"]);
    expect(tax.editor.deleteSelection().refused).toEqual([{ id: "company", reason: "required" }]);
    tax.editor.setLocked("notes", true);
    expect(tax.editor.setHidden("notes").refused).toEqual([{ id: "notes", reason: "locked" }]);
    tax.editor.setLocked("notes", false);
    expect(tax.editor.setHidden("notes").refused).toEqual([]);
    expect(tax.el("notes")?.hidden).toBe(true);
  });

  it("edits the continuation page without touching the first page", () => {
    const { editor } = setup();
    const first = editor.getState().design.firstPage.elements.length;
    editor.setSurface("continuation");
    expect(editor.getState().surface).toBe("continuation");
    const id = editor.add("text", { x: 40, y: 40 }, "Continued", "More");
    expect(editor.getState().design.firstPage.elements).toHaveLength(first);
    expect(editor.getState().design.continuation.elements.map((e) => e.id)).toEqual([id]);
    editor.setRepeatHeader(true);
    expect(editor.getState().design.continuation.repeatHeader).toBe(true);
    editor.undo();
    expect(editor.getState().design.continuation.repeatHeader).toBe(false);
  });

  it("applies a header layout and shrink-to-fit on a text element", () => {
    const { editor, el } = setup();
    editor.applyHeader("logosSides");
    expect(el("logo-en")?.xMm).toBe(13);
    expect(el("logo-mr")?.xMm).toBe(155);
    expect(el("company")?.xMm).toBe(60);
    expect(editor.getState().design.firstPage.elements.some((e) => e.type === "headerBand")).toBe(true);
    editor.applyHeader("classic");
    expect(el("company")?.xMm).toBe(86);
    const id = editor.add("text", { x: 100, y: 200 }, "Text", "Hello");
    editor.setTextFit(id, { mode: "shrink", minSize: 6, maxLines: 2 });
    expect(el(id)?.props).toMatchObject({ fit: { mode: "shrink", minSize: 6, maxLines: 2 } });
    expect(checkDesign(JSON.stringify(editor.getState().design), "QUOTATION").ok).toBe(true);
  });

  it("moves fifty elements sixty times inside a second", () => {
    const { editor } = setup();
    const ids = Array.from({ length: 50 }, (_, index) => editor.add("text", { x: 15 + (index % 10) * 12, y: 20 + Math.floor(index / 10) * 10 }, "T", "x"));
    editor.select(ids);
    const started = performance.now();
    for (let frame = 0; frame < 60; frame += 1) editor.moveSelection(0.05, 0, `gesture:${String(frame)}`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(editor.getState().design.firstPage.elements.filter((element) => ids.includes(element.id))).toHaveLength(50);
  });

  it("coalesces text edits of the same element into one undo step", () => {
    const { editor, el } = setup();
    const id = editor.add("text", { x: 40, y: 40 }, "Text", "One");
    editor.editText(id, { paragraphs: [{ runs: [{ text: "Two" }] }] });
    editor.editText(id, { paragraphs: [{ runs: [{ text: "Three" }] }] });
    editor.undo();
    expect(el(id)?.props).toMatchObject({ content: { paragraphs: [{ runs: [{ text: "One" }] }] } });
  });
});

import type { RichMarks, RichParagraph, RichRun, RichText } from "../domain/design";

/** A point in one paragraph. `offset` counts characters; a placeholder counts as one. */
export interface Caret {
  paragraph: number;
  offset: number;
}

export type CaseMode = "upper" | "lower" | "title";
export type MarkName = "bold" | "italic" | "underline" | "strike" | "superscript" | "subscript";

const MARK_NAMES: readonly MarkName[] = ["bold", "italic", "underline", "strike", "superscript", "subscript"];

interface Atom {
  text?: string;
  placeholder?: string;
  marks?: RichMarks;
}

const sameMarks = (a: RichMarks | undefined, b: RichMarks | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

function withoutMark(marks: RichMarks, mark: MarkName): RichMarks {
  const next = { ...marks };
  if (mark === "bold") delete next.bold;
  else if (mark === "italic") delete next.italic;
  else if (mark === "underline") delete next.underline;
  else if (mark === "strike") delete next.strike;
  else if (mark === "superscript") delete next.superscript;
  else delete next.subscript;
  return next;
}

function atomsOf(paragraph: RichParagraph): Atom[] {
  const out: Atom[] = [];
  for (const run of paragraph.runs) {
    if (run.placeholder !== undefined) out.push({ placeholder: run.placeholder, ...(run.marks ? { marks: run.marks } : {}) });
    else for (const text of Array.from(run.text ?? "")) out.push({ text, ...(run.marks ? { marks: run.marks } : {}) });
  }
  return out;
}

function runsOf(atoms: readonly Atom[]): RichRun[] {
  const runs: RichRun[] = [];
  for (const atom of atoms) {
    const previous = runs[runs.length - 1];
    if (atom.placeholder !== undefined) {
      runs.push({ placeholder: atom.placeholder, ...(atom.marks ? { marks: atom.marks } : {}) });
      continue;
    }
    if (previous?.text !== undefined && sameMarks(previous.marks, atom.marks)) previous.text += atom.text ?? "";
    else runs.push({ text: atom.text ?? "", ...(atom.marks ? { marks: atom.marks } : {}) });
  }
  return runs.filter((run) => run.placeholder !== undefined || (run.text ?? "") !== "");
}

/** Merges identical neighbouring runs and drops empty ones. */
export function normalise(text: RichText): RichText {
  const paragraphs = text.paragraphs.map((paragraph) => ({ ...paragraph, runs: runsOf(atomsOf(paragraph)) }));
  return { paragraphs: paragraphs.length > 0 ? paragraphs : [{ runs: [{ text: "" }] }] };
}

function withParagraph(text: RichText, index: number, atoms: readonly Atom[], patch?: Partial<RichParagraph>): RichText {
  const paragraphs = text.paragraphs.map((paragraph, i) => (i === index ? { ...paragraph, ...patch, runs: runsOf(atoms) } : paragraph));
  return normalise({ paragraphs });
}

function span(paragraph: RichParagraph, from: number, to: number): { before: Atom[]; middle: Atom[]; after: Atom[] } {
  const atoms = atomsOf(paragraph);
  const start = Math.max(0, Math.min(from, atoms.length));
  const end = Math.max(start, Math.min(to, atoms.length));
  return { before: atoms.slice(0, start), middle: atoms.slice(start, end), after: atoms.slice(end) };
}

/** Word toggle: a mixed range becomes all set; a range that is all set is cleared. An empty range returns pending marks for the next characters. */
export function toggleMark(text: RichText, from: Caret, to: Caret, mark: MarkName): { text: RichText; pending?: RichMarks } {
  if (from.paragraph === to.paragraph && from.offset === to.offset) {
    const paragraph = text.paragraphs[from.paragraph];
    const atoms = paragraph ? atomsOf(paragraph) : [];
    const current = atoms[Math.max(0, from.offset - 1)]?.marks ?? {};
    const pending = current[mark] ? withoutMark(current, mark) : { ...current, [mark]: true as const };
    return { text, pending };
  }
  const paragraphs = text.paragraphs.map((paragraph, index) => {
    if (index < from.paragraph || index > to.paragraph) return paragraph;
    const start = index === from.paragraph ? from.offset : 0;
    const end = index === to.paragraph ? to.offset : atomsOf(paragraph).length;
    const parts = span(paragraph, start, end);
    const on = parts.middle.length > 0 && parts.middle.every((atom) => atom.marks?.[mark]);
    const middle = parts.middle.map((atom) => {
      const marks = on ? withoutMark(atom.marks ?? {}, mark) : { ...(atom.marks ?? {}), [mark]: true as const };
      return { ...atom, ...(Object.keys(marks).length > 0 ? { marks } : { marks: undefined }) };
    });
    return { ...paragraph, runs: runsOf([...parts.before, ...middle, ...parts.after]) };
  });
  return { text: normalise({ paragraphs }) };
}

export function insertText(text: RichText, at: Caret, value: string, marks?: RichMarks): RichText {
  const paragraph = text.paragraphs[at.paragraph] ?? { runs: [{ text: "" }] };
  const parts = span(paragraph, at.offset, at.offset);
  const added = Array.from(value).map((char) => ({ text: char, ...(marks && Object.keys(marks).length > 0 ? { marks } : {}) }));
  return withParagraph(text, at.paragraph, [...parts.before, ...added, ...parts.after]);
}

export function changeCase(text: RichText, from: Caret, to: Caret, mode: CaseMode): RichText {
  const paragraphs = text.paragraphs.map((paragraph, index) => {
    if (index < from.paragraph || index > to.paragraph) return paragraph;
    const start = index === from.paragraph ? from.offset : 0;
    const end = index === to.paragraph ? to.offset : atomsOf(paragraph).length;
    const parts = span(paragraph, start, end);
    const middle = parts.middle.map((atom, i) => {
      if (atom.text === undefined) return atom;
      if (mode === "upper") return { ...atom, text: atom.text.toUpperCase() };
      if (mode === "lower") return { ...atom, text: atom.text.toLowerCase() };
      const title = i === 0 || parts.middle[i - 1]?.text === " ";
      return { ...atom, text: title ? atom.text.toUpperCase() : atom.text.toLowerCase() };
    });
    return { ...paragraph, runs: runsOf([...parts.before, ...middle, ...parts.after]) };
  });
  return normalise({ paragraphs });
}

export function clearFormatting(text: RichText, from: Caret, to: Caret): RichText {
  const paragraphs = text.paragraphs.map((paragraph, index) => {
    if (index < from.paragraph || index > to.paragraph) return paragraph;
    const start = index === from.paragraph ? from.offset : 0;
    const end = index === to.paragraph ? to.offset : atomsOf(paragraph).length;
    const parts = span(paragraph, start, end);
    const middle = parts.middle.map((atom) => ({ ...atom, marks: undefined }));
    const covered = start === 0 && end >= atomsOf(paragraph).length;
    const next: RichParagraph = { ...paragraph, runs: runsOf([...parts.before, ...middle, ...parts.after]) };
    if (!covered) return next;
    delete next.align;
    delete next.list;
    delete next.indent;
    delete next.lineHeight;
    delete next.spaceBeforePt;
    delete next.spaceAfterPt;
    return next;
  });
  return normalise({ paragraphs });
}

export interface CapturedFormat {
  marks: RichMarks;
  paragraph: Pick<RichParagraph, "align" | "lineHeight" | "list" | "indent">;
}

export function captureFormat(text: RichText, at: Caret): CapturedFormat {
  const paragraph = text.paragraphs[at.paragraph];
  const atom = paragraph ? atomsOf(paragraph)[at.offset] ?? atomsOf(paragraph)[at.offset - 1] : undefined;
  return {
    marks: { ...(atom?.marks ?? {}) },
    paragraph: { align: paragraph?.align, lineHeight: paragraph?.lineHeight, list: paragraph?.list, indent: paragraph?.indent },
  };
}

export function paintFormat(text: RichText, from: Caret, to: Caret, format: CapturedFormat): RichText {
  const paragraphs = text.paragraphs.map((paragraph, index) => {
    if (index < from.paragraph || index > to.paragraph) return paragraph;
    const start = index === from.paragraph ? from.offset : 0;
    const end = index === to.paragraph ? to.offset : atomsOf(paragraph).length;
    const parts = span(paragraph, start, end);
    const middle = parts.middle.map((atom) => ({ ...atom, marks: Object.keys(format.marks).length > 0 ? { ...format.marks } : undefined }));
    return { ...paragraph, ...format.paragraph, runs: runsOf([...parts.before, ...middle, ...parts.after]) };
  });
  return normalise({ paragraphs });
}

const TAG_MARK: Record<string, MarkName> = { b: "bold", strong: "bold", i: "italic", em: "italic", u: "underline", s: "strike", strike: "strike", sup: "superscript", sub: "subscript" };

/** Turns clipboard text into rich text. Tags other than the allowed marks are dropped, including scripts. */
export function fromClipboard(input: string): RichText {
  const stripped = input.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
  if (!stripped.includes("<")) {
    const paragraphs = stripped.replaceAll("\r\n", "\n").split("\n").map((line) => ({ runs: line === "" ? [] : [{ text: line }] }));
    return normalise({ paragraphs });
  }
  let marks: RichMarks = {};
  const atoms: Atom[] = [];
  const paragraphs: Atom[][] = [atoms];
  const pattern = /<\/?([a-z0-9]+)[^>]*>|([^<]+)/gi;
  for (const match of stripped.matchAll(pattern)) {
    const tag = match[1]?.toLowerCase();
    const text = match[2];
    if (tag) {
      const mark = TAG_MARK[tag];
      if (!mark) continue;
      const closing = match[0].startsWith("</");
      marks = closing ? withoutMark(marks, mark) : { ...marks, [mark]: true };
      continue;
    }
    if (text?.includes("\n")) {
      const lines = text.split("\n");
      lines.forEach((line, index) => {
        if (index > 0) paragraphs.push([]);
        const target = paragraphs[paragraphs.length - 1];
        if (target) for (const char of Array.from(line)) target.push({ text: char, ...(Object.keys(marks).length > 0 ? { marks: { ...marks } } : {}) });
      });
      continue;
    }
    const target = paragraphs[paragraphs.length - 1];
    if (target && text) for (const char of Array.from(text)) target.push({ text: char, ...(Object.keys(marks).length > 0 ? { marks: { ...marks } } : {}) });
  }
  return normalise({ paragraphs: paragraphs.map((items) => ({ runs: runsOf(items) })) });
}

export function contentOf(elementProps: unknown): RichText | null {
  if (!elementProps || typeof elementProps !== "object" || !("content" in elementProps)) return null;
  const content = elementProps.content;
  if (!content || typeof content !== "object" || !("paragraphs" in content) || !Array.isArray(content.paragraphs)) return null;
  return content as RichText;
}

export function whole(text: RichText): { from: Caret; to: Caret } {
  const last = text.paragraphs.length - 1;
  return { from: { paragraph: 0, offset: 0 }, to: { paragraph: Math.max(0, last), offset: atomsOf(text.paragraphs[last] ?? { runs: [] }).length } };
}

export const markNames = MARK_NAMES;

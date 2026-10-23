import { describe, expect, it } from "vitest";
import { changeCase, clearFormatting, contentOf, fromClipboard, insertText, normalise, paintFormat, captureFormat, toggleMark, whole, type Caret } from "./rich-text";
import type { RichText } from "../domain/design";

const text = (value: string, marks?: RichText["paragraphs"][number]["runs"][number]["marks"]): RichText => ({
  paragraphs: [{ runs: [{ text: value, ...(marks ? { marks } : {}) }] }],
});
const at = (offset: number, paragraph = 0): Caret => ({ paragraph, offset });

describe("rich text", () => {
  it("merges identical runs and drops empty ones", () => {
    const merged = normalise({ paragraphs: [{ runs: [{ text: "ab", marks: { bold: true } }, { text: "c", marks: { bold: true } }, { text: "" }] }] });
    expect(merged.paragraphs[0]?.runs).toEqual([{ text: "abc", marks: { bold: true } }]);
  });

  it("toggles bold with Word semantics over a mixed and a uniform selection", () => {
    const mixed = toggleMark({ paragraphs: [{ runs: [{ text: "ab", marks: { bold: true } }, { text: "c" }] }] }, at(0), at(3), "bold");
    expect(mixed.text.paragraphs[0]?.runs).toEqual([{ text: "abc", marks: { bold: true } }]);
    const cleared = toggleMark(mixed.text, at(0), at(3), "bold");
    expect(cleared.text.paragraphs[0]?.runs).toEqual([{ text: "abc" }]);
  });

  it("splits a run so a mark covers only the selection, and a placeholder keeps its marks", () => {
    const split = toggleMark(text("abcd"), at(1), at(3), "italic");
    expect(split.text.paragraphs[0]?.runs).toEqual([{ text: "a" }, { text: "bc", marks: { italic: true } }, { text: "d" }]);
    const withField = toggleMark({ paragraphs: [{ runs: [{ text: "Hi " }, { placeholder: "customer.name", marks: { bold: true } }] }] }, at(0), at(4), "bold");
    expect(withField.text.paragraphs[0]?.runs[1]).toEqual({ placeholder: "customer.name", marks: { bold: true } });
  });

  it("an empty selection only sets the marks for the next characters", () => {
    const pending = toggleMark(text("ab"), at(2), at(2), "bold");
    expect(pending.text).toEqual(text("ab"));
    expect(pending.pending).toEqual({ bold: true });
    const inserted = insertText(pending.text, at(2), "CD", pending.pending);
    expect(inserted.paragraphs[0]?.runs).toEqual([{ text: "ab" }, { text: "CD", marks: { bold: true } }]);
  });

  it("changes case, clears formatting and paints a captured format", () => {
    expect(changeCase(text("a b"), at(0), at(3), "title").paragraphs[0]?.runs).toEqual([{ text: "A B" }]);
    const cleared = clearFormatting(
      { paragraphs: [{ align: "center", runs: [{ text: "ab", marks: { bold: true, color: "#FF0000" } }] }] },
      at(0),
      at(2),
    );
    expect(cleared.paragraphs[0]).toEqual({ runs: [{ text: "ab" }] });
    const source = text("a", { italic: true, fontSize: 14 });
    const painted = paintFormat(text("xyz"), at(1), at(2), captureFormat(source, at(0)));
    expect(painted.paragraphs[0]?.runs[1]).toEqual({ text: "y", marks: { italic: true, fontSize: 14 } });
  });

  it("sanitises pasted HTML down to the allowed marks", () => {
    const pasted = fromClipboard('<p>Hi <b>there</b><script>alert(1)</script> <i>now</i></p>');
    expect(JSON.stringify(pasted)).not.toContain("script");
    expect(JSON.stringify(pasted)).not.toContain("alert");
    expect(pasted.paragraphs[0]?.runs).toEqual([{ text: "Hi " }, { text: "there", marks: { bold: true } }, { text: " " }, { text: "now", marks: { italic: true } }]);
    expect(fromClipboard("one\ntwo").paragraphs).toHaveLength(2);
  });

  it("reads the content of a text element", () => {
    const value = text("Hello");
    expect(contentOf({ content: value })).toEqual(value);
    expect(contentOf({})).toBeNull();
    expect(whole(value).to.offset).toBe(5);
  });
});

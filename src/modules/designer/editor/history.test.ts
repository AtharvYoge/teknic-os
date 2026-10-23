import { describe, expect, it } from "vitest";
import { COALESCE_WINDOW_MS, HISTORY_LIMIT, commit, createHistory, redo, undo } from "./history";

describe("undo history", () => {
  it("keeps at least 100 steps", () => {
    expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(100);
    let h = createHistory(0);
    for (let i = 1; i <= 150; i += 1) h = commit(h, i, undefined, i);
    for (let i = 0; i < 150; i += 1) h = undo(h);
    expect(h.present).toBe(0);
    for (let i = 0; i < 150; i += 1) h = redo(h);
    expect(h.present).toBe(150);
  });

  it("drops the oldest steps beyond the limit", () => {
    let h = createHistory(0);
    for (let i = 1; i <= HISTORY_LIMIT + 10; i += 1) h = commit(h, i, undefined, i);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(10);
  });

  it("makes one step of a gesture however long it runs", () => {
    let h = commit(createHistory("start"), "other", undefined, 0);
    for (let i = 0; i < 50; i += 1) h = commit(h, `drag ${i}`, "gesture:1", i * 5000);
    expect(h.present).toBe("drag 49");
    h = undo(h);
    expect(h.present).toBe("other");
    h = redo(h);
    expect(h.present).toBe("drag 49");
  });

  it("coalesces keyed steps (nudge, typing) only within the time window", () => {
    let h = createHistory(0);
    h = commit(h, 1, "nudge", 0);
    h = commit(h, 2, "nudge", 100);
    h = commit(h, 3, "nudge", 200 + COALESCE_WINDOW_MS);
    expect(h.past).toEqual([0, 2]);
    h = commit(h, 4, "text:a", 300 + COALESCE_WINDOW_MS);
    expect(h.past).toEqual([0, 2, 3]);
  });

  it("clears redo on a new step and ignores no-op commits", () => {
    let h = commit(commit(createHistory(0), 1, undefined, 0), 2, undefined, 0);
    h = undo(h);
    expect(h.future).toEqual([2]);
    h = commit(h, 5, undefined, 0);
    expect(h.future).toEqual([]);
    expect(commit(h, 5, undefined, 0)).toBe(h);
    expect(undo(createHistory(1)).present).toBe(1);
  });

  it("does not merge a step into the one before an undo", () => {
    let h = commit(createHistory(0), 1, "nudge", 0);
    h = undo(h);
    h = commit(h, 2, "nudge", 10);
    expect(h.past).toEqual([0]);
    expect(undo(h).present).toBe(0);
  });
});

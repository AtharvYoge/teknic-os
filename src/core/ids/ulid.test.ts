import { describe, expect, it } from "vitest";
import { createUlid, isUlid } from "./ulid";

describe("createUlid", () => {
  it("encodes time zero and zero randomness as zeros", () => {
    expect(createUlid(0, new Uint8Array(10))).toBe("00000000000000000000000000");
    expect(isUlid("00000000000000000000000000")).toBe(true);
  });

  it("sorts by time and never uses ambiguous letters", () => {
    const earlier = createUlid(1_700_000_000_000);
    const later = createUlid(1_700_000_000_001);
    expect(later > earlier).toBe(true);
    expect(earlier).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(earlier).not.toMatch(/[ILOU]/);
  });

  it("rejects a time that does not fit in 48 bits and a short random buffer", () => {
    expect(() => createUlid(-1)).toThrow(/out of range/);
    expect(() => createUlid(2 ** 48)).toThrow(/out of range/);
    expect(() => createUlid(0, new Uint8Array(9))).toThrow(/10 bytes/);
  });

  it("does not collide across a thousand ids", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => createUlid()));
    expect(ids.size).toBe(1000);
  });
});

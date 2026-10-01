import { describe, expect, it } from "vitest";
import { businessDateOf, fiscalYearOf, isCalendarDate } from "./business-date";

describe("business date in India", () => {
  it("changes date at midnight IST, not midnight UTC", () => {
    expect(businessDateOf(new Date("2027-03-31T18:29:59.999Z"))).toBe("2027-03-31");
    expect(businessDateOf(new Date("2027-03-31T18:30:00.000Z"))).toBe("2027-04-01");
    expect(businessDateOf(new Date("2026-12-31T20:00:00.000Z"))).toBe("2027-01-01");
    expect(() => businessDateOf(new Date("nope"))).toThrow(RangeError);
  });

  it("puts 31 March in the old fiscal year and 1 April in the new one", () => {
    expect(fiscalYearOf("2027-03-31")).toBe("2026-27");
    expect(fiscalYearOf("2027-04-01")).toBe("2027-28");
    expect(fiscalYearOf("2026-04-01")).toBe("2026-27");
    expect(fiscalYearOf("2099-06-15")).toBe("2099-00");
    expect(fiscalYearOf(businessDateOf(new Date("2027-03-31T18:30:00.000Z")))).toBe("2027-28");
  });

  it("accepts only real calendar dates", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-13-01")).toBe(false);
    expect(isCalendarDate("27-03-2027")).toBe(false);
    expect(() => fiscalYearOf("2027-02-30")).toThrow(RangeError);
  });
});

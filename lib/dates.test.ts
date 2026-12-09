import { describe, it, expect } from "vitest";
import { shortDate, dateWithYear, time, shortDateTime, fullDateTime, longDate, longMonthDay, addMonths } from "@/lib/dates";

// 19:33 UTC on 10 September is already past midnight on 11 September in
// India (UTC+5:30) — the exact case that made the same order read as two
// different days depending on who opened the admin and where they were
// sitting. Every assertion below would fail if `timeZone: "UTC"` were ever
// dropped from lib/dates.ts, because the runtime's own zone (whatever it is
// — this machine defaults to Asia/Kolkata, so this file already exercises
// the bug without any TZ override) would render the 11th instead.
const INSTANT = "2026-09-10T19:33:00Z";

describe("dates: pinned to UTC regardless of runtime zone", () => {
  it("shortDate stays on the UTC day", () => {
    expect(shortDate(INSTANT).startsWith("10 Sep")).toBe(true);
  });

  it("dateWithYear stays on the UTC day and year", () => {
    const out = dateWithYear(INSTANT);
    expect(out.startsWith("10 Sep")).toBe(true);
    expect(out.endsWith("2026")).toBe(true);
  });

  it("time reads the UTC clock, not the local one", () => {
    // Local (Asia/Kolkata) would read 01:03 the next morning.
    expect(time(INSTANT)).toBe("19:33");
  });

  it("shortDateTime stays on the UTC day and clock", () => {
    const out = shortDateTime(INSTANT);
    expect(out.startsWith("10 Sep")).toBe(true);
    expect(out).toContain("19:33");
  });

  it("fullDateTime stays on the UTC day and clock", () => {
    const out = fullDateTime(INSTANT);
    expect(out.startsWith("10 September 2026")).toBe(true);
    expect(out).toContain("19:33");
  });

  it("longDate says 10 September, not 11", () => {
    expect(longDate(INSTANT)).toBe("10 September 2026");
  });

  it("longMonthDay says 10 September, not 11", () => {
    expect(longMonthDay(INSTANT)).toBe("10 September");
  });

  it("accepts a Date object the same way it accepts an ISO string", () => {
    expect(longMonthDay(new Date(INSTANT))).toBe("10 September");
  });

  it("accepts a Date built from a unix-seconds timestamp (the account page's invoice path)", () => {
    const unixSeconds = Date.parse(INSTANT) / 1000;
    expect(dateWithYear(new Date(unixSeconds * 1000)).endsWith("2026")).toBe(true);
    expect(dateWithYear(new Date(unixSeconds * 1000)).startsWith("10 Sep")).toBe(true);
  });
});

describe("adding calendar months to a moment", () => {
  // The day access ends for a one-payment price: purchase plus N months.
  const add = (iso: string, n: number) => addMonths(new Date(iso), n).toISOString();

  it("lands on the same day and time, N months on", () => {
    expect(add("2026-12-20T10:15:30.000Z", 12)).toBe("2027-12-20T10:15:30.000Z");
    expect(add("2026-12-20T10:15:30.000Z", 1)).toBe("2027-01-20T10:15:30.000Z");
  });

  it("stops at the end of a shorter month, and never spills into the next", () => {
    expect(add("2027-01-31T09:00:00.000Z", 1)).toBe("2027-02-28T09:00:00.000Z");
    expect(add("2028-01-31T09:00:00.000Z", 1)).toBe("2028-02-29T09:00:00.000Z");
    expect(add("2027-08-31T09:00:00.000Z", 1)).toBe("2027-09-30T09:00:00.000Z");
  });

  it("a year from 29 February is 28 February", () => {
    expect(add("2028-02-29T00:00:00.000Z", 12)).toBe("2029-02-28T00:00:00.000Z");
  });

  it("does not change the date it was given", () => {
    const d = new Date("2026-12-20T10:00:00.000Z");
    addMonths(d, 12);
    expect(d.toISOString()).toBe("2026-12-20T10:00:00.000Z");
  });
});

import { describe, it, expect } from "vitest";
import { datedAccessNote } from "@/lib/dated-access-words";

/** The few words beside an access row that has a day it ends (0102). */
describe("what is said beside dated access", () => {
  const NOW = new Date("2026-12-21T09:00:00Z");
  const END = "2027-12-20T10:00:00+00:00";

  it("running: until the day, with the year", () => {
    expect(datedAccessNote({ endsAt: END, status: "active" }, NOW)).toBe("until 20 Dec 2027");
  });

  it("run out: ended on the day", () => {
    expect(datedAccessNote({ endsAt: END, status: "canceled" }, new Date("2028-01-05T00:00:00Z"))).toBe("ended 20 Dec 2027");
  });

  it("taken away before its day (a refund): says nothing, the status already does", () => {
    expect(datedAccessNote({ endsAt: END, status: "canceled" }, NOW)).toBeNull();
  });

  it("no day at all: nothing", () => {
    expect(datedAccessNote({ endsAt: null, status: "active" }, NOW)).toBeNull();
    expect(datedAccessNote({ status: "active" }, NOW)).toBeNull();
  });
});

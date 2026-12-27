import { describe, expect, it } from "vitest";
import { seedSchedule, expectedTruth } from "./corpus-seed";
import { dayKeyInZone } from "@/lib/booking/availability";

const ZONE = "America/Chicago";
// 2026-12-30 is a Wednesday: 15:30 UTC is 9:30 AM in Chicago.
const WEEKDAY_MORNING = new Date("2026-12-30T15:30:00Z");
const LATE_EVENING = new Date("2026-12-31T03:30:00Z");   // Wed 9:30 PM Chicago
const SATURDAY = new Date("2027-01-02T18:00:00Z");       // Sat noon Chicago

function shape(now: Date) {
  const s = seedSchedule(now, ZONE);
  const day = (d: Date) => dayKeyInZone(d, ZONE);
  const today = day(now);
  return { s, day, today };
}

describe("seedSchedule", () => {
  it.each([["a weekday morning", WEEKDAY_MORNING], ["a late evening", LATE_EVENING], ["a Saturday", SATURDAY]])(
    "lays out the same shape on %s, relative to the real clock", (_n, now) => {
      const { s, day, today } = shape(now);
      expect(s.bookings.filter((b) => day(b.startsAt) === today)).toHaveLength(3);
      expect(s.bookings).toHaveLength(6);
      expect(s.bookings.filter((b) => b.dayOffset === 1)).toHaveLength(1);
      expect(s.bookings.filter((b) => b.dayOffset > 1 && b.dayOffset <= 6)).toHaveLength(2);
      for (const b of s.bookings.filter((x) => x.dayOffset > 0)) expect(b.startsAt.getTime()).toBeGreaterThan(now.getTime());
      const todayCalls = s.calls.filter((c) => c.dayOffset === 0);
      expect(todayCalls).toHaveLength(4);
      for (const c of todayCalls) {
        expect(day(c.startedAt)).toBe(today);
        expect(c.startedAt.getTime()).toBeLessThan(now.getTime());
      }
      expect(s.calls.filter((c) => c.dayOffset === -1)).toHaveLength(2);
      expect(s.calls.filter((c) => c.callbackAsked)).toHaveLength(1);
      expect(s.todos).toHaveLength(3);
      for (const t of s.todos) expect(t.dueAt.getTime()).toBeGreaterThan(now.getTime());
      expect(new Set(s.bookings.map((b) => b.startsAt.getTime())).size).toBe(6);
    });
  it("puts all three of today's jobs ahead of a weekday morning, so none needs a follow-up", () => {
    const { s } = shape(WEEKDAY_MORNING);
    expect(s.pastTodayCount).toBe(0);
    expect(s.bookings.filter((b) => b.pastAtRun)).toEqual([]);
  });
  it("in a late evening still seeds three today and says how many are already past", () => {
    const { s } = shape(LATE_EVENING);
    expect(s.pastTodayCount).toBe(3);
    expect(expectedTruth(s, ZONE).expectedNeedsAttention).toBe(6);
  });
  it("on a Saturday there is still a job tomorrow and two within the week", () => {
    const { s, day, today } = shape(SATURDAY);
    expect(day(s.bookings.find((b) => b.dayOffset === 1)!.startsAt)).not.toBe(today);
    expect(s.pastTodayCount).toBe(0);
  });
  it("states per-customer open To-dos and the expected total", () => {
    const t = expectedTruth(shape(WEEKDAY_MORNING).s, ZONE);
    expect(t.openTodosPerCustomer).toMatchObject({ "Marisol Treviño": 1, "Hector Salinas": 1, "Ofelia Barrera": 1, "Ramiro Cantú": 0 });
    expect(t.expectedNeedsAttention).toBe(3);
    expect(t.calls.find((c) => c.callbackAskedInTheCall)?.callbackTodoExists).toBe(true);
  });
});

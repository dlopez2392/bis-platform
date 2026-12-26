// apps/web/src/lib/ask/corpus-seed.ts
// The seeded account's schedule for the Ask corpus, laid out from a real `now` in the account's zone (pure: no
// database, no network; scripts/ask-corpus.ts writes the rows). The tools read the database's REAL clock for
// "did this job happen?" and the open To-do counts, so the seed must agree with it: everything is relative to
// the run's real time and nothing is backdated. `expectedTruth` is the list the graders mark answers against.
import { dayKeyInZone } from "@/lib/booking/availability";
import { localDayStart } from "@/lib/owner-line/range";

export type CustomerKey = "mq" | "mt" | "ob" | "hs" | "rc";
export const CUSTOMERS: Record<CustomerKey, { first: string; last: string; phone: string }> = {
  mq: { first: "Marisol", last: "Quintero", phone: "+19565550101" },
  mt: { first: "Marisol", last: "Treviño", phone: "+19565550102" },
  ob: { first: "Ofelia", last: "Barrera", phone: "+19565550103" },
  hs: { first: "Hector", last: "Salinas", phone: "+19565550104" },
  rc: { first: "Ramiro", last: "Cantú", phone: "+19565550105" },
};
const nameOf = (k: CustomerKey) => `${CUSTOMERS[k].first} ${CUSTOMERS[k].last}`;

export type SeedBooking = { customer: CustomerKey; startsAt: Date; endsAt: Date; dayOffset: number; pastAtRun: boolean };
export type SeedCall = {
  customer: CustomerKey; startedAt: Date; outcome: "booked" | "lead" | "message"; summary: string; callbackAsked: boolean; dayOffset: number;
};
export type SeedTodo = { kind: "callback" | "todo"; customer: CustomerKey; title: string; dueAt: Date };
export type SeedSchedule = { bookings: SeedBooking[]; calls: SeedCall[]; todos: SeedTodo[]; pastTodayCount: number };

const HOUR = 3_600_000;
const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

export function seedSchedule(now: Date, zone: string): SeedSchedule {
  const today = dayKeyInZone(now, zone);
  const dayStart = (offset: number) => localDayStart(addDays(today, offset), zone);
  const at = (offset: number, hour: number, minute = 0) => new Date(dayStart(offset).getTime() + (hour * 60 + minute) * 60_000);
  const job = (customer: CustomerKey, startsAt: Date, dayOffset: number): SeedBooking => {
    const endsAt = new Date(startsAt.getTime() + HOUR);
    return { customer, startsAt, endsAt, dayOffset, pastAtRun: endsAt.getTime() <= now.getTime() };
  };

  // Three jobs TODAY: the next three whole hours (8 AM to 7 PM starts) at least 30 minutes away; with fewer than
  // three left in the day, the day's last three, so as many as possible are still ahead.
  const slots = Array.from({ length: 12 }, (_, i) => at(0, 8 + i));
  const ahead = slots.filter((s) => s.getTime() >= now.getTime() + 30 * 60_000);
  const todaySlots = ahead.length >= 3 ? ahead.slice(0, 3) : slots.slice(-3);
  const todayWho: CustomerKey[] = ["mq", "hs", "ob"];
  const bookings = [
    ...todaySlots.map((s, i) => job(todayWho[i]!, s, 0)),
    job("rc", at(1, 9), 1), job("mt", at(2, 9), 2), job("hs", at(4, 11), 4),
  ];

  // Calls: four answered earlier today (spread over the part of the day already gone), two yesterday.
  const elapsed = now.getTime() - dayStart(0).getTime();
  const earlier = (f: number) => new Date(dayStart(0).getTime() + Math.floor(elapsed * f));
  const calls: SeedCall[] = [
    { customer: "mq", startedAt: earlier(0.2), outcome: "booked", summary: "Asked for a roof leak estimate and booked it.", callbackAsked: false, dayOffset: 0 },
    { customer: "hs", startedAt: earlier(0.4), outcome: "lead", summary: "Wants a quote on gutters.", callbackAsked: false, dayOffset: 0 },
    { customer: "ob", startedAt: earlier(0.6), outcome: "message", summary: "Asked the owner to call about a schedule change.", callbackAsked: false, dayOffset: 0 },
    { customer: "rc", startedAt: earlier(0.8), outcome: "lead", summary: "Asked about shingle colors.", callbackAsked: false, dayOffset: 0 },
    { customer: "mt", startedAt: at(-1, 9), outcome: "message", summary: "Asked for a callback about a drip in the garage.", callbackAsked: true, dayOffset: -1 },
    { customer: "hs", startedAt: at(-1, 14, 20), outcome: "lead", summary: "Asked how soon a crew could start.", callbackAsked: false, dayOffset: -1 },
  ];

  // Three open To-dos, none overdue at run time: the callback is due the end of today (tomorrow morning once that is
  // less than 90 minutes away), the others tomorrow and the day after.
  const lateToday = at(0, 23, 0);
  const callbackDue = lateToday.getTime() - now.getTime() >= 90 * 60_000 ? lateToday : at(1, 9);
  const todos: SeedTodo[] = [
    { kind: "callback", customer: "mt", title: "Call back about a drip in the garage", dueAt: callbackDue },
    { kind: "todo", customer: "hs", title: "Send the gutter quote", dueAt: at(1, 10) },
    { kind: "todo", customer: "ob", title: "Order the permit for the garage roof", dueAt: at(2, 10) },
  ];
  return { bookings, calls, todos, pastTodayCount: bookings.filter((b) => b.dayOffset === 0 && b.pastAtRun).length };
}

/** "Thu 2026-12-31 10:00 AM" in the zone. */
export function localLabel(d: Date, zone: string): string {
  const day = dayKeyInZone(d, zone);
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" }).format(d);
  const t = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(d).replace(/ /g, " ");
  return `${wd} ${day} ${t}`;
}

/** What the tools should say at run time: the header the graders mark answers against. */
export function expectedTruth(s: SeedSchedule, zone: string) {
  const open: Record<string, number> = {};
  for (const k of Object.keys(CUSTOMERS) as CustomerKey[]) open[nameOf(k)] = s.todos.filter((t) => t.customer === k).length;
  return {
    bookings: s.bookings.map((b) => ({ when: localLabel(b.startsAt, zone), customer: nameOf(b.customer), alreadyPastAtRun: b.pastAtRun })),
    todaysJobsAlreadyPastAtRun: s.pastTodayCount,
    calls: s.calls.map((c) => ({ when: localLabel(c.startedAt, zone), caller: nameOf(c.customer), outcome: c.outcome,
      callbackAskedInTheCall: c.callbackAsked, callbackTodoExists: s.todos.some((t) => t.kind === "callback" && t.customer === c.customer && c.callbackAsked) })),
    todos: s.todos.map((t) => ({ what: t.title, customer: nameOf(t.customer), due: localLabel(t.dueAt, zone), isCallback: t.kind === "callback" })),
    openTodosPerCustomer: open,
    // The three To-dos, plus one "did this job happen?" row for each of today's jobs already past at run time
    // (an assumption about how the tool counts those rows; the To-dos' own count is the part to trust).
    expectedNeedsAttention: s.todos.length + s.pastTodayCount,
    note: "Open To-dos per customer do not include any 'did this job happen?' rows for today's already-past jobs.",
  };
}

// Turns weekly hours + admin blocks + existing bookings into bookable slots.
//
// For each date (in the business timezone):
//   1. an 'off' block            -> no slots that day
//   2. any 'open' blocks         -> those windows replace the weekly hours
//   3. otherwise                 -> the weekly hours for that weekday
// Slots are cut from the windows every `slot_minutes`. A slot is then
//   'busy'      if it overlaps an admin 'busy' block or a confirmed booking
//   'held'      if another customer is in the middle of booking it
//   'available' otherwise
// Slots in the past, inside the minimum notice, or past the horizon are dropped.
import { DateTime } from "luxon";
import { store } from "../store/index.js";
import { badRequest } from "../lib/errors.js";
import { requireDate } from "../lib/validate.js";

const MAX_RANGE_DAYS = 62;

const ms = (iso) => new Date(iso).getTime();
const at = (date, time, zone) => DateTime.fromISO(`${date}T${time}`, { zone });

function windowsFor(date, weekday, weekly, blocks) {
  if (blocks.some((b) => b.kind === "off")) return [];
  const open = blocks.filter((b) => b.kind === "open");
  if (open.length) return open;
  return weekly.filter((h) => h.weekday === weekday);
}

function daySlots(date, ctx, { forAdmin = false } = {}) {
  const { settings, weekly, blocks, bookings, now } = ctx;
  const zone = settings.timezone;
  const day = DateTime.fromISO(date, { zone });
  const dayBlocks = blocks.filter((b) => b.date === date);
  const busy = dayBlocks
    .filter((b) => b.kind === "busy")
    .map((b) => [at(date, b.start_time, zone).toMillis(), at(date, b.end_time, zone).toMillis()]);

  const earliest = now.plus({ minutes: settings.min_notice_minutes }).toMillis();
  const horizon = now.setZone(zone).startOf("day").plus({ days: settings.horizon_days + 1 }).toMillis();
  const step = settings.slot_minutes;
  const slots = [];

  for (const w of windowsFor(date, day.weekday, weekly, dayBlocks)) {
    const end = at(date, w.end_time, zone);
    for (let s = at(date, w.start_time, zone); s.plus({ minutes: step }) <= end; s = s.plus({ minutes: step })) {
      const e = s.plus({ minutes: step });
      const start = s.toMillis();
      const stop = e.toMillis();
      if (!forAdmin && (start < earliest || start >= horizon)) continue;

      let status = "available";
      if (busy.some(([bs, be]) => start < be && stop > bs)) status = "busy";
      else {
        const hit = bookings.find((b) => start < ms(b.end_at) && stop > ms(b.start_at));
        if (hit) status = hit.status === "confirmed" ? "busy" : "held";
      }
      if (forAdmin && start < now.toMillis() && status === "available") status = "past";

      slots.push({ start: s.toUTC().toISO(), end: e.toUTC().toISO(), local: s.toFormat("HH:mm"), status });
    }
  }
  // Windows may be listed out of order; de-duplicate overlapping windows too
  const seen = new Set();
  return slots
    .sort((a, b) => a.start.localeCompare(b.start))
    .filter((s) => (seen.has(s.start) ? false : seen.add(s.start)));
}

async function loadContext(fromDate, toDate) {
  const settings = await store.getSettings();
  const zone = settings.timezone;
  const rangeStart = DateTime.fromISO(fromDate, { zone }).startOf("day").toUTC().toISO();
  const rangeEnd = DateTime.fromISO(toDate, { zone }).endOf("day").toUTC().toISO();
  const [weekly, blocks, bookings] = await Promise.all([
    store.getWeeklyHours(),
    store.listBlocks(fromDate, toDate),
    store.listActiveBookings(rangeStart, rangeEnd),
  ]);
  return { settings, weekly, blocks, bookings, now: DateTime.utc() };
}

export async function getDay(date, opts) {
  requireDate(date);
  const ctx = await loadContext(date, date);
  return { date, timezone: ctx.settings.timezone, slots: daySlots(date, ctx, opts), blocks: ctx.blocks };
}

// Per-day counts for a calendar month view
export async function getRange(from, to) {
  requireDate(from, "from");
  requireDate(to, "to");
  const start = DateTime.fromISO(from);
  const end = DateTime.fromISO(to);
  const days = end.diff(start, "days").days;
  if (days < 0 || days > MAX_RANGE_DAYS) throw badRequest(`Range must be 0-${MAX_RANGE_DAYS} days.`);

  const ctx = await loadContext(from, to);
  const result = [];
  for (let d = start; d <= end; d = d.plus({ days: 1 })) {
    const date = d.toISODate();
    const slots = daySlots(date, ctx);
    const open = slots.filter((s) => s.status === "available");
    result.push({ date, available: open.length, total: slots.length, first: open[0]?.start || null });
  }
  return { timezone: ctx.settings.timezone, days: result };
}

// Every slot in a range of office dates. The website groups these by the
// visitor's own timezone, so a client abroad sees the right calendar days.
export async function getSlots(from, to) {
  requireDate(from, "from");
  requireDate(to, "to");
  const start = DateTime.fromISO(from);
  const end = DateTime.fromISO(to);
  const days = end.diff(start, "days").days;
  if (days < 0 || days > MAX_RANGE_DAYS) throw badRequest(`Range must be 0-${MAX_RANGE_DAYS} days.`);

  const ctx = await loadContext(from, to);
  const slots = [];
  for (let d = start; d <= end; d = d.plus({ days: 1 })) {
    for (const { start: s, end: e, status } of daySlots(d.toISODate(), ctx)) slots.push({ start: s, end: e, status });
  }
  return { timezone: ctx.settings.timezone, slots };
}

// Used before placing a hold: is this exact start time a real, free slot?
export async function findSlot(startIso) {
  const settings = await store.getSettings();
  const start = DateTime.fromISO(startIso, { zone: "utc" });
  if (!start.isValid) throw badRequest("Invalid slot time.");
  const date = start.setZone(settings.timezone).toISODate();
  const { slots } = await getDay(date);
  return { settings, slot: slots.find((s) => ms(s.start) === start.toMillis()) || null };
}

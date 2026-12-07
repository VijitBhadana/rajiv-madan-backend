import { Router } from "express";
import rateLimit from "express-rate-limit";
import { DateTime } from "luxon";
import { store } from "../store/index.js";
import { ah, badRequest, notFound, unauthorized } from "../lib/errors.js";
import { requireDate, requireInt, requireTime, requireUuid, cleanText, DATE_RE } from "../lib/validate.js";
import { checkCredentials, requireAdmin, signAdminToken } from "../middleware/auth.js";
import * as availability from "../services/availability.js";
import * as bookings from "../services/bookings.js";
import { paymentMode } from "../services/payments.js";

const router = Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Try again in 15 minutes." },
});

router.post(
  "/login",
  loginLimiter,
  ah(async (req, res) => {
    const { username, password } = req.body || {};
    if (!checkCredentials(username, password)) throw unauthorized("Wrong username or password.");
    res.json({ token: signAdminToken(username), username });
  })
);

router.use(requireAdmin);

router.get("/me", (req, res) => res.json({ username: req.admin.sub, store: store.name, paymentMode }));

// ---------- Overview ----------
router.get(
  "/stats",
  ah(async (_req, res) => {
    const s = await store.getSettings();
    const now = DateTime.now().setZone(s.timezone);
    const upcoming = await store.listBookings({ status: "confirmed", from: now.toUTC().toISO(), limit: 500 });
    const todayEnd = now.endOf("day").toUTC().toISO();
    const weekEnd = now.plus({ days: 7 }).toUTC().toISO();
    const monthStart = now.startOf("month").toUTC().toISO();
    const thisMonth = await store.listBookings({ status: "confirmed", from: monthStart, to: now.endOf("month").toUTC().toISO(), limit: 1000 });
    res.json({
      today: upcoming.filter((b) => b.start_at <= todayEnd).length,
      week: upcoming.filter((b) => b.start_at <= weekEnd).length,
      upcoming: upcoming.length,
      monthRevenueCents: thisMonth.filter((b) => b.paid_at && !b.refunded).reduce((sum, b) => sum + b.amount_cents, 0),
      currency: s.currency,
      next: upcoming.slice(0, 5),
    });
  })
);

// ---------- Bookings ----------
router.get(
  "/bookings",
  ah(async (req, res) => {
    const { status, from, to } = req.query;
    if (status && !["held", "confirmed", "cancelled", "expired"].includes(status)) throw badRequest("Unknown status.");
    const s = await store.getSettings();
    const toIso = (d, end) => {
      if (!d) return undefined;
      if (!DATE_RE.test(d)) throw badRequest("Dates must look like 2026-10-19.");
      const day = DateTime.fromISO(d, { zone: s.timezone });
      return (end ? day.endOf("day") : day.startOf("day")).toUTC().toISO();
    };
    res.json(await store.listBookings({ status: status || undefined, from: toIso(from), to: toIso(to, true), limit: 500 }));
  })
);

router.post(
  "/bookings/:id/cancel",
  ah(async (req, res) => res.json(await bookings.adminCancel(req.params.id, { refund: Boolean(req.body?.refund) })))
);

// ---------- One day: slots + blocks + bookings ----------
router.get(
  "/schedule/:date",
  ah(async (req, res) => {
    const date = requireDate(req.params.date);
    const day = await availability.getDay(date, { forAdmin: true });
    const s = await store.getSettings();
    const start = DateTime.fromISO(date, { zone: s.timezone });
    const dayBookings = await store.listBookings({
      from: start.startOf("day").toUTC().toISO(),
      to: start.endOf("day").toUTC().toISO(),
    });
    res.json({ ...day, bookings: dayBookings.filter((b) => b.status !== "cancelled") });
  })
);

router.get(
  "/availability",
  ah(async (req, res) => res.json(await availability.getRange(req.query.from, req.query.to)))
);

// ---------- Date blocks (open hours / busy / day off) ----------
router.get(
  "/blocks",
  ah(async (req, res) => {
    res.json(await store.listBlocks(requireDate(req.query.from, "from"), requireDate(req.query.to, "to")));
  })
);

router.post(
  "/blocks",
  ah(async (req, res) => {
    const body = req.body || {};
    const kind = body.kind;
    if (!["open", "busy", "off"].includes(kind)) throw badRequest("kind must be open, busy or off.");
    const block = { date: requireDate(body.date), kind, note: cleanText(body.note, 200) || null, start_time: null, end_time: null };
    if (kind !== "off") {
      block.start_time = requireTime(body.startTime, "Start time");
      block.end_time = requireTime(body.endTime, "End time");
      if (block.end_time <= block.start_time) throw badRequest("End time must be after start time.");
    }
    res.status(201).json(await store.createBlock(block));
  })
);

router.delete(
  "/blocks/:id",
  ah(async (req, res) => {
    requireUuid(req.params.id);
    if (!(await store.deleteBlock(req.params.id))) throw notFound();
    res.json({ ok: true });
  })
);

// ---------- Weekly hours ----------
router.get("/weekly-hours", ah(async (_req, res) => res.json(await store.getWeeklyHours())));

router.put(
  "/weekly-hours",
  ah(async (req, res) => {
    const rows = Array.isArray(req.body?.hours) ? req.body.hours : null;
    if (!rows || rows.length > 50) throw badRequest("hours must be a list.");
    const clean = rows.map((r) => {
      const row = {
        weekday: requireInt(r.weekday, "weekday", 1, 7),
        start_time: requireTime(r.startTime ?? r.start_time, "Start time"),
        end_time: requireTime(r.endTime ?? r.end_time, "End time"),
      };
      if (row.end_time <= row.start_time) throw badRequest("End time must be after start time.");
      return row;
    });
    res.json(await store.setWeeklyHours(clean));
  })
);

// ---------- Settings ----------
router.get("/settings", ah(async (_req, res) => res.json(await store.getSettings())));

router.put(
  "/settings",
  ah(async (req, res) => {
    const b = req.body || {};
    const patch = {};
    if (b.price_cents !== undefined) patch.price_cents = requireInt(b.price_cents, "Price", 0, 10_000_00);
    if (b.slot_minutes !== undefined) patch.slot_minutes = requireInt(b.slot_minutes, "Duration", 10, 240);
    if (b.free_minutes !== undefined) patch.free_minutes = requireInt(b.free_minutes, "Free minutes", 0, 240);
    if (b.hold_minutes !== undefined) patch.hold_minutes = requireInt(b.hold_minutes, "Hold minutes", 2, 60);
    if (b.min_notice_minutes !== undefined) patch.min_notice_minutes = requireInt(b.min_notice_minutes, "Minimum notice", 0, 10_080);
    if (b.horizon_days !== undefined) patch.horizon_days = requireInt(b.horizon_days, "Booking window", 1, 365);
    if (b.timezone !== undefined) {
      if (!DateTime.local().setZone(String(b.timezone)).isValid) throw badRequest("Unknown timezone.");
      patch.timezone = String(b.timezone);
    }
    if (b.currency !== undefined) {
      if (!/^[A-Z]{3}$/.test(b.currency)) throw badRequest("Currency must be a 3-letter code like CAD.");
      patch.currency = b.currency;
    }
    res.json(await store.updateSettings(patch));
  })
);

export default router;

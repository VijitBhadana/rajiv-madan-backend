import { Router } from "express";
import rateLimit from "express-rate-limit";
import { store } from "../store/index.js";
import { ah } from "../lib/errors.js";
import * as availability from "../services/availability.js";
import * as bookings from "../services/bookings.js";
import { paymentMode } from "../services/payments.js";
import { config } from "../config.js";

const router = Router();

// Stops one visitor from locking every slot on the calendar
const holdLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 15,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many booking attempts. Please wait a few minutes and try again." },
});

router.get(
  "/config",
  ah(async (_req, res) => {
    const s = await store.getSettings();
    res.json({
      timezone: s.timezone,
      durationMinutes: s.slot_minutes,
      priceCents: s.price_cents,
      currency: s.currency,
      freeMinutes: s.free_minutes,
      holdMinutes: s.hold_minutes,
      horizonDays: s.horizon_days,
      paymentMode,
      stripePublishableKey: paymentMode === "stripe" ? config.stripe.publishableKey : null,
    });
  })
);

// ?from=YYYY-MM-DD&to=YYYY-MM-DD -> every slot (with status) in that range of office dates
router.get(
  "/availability/slots",
  ah(async (req, res) => {
    res.json(await availability.getSlots(req.query.from, req.query.to));
  })
);

// ?from=YYYY-MM-DD&to=YYYY-MM-DD -> available slot count per day
router.get(
  "/availability",
  ah(async (req, res) => {
    res.json(await availability.getRange(req.query.from, req.query.to));
  })
);

router.get(
  "/availability/:date",
  ah(async (req, res) => {
    const { date, timezone, slots } = await availability.getDay(req.params.date);
    // Never expose admin notes - only the slot states
    res.json({ date, timezone, slots: slots.map(({ start, end, local, status }) => ({ start, end, local, status })) });
  })
);

router.post(
  "/bookings/hold",
  holdLimiter,
  ah(async (req, res) => {
    res.status(201).json(await bookings.hold(req.body?.start, req.body?.releaseToken));
  })
);

router.get(
  "/bookings/:token",
  ah(async (req, res) => res.json(await bookings.get(req.params.token)))
);

router.delete(
  "/bookings/:token",
  ah(async (req, res) => res.json(await bookings.release(req.params.token)))
);

router.put(
  "/bookings/:token/details",
  ah(async (req, res) => res.json(await bookings.saveDetails(req.params.token, req.body)))
);

router.post(
  "/bookings/:token/payment",
  ah(async (req, res) => res.json(await bookings.startPayment(req.params.token)))
);

router.post(
  "/bookings/:token/confirm",
  ah(async (req, res) => res.json(await bookings.confirm(req.params.token, req.body)))
);

export default router;

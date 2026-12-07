import { DateTime } from "luxon";
import { store } from "../store/index.js";
import { findSlot } from "./availability.js";
import { config } from "../config.js";
import * as payments from "./payments.js";
import { badRequest, conflict, gone, notFound, HttpError } from "../lib/errors.js";
import { cleanText, requireEmail, requireText, requireUuid } from "../lib/validate.js";

const MEETING_TYPES = ["in_person", "phone", "video"];

// What the customer's browser is allowed to see about their own booking
export function publicView(b) {
  return {
    token: b.hold_token,
    status: b.status,
    start: b.start_at,
    end: b.end_at,
    expiresAt: b.expires_at,
    amountCents: b.amount_cents,
    currency: b.currency,
    firstName: b.first_name,
    lastName: b.last_name,
    email: b.email,
    phone: b.phone,
    meetingType: b.meeting_type,
    notes: b.notes,
    paid: Boolean(b.paid_at),
  };
}

const isLive = (b) => b.status === "held" && new Date(b.expires_at).getTime() > Date.now();

async function byToken(token) {
  requireUuid(token, "booking reference");
  const b = await store.getBookingByToken(token);
  if (!b) throw notFound("Booking not found.");
  return b;
}

function assertLive(b) {
  if (b.status === "confirmed") throw conflict("This booking is already confirmed.", "already_confirmed");
  if (!isLive(b)) throw gone("Your reserved time has expired. Please pick a time again.");
}

// ---------- Step 1: lock the slot ----------
export async function hold(start, releaseToken) {
  if (typeof start !== "string") throw badRequest("Pick a time first.");
  if (releaseToken) await release(releaseToken).catch(() => {});

  const { settings, slot } = await findSlot(start);
  if (!slot) throw conflict("That time is no longer offered. Please pick another.", "slot_unavailable");
  if (slot.status !== "available") {
    throw conflict("Someone else is booking this time right now. Please pick another slot.", "slot_taken");
  }

  const booking = await store.holdSlot({
    start_at: slot.start,
    end_at: slot.end,
    expires_at: DateTime.utc().plus({ minutes: settings.hold_minutes }).toISO(),
    amount_cents: settings.price_cents,
    currency: settings.currency,
  });
  // null = another customer won the race for this exact slot a moment ago
  if (!booking) throw conflict("Someone else is booking this time right now. Please pick another slot.", "slot_taken");
  return publicView(booking);
}

export async function get(token) {
  return publicView(await byToken(token));
}

export async function release(token) {
  const b = await byToken(token);
  if (b.status === "held") await store.updateBooking(b.id, { status: "cancelled" });
  return { ok: true };
}

// ---------- Step 2: customer details ----------
export async function saveDetails(token, body = {}) {
  const b = await byToken(token);
  assertLive(b);
  const meetingType = MEETING_TYPES.includes(body.meetingType) ? body.meetingType : "in_person";
  const updated = await store.updateBooking(b.id, {
    first_name: requireText(body.firstName, "First name", 80),
    last_name: requireText(body.lastName, "Last name", 80),
    email: requireEmail(body.email),
    phone: requireText(body.phone, "Phone number", 40),
    meeting_type: meetingType,
    notes: cleanText(body.notes, 2000) || null,
    subscribe: Boolean(body.subscribe),
  });
  return publicView(updated);
}

// ---------- Step 3: payment ----------
export async function startPayment(token) {
  const b = await byToken(token);
  assertLive(b);
  if (!b.email) throw badRequest("Please add your details first.");

  if (payments.paymentMode === "stripe") {
    const intent = await payments.createOrReuseIntent(b);
    if (intent.id !== b.payment_intent_id) {
      await store.updateBooking(b.id, { payment_intent_id: intent.id, payment_provider: "stripe" });
    }
    return {
      mode: "stripe",
      clientSecret: intent.client_secret,
      publishableKey: config.stripe.publishableKey,
      returnUrl: `${config.siteUrl}/contact?booking=${b.hold_token}`,
    };
  }
  if (payments.paymentMode === "demo") return { mode: "demo" };
  throw new HttpError(503, "Online payments are not available right now. Please call the office to book.", "payments_disabled");
}

function cleanBilling(billing = {}) {
  return {
    name: cleanText(billing.name, 120),
    street: cleanText(billing.street, 200),
    city: cleanText(billing.city, 100),
    province: cleanText(billing.province, 100),
    postalCode: cleanText(billing.postalCode, 20),
    country: cleanText(billing.country, 60),
  };
}

// Flip held -> confirmed. If the hold was lost meanwhile, refund and report it.
async function finalize(b, patch) {
  const confirmed = await store.confirmBooking(b.id, patch);
  if (confirmed) return confirmed;

  const fresh = await store.getBookingById(b.id);
  if (fresh?.status === "confirmed") return fresh;

  if (patch.payment_provider === "stripe" && patch.payment_intent_id && !fresh?.refunded) {
    await payments.refundIntent(patch.payment_intent_id);
    await store.updateBooking(b.id, { refunded: true });
  }
  throw conflict(
    "Sorry - your reserved time expired and was taken before payment finished. Any payment has been refunded. Please pick another time.",
    "hold_lost"
  );
}

export async function confirm(token, body = {}) {
  const b = await byToken(token);
  if (b.status === "confirmed") return publicView(b);
  const billing = cleanBilling(body.billing);

  if (payments.paymentMode === "stripe") {
    if (!b.payment_intent_id) throw badRequest("Payment has not been started.");
    const intent = await payments.retrieveIntent(b.payment_intent_id);
    if (intent.status === "processing") return { ...publicView(b), status: "processing" };
    if (intent.status !== "succeeded") throw new HttpError(402, "Payment was not completed. Please try again.", "payment_incomplete");
    const done = await finalize(b, {
      billing,
      payment_provider: "stripe",
      payment_intent_id: intent.id,
      paid_at: new Date().toISOString(),
    });
    return publicView(done);
  }

  if (payments.paymentMode === "demo") {
    assertLive(b);
    const done = await finalize(b, { billing, payment_provider: "demo", paid_at: new Date().toISOString() });
    return publicView(done);
  }
  throw new HttpError(503, "Online payments are not available right now.", "payments_disabled");
}

// Stripe webhook: confirms bookings even if the customer closed the tab after paying
export async function handlePaymentSucceeded(intent) {
  const id = intent.metadata?.booking_id;
  const b = id ? await store.getBookingById(id) : await store.getBookingByPaymentIntent(intent.id);
  if (!b || b.status === "confirmed") return;
  try {
    await finalize(b, {
      payment_provider: "stripe",
      payment_intent_id: intent.id,
      paid_at: new Date().toISOString(),
    });
  } catch (err) {
    console.warn(`[webhook] booking ${b.id}: ${err.message}`);
  }
}

// ---------- Admin ----------
export async function adminCancel(id, { refund = false } = {}) {
  requireUuid(id);
  const b = await store.getBookingById(id);
  if (!b) throw notFound("Booking not found.");
  const patch = { status: "cancelled" };
  if (refund && b.payment_provider === "stripe" && b.payment_intent_id && b.paid_at && !b.refunded) {
    await payments.refundIntent(b.payment_intent_id);
    patch.refunded = true;
  }
  return store.updateBooking(b.id, patch);
}

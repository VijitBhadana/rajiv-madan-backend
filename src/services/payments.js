// Payment provider. Stripe once STRIPE_SECRET_KEY + STRIPE_PUBLISHABLE_KEY are set,
// otherwise "demo" mode (no card is charged) for local development.
// Card details never touch this server: with Stripe they go straight from the
// browser to Stripe via the Payment Element.
import Stripe from "stripe";
import { config, useStripe } from "../config.js";

const stripe = useStripe ? new Stripe(config.stripe.secretKey) : null;

export const paymentMode = useStripe ? "stripe" : config.allowDemoPayments ? "demo" : "disabled";

export function getStripe() {
  return stripe;
}

export async function createOrReuseIntent(booking) {
  if (booking.payment_intent_id) {
    const existing = await stripe.paymentIntents.retrieve(booking.payment_intent_id);
    if (!["canceled", "succeeded"].includes(existing.status)) return existing;
  }
  return stripe.paymentIntents.create(
    {
      amount: booking.amount_cents,
      currency: booking.currency.toLowerCase(),
      automatic_payment_methods: { enabled: true },
      receipt_email: booking.email || undefined,
      description: `30 minute consultation with Rajiv Madan - ${booking.start_at}`,
      metadata: { booking_id: booking.id },
    },
    { idempotencyKey: `booking-${booking.id}-${booking.payment_intent_id || "first"}` }
  );
}

export async function retrieveIntent(id) {
  return stripe.paymentIntents.retrieve(id);
}

export async function refundIntent(id) {
  return stripe.refunds.create({ payment_intent: id });
}

export function constructWebhookEvent(rawBody, signature) {
  return stripe.webhooks.constructEvent(rawBody, signature, config.stripe.webhookSecret);
}

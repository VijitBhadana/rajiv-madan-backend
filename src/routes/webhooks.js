import express, { Router } from "express";
import { useStripe, config } from "../config.js";
import { constructWebhookEvent } from "../services/payments.js";
import { handlePaymentSucceeded } from "../services/bookings.js";

const router = Router();

// Stripe needs the raw body to verify the signature, so this route is mounted
// before express.json() in app.js.
router.post("/stripe", express.raw({ type: "application/json" }), async (req, res) => {
  if (!useStripe || !config.stripe.webhookSecret) return res.status(503).send("Stripe webhook not configured");

  let event;
  try {
    event = constructWebhookEvent(req.body, req.get("stripe-signature"));
  } catch (err) {
    return res.status(400).send(`Webhook signature error: ${err.message}`);
  }

  try {
    if (event.type === "payment_intent.succeeded") await handlePaymentSucceeded(event.data.object);
    res.json({ received: true });
  } catch (err) {
    console.error("[webhook]", err);
    res.status(500).send("Webhook handler failed");
  }
});

export default router;

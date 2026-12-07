import "dotenv/config";

const env = process.env;
const isProduction = env.NODE_ENV === "production";

const list = (value) =>
  (value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  isProduction,
  port: Number(env.PORT) || 5000,
  corsOrigins: list(env.CORS_ORIGINS || "http://localhost:5173"),
  siteUrl: (env.PUBLIC_SITE_URL || "http://localhost:5173").replace(/\/$/, ""),

  admin: {
    username: env.ADMIN_USERNAME || "admin",
    password: env.ADMIN_PASSWORD || "Admin@123",
  },
  jwtSecret: env.JWT_SECRET || "dev-only-secret-change-me",

  supabase: {
    url: env.SUPABASE_URL || "",
    serviceKey: env.SUPABASE_SERVICE_ROLE_KEY || "",
  },

  stripe: {
    secretKey: env.STRIPE_SECRET_KEY || "",
    publishableKey: env.STRIPE_PUBLISHABLE_KEY || "",
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || "",
  },

  allowDemoPayments: env.ALLOW_DEMO_PAYMENTS ? env.ALLOW_DEMO_PAYMENTS === "true" : !isProduction,
};

export const useSupabase = Boolean(config.supabase.url && config.supabase.serviceKey);
export const useStripe = Boolean(config.stripe.secretKey && config.stripe.publishableKey);

// Defaults used until the admin changes them (also seeded into Supabase by schema.sql)
export const defaultSettings = {
  timezone: "America/Toronto",
  slot_minutes: 30,
  price_cents: 25000,
  currency: "CAD",
  free_minutes: 10,
  hold_minutes: 10,
  min_notice_minutes: 120,
  horizon_days: 60,
};

// ISO weekday: 1 = Monday ... 7 = Sunday. Times are in the business timezone.
export const defaultWeeklyHours = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  start_time: "10:00",
  end_time: "17:00",
}));

export function warnAboutConfig() {
  if (config.jwtSecret === "dev-only-secret-change-me" || config.jwtSecret === "change-me-to-a-long-random-string") {
    const msg = "JWT_SECRET is not set - admin tokens are signed with a placeholder secret.";
    if (isProduction) throw new Error(msg);
    console.warn(`[config] ${msg}`);
  }
  if (!useSupabase) console.warn("[config] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing - using local file store (backend/data/db.json).");
  if (!useStripe) {
    console.warn(
      `[config] Stripe keys missing - ${config.allowDemoPayments ? "demo payments enabled (no card is charged)" : "payments disabled"}.`
    );
  }
}

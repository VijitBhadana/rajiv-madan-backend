import express from "express";
import cors from "cors";
import helmet from "helmet";
import { config } from "./config.js";
import { store } from "./store/index.js";
import { paymentMode } from "./services/payments.js";
import publicRoutes from "./routes/public.js";
import adminRoutes from "./routes/admin.js";
import webhookRoutes from "./routes/webhooks.js";

export const app = express();

app.set("trust proxy", 1);
app.use(helmet());
app.use(
  cors({
    origin(origin, cb) {
      // Allow server-to-server calls (no Origin) and the configured sites
      if (!origin || config.corsOrigins.includes(origin)) return cb(null, true);
      cb(null, false);
    },
  })
);

// Raw-body route first, then JSON for everything else
app.use("/api/webhooks", webhookRoutes);
app.use(express.json({ limit: "50kb" }));

app.get("/api/health", (_req, res) => res.json({ ok: true, store: store.name, paymentMode }));
app.use("/api", publicRoutes);
app.use("/api/admin", adminRoutes);

app.use("/api", (_req, res) => res.status(404).json({ error: "Not found." }));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || (err.type === "entity.parse.failed" ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 ? "Something went wrong on our side. Please try again." : err.message,
    code: err.code,
  });
});

# Rajiv Madan CPA – Booking API

Node.js (Express) backend for the **Book a Consultation** popup on the Contact page and the **/admin** panel.

- Data: **Supabase** (Postgres). Until keys are added it uses a local file, `backend/data/db.json`.
- Payments: **Stripe** (Payment Element). Until keys are added it runs in **demo mode** (no card is charged).

## Run locally

```bash
cd backend
npm install
cp .env.example .env     # already done once - edit values as needed
npm run dev              # http://localhost:5000
```

In a second terminal, from the project root: `npm run dev` (Vite proxies `/api` to port 5000).

- Booking popup: http://localhost:5173/contact → **Book your consultation**
- Admin panel: http://localhost:5173/admin → username `admin`, password `Admin@123` (set in `.env`)

## Adding Supabase later

1. Supabase dashboard → **SQL Editor** → paste all of `supabase/schema.sql` → **Run**.
2. Settings → API → copy the **Project URL** and the **service_role** key into `.env`:
   ```
   SUPABASE_URL=https://xxxx.supabase.co
   SUPABASE_SERVICE_ROLE_KEY=eyJ...
   ```
3. Restart the server. The startup log stops saying "using local file store".

The service_role key is server-only. Never put it in the frontend.

## Adding Stripe later

1. Stripe dashboard → Developers → API keys → put both keys in `.env`:
   ```
   STRIPE_SECRET_KEY=sk_live_... (or sk_test_...)
   STRIPE_PUBLISHABLE_KEY=pk_live_... (or pk_test_...)
   ```
2. Developers → Webhooks → add endpoint `https://<your-api-domain>/api/webhooks/stripe`
   with event `payment_intent.succeeded`, then copy the signing secret:
   ```
   STRIPE_WEBHOOK_SECRET=whsec_...
   ```
3. Restart. The payment step now shows Stripe's secure card form (Visa, Mastercard, Amex, debit and credit).
   Card numbers go straight from the browser to Stripe and never reach this server.

In production (`NODE_ENV=production`), demo payments are off by default, so bookings cannot be confirmed without Stripe.

## How the slot lock works

1. A client picks a time and presses **Next** → `POST /api/bookings/hold`.
2. The slot is saved as a `held` booking that expires after `hold_minutes` (default 10).
   While held, everyone else sees it as **On hold** and cannot select it.
3. Two clients pressing Next at the same instant: only one wins.
   - Supabase: a Postgres exclusion constraint (`bookings_no_overlap`) makes overlapping held/confirmed bookings impossible.
   - Local file: operations run one at a time in the single Node process.
4. Payment confirmed → booking becomes `confirmed` (shown as **Busy**).
   Timer runs out → the slot is released. If a payment somehow finishes after the hold was lost, Stripe refunds it automatically.

## Admin panel

| Page | What Rajiv can do |
| --- | --- |
| Overview | Today / this week / upcoming counts, paid this month, next consultations |
| Availability | Pick a date and: mark a time **busy** (meeting), set **free hours for that date** ("free 11 to 3"), or take the **day off**. Click a slot to toggle busy. |
| Weekly hours | Regular hours per weekday (default Mon–Fri 10:00–17:00), several ranges per day |
| Bookings | Search and view clients, cancel (with optional Stripe refund) |
| Settings | Price ($250), session length (30 min), free minutes (10), hold time, minimum notice, booking window, timezone |

Admin login is set by `ADMIN_USERNAME` / `ADMIN_PASSWORD` in `.env`. Change the password and `JWT_SECRET` before going live.

## API

Public
- `GET  /api/config` – price, duration, payment mode
- `GET  /api/availability?from=&to=` – free slot counts per day
- `GET  /api/availability/slots?from=&to=` – every slot with status (`available` / `busy` / `held`)
- `GET  /api/availability/:date`
- `POST /api/bookings/hold` `{ start, releaseToken? }`
- `GET|DELETE /api/bookings/:token`
- `PUT  /api/bookings/:token/details`
- `POST /api/bookings/:token/payment`
- `POST /api/bookings/:token/confirm`
- `POST /api/webhooks/stripe`

Admin (Bearer token from `POST /api/admin/login`)
- `GET /api/admin/me`, `/stats`, `/bookings`, `/schedule/:date`, `/availability`, `/blocks`, `/weekly-hours`, `/settings`
- `POST /api/admin/blocks`, `DELETE /api/admin/blocks/:id`, `PUT /api/admin/weekly-hours`, `PUT /api/admin/settings`, `POST /api/admin/bookings/:id/cancel`

## Deploying

The frontend is on Vercel. Host this API anywhere that runs Node 18+ (Render, Railway, a VPS) and then:
- set `CORS_ORIGINS` and `PUBLIC_SITE_URL` to the website address,
- set `VITE_API_URL=https://<your-api-domain>` in the Vercel project and redeploy the frontend.

Use Supabase in production. The local file store does not work on serverless or multi-instance hosting.

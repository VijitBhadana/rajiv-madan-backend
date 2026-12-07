// Supabase (Postgres) store. Run backend/supabase/schema.sql once before using it.
// The slot lock lives in the database: the bookings_no_overlap constraint plus
// the hold_slot() function make double-holding a time impossible, even across
// several server instances.
import { createClient } from "@supabase/supabase-js";
import { config, defaultSettings } from "../config.js";

const supabase = createClient(config.supabase.url, config.supabase.serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function check({ data, error }) {
  if (error) {
    const err = new Error(`Database error: ${error.message}`);
    err.cause = error;
    throw err;
  }
  return data;
}

// Postgres returns "10:00:00" and "+00:00" offsets - normalise to what the rest of the app uses
const hhmm = (t) => (t ? t.slice(0, 5) : t);
const iso = (t) => (t ? new Date(t).toISOString() : t);

const normBlock = (b) => b && { ...b, start_time: hhmm(b.start_time), end_time: hhmm(b.end_time) };
const normHours = (h) => h && { ...h, start_time: hhmm(h.start_time), end_time: hhmm(h.end_time) };
const normBooking = (b) =>
  b && {
    ...b,
    start_at: iso(b.start_at),
    end_at: iso(b.end_at),
    expires_at: iso(b.expires_at),
    paid_at: iso(b.paid_at),
    created_at: iso(b.created_at),
    updated_at: iso(b.updated_at),
  };

export const supabaseStore = {
  name: "supabase",

  async getSettings() {
    const row = check(await supabase.from("settings").select("*").eq("id", 1).maybeSingle());
    return { ...defaultSettings, ...(row || {}) };
  },
  async updateSettings(patch) {
    check(await supabase.from("settings").upsert({ id: 1, ...patch, updated_at: new Date().toISOString() }));
    return this.getSettings();
  },

  async getWeeklyHours() {
    const rows = check(
      await supabase.from("weekly_hours").select("*").order("weekday").order("start_time")
    );
    return rows.map(normHours);
  },
  async setWeeklyHours(rows) {
    check(await supabase.from("weekly_hours").delete().gte("id", 0));
    if (rows.length) check(await supabase.from("weekly_hours").insert(rows));
    return this.getWeeklyHours();
  },

  async listBlocks(fromDate, toDate) {
    const rows = check(
      await supabase
        .from("availability_blocks")
        .select("*")
        .gte("date", fromDate)
        .lte("date", toDate)
        .order("date")
        .order("start_time", { nullsFirst: true })
    );
    return rows.map(normBlock);
  },
  async createBlock(block) {
    return normBlock(check(await supabase.from("availability_blocks").insert(block).select().single()));
  },
  async deleteBlock(id) {
    const rows = check(await supabase.from("availability_blocks").delete().eq("id", id).select("id"));
    return rows.length > 0;
  },

  async listActiveBookings(fromIso, toIso) {
    const nowIso = new Date().toISOString();
    const rows = check(
      await supabase
        .from("bookings")
        .select("id,start_at,end_at,status,expires_at")
        .lt("start_at", toIso)
        .gt("end_at", fromIso)
        .or(`status.eq.confirmed,and(status.eq.held,expires_at.gt."${nowIso}")`)
    );
    return rows.map(normBooking);
  },

  async holdSlot({ start_at, end_at, expires_at, amount_cents, currency }) {
    const rows = check(
      await supabase.rpc("hold_slot", {
        p_start: start_at,
        p_end: end_at,
        p_expires: expires_at,
        p_amount: amount_cents,
        p_currency: currency,
      })
    );
    return rows && rows.length ? normBooking(rows[0]) : null;
  },

  async getBookingByToken(token) {
    return normBooking(check(await supabase.from("bookings").select("*").eq("hold_token", token).maybeSingle()));
  },
  async getBookingById(id) {
    return normBooking(check(await supabase.from("bookings").select("*").eq("id", id).maybeSingle()));
  },
  async getBookingByPaymentIntent(piId) {
    return normBooking(
      check(await supabase.from("bookings").select("*").eq("payment_intent_id", piId).maybeSingle())
    );
  },

  async updateBooking(id, patch) {
    return normBooking(
      check(
        await supabase
          .from("bookings")
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq("id", id)
          .select()
          .maybeSingle()
      )
    );
  },

  async confirmBooking(id, patch) {
    const rows = check(
      await supabase
        .from("bookings")
        .update({ ...patch, status: "confirmed", expires_at: null, updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "held")
        .select()
    );
    return rows.length ? normBooking(rows[0]) : null;
  },

  async listBookings({ status, from, to, limit = 200 } = {}) {
    let q = supabase.from("bookings").select("*").order("start_at").limit(limit);
    q = status ? q.eq("status", status) : q.neq("status", "expired");
    if (from) q = q.gte("start_at", from);
    if (to) q = q.lt("start_at", to);
    return check(await q).map(normBooking);
  },
};

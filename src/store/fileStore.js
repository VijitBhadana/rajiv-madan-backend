// Local JSON-file store, used until Supabase keys are added.
// Every operation runs synchronously between awaits, so in a single Node
// process two requests can never interleave inside holdSlot - that is what
// keeps the slot lock safe here. (Supabase uses a database constraint instead.)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { defaultSettings, defaultWeeklyHours } from "../config.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../data");
const file = path.join(dir, "db.json");

function load() {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {
      settings: { ...defaultSettings },
      weekly_hours: defaultWeeklyHours.map((h, i) => ({ id: i + 1, ...h })),
      availability_blocks: [],
      bookings: [],
    };
  }
}

const db = load();

function save() {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, file);
}

const now = () => new Date().toISOString();
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && aEnd > bStart;
const ms = (iso) => new Date(iso).getTime();
const isActive = (b, at = Date.now()) =>
  b.status === "confirmed" || (b.status === "held" && ms(b.expires_at) > at);

export const fileStore = {
  name: "file",

  async getSettings() {
    return { ...defaultSettings, ...db.settings };
  },
  async updateSettings(patch) {
    db.settings = { ...db.settings, ...patch, updated_at: now() };
    save();
    return this.getSettings();
  },

  async getWeeklyHours() {
    return [...db.weekly_hours].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
  },
  async setWeeklyHours(rows) {
    db.weekly_hours = rows.map((r, i) => ({ id: i + 1, ...r }));
    save();
    return this.getWeeklyHours();
  },

  async listBlocks(fromDate, toDate) {
    return db.availability_blocks
      .filter((b) => b.date >= fromDate && b.date <= toDate)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time || "").localeCompare(b.start_time || ""));
  },
  async createBlock(block) {
    const row = { id: crypto.randomUUID(), created_at: now(), note: null, ...block };
    db.availability_blocks.push(row);
    save();
    return row;
  },
  async deleteBlock(id) {
    const before = db.availability_blocks.length;
    db.availability_blocks = db.availability_blocks.filter((b) => b.id !== id);
    save();
    return db.availability_blocks.length < before;
  },

  async listActiveBookings(fromIso, toIso) {
    const at = Date.now();
    return db.bookings.filter((b) => isActive(b, at) && overlaps(ms(b.start_at), ms(b.end_at), ms(fromIso), ms(toIso)));
  },

  async holdSlot({ start_at, end_at, expires_at, amount_cents, currency }) {
    const at = Date.now();
    const s = ms(start_at);
    const e = ms(end_at);
    for (const b of db.bookings) {
      if (b.status === "held" && ms(b.expires_at) <= at && overlaps(ms(b.start_at), ms(b.end_at), s, e)) {
        b.status = "expired";
        b.updated_at = now();
      }
    }
    if (db.bookings.some((b) => isActive(b, at) && overlaps(ms(b.start_at), ms(b.end_at), s, e))) return null;

    const row = {
      id: crypto.randomUUID(),
      hold_token: crypto.randomUUID(),
      start_at,
      end_at,
      status: "held",
      expires_at,
      first_name: null,
      last_name: null,
      email: null,
      phone: null,
      meeting_type: null,
      notes: null,
      subscribe: false,
      billing: null,
      amount_cents,
      currency,
      payment_provider: null,
      payment_intent_id: null,
      paid_at: null,
      refunded: false,
      created_at: now(),
      updated_at: now(),
    };
    db.bookings.push(row);
    save();
    return { ...row };
  },

  async getBookingByToken(token) {
    const b = db.bookings.find((x) => x.hold_token === token);
    return b ? { ...b } : null;
  },
  async getBookingById(id) {
    const b = db.bookings.find((x) => x.id === id);
    return b ? { ...b } : null;
  },
  async getBookingByPaymentIntent(piId) {
    const b = db.bookings.find((x) => x.payment_intent_id === piId);
    return b ? { ...b } : null;
  },

  async updateBooking(id, patch) {
    const b = db.bookings.find((x) => x.id === id);
    if (!b) return null;
    Object.assign(b, patch, { updated_at: now() });
    save();
    return { ...b };
  },

  // Only flips held -> confirmed; returns null if the hold was lost meanwhile
  async confirmBooking(id, patch) {
    const b = db.bookings.find((x) => x.id === id);
    if (!b || b.status !== "held") return null;
    Object.assign(b, patch, { status: "confirmed", expires_at: null, updated_at: now() });
    save();
    return { ...b };
  },

  async listBookings({ status, from, to, limit = 200 } = {}) {
    return db.bookings
      .filter((b) => (status ? b.status === status : b.status !== "expired"))
      .filter((b) => (!from || b.start_at >= from) && (!to || b.start_at < to))
      .sort((a, b) => a.start_at.localeCompare(b.start_at))
      .slice(0, limit)
      .map((b) => ({ ...b }));
  },
};

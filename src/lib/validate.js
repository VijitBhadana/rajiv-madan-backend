import { DateTime } from "luxon";
import { badRequest } from "./errors.js";

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireDate(value, field = "date") {
  if (typeof value !== "string" || !DATE_RE.test(value) || !DateTime.fromISO(value).isValid) {
    throw badRequest(`${field} must be a date like 2026-10-19.`);
  }
  return value;
}

export function requireTime(value, field = "time") {
  if (typeof value !== "string" || !TIME_RE.test(value)) throw badRequest(`${field} must be a time like 10:00.`);
  return value;
}

export function requireUuid(value, field = "id") {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw badRequest(`Invalid ${field}.`);
  return value;
}

export function cleanText(value, max = 200) {
  if (value == null) return "";
  return String(value).trim().slice(0, max);
}

export function requireText(value, field, max = 200) {
  const text = cleanText(value, max);
  if (!text) throw badRequest(`${field} is required.`);
  return text;
}

export function requireEmail(value) {
  const email = cleanText(value, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) throw badRequest("Please enter a valid email address.");
  return email;
}

export function requireInt(value, field, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${field} must be a whole number between ${min} and ${max}.`);
  return n;
}

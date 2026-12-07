import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { unauthorized } from "../lib/errors.js";

const TOKEN_TTL = "12h";

// Constant-time string compare (hash first so lengths always match)
function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkCredentials(username, password) {
  const userOk = safeEqual(username || "", config.admin.username);
  const passOk = safeEqual(password || "", config.admin.password);
  return userOk && passOk;
}

export function signAdminToken(username) {
  return jwt.sign({ sub: username, role: "admin" }, config.jwtSecret, { expiresIn: TOKEN_TTL });
}

export function requireAdmin(req, _res, next) {
  const header = req.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    const payload = jwt.verify(token, config.jwtSecret);
    if (payload.role !== "admin") throw new Error("not admin");
    req.admin = payload;
    next();
  } catch {
    next(unauthorized());
  }
}

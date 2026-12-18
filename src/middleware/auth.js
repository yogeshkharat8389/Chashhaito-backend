import jwt from "jsonwebtoken";
import { pool } from "../db.js";
import { config } from "../config.js";
import { HttpError, monthYear } from "../utils/http.js";
import { TtlCache } from "../utils/memo.js";

const COOKIE = "cht_token";
const WEEK = 7 * 24 * 60 * 60 * 1000;
export const USER_COLS = "id, phone, name, location, lat, lng, photo_version, created_at";

// every API call needs the logged-in user; keep the row for a few seconds instead of one query per request
const userCache = new TtlCache({ ttl: 10000, max: 2000 });
export const forgetUser = (id) => (id == null ? userCache.clear() : userCache.delete(id));

export const photoUrl = (id, version) => (version > 0 ? `/api/users/${id}/photo?v=${version}` : null);

export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  phone: u.phone,
  location: u.location || "",
  lat: u.lat == null ? null : Number(u.lat),
  lng: u.lng == null ? null : Number(u.lng),
  photo: photoUrl(u.id, u.photo_version),
  since: monthYear(u.created_at),
});

export function startSession(res, userId) {
  const token = jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn: "7d" });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.cookieSecure, maxAge: WEEK, path: "/" });
}
export const endSession = (res) => res.clearCookie(COOKIE, { path: "/" });

// optional auth: fills req.user when a valid cookie is present
export async function loadUser(req, _res, next) {
  const token = req.cookies?.[COOKIE];
  if (token) {
    try {
      const { sub } = jwt.verify(token, config.jwtSecret);
      req.user = await userCache.wrap(sub, async () => {
        const [rows] = await pool.execute(`SELECT ${USER_COLS} FROM users WHERE id = ?`, [sub]);
        return rows[0] || null;
      });
    } catch {
      req.user = null;
    }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, "UNAUTHORIZED", "Please log in first."));
  next();
}

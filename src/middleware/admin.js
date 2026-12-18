import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { config } from "../config.js";
import { HttpError } from "../utils/http.js";

const COOKIE = "cht_admin";
const HOURS = 12;
const hash = config.admin.passwordHash || (config.admin.password ? bcrypt.hashSync(config.admin.password, 12) : "");

export const adminEnabled = !!(config.admin.phone && hash);
export const isAdminPhone = (phone) => adminEnabled && phone === config.admin.phone;
export const verifyAdminPassword = (pw) => bcrypt.compare(typeof pw === "string" ? pw : "", hash);

export function startAdminSession(res) {
  const token = jwt.sign({ role: "admin" }, config.jwtSecret, { expiresIn: `${HOURS}h`, audience: "admin" });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "strict", secure: config.cookieSecure, maxAge: HOURS * 3600 * 1000, path: "/" });
}
export const endAdminSession = (res) => res.clearCookie(COOKIE, { path: "/" });

export function isAdminRequest(req) {
  const token = req.cookies?.[COOKIE];
  if (!token) return false;
  try { return jwt.verify(token, config.jwtSecret, { audience: "admin" }).role === "admin"; } catch { return false; }
}
export function requireAdmin(req, _res, next) {
  if (!isAdminRequest(req)) return next(new HttpError(401, "UNAUTHORIZED", "Admin login required."));
  next();
}

import { Router } from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { pool } from "../db.js";
import { USER_COLS, publicUser, startSession, endSession, requireAuth, forgetUser } from "../middleware/auth.js";
import { HttpError, ah } from "../utils/http.js";
import * as v from "../utils/validate.js";
import { notifyUser, notifyAdmin } from "../notifications.js";
import { listCache } from "./requests.js";
import { isAdminPhone, verifyAdminPassword, startAdminSession } from "../middleware/admin.js";

const router = Router();
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "RATE_LIMITED", message: "Too many attempts. Please wait a few minutes." },
});
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12); // keeps login timing equal for unknown numbers

router.get("/me", (req, res) => res.json({ user: req.user ? publicUser(req.user) : null }));

router.post("/register", limiter, ah(async (req, res) => {
  const b = req.body || {};
  if (isAdminPhone(v.str(b.phone))) throw new HttpError(409, "DUPLICATE_PHONE", "This mobile number is already registered.");
  const phone = v.phone(b.phone), name = v.name(b.name), password = v.password(b.password), photo = v.photo(b.photo);
  const hash = await bcrypt.hash(password, 12);
  let id;
  try {
    const [r] = await pool.execute(
      "INSERT INTO users (phone, name, password_hash, photo, photo_mime, photo_version) VALUES (?, ?, ?, ?, ?, 1)",
      [phone, name, hash, photo.buffer, photo.mime]
    );
    id = r.insertId;
  } catch (e) {
    if (e.code === "ER_DUP_ENTRY") throw new HttpError(409, "DUPLICATE_PHONE", "This mobile number is already registered.");
    throw e;
  }
  const [[user]] = await pool.execute(`SELECT ${USER_COLS} FROM users WHERE id = ?`, [id]);
  notifyUser(id, { type: "system", title: "Welcome to CashHaiTo! Post your first request or browse nearby ones.", link: "/browse" }).catch(() => {});
  notifyAdmin({ type: "user", title: `New user: ${name}`, body: "+91 " + phone, tab: "users" });
  startSession(res, id);
  res.status(201).json({ user: publicUser(user) });
}));

router.post("/login", limiter, ah(async (req, res) => {
  const b = req.body || {};
  const phone = v.str(b.phone);
  const password = typeof b.password === "string" ? b.password : "";
  // the admin login is checked on its own and never touches the users table
  if (isAdminPhone(phone)) {
    if (!(await verifyAdminPassword(password))) throw new HttpError(401, "INVALID_CREDENTIALS", "Wrong mobile number or password.");
    startAdminSession(res);
    return res.json({ admin: true });
  }
  const [rows] = await pool.execute(`SELECT ${USER_COLS}, password_hash FROM users WHERE phone = ?`, [phone]);
  const row = rows[0];
  const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
  if (!row || !ok) throw new HttpError(401, "INVALID_CREDENTIALS", "Wrong mobile number or password.");
  startSession(res, row.id);
  res.json({ user: publicUser(row) });
}));

router.post("/logout", (_req, res) => {
  endSession(res);
  res.json({ ok: true });
});

// profile update
router.put("/profile", requireAuth, ah(async (req, res) => {
  const b = req.body || {};
  const name = v.name(b.name);
  const location = v.text(b.location, 255, "Location");
  const { lat, lng } = v.coords(b.lat, b.lng);
  if (b.photo) {
    const p = v.photo(b.photo);
    await pool.execute(
      "UPDATE users SET name=?, location=?, lat=?, lng=?, photo=?, photo_mime=?, photo_version=photo_version+1 WHERE id=?",
      [name, location || null, lat, lng, p.buffer, p.mime, req.user.id]
    );
  } else {
    await pool.execute("UPDATE users SET name=?, location=?, lat=?, lng=? WHERE id=?", [name, location || null, lat, lng, req.user.id]);
  }
  forgetUser(req.user.id);
  listCache.clear(); // listings show the name + photo version
  const [[user]] = await pool.execute(`SELECT ${USER_COLS} FROM users WHERE id = ?`, [req.user.id]);
  res.json({ user: publicUser(user) });
}));

export default router;

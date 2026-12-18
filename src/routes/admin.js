import { Router } from "express";
import { pool } from "../db.js";
import { chatPool } from "../chat/db.js";
import { hub } from "../chat/hub.js";
import { deleteUserChats } from "../chat/service.js";
import { config } from "../config.js";
import { isAdminRequest, requireAdmin, endAdminSession } from "../middleware/admin.js";
import { photoUrl, forgetUser } from "../middleware/auth.js";
import { listCache } from "./requests.js";
import { HttpError, ah, clampInt } from "../utils/http.js";
import rateLimit from "express-rate-limit";
import { sendReply, mailEnabled } from "../mailer.js";
import * as v from "../utils/validate.js";

const router = Router();
const OFF = Math.trunc(config.admin.tzOffsetMin) || 0;
const day = (col) => `DATE_FORMAT(DATE_ADD(${col}, INTERVAL ${OFF} MINUTE), '%Y-%m-%d')`;
const num = (v) => Number(v) || 0;

router.get("/me", (req, res) => res.json({ admin: isAdminRequest(req) }));
router.post("/logout", (_req, res) => { endAdminSession(res); res.json({ ok: true }); });
router.use(requireAdmin);

// last N days (in the admin's timezone), zero-filled
function fill(rows, days) {
  const m = new Map(rows.map((r) => [r.d, num(r.n)]));
  const out = [];
  const now = Date.now() + OFF * 60000;
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now - i * 86400000).toISOString().slice(0, 10);
    out.push({ d, n: m.get(d) || 0 });
  }
  return out;
}
const series = async (db, sql, days) => fill((await db.query(sql, [days])) [0], days);

const idOf = (req) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "NOT_FOUND", "Not found.");
  return id;
};
const like = (q) => "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
const qOf = (req) => (typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "");

// ---------------- overview ----------------
router.get("/overview", ah(async (_req, res) => {
  const D = 14;
  const [[u]] = await pool.query(`SELECT COUNT(*) AS total, COALESCE(SUM(created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY),0) AS d1, COALESCE(SUM(created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY),0) AS d7 FROM users`);
  const [[r]] = await pool.query(`SELECT COUNT(*) AS total, COALESCE(SUM(status='open'),0) AS open_n, COALESCE(SUM(status='completed'),0) AS done_n,
      COALESCE(SUM(status='open' AND type='cash'),0) AS cash_open, COALESCE(SUM(status='open' AND type='phonepe'),0) AS pp_open,
      COALESCE(SUM(CASE WHEN status='open' THEN amount END),0) AS open_amt, COALESCE(SUM(CASE WHEN status='completed' THEN amount END),0) AS done_amt,
      COALESCE(SUM(created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY),0) AS d1 FROM requests`);
  const [[v]] = await pool.query(`SELECT COUNT(*) AS d1v, COUNT(DISTINCT visitor) AS d1u FROM page_views WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY`);
  const [[v7]] = await pool.query(`SELECT COUNT(*) AS v, COUNT(DISTINCT visitor) AS u FROM page_views WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY`);
  const [[live]] = await pool.query(`SELECT COUNT(DISTINCT visitor) AS n FROM page_views WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 5 MINUTE`);
  const [[cm]] = await pool.query(`SELECT COUNT(*) AS n FROM contact_messages`);
  let chat = { conversations: 0, messages: 0, d1: 0, keys: 0 };
  try {
    const [[c]] = await chatPool.query(`SELECT (SELECT COUNT(*) FROM conversations) AS conversations, (SELECT COUNT(*) FROM messages) AS messages,
        (SELECT COUNT(*) FROM messages WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY) AS d1, (SELECT COUNT(*) FROM chat_keys) AS keys_n`);
    chat = { conversations: num(c.conversations), messages: num(c.messages), d1: num(c.d1), keys: num(c.keys_n) };
  } catch {}
  const [su, sr, sv, sm] = await Promise.all([
    series(pool, `SELECT ${day("created_at")} AS d, COUNT(*) AS n FROM users WHERE created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY d`, D),
    series(pool, `SELECT ${day("created_at")} AS d, COUNT(*) AS n FROM requests WHERE created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY d`, D),
    series(pool, `SELECT ${day("created_at")} AS d, COUNT(*) AS n FROM page_views WHERE created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY d`, D),
    series(chatPool, `SELECT ${day("created_at")} AS d, COUNT(*) AS n FROM messages WHERE created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY d`, D).catch(() => fill([], D)),
  ]);
  res.json({
    users: { total: num(u.total), d1: num(u.d1), d7: num(u.d7) },
    requests: { total: num(r.total), open: num(r.open_n), done: num(r.done_n), cashOpen: num(r.cash_open), ppOpen: num(r.pp_open), openAmt: num(r.open_amt), doneAmt: num(r.done_amt), d1: num(r.d1) },
    traffic: { views1d: num(v.d1v), visitors1d: num(v.d1u), views7d: num(v7.v), visitors7d: num(v7.u), live: num(live.n) },
    chat: { ...chat, online: hub.count() },
    contact: num(cm.n),
    series: { users: su, requests: sr, views: sv, messages: sm },
  });
}));

// ---------------- live (polled every few seconds) ----------------
router.get("/live", ah(async (_req, res) => {
  const [visitors] = await pool.query(
    `SELECT v.visitor, v.path, v.device, v.user_id, u.name, v.created_at
       FROM page_views v JOIN (SELECT MAX(id) AS mid FROM page_views WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 5 MINUTE GROUP BY visitor) l ON l.mid = v.id
       LEFT JOIN users u ON u.id = v.user_id ORDER BY v.id DESC LIMIT 50`);
  res.json({ chatOnline: hub.count(), visitors: visitors.map((x) => ({ id: x.visitor.slice(0, 6), path: x.path, device: x.device, name: x.name || null, at: x.created_at })) });
}));

// ---------------- users ----------------
router.get("/users", ah(async (req, res) => {
  const q = qOf(req), limit = clampInt(req.query.limit, 1, 100, 25), offset = clampInt(req.query.offset, 0, 1e6, 0);
  const where = q ? "WHERE u.name LIKE ? OR u.phone LIKE ? OR u.location LIKE ?" : "";
  const p = q ? [like(q), like(q), like(q)] : [];
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM users u ${where}`, p);
  const [rows] = await pool.query(
    `SELECT u.id, u.phone, u.name, u.location, u.photo_version, u.created_at,
            (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id) AS reqs,
            (SELECT COUNT(*) FROM requests r WHERE r.user_id = u.id AND r.status = 'completed') AS done
       FROM users u ${where} ORDER BY u.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]);
  res.json({ total: num(total), items: rows.map((u) => ({ id: u.id, phone: u.phone, name: u.name, location: u.location || "", photo: photoUrl(u.id, u.photo_version), at: u.created_at, reqs: num(u.reqs), done: num(u.done) })) });
}));

router.delete("/users/:id", ah(async (req, res) => {
  const id = idOf(req);
  const [r] = await pool.execute("DELETE FROM users WHERE id = ?", [id]);
  if (!r.affectedRows) throw new HttpError(404, "NOT_FOUND", "User not found.");
  forgetUser(id); listCache.clear();
  try { await deleteUserChats(id); } catch (e) { console.warn("chat cleanup failed:", e.message); }
  res.json({ ok: true });
}));

// ---------------- requests ----------------
router.get("/requests", ah(async (req, res) => {
  const q = qOf(req), limit = clampInt(req.query.limit, 1, 100, 25), offset = clampInt(req.query.offset, 0, 1e6, 0);
  const where = [], p = [];
  if (["open", "completed"].includes(req.query.status)) { where.push("r.status = ?"); p.push(req.query.status); }
  if (["cash", "phonepe"].includes(req.query.type)) { where.push("r.type = ?"); p.push(req.query.type); }
  if (q) { where.push("(r.area LIKE ? OR u.name LIKE ? OR u.phone LIKE ?)"); p.push(like(q), like(q), like(q)); }
  const W = where.length ? "WHERE " + where.join(" AND ") : "";
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM requests r JOIN users u ON u.id = r.user_id ${W}`, p);
  const [rows] = await pool.query(
    `SELECT r.id, r.type, r.amount, r.area, r.note, r.status, r.created_at, u.id AS uid, u.name, u.phone
       FROM requests r JOIN users u ON u.id = r.user_id ${W} ORDER BY r.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]);
  res.json({ total: num(total), items: rows });
}));
router.delete("/requests/:id", ah(async (req, res) => {
  const [r] = await pool.execute("DELETE FROM requests WHERE id = ?", [idOf(req)]);
  if (!r.affectedRows) throw new HttpError(404, "NOT_FOUND", "Request not found.");
  listCache.clear();
  res.json({ ok: true });
}));

// ---------------- contact-page messages (with e-mail reply) ----------------
router.get("/messages", ah(async (req, res) => {
  const limit = clampInt(req.query.limit, 1, 100, 25), offset = clampInt(req.query.offset, 0, 1e6, 0);
  const where = req.query.status === "new" ? "WHERE replied_at IS NULL" : req.query.status === "replied" ? "WHERE replied_at IS NOT NULL" : "";
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM contact_messages ${where}`);
  const [[{ unread }]] = await pool.query("SELECT COUNT(*) AS unread FROM contact_messages WHERE read_at IS NULL AND replied_at IS NULL");
  const [rows] = await pool.query(`SELECT id, name, email, message, read_at, reply, replied_at, created_at FROM contact_messages ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [limit, offset]);
  res.json({ total: num(total), unread: num(unread), mailEnabled, items: rows });
}));
router.post("/messages/:id/read", ah(async (req, res) => {
  await pool.execute("UPDATE contact_messages SET read_at = COALESCE(read_at, NOW()) WHERE id = ?", [idOf(req)]);
  res.json({ ok: true });
}));
const replyLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false, message: { error: "RATE_LIMITED", message: "Too many replies this hour." } });
router.post("/messages/:id/reply", replyLimiter, ah(async (req, res) => {
  const id = idOf(req);
  const reply = v.text(req.body?.reply, 5000, "Reply", { required: true });
  const [[m]] = await pool.execute("SELECT id, name, email, message FROM contact_messages WHERE id = ?", [id]);
  if (!m) throw new HttpError(404, "NOT_FOUND", "Message not found.");
  if (!mailEnabled) throw new HttpError(503, "SMTP_NOT_CONFIGURED", "E-mail sending is not set up yet. Add the SMTP_* settings to .env and restart the server.");
  try { await sendReply({ to: m.email, name: m.name, original: m.message, reply }); }
  catch (e) { console.error("[mail] reply failed:", e.message); throw new HttpError(502, "MAIL_FAILED", "The e-mail could not be sent. Check the SMTP settings and try again."); }
  await pool.execute("UPDATE contact_messages SET reply = ?, replied_at = NOW(), read_at = COALESCE(read_at, NOW()) WHERE id = ?", [reply, id]);
  res.json({ ok: true });
}));
router.delete("/messages/:id", ah(async (req, res) => {
  await pool.execute("DELETE FROM contact_messages WHERE id = ?", [idOf(req)]);
  res.json({ ok: true });
}));

// ---------------- admin notification bell ----------------
router.get("/notifications", ah(async (_req, res) => {
  const [rows] = await pool.query("SELECT id, type, title, body, tab, read_at, created_at FROM admin_notifications ORDER BY id DESC LIMIT 30");
  const [[{ n }]] = await pool.query("SELECT COUNT(*) AS n FROM admin_notifications WHERE read_at IS NULL");
  const [[{ m }]] = await pool.query("SELECT COUNT(*) AS m FROM contact_messages WHERE read_at IS NULL AND replied_at IS NULL");
  res.json({ unread: num(n), unreadMessages: num(m), items: rows.map((r) => ({ id: r.id, type: r.type, title: r.title, body: r.body, tab: r.tab, read: !!r.read_at, at: r.created_at })) });
}));
router.post("/notifications/read", ah(async (req, res) => {
  const id = parseInt(req.body?.id, 10);
  if (Number.isInteger(id) && id > 0) await pool.execute("UPDATE admin_notifications SET read_at = NOW() WHERE id = ? AND read_at IS NULL", [id]);
  else await pool.execute("UPDATE admin_notifications SET read_at = NOW() WHERE read_at IS NULL");
  res.json({ ok: true });
}));

// ---------------- traffic ----------------
router.get("/traffic", ah(async (req, res) => {
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
  const since = "created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY";
  const [[t]] = await pool.query(`SELECT COUNT(*) AS views, COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(user_id IS NOT NULL),0) AS members FROM page_views WHERE ${since}`, [days]);
  const [viewsRows] = await pool.query(`SELECT ${day("created_at")} AS d, COUNT(*) AS n FROM page_views WHERE ${since} GROUP BY d`, [days]);
  const [visRows] = await pool.query(`SELECT ${day("created_at")} AS d, COUNT(DISTINCT visitor) AS n FROM page_views WHERE ${since} GROUP BY d`, [days]);
  const [pages] = await pool.query(`SELECT path, COUNT(*) AS n, COUNT(DISTINCT visitor) AS u FROM page_views WHERE ${since} GROUP BY path ORDER BY n DESC LIMIT 12`, [days]);
  const [devices] = await pool.query(`SELECT device AS k, COUNT(DISTINCT visitor) AS n FROM page_views WHERE ${since} GROUP BY device ORDER BY n DESC`, [days]);
  const [refs] = await pool.query(`SELECT COALESCE(referrer, 'Direct / none') AS k, COUNT(*) AS n FROM page_views WHERE ${since} GROUP BY k ORDER BY n DESC LIMIT 8`, [days]);
  const [recent] = await pool.query(
    `SELECT v.id, v.path, v.device, v.referrer, v.created_at, u.name FROM page_views v LEFT JOIN users u ON u.id = v.user_id ORDER BY v.id DESC LIMIT 40`);
  res.json({
    days, totals: { views: num(t.views), visitors: num(t.visitors), members: num(t.members) },
    views: fill(viewsRows, days), visitors: fill(visRows, days),
    pages: pages.map((p) => ({ path: p.path, n: num(p.n), u: num(p.u) })),
    devices: devices.map((d) => ({ k: d.k, n: num(d.n) })),
    refs: refs.map((d) => ({ k: d.k, n: num(d.n) })),
    recent,
  });
}));

// ---------------- chat (metadata only: messages are end-to-end encrypted, the server cannot read them) ----------------
router.get("/chats", ah(async (_req, res) => {
  const [rows] = await chatPool.query(
    `SELECT c.id, c.user_lo, c.user_hi, c.created_at, c.last_message_at, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS n
       FROM conversations c ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 60`);
  const ids = [...new Set(rows.flatMap((r) => [r.user_lo, r.user_hi]))];
  const names = new Map();
  if (ids.length) {
    const [us] = await pool.query(`SELECT id, name, phone FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    us.forEach((u) => names.set(u.id, u));
  }
  const who = (id) => names.get(id) || { id, name: "Deleted user", phone: "" };
  const [[s]] = await chatPool.query(`SELECT (SELECT COUNT(*) FROM conversations) AS conversations, (SELECT COUNT(*) FROM messages) AS messages,
      (SELECT COUNT(*) FROM chat_keys) AS keys_n, (SELECT COUNT(DISTINCT sender_id) FROM messages WHERE created_at >= UTC_TIMESTAMP() - INTERVAL 7 DAY) AS active7`);
  res.json({
    stats: { conversations: num(s.conversations), messages: num(s.messages), keys: num(s.keys_n), active7: num(s.active7), online: hub.count() },
    items: rows.map((r) => ({ id: r.id, a: who(r.user_lo), b: who(r.user_hi), messages: num(r.n), last: r.last_message_at, since: r.created_at })),
  });
}));

export default router;

import { Router } from "express";
import { pool } from "../db.js";
import { config } from "../config.js";
import { requireAuth, photoUrl } from "../middleware/auth.js";
import { HttpError, ah, clampInt, monthYear } from "../utils/http.js";
import * as v from "../utils/validate.js";
import { notifyAdmin } from "../notifications.js";
import { TtlCache } from "../utils/memo.js";

const router = Router();
const MAX_OPEN = 10;

// Public listings are identical for every visitor (only the "mine" flag differs, added per viewer),
// so the raw rows are cached for 3 s and cleared the moment anything changes.
export const listCache = new TtlCache({ ttl: 3000, max: 300 });

const SELECT = `SELECT r.id, r.user_id, r.type, r.amount, r.area, r.note, r.lat, r.lng, r.status, r.created_at,
  u.name, u.photo_version, u.created_at AS user_since
  FROM requests r JOIN users u ON u.id = r.user_id`;

const shape = (r, viewerId) => ({
  id: r.id,
  type: r.type,
  amount: r.amount,
  area: r.area,
  note: r.note || "",
  status: r.status,
  name: r.name,
  photo: photoUrl(r.user_id, r.photo_version),
  since: monthYear(r.user_since),
  createdAt: r.created_at,
  lat: r.lat == null ? null : Number(r.lat),
  lng: r.lng == null ? null : Number(r.lng),
  mine: viewerId === r.user_id,
});

const idOf = (req) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "NOT_FOUND", "Request not found.");
  return id;
};
async function getOne(id, viewerId) {
  const [rows] = await pool.execute(`${SELECT} WHERE r.id = ?`, [id]);
  const r = rows[0];
  if (!r || (r.status !== "open" && r.user_id !== viewerId)) throw new HttpError(404, "NOT_FOUND", "Request not found.");
  return r;
}

// list: GET /api/requests?type=cash|phonepe&q=pune&mine=1&limit=50&offset=0
router.get("/", ah(async (req, res) => {
  const type = ["cash", "phonepe"].includes(req.query.type) ? req.query.type : null;
  const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
  const limit = clampInt(req.query.limit, 1, 100, 50);
  const offset = clampInt(req.query.offset, 0, 100000, 0);
  const mine = req.query.mine === "1";
  if (mine && !req.user) throw new HttpError(401, "UNAUTHORIZED", "Please log in first.");

  const where = [], params = [];
  if (mine) { where.push("r.user_id = ?"); params.push(req.user.id); }
  else where.push("r.status = 'open'");
  if (type) { where.push("r.type = ?"); params.push(type); }
  if (q) {
    const like = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
    where.push("(r.area LIKE ? OR u.name LIKE ?)");
    params.push(like, like);
  }
  const W = "WHERE " + where.join(" AND ");
  const load = async () => {
    // count and page run side by side on two connections instead of one after the other
    const [[[{ total }]], [rows]] = await Promise.all([
      pool.query(`SELECT COUNT(*) AS total FROM requests r ${q ? "JOIN users u ON u.id = r.user_id " : ""}${W}`, params),
      pool.query(`${SELECT} ${W} ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]),
    ]);
    return { rows, total: Number(total) };
  };
  const { rows, total } = mine ? await load() : await listCache.wrap(`${type}|${q}|${limit}|${offset}`, load);
  res.json({ items: rows.map((r) => shape(r, req.user?.id)), total });
}));

router.get("/:id", ah(async (req, res) => {
  const r = await getOne(idOf(req), req.user?.id);
  res.json({ request: shape(r, req.user?.id) });
}));

// phone number is only revealed to logged-in users
router.get("/:id/contact", requireAuth, ah(async (req, res) => {
  const id = idOf(req);
  await getOne(id, req.user.id);
  const [rows] = await pool.execute("SELECT u.phone FROM requests r JOIN users u ON u.id = r.user_id WHERE r.id = ?", [id]);
  res.json({ phone: rows[0].phone });
}));

router.post("/", requireAuth, ah(async (req, res) => {
  if (!req.user.photo_version) throw new HttpError(403, "PHOTO_REQUIRED", "Add a profile photo before posting.");
  const b = req.body || {};
  if (!["cash", "phonepe"].includes(b.type)) throw new HttpError(400, "VALIDATION", "Choose a request type.");
  const amount = v.amount(b.amount, config.maxAmount);
  const area = v.text(b.area, 255, "Location", { required: true });
  const note = v.text(b.note, 500, "Note");
  const { lat, lng } = v.coords(b.lat, b.lng);

  const [[{ n }]] = await pool.execute("SELECT COUNT(*) AS n FROM requests WHERE user_id = ? AND status = 'open'", [req.user.id]);
  if (n >= MAX_OPEN) throw new HttpError(409, "LIMIT_REACHED", `You already have ${MAX_OPEN} open requests.`);

  const [r] = await pool.execute(
    "INSERT INTO requests (user_id, type, amount, area, note, lat, lng) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [req.user.id, b.type, amount, area, note || null, lat, lng]
  );
  listCache.clear();
  notifyAdmin({ type: "request", title: `New ${b.type === "cash" ? "cash" : "PhonePe"} request: ₹${amount.toLocaleString("en-IN")}`, body: `${req.user.name} · ${area}`, tab: "requests" });
  res.status(201).json({ request: shape(await getOne(r.insertId, req.user.id), req.user.id) });
}));

// owner marks exchange as done -> closes request and records it in the wallet
router.post("/:id/complete", requireAuth, ah(async (req, res) => {
  const id = idOf(req);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute("SELECT id, user_id, type, amount, status FROM requests WHERE id = ? FOR UPDATE", [id]);
    const r = rows[0];
    if (!r || r.user_id !== req.user.id) throw new HttpError(404, "NOT_FOUND", "Request not found.");
    if (r.status !== "open") throw new HttpError(409, "NOT_OPEN", "This request is already closed.");
    await conn.execute("UPDATE requests SET status = 'completed' WHERE id = ?", [id]);
    // cash request = owner hands over cash and receives PhonePe money; phonepe request = owner sends PhonePe money
    await conn.execute("INSERT INTO transactions (user_id, request_id, kind, amount) VALUES (?, ?, ?, ?)",
      [req.user.id, id, r.type === "cash" ? "received" : "sent", r.amount]);
    await conn.commit();
    listCache.clear();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  res.json({ ok: true });
}));

router.delete("/:id", requireAuth, ah(async (req, res) => {
  const [r] = await pool.execute("DELETE FROM requests WHERE id = ? AND user_id = ?", [idOf(req), req.user.id]);
  if (!r.affectedRows) throw new HttpError(404, "NOT_FOUND", "Request not found.");
  listCache.clear();
  res.json({ ok: true });
}));

export default router;

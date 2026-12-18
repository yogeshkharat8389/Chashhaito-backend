import { Router } from "express";
import { pool } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { ah } from "../utils/http.js";

const router = Router();

router.get("/", requireAuth, ah(async (req, res) => {
  const [[t]] = await pool.execute(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'received' THEN amount END), 0) AS received,
            COALESCE(SUM(CASE WHEN kind = 'sent' THEN amount END), 0) AS sent
     FROM transactions WHERE user_id = ?`, [req.user.id]);
  const [items] = await pool.query(
    "SELECT id, kind, amount, status, created_at AS date FROM transactions WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50",
    [req.user.id]);
  const received = Number(t.received), sent = Number(t.sent);
  res.json({ received, sent, balance: received - sent, items });
}));

export default router;

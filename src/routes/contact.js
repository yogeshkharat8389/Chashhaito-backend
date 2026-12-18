import { Router } from "express";
import rateLimit from "express-rate-limit";
import { pool } from "../db.js";
import { ah } from "../utils/http.js";
import * as v from "../utils/validate.js";
import { notifyAdmin } from "../notifications.js";

const router = Router();
const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "RATE_LIMITED", message: "Too many messages. Please try again later." },
});

router.post("/", limiter, ah(async (req, res) => {
  const b = req.body || {};
  const name = v.name(b.name), email = v.email(b.email), message = v.text(b.message, 2000, "Message", { required: true });
  await pool.execute("INSERT INTO contact_messages (name, email, message, ip) VALUES (?, ?, ?, ?)", [name, email, message, req.ip || null]);
  notifyAdmin({ type: "contact", title: `New contact message from ${name}`, body: message.slice(0, 120), tab: "messages" });
  res.status(201).json({ ok: true });
}));

export default router;

import { Router } from "express";
import { pool } from "../db.js";

const router = Router();
const BOT = /bot|crawl|spider|slurp|facebookexternalhit|headless|lighthouse|pingdom|uptime/i;

function device(ua) {
  if (/ipad|tablet|playbook|silk/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return "tablet";
  if (/mobi|iphone|ipod|android/i.test(ua)) return "mobile";
  return "desktop";
}

// POST /api/track  { vid, path, ref }   -- anonymous page-view counter for the admin dashboard
router.post("/", (req, res) => {
  res.status(204).end();
  const ua = String(req.headers["user-agent"] || "");
  const b = req.body || {};
  if (BOT.test(ua) || typeof b.vid !== "string" || !/^[a-z0-9]{12,24}$/.test(b.vid)) return;
  let path = typeof b.path === "string" ? b.path.split(/[?#]/)[0] : "";
  if (!/^\/[A-Za-z0-9\-_/.]{0,150}$/.test(path) || path.startsWith("/admin")) return;
  path = path.replace(/^\/request\/\d+/, "/request/:id");
  let ref = null;
  try {
    const u = new URL(String(b.ref || ""));
    if (u.host && u.host !== req.headers.host) ref = u.host.slice(0, 120);
  } catch {}
  pool.execute("INSERT INTO page_views (visitor, user_id, path, referrer, device) VALUES (?, ?, ?, ?, ?)",
    [b.vid, req.user?.id ?? null, path, ref, device(ua)]).catch(() => {});
});

export default router;

// "last seen" for chat. Only a timestamp per user is stored (in the chat database).
import { chatPool as db } from "./db.js";

export async function touch(ids) {
  if (!ids.length) return;
  const ph = ids.map(() => "(?, CURRENT_TIMESTAMP(3))").join(",");
  await db.query(`INSERT INTO chat_presence (user_id, last_seen) VALUES ${ph} ON DUPLICATE KEY UPDATE last_seen = VALUES(last_seen)`, ids);
}

// seconds since each user was last connected (null = never seen)
export async function agoMap(ids) {
  const m = new Map();
  if (!ids.length) return m;
  const [rows] = await db.query(
    `SELECT user_id, TIMESTAMPDIFF(SECOND, last_seen, UTC_TIMESTAMP(3)) AS ago FROM chat_presence WHERE user_id IN (${ids.map(() => "?").join(",")})`, ids);
  rows.forEach((r) => m.set(r.user_id, Math.max(0, Number(r.ago))));
  return m;
}

// Bell notifications. User notifications never contain message text (chat is end-to-end encrypted).
import { pool } from "./db.js";
import { hub } from "./chat/hub.js";

export async function unreadCount(userId) {
  const [[r]] = await pool.execute("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL", [userId]);
  return Number(r.n);
}
const push = async (userId) => hub.emit(userId, { t: "notif", n: await unreadCount(userId) });

export async function notifyUser(userId, { type, title, link = null, ref = null }) {
  if (type === "message" && ref != null) {
    // group repeated messages from the same chat into one notification
    const [r] = await pool.execute(
      "UPDATE notifications SET cnt = cnt + 1, title = ? WHERE user_id = ? AND type = 'message' AND ref = ? AND read_at IS NULL", [title, userId, ref]);
    if (!r.affectedRows) await pool.execute("INSERT INTO notifications (user_id, type, ref, title, link) VALUES (?, 'message', ?, ?, ?)", [userId, ref, title, link]);
  } else {
    await pool.execute("INSERT INTO notifications (user_id, type, ref, title, link) VALUES (?, ?, ?, ?, ?)", [userId, type, ref, title, link]);
  }
  await push(userId);
}

// the user opened that chat -> its notification is done
export async function clearMessageNotification(userId, convId) {
  const [r] = await pool.execute("UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND type = 'message' AND ref = ? AND read_at IS NULL", [userId, convId]);
  if (r.affectedRows) await push(userId);
}

export async function listFor(userId) {
  const [rows] = await pool.query(
    "SELECT id, type, ref, title, link, cnt, read_at, updated_at FROM notifications WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 30", [userId]);
  return {
    unread: await unreadCount(userId),
    items: rows.map((r) => ({ id: r.id, type: r.type, title: r.title, link: r.link, count: r.cnt, read: !!r.read_at, at: r.updated_at })),
  };
}
export async function markRead(userId, id) {
  if (id) await pool.execute("UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND id = ? AND read_at IS NULL", [userId, id]);
  else await pool.execute("UPDATE notifications SET read_at = NOW() WHERE user_id = ? AND read_at IS NULL", [userId]);
  await push(userId);
}

// ---------- admin ----------
export async function notifyAdmin({ type, title, body = null, tab }) {
  try { await pool.execute("INSERT INTO admin_notifications (type, title, body, tab) VALUES (?, ?, ?, ?)", [type, title.slice(0, 160), body && body.slice(0, 255), tab]); } catch {}
}

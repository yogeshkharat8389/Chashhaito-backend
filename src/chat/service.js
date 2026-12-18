import { chatPool as db } from "./db.js";
import { pool as mainDb } from "../db.js";
import { HttpError } from "../utils/http.js";
import { photoUrl } from "../middleware/auth.js";
import { agoMap } from "./presence.js";
import { notifyUser, clearMessageNotification } from "../notifications.js";

const MAX_CT = 12000;            // bytes of ciphertext (≈ 2000 characters + overhead)
const b64 = (buf) => Buffer.from(buf).toString("base64");
const unb64 = (s, max, label) => {
  if (typeof s !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length > max * 2) throw new HttpError(400, "VALIDATION", `Invalid ${label}.`);
  return Buffer.from(s, "base64");
};

// ---------------- keys ----------------
export async function getKeys(userId) {
  const [[r]] = await db.execute("SELECT public_key, wrapped_key, wrap_salt, wrap_iv, kdf_iter FROM chat_keys WHERE user_id = ?", [userId]);
  if (!r) return { has: false };
  return { has: true, publicKey: b64(r.public_key), wrapped: b64(r.wrapped_key), salt: b64(r.wrap_salt), iv: b64(r.wrap_iv), iter: r.kdf_iter };
}

export async function putKeys(userId, b) {
  const pub = unb64(b?.publicKey, 100, "public key");
  if (pub.length !== 65 || pub[0] !== 4) throw new HttpError(400, "VALIDATION", "Invalid public key.");
  const wrapped = unb64(b.wrapped, 2000, "key backup");
  const salt = unb64(b.salt, 32, "salt");
  const iv = unb64(b.iv, 16, "iv");
  const iter = Number(b.iter);
  if (!Number.isInteger(iter) || iter < 100000 || iter > 2000000) throw new HttpError(400, "VALIDATION", "Invalid key settings.");
  try {
    await db.execute(
      "INSERT INTO chat_keys (user_id, public_key, wrapped_key, wrap_salt, wrap_iv, kdf_iter) VALUES (?, ?, ?, ?, ?, ?)",
      [userId, pub, wrapped, salt, iv, iter]);
  } catch (e) {
    // never silently replace an existing key (it would make old messages unreadable)
    if (e.code === "ER_DUP_ENTRY") throw new HttpError(409, "KEYS_EXIST", "Chat keys already exist.");
    throw e;
  }
}

// ---------------- conversations ----------------
const pair = (a, b) => (a < b ? [a, b] : [b, a]);

async function memberOf(userId, convId) {
  const id = Number(convId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "NOT_FOUND", "Chat not found.");
  const [[c]] = await db.execute("SELECT id, user_lo, user_hi FROM conversations WHERE id = ? AND (user_lo = ? OR user_hi = ?)", [id, userId, userId]);
  if (!c) throw new HttpError(404, "NOT_FOUND", "Chat not found.");
  return { id: c.id, peerId: c.user_lo === userId ? c.user_hi : c.user_lo };
}
export const peerOf = memberOf;

export async function openWith(userId, otherId) {
  if (!Number.isInteger(otherId) || otherId === userId) throw new HttpError(400, "VALIDATION", "You cannot chat with yourself.");
  const [[u]] = await mainDb.execute("SELECT id FROM users WHERE id = ?", [otherId]);
  if (!u) throw new HttpError(404, "NOT_FOUND", "User not found.");
  const [[k]] = await db.execute("SELECT 1 AS ok FROM chat_keys WHERE user_id = ?", [otherId]);
  if (!k) throw new HttpError(409, "PEER_NOT_READY", "This user has not turned on secure chat yet. Ask them to log in again, then try again.");
  const [lo, hi] = pair(userId, otherId);
  await db.execute("INSERT IGNORE INTO conversations (user_lo, user_hi) VALUES (?, ?)", [lo, hi]);
  const [[c]] = await db.execute("SELECT id FROM conversations WHERE user_lo = ? AND user_hi = ?", [lo, hi]);
  return c.id;
}

async function peersInfo(ids) {
  if (!ids.length) return new Map();
  const ph = ids.map(() => "?").join(",");
  const [users] = await mainDb.query(`SELECT id, name, photo_version FROM users WHERE id IN (${ph})`, ids);
  const [keys] = await db.query(`SELECT user_id, public_key FROM chat_keys WHERE user_id IN (${ph})`, ids);
  const kmap = new Map(keys.map((k) => [k.user_id, b64(k.public_key)]));
  const ago = await agoMap(ids).catch(() => new Map());
  return new Map(users.map((u) => [u.id, { id: u.id, name: u.name, photo: photoUrl(u.id, u.photo_version), publicKey: kmap.get(u.id) || null, ago: ago.has(u.id) ? ago.get(u.id) : null }]));
}

const shapeMsg = (m) => ({
  id: Number(m.id), cid: m.conversation_id, from: m.sender_id,
  ct: b64(m.ciphertext), iv: b64(m.iv),
  at: new Date(m.created_at).getTime(),
  delivered: !!m.delivered_at, read: !!m.read_at,
});

export async function listConversations(userId, isOnline = () => false) {
  const [rows] = await db.query(
    `SELECT c.id, IF(c.user_lo = ?, c.user_hi, c.user_lo) AS peer_id, c.created_at AS c_at,
            (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.sender_id <> ? AND m.read_at IS NULL) AS unread,
            lm.id AS m_id, lm.conversation_id AS m_cid, lm.sender_id AS m_from, lm.ciphertext AS m_ct, lm.iv AS m_iv,
            lm.created_at AS m_at, lm.delivered_at AS m_delivered, lm.read_at AS m_read
       FROM conversations c LEFT JOIN messages lm ON lm.id = c.last_message_id
      WHERE c.user_lo = ? OR c.user_hi = ?
      ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 100`,
    [userId, userId, userId, userId]);
  const peers = await peersInfo([...new Set(rows.map((r) => r.peer_id))]);
  return rows.filter((r) => peers.has(r.peer_id)).map((r) => ({
    id: r.id,
    peer: { ...peers.get(r.peer_id), online: isOnline(r.peer_id) },
    unread: Number(r.unread),
    last: r.m_id == null ? null : shapeMsg({ id: r.m_id, conversation_id: r.m_cid, sender_id: r.m_from, ciphertext: r.m_ct, iv: r.m_iv, created_at: r.m_at, delivered_at: r.m_delivered, read_at: r.m_read }),
  }));
}

export async function conversationItem(userId, convId, isOnline) {
  const all = await listConversations(userId, isOnline);
  const item = all.find((c) => c.id === Number(convId));
  if (!item) throw new HttpError(404, "NOT_FOUND", "Chat not found.");
  return item;
}

async function notifyNewMessage(peerId, senderId, convId) {
  const [[u]] = await mainDb.execute("SELECT name FROM users WHERE id = ?", [senderId]);
  await notifyUser(peerId, { type: "message", ref: convId, title: `New message from ${u ? u.name : "someone"}`, link: "/chat?c=" + convId });
}

// ---------------- messages ----------------
export async function listMessages(userId, convId, before, limit = 40) {
  await memberOf(userId, convId);
  const lim = Math.min(Math.max(parseInt(limit, 10) || 40, 1), 100);
  const bid = parseInt(before, 10);
  const [rows] = Number.isInteger(bid) && bid > 0
    ? await db.query("SELECT * FROM messages WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT ?", [convId, bid, lim])
    : await db.query("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?", [convId, lim]);
  return { items: rows.reverse().map(shapeMsg), more: rows.length === lim };
}

export async function sendMessage(userId, convId, ct, iv, isOnline = () => false) {
  const { id, peerId } = await memberOf(userId, convId);
  const peerOnline = isOnline(peerId);
  const ctBuf = unb64(ct, MAX_CT, "message");
  const ivBuf = unb64(iv, 16, "iv");
  if (ivBuf.length !== 12 || ctBuf.length < 17 || ctBuf.length > MAX_CT) throw new HttpError(400, "VALIDATION", "Invalid message.");
  const [r] = await db.execute(
    `INSERT INTO messages (conversation_id, sender_id, ciphertext, iv, delivered_at) VALUES (?, ?, ?, ?, ${peerOnline ? "CURRENT_TIMESTAMP(3)" : "NULL"})`,
    [id, userId, ctBuf, ivBuf]);
  await db.execute("UPDATE conversations SET last_message_id = ?, last_message_at = CURRENT_TIMESTAMP WHERE id = ?", [r.insertId, id]);
  notifyNewMessage(peerId, userId, id).catch(() => {}); // bell notification for the receiver (no message text)
  return {
    peerId,
    msg: { id: Number(r.insertId), cid: id, from: userId, ct: b64(ctBuf), iv: b64(ivBuf), at: Date.now(), delivered: !!peerOnline, read: false },
  };
}

export async function markRead(userId, convId) {
  const { id, peerId } = await memberOf(userId, convId);
  const [r] = await db.execute(
    "UPDATE messages SET read_at = CURRENT_TIMESTAMP(3), delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP(3)) WHERE conversation_id = ? AND sender_id <> ? AND read_at IS NULL",
    [id, userId]);
  clearMessageNotification(userId, id).catch(() => {});
  return { peerId, changed: r.affectedRows };
}

// on connect: everything waiting for this user counts as delivered. Returns the senders to tell.
export async function markDelivered(userId) {
  const [rows] = await db.execute(
    `SELECT DISTINCT m.conversation_id AS cid, m.sender_id AS sender FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.user_lo = ? OR c.user_hi = ?) AND m.sender_id <> ? AND m.delivered_at IS NULL`, [userId, userId, userId]);
  if (rows.length) {
    await db.execute(
      `UPDATE messages m JOIN conversations c ON c.id = m.conversation_id
          SET m.delivered_at = CURRENT_TIMESTAMP(3)
        WHERE (c.user_lo = ? OR c.user_hi = ?) AND m.sender_id <> ? AND m.delivered_at IS NULL`, [userId, userId, userId]);
  }
  return rows;
}

export async function unreadTotal(userId) {
  const [[r]] = await db.execute(
    `SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE (c.user_lo = ? OR c.user_hi = ?) AND m.sender_id <> ? AND m.read_at IS NULL`, [userId, userId, userId]);
  return Number(r.n);
}

export async function peerIdsOf(userId) {
  const [rows] = await db.execute("SELECT IF(user_lo = ?, user_hi, user_lo) AS p FROM conversations WHERE user_lo = ? OR user_hi = ?", [userId, userId, userId]);
  return rows.map((r) => r.p);
}

// used when the admin deletes a user
export async function deleteUserChats(userId) {
  await db.execute("DELETE FROM conversations WHERE user_lo = ? OR user_hi = ?", [userId, userId]);
  await db.execute("DELETE FROM chat_keys WHERE user_id = ?", [userId]);
}

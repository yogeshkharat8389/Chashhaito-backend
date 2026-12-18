import { WebSocketServer } from "ws";
import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { pool as mainDb } from "../db.js";
import { hub } from "./hub.js";
import * as svc from "./service.js";
import { touch } from "./presence.js";
import { unreadCount } from "../notifications.js";

const COOKIE = "cht_token";
const parseCookie = (h = "") => Object.fromEntries(h.split(";").map((p) => { const i = p.indexOf("="); return i < 0 ? [] : [p.slice(0, i).trim(), decodeURIComponent(p.slice(i + 1).trim())]; }).filter((x) => x.length));

async function notifyPresence(userId, online) {
  try { for (const p of await svc.peerIdsOf(userId)) hub.emit(p, { t: "presence", uid: userId, online, ago: 0 }); } catch {}
}

// Page changes reload the browser tab, which closes and re-opens the socket within a second or two.
// Only tell people "offline" if the user is still gone after this grace period.
const OFFLINE_GRACE_MS = 6000;
const pendingOffline = new Map(); // userId -> timer

export function attachWs(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 });

  server.on("upgrade", async (req, socket, head) => {
    try {
      if (!req.url || !req.url.startsWith("/ws")) return socket.destroy();
      // block other websites from opening a socket with the visitor's cookie
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) return socket.destroy();
      const token = parseCookie(req.headers.cookie)[COOKIE];
      if (!token) { socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return socket.destroy(); }
      const { sub } = jwt.verify(token, config.jwtSecret);
      const [[u]] = await mainDb.execute("SELECT id FROM users WHERE id = ?", [sub]);
      if (!u) { socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"); return socket.destroy(); }
      wss.handleUpgrade(req, socket, head, (ws) => onConnect(ws, u.id));
    } catch {
      socket.destroy();
    }
  });

  function onConnect(ws, userId) {
    ws.userId = userId;
    ws.alive = true;
    ws.peers = new Map(); // cid -> peerId (cached membership)
    ws.budget = 10;       // simple flood guard: refills every 3s
    const wentOnline = hub.add(userId, ws);
    const wasJustHere = pendingOffline.has(userId); // quick reload: peers never saw this user go offline
    if (wasJustHere) { clearTimeout(pendingOffline.get(userId)); pendingOffline.delete(userId); }

    ws.on("pong", () => { ws.alive = true; });
    ws.on("error", () => {});
    ws.on("close", () => {
      if (!hub.remove(userId, ws)) return;
      touch([userId]).catch(() => {}); // remember "last seen" right away
      clearTimeout(pendingOffline.get(userId));
      pendingOffline.set(userId, setTimeout(() => {
        pendingOffline.delete(userId);
        if (!hub.isOnline(userId)) notifyPresence(userId, false);
      }, OFFLINE_GRACE_MS));
    });
    ws.on("message", (raw) => handle(ws, raw).catch((e) => {
      ws.send(JSON.stringify({ t: "error", code: e.code || "ERROR", message: e.status ? e.message : "Something went wrong.", tmp: e.tmp }));
    }));

    (async () => {
      const [unread, peers, delivered, notif] = await Promise.all([svc.unreadTotal(userId), svc.peerIdsOf(userId), svc.markDelivered(userId), unreadCount(userId).catch(() => 0)]);
      touch([userId]).catch(() => {});
      ws.send(JSON.stringify({ t: "hello", unread, notif, online: peers.filter(hub.isOnline) }));
      for (const d of delivered) hub.emit(d.sender, { t: "delivered", cid: d.cid });
      if (wentOnline && !wasJustHere) notifyPresence(userId, true);
    })().catch(() => {});
  }

  async function peerFor(ws, cid) {
    if (!ws.peers.has(cid)) ws.peers.set(cid, (await svc.peerOf(ws.userId, cid)).peerId);
    return ws.peers.get(cid);
  }

  async function handle(ws, raw) {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    const uid = ws.userId;
    const cid = Number(m.cid);
    switch (m.t) {
      case "send": {
        if (ws.budget <= 0) { const e = new Error("You are sending too fast."); e.status = 429; e.code = "RATE_LIMITED"; e.tmp = m.tmp; throw e; }
        ws.budget--;
        let out;
        try { out = await svc.sendMessage(uid, cid, m.ct, m.iv, hub.isOnline); } catch (e) { e.tmp = m.tmp; throw e; }
        const tmp = typeof m.tmp === "string" ? m.tmp.slice(0, 40) : undefined;
        hub.emit(out.peerId, { t: "msg", msg: out.msg });
        hub.emit(uid, { t: "msg", msg: out.msg, tmp }); // all of my own tabs/devices
        break;
      }
      case "typing": {
        const peer = await peerFor(ws, cid);
        hub.emit(peer, { t: "typing", cid });
        break;
      }
      case "read": {
        const { peerId, changed } = await svc.markRead(uid, cid);
        if (changed) hub.emit(peerId, { t: "read", cid });
        hub.emit(uid, { t: "unread", n: await svc.unreadTotal(uid) });
        break;
      }
      default: break;
    }
  }

  const refill = setInterval(() => wss.clients.forEach((ws) => { ws.budget = 10; }), 3000);
  const beat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (!ws.alive) return ws.terminate();
      ws.alive = false; ws.ping();
    });
    touch(hub.onlineIds()).catch(() => {}); // keeps "last seen" accurate even if the server stops suddenly
  }, 30000);
  wss.on("close", () => { clearInterval(refill); clearInterval(beat); });
  return wss;
}

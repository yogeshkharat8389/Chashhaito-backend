import { Router } from "express";
import { pool as mainDb } from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { HttpError, ah } from "../utils/http.js";
import * as svc from "./service.js";
import { hub } from "./hub.js";

const router = Router();
router.use(requireAuth);

router.get("/keys/me", ah(async (req, res) => res.json(await svc.getKeys(req.user.id))));
router.put("/keys", ah(async (req, res) => { await svc.putKeys(req.user.id, req.body); res.json({ ok: true }); }));

router.get("/unread", ah(async (req, res) => res.json({ n: await svc.unreadTotal(req.user.id) })));

router.get("/conversations", ah(async (req, res) => res.json({ items: await svc.listConversations(req.user.id, hub.isOnline) })));

// start (or reopen) a chat with the owner of a request -- only registered users can be chatted with
router.post("/open", ah(async (req, res) => {
  const rid = parseInt(req.body?.requestId, 10);
  if (!Number.isInteger(rid)) throw new HttpError(400, "VALIDATION", "Missing request.");
  const [[r]] = await mainDb.execute("SELECT user_id FROM requests WHERE id = ?", [rid]);
  if (!r) throw new HttpError(404, "NOT_FOUND", "Request not found.");
  const cid = await svc.openWith(req.user.id, r.user_id);
  res.json({ conversation: await svc.conversationItem(req.user.id, cid, hub.isOnline) });
}));

router.get("/conversations/:id/messages", ah(async (req, res) => {
  res.json(await svc.listMessages(req.user.id, req.params.id, req.query.before, req.query.limit));
}));

// HTTP fallback for sending (the browser normally sends over the WebSocket)
router.post("/conversations/:id/messages", ah(async (req, res) => {
  const { peerId, msg } = await svc.sendMessage(req.user.id, req.params.id, req.body?.ct, req.body?.iv, hub.isOnline);
  const tmp = typeof req.body?.tmp === "string" ? req.body.tmp.slice(0, 40) : undefined;
  hub.emit(peerId, { t: "msg", msg });
  hub.emit(req.user.id, { t: "msg", msg, tmp });
  res.status(201).json({ msg });
}));

router.post("/conversations/:id/read", ah(async (req, res) => {
  const { peerId, changed } = await svc.markRead(req.user.id, req.params.id);
  if (changed) hub.emit(peerId, { t: "read", cid: Number(req.params.id) });
  hub.emit(req.user.id, { t: "unread", n: await svc.unreadTotal(req.user.id) });
  res.json({ ok: true });
}));

export default router;

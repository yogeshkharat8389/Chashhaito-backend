import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import { ah } from "../utils/http.js";
import * as n from "../notifications.js";

const router = Router();
router.use(requireAuth);
router.get("/", ah(async (req, res) => res.json(await n.listFor(req.user.id))));
router.post("/read", ah(async (req, res) => {
  const id = parseInt(req.body?.id, 10);
  await n.markRead(req.user.id, Number.isInteger(id) && id > 0 ? id : null);
  res.json({ ok: true });
}));
export default router;

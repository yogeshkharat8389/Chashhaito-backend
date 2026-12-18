import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { config } from "./config.js";
import { pool } from "./db.js";
import { loadUser } from "./middleware/auth.js";
import { HttpError, ah } from "./utils/http.js";
import authRoutes from "./routes/auth.js";
import requestRoutes from "./routes/requests.js";
import walletRoutes from "./routes/wallet.js";
import contactRoutes from "./routes/contact.js";
import adminRoutes from "./routes/admin.js";
import notificationRoutes from "./routes/notifications.js";
import trackRoutes from "./routes/track.js";
import chatRoutes from "./chat/routes.js";
import { attachWs } from "./chat/ws.js";
import { chatPool } from "./chat/db.js";
import { ensureSchema } from "./bootstrap.js";
import { adminEnabled } from "./middleware/admin.js";
import { precompressed } from "./utils/static.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// the built website lives in the frontend folder (override with FRONTEND_DIST)
const dist = process.env.FRONTEND_DIST ? path.resolve(process.env.FRONTEND_DIST) : path.resolve(__dirname, "../../frontend/dist");
const indexHtml = path.join(dist, "index.html");

const safeHost = (req) => /^[a-z0-9.\-]+(:\d+)?$/i.test(req.headers.host || "");

const app = express();
app.disable("x-powered-by");
app.set("query parser", "simple");
if (config.trustProxy) app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      fontSrc: ["'self'", "data:"],
      // ws:// / wss:// to this same host = live chat
      connectSrc: ["'self'", "https://nominatim.openstreetmap.org", (req) => (safeHost(req) ? `ws://${req.headers.host}` : "'self'"), (req) => (safeHost(req) ? `wss://${req.headers.host}` : "'self'")],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
    },
  },
}));
app.use(compression({ threshold: 1024 }));
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", ah(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
}));

// profile photos: public + cached for a year (URL carries ?v=version)
app.get("/api/users/:id/photo", ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const [rows] = Number.isInteger(id)
    ? await pool.execute("SELECT photo, photo_mime, photo_version FROM users WHERE id = ?", [id])
    : [[]];
  const u = rows[0];
  if (!u || !u.photo) throw new HttpError(404, "NOT_FOUND", "No photo.");
  const etag = `"p${id}-${u.photo_version}"`;
  res.set({ "Content-Type": u.photo_mime, "Cache-Control": "public, max-age=31536000, immutable", ETag: etag });
  if (req.headers["if-none-match"] === etag) return res.status(304).end();
  res.send(u.photo);
}));

app.use("/api", rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "RATE_LIMITED", message: "Too many requests. Slow down." },
}));
// "private, no-cache" = the browser must ask again, but gets a tiny 304 (via the automatic ETag) when nothing changed
app.use("/api", (_req, res, next) => { res.set("Cache-Control", "private, no-cache"); next(); });
app.use("/api", loadUser);
app.use("/api/auth", authRoutes);
app.use("/api/requests", requestRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/track", trackRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api", (_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "Unknown API route.")));

// ---- serve the built React app (hashed assets cached forever, html never) ----
if (fs.existsSync(indexHtml)) {
  app.use(precompressed(dist)); // ready-made .br / .gz files made at build time
  app.use(express.static(dist, {
    index: false,
    setHeaders: (res, file) => {
      res.setHeader("Cache-Control", file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache");
    },
  }));
  // any page URL (e.g. /browse) opens directly -- no 404 on refresh
  app.use((req, res, next) => {
    if (req.method !== "GET" || req.path.startsWith("/api")) return next();
    // SPA fallback: every client-side page URL gets the current React shell.
    // The HTML is never cached so a recovery reload always receives the latest app.
    res.set({
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      "Pragma": "no-cache",
      "Expires": "0",
      "X-CashHaiTo-SPA-Fallback": "1",
    });
    res.sendFile(indexHtml);
  });
} else {
  app.get("/", (_req, res) => res.type("text").send("API is running. Build the website first:  npm run build  (or run the dev servers:  npm run dev)"));
}

// ---- errors ----
app.use((err, _req, res, _next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, message: err.message });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "BAD_JSON", message: "Invalid request body." });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "TOO_LARGE", message: "Request is too large." });
  console.error(err);
  res.status(500).json({ error: "SERVER_ERROR", message: "Something went wrong on our side." });
});

// ---- start ----
try {
  await pool.query("SELECT 1");
} catch (e) {
  const hint = {
    ER_BAD_DB_ERROR: `Database "${config.db.database}" does not exist. Run database/cashhaito.sql in MySQL Workbench (or: npm run db:init).`,
    ER_ACCESS_DENIED_ERROR: "MySQL rejected the user/password. Check DB_USER and DB_PASSWORD in .env.",
    ECONNREFUSED: "Cannot reach MySQL. Is the MySQL service running on DB_HOST:DB_PORT?",
  }[e.code];
  console.error("\nDatabase connection failed:", hint || e.message, "\n");
  process.exit(1);
}
await ensureSchema();
if (!adminEnabled) console.warn("[admin] ADMIN_PHONE / ADMIN_PASSWORD are not set in .env: the admin panel is disabled.");
const server = app.listen(config.port, () => console.log(`CashHaiTo running on http://localhost:${config.port}`));
attachWs(server);

// keep the traffic table small: drop views older than 180 days (daily)
const prune = () => pool.query("DELETE FROM page_views WHERE created_at < UTC_TIMESTAMP() - INTERVAL 180 DAY").catch(() => {});
prune();
setInterval(prune, 24 * 3600 * 1000).unref();

const stop = () => server.close(() => Promise.all([pool.end(), chatPool.end()]).then(() => process.exit(0)));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

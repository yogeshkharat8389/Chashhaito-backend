import "dotenv/config";

const e = process.env;
const isProd = e.NODE_ENV === "production";

if (isProd && (!e.JWT_SECRET || e.JWT_SECRET.length < 32)) {
  console.error("FATAL: set JWT_SECRET (at least 32 characters) in .env");
  process.exit(1);
}

export const config = {
  isProd,
  port: Number(e.PORT) || 5000,
  db: {
    host: e.DB_HOST || "127.0.0.1",
    port: Number(e.DB_PORT) || 3306,
    user: e.DB_USER || "root",
    password: e.DB_PASSWORD ?? "",
    database: e.DB_NAME || "cashhaito",
    connectionLimit: Number(e.DB_POOL) || 10,
  },
  // Chat lives in its OWN database. Credentials default to the main ones.
  chatDb: {
    host: e.CHAT_DB_HOST || e.DB_HOST || "127.0.0.1",
    port: Number(e.CHAT_DB_PORT || e.DB_PORT) || 3306,
    user: e.CHAT_DB_USER || e.DB_USER || "root",
    password: e.CHAT_DB_PASSWORD ?? e.DB_PASSWORD ?? "",
    database: e.CHAT_DB_NAME || "cashhaito_chat",
    connectionLimit: Number(e.CHAT_DB_POOL) || 20,
  },
  // Only this login can open the admin panel (checked before the users table).
  admin: {
    phone: e.ADMIN_PHONE || "",
    password: e.ADMIN_PASSWORD || "",
    passwordHash: e.ADMIN_PASSWORD_HASH || "",
    tzOffsetMin: Number(e.ADMIN_TZ_OFFSET_MIN ?? 330), // IST: day buckets in the dashboard
  },
  // Outgoing e-mail (admin replies to contact messages). Leave empty to disable.
  smtp: {
    host: e.SMTP_HOST || "",
    port: Number(e.SMTP_PORT) || 587,
    secure: e.SMTP_SECURE === "true",           // true for port 465
    user: e.SMTP_USER || "",
    pass: e.SMTP_PASS || "",
    from: e.SMTP_FROM || e.SMTP_USER || "",
    replyTo: e.SMTP_REPLY_TO || "",
  },
  jwtSecret: e.JWT_SECRET || "dev-only-secret-change-me-dev-only-secret",
  cookieSecure: e.COOKIE_SECURE === "true",
  trustProxy: e.TRUST_PROXY === "true",
  maxAmount: Number(e.MAX_AMOUNT) || 1000000,
};

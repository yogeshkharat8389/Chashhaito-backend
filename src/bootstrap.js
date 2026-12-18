// Makes sure the chat database and the traffic table exist, so a missing manual step never breaks the site.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { config } from "./config.js";
import { pool } from "./db.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../database");

async function run(creds, file, swap = []) {
  const { database, connectionLimit, ...conn } = creds;
  let sql = await fs.readFile(path.join(dir, file), "utf8");
  for (const [from, to] of swap) sql = sql.replaceAll(from, to);
  const c = await mysql.createConnection({ ...conn, multipleStatements: true });
  try { await c.query(sql); } finally { await c.end(); }
}

// adds the new contact-message columns to a database created by an older version
async function upgradeContactColumns() {
  const add = [
    ["read_at", "ALTER TABLE contact_messages ADD COLUMN read_at TIMESTAMP NULL AFTER ip"],
    ["reply", "ALTER TABLE contact_messages ADD COLUMN reply VARCHAR(5000) NULL AFTER read_at"],
    ["replied_at", "ALTER TABLE contact_messages ADD COLUMN replied_at TIMESTAMP NULL AFTER reply"],
  ];
  for (const [col, ddl] of add) {
    const [r] = await pool.execute(
      "SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'contact_messages' AND column_name = ?", [col]);
    if (!r.length) await pool.query(ddl);
  }
}

// extra indexes for the hot listing query (safe to run on every start)
async function ensureIndexes() {
  const idx = [["requests", "idx_requests_status_type_created", "ALTER TABLE requests ADD INDEX idx_requests_status_type_created (status, type, created_at)"]];
  for (const [table, name, ddl] of idx) {
    const [r] = await pool.execute(
      "SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ? LIMIT 1", [table, name]);
    if (!r.length) await pool.query(ddl);
  }
}

export async function ensureSchema() {
  const main = config.db.database, chat = config.chatDb.database;
  try { await run(config.db, "tracking.sql", [["USE cashhaito;", `USE \`${main}\`;`]]); }
  catch (e) { console.warn("[setup] could not prepare traffic table (run database/tracking.sql):", e.message); }
  try { await run(config.db, "notifications.sql", [["USE cashhaito;", `USE \`${main}\`;`]]); await upgradeContactColumns(); }
  catch (e) { console.warn("[setup] could not prepare notifications (run database/notifications.sql):", e.message); }
  try { await ensureIndexes(); }
  catch (e) { console.warn("[setup] could not add indexes:", e.message); }
  try { await run(config.chatDb, "chat_database.sql", [["cashhaito_chat", chat]]); }
  catch (e) { console.warn(`[setup] could not prepare chat database (run database/chat_database.sql):`, e.message); }
}

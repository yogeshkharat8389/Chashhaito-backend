// Runs database/cashhaito.sql (and demo_data.sql with --demo) without Workbench.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { config } from "../config.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../database");
const files = ["cashhaito.sql", "tracking.sql", "notifications.sql", ...(process.argv.includes("--demo") ? ["demo_data.sql"] : [])];
const { database, connectionLimit, ...conn } = config.db;
const { database: _d, connectionLimit: _c, ...chatConn } = config.chatDb;

const c = await mysql.createConnection({ ...conn, multipleStatements: true });
for (const f of files) {
  await c.query(await fs.readFile(path.join(dir, f), "utf8"));
  console.log("ran", f);
}
await c.end();

// chat has its own database (cashhaito_chat) and, optionally, its own MySQL user
const cc = await mysql.createConnection({ ...chatConn, multipleStatements: true });
await cc.query(await fs.readFile(path.join(dir, "chat_database.sql"), "utf8"));
console.log("ran chat_database.sql");
await cc.end();

import mysql from "mysql2/promise";
import { config } from "../config.js";

// Separate pool, separate database: cashhaito_chat
export const chatPool = mysql.createPool({
  ...config.chatDb,
  waitForConnections: true,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  queueLimit: 0,
  charset: "utf8mb4",
  decimalNumbers: true,
  timezone: "Z",
});
chatPool.on("connection", (c) => c.query("SET time_zone = '+00:00'"));

import mysql from "mysql2/promise";
import { config } from "./config.js";

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  queueLimit: 0,
  charset: "utf8mb4",
  decimalNumbers: true,
  timezone: "Z",
});

// keep every connection in UTC so day-bucketing in the dashboard is predictable
pool.on("connection", (c) => c.query("SET time_zone = '+00:00'"));

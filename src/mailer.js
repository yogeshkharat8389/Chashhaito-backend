import nodemailer from "nodemailer";
import { config } from "./config.js";

const c = config.smtp;
export const mailEnabled = !!(c.host && c.from);
let transport = null;

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

export async function sendReply({ to, name, original, reply }) {
  if (!mailEnabled) { const e = new Error("E-mail is not set up."); e.code = "SMTP_NOT_CONFIGURED"; throw e; }
  transport ||= nodemailer.createTransport({
    host: c.host, port: c.port, secure: c.secure,
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000,
  });
  const quoted = original.split("\n").map((l) => "> " + l).join("\n");
  await transport.sendMail({
    from: `"CashHaiTo Support" <${c.from}>`,
    to,
    replyTo: c.replyTo || c.from,
    subject: "Re: your message to CashHaiTo",
    text: `${reply}\n\n--\nCashHaiTo Support\n\nOn your message to us:\n${quoted}\n`,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111;line-height:1.5">
      <div style="white-space:pre-wrap">${esc(reply)}</div>
      <p style="margin-top:20px">— CashHaiTo Support</p>
      <div style="margin-top:20px;padding-left:12px;border-left:3px solid #16a34a;color:#555;white-space:pre-wrap"><small>Your message to us:</small><br>${esc(original)}</div></div>`,
  });
}

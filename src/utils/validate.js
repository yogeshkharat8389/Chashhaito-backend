import { HttpError } from "./http.js";

const bad = (msg, code = "VALIDATION") => new HttpError(400, code, msg);
export const str = (v) => (typeof v === "string" ? v.trim() : "");

export function phone(v) {
  const p = str(v);
  if (!/^[6-9]\d{9}$/.test(p)) throw bad("Enter a valid 10-digit Indian mobile number.", "INVALID_PHONE");
  return p;
}
export function name(v) {
  const n = str(v).replace(/\s+/g, " ");
  if (n.length < 2 || n.length > 100) throw bad("Name must be 2 to 100 characters.");
  return n;
}
export function password(v) {
  if (typeof v !== "string" || v.length < 6 || v.length > 72) throw bad("Password must be 6 to 72 characters.", "INVALID_PASSWORD");
  return v;
}
export function text(v, max, label, { required = false } = {}) {
  const s = str(v);
  if (required && !s) throw bad(`${label} is required.`);
  if (s.length > max) throw bad(`${label} is too long (max ${max} characters).`);
  return s;
}
export function email(v) {
  const e = str(v);
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad("Enter a valid email address.", "INVALID_EMAIL");
  return e;
}
export function coords(lat, lng) {
  if (lat == null || lat === "" || lng == null || lng === "") return { lat: null, lng: null };
  const a = Number(lat), b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) throw bad("Invalid location.");
  return { lat: +a.toFixed(6), lng: +b.toFixed(6) };
}
export function amount(v, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw bad(`Amount must be a whole number between 1 and ${max}.`, "INVALID_AMOUNT");
  return n;
}
// accepts a data: URL, checks type, size and magic bytes, returns raw bytes
export function photo(v) {
  if (typeof v !== "string") throw bad("A profile photo is required.", "PHOTO_REQUIRED");
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m) throw bad("Photo must be a JPEG, PNG or WebP image.", "INVALID_PHOTO");
  const buf = Buffer.from(m[2], "base64");
  if (buf.length < 100 || buf.length > 300 * 1024) throw bad("Photo is too large (max 300 KB).", "INVALID_PHOTO");
  const ok = {
    jpeg: buf[0] === 0xff && buf[1] === 0xd8,
    png: buf.subarray(1, 4).toString() === "PNG",
    webp: buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP",
  }[m[1]];
  if (!ok) throw bad("That file is not a valid image.", "INVALID_PHOTO");
  return { buffer: buf, mime: `image/${m[1]}` };
}

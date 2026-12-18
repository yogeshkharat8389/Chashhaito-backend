// Serves the .br / .gz copies that `npm run build` writes next to each JS/CSS/HTML file.
// Brotli is ~20% smaller than gzip, and nothing is compressed at request time.
import fs from "node:fs";
import path from "node:path";

export function precompressed(root) {
  const have = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".br") || e.name.endsWith(".gz")) have.add(p);
    }
  };
  try { walk(root); } catch { /* no build yet */ }
  if (!have.size) return (_req, _res, next) => next();

  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    let rel;
    try { rel = decodeURIComponent(req.path); } catch { return next(); }
    const file = path.join(root, path.normalize(rel));
    if (!file.startsWith(root + path.sep)) return next();
    const accept = req.headers["accept-encoding"] || "";
    const pick = [["br", ".br"], ["gzip", ".gz"]].find(([enc, ext]) => accept.includes(enc) && have.has(file + ext));
    if (!pick) return next();
    res.setHeader("Content-Encoding", pick[0]);
    res.setHeader("Vary", "Accept-Encoding");
    res.type(path.extname(file));
    req.url = req.url.replace(req.path, req.path + pick[1]);
    next();
  };
}

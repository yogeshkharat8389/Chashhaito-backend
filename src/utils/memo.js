// Tiny in-memory TTL cache (no dependencies). Used to answer the busiest, most repeated
// reads (listings, logged-in user) without hitting MySQL on every request.
export class TtlCache {
  constructor({ ttl = 3000, max = 500 } = {}) { this.ttl = ttl; this.max = max; this.map = new Map(); }
  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.exp < Date.now()) { this.map.delete(key); return undefined; }
    return e.val;
  }
  set(key, val) {
    if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); // oldest out
    this.map.set(key, { val, exp: Date.now() + this.ttl });
    return val;
  }
  delete(key) { this.map.delete(key); }
  clear() { this.map.clear(); }
  // share one in-flight load between simultaneous callers (stops a thundering herd on a cold cache)
  async wrap(key, load) {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    this.pending ??= new Map();
    if (this.pending.has(key)) return this.pending.get(key);
    const p = Promise.resolve().then(load).then((v) => this.set(key, v)).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }
}

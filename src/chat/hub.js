// Tracks who is connected over WebSocket and lets any part of the server push an event to a user.
const sockets = new Map(); // userId -> Set<ws>

export const hub = {
  add(userId, ws) {
    let set = sockets.get(userId);
    const first = !set;
    if (!set) sockets.set(userId, (set = new Set()));
    set.add(ws);
    return first; // true if the user just came online
  },
  remove(userId, ws) {
    const set = sockets.get(userId);
    if (!set) return false;
    set.delete(ws);
    if (!set.size) { sockets.delete(userId); return true; } // user went offline
    return false;
  },
  isOnline: (userId) => sockets.has(userId),
  onlineIds: () => [...sockets.keys()],
  count: () => sockets.size,
  emit(userId, payload, except) {
    const set = sockets.get(userId);
    if (!set) return;
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    for (const ws of set) if (ws !== except && ws.readyState === 1) ws.send(data);
  },
};

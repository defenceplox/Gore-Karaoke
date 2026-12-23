/**
 * Small in-memory rate limiter shared by REST and Socket.io handlers.
 * No external dependency — cooldowns for mutations, sliding windows for
 * endpoints that should allow short bursts (stream proxy, uploads).
 */

const COOLDOWNS = {
  'queue:add':     2000, // max 1 add every 2 s
  'queue:vote':    1000, // max 1 vote every 1 s
  'queue:reorder': 500,  // max 1 reorder every 0.5 s
  'upload':        3000, // max 1 upload every 3 s
};

const WINDOWS = {
  'ytproxy': { limit: 60, windowMs: 60_000 }, // 60 stream requests / min / IP
  'upload:burst': { limit: 10, windowMs: 60_000 },
};

const lastAction = new Map(); // key -> Map<action, timestamp>
const windows    = new Map(); // key -> Map<action, timestamps[]>

function getActionMap(store, key) {
  let map = store.get(key);
  if (!map) { map = new Map(); store.set(key, map); }
  return map;
}

function checkCooldown(key, action) {
  const cooldown = COOLDOWNS[action];
  if (!cooldown) return false;
  const map = getActionMap(lastAction, key);
  const now = Date.now();
  const last = map.get(action) || 0;
  if (now - last < cooldown) return true;
  map.set(action, now);
  return false;
}

function checkWindow(key, action, { limit, windowMs }) {
  const map = getActionMap(windows, key);
  const now = Date.now();
  const cutoff = now - windowMs;
  const timestamps = (map.get(action) || []).filter(t => t > cutoff);
  if (timestamps.length >= limit) {
    map.set(action, timestamps);
    return true;
  }
  timestamps.push(now);
  map.set(action, timestamps);
  return false;
}

/**
 * Returns true when the action should be rejected.
 * `key` is usually `socket:<id>` or `ip:<address>`.
 */
export function isRateLimited(key, action) {
  if (COOLDOWNS[action]) return checkCooldown(key, action);
  const windowCfg = WINDOWS[action];
  if (windowCfg) return checkWindow(key, action, windowCfg);
  return false;
}

/** Drop cooldown state for a key (e.g. when a socket disconnects). */
export function clearRateLimit(key) {
  lastAction.delete(key);
  windows.delete(key);
}

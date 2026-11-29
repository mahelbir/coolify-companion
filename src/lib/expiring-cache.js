export function createExpiringCache(load, {ttlMs, fallback}) {
  let entry = {expiresAt: 0, promise: null};
  return function read() {
    const now = Date.now();
    if (now >= entry.expiresAt) {
      const next = {expiresAt: now + ttlMs, promise: null};
      next.promise = load().catch(() => {
        next.expiresAt = 0;
        return fallback;
      });
      entry = next;
    }
    return entry.promise;
  };
}

export const MAX_RUN_GAP_MS = 10 * 60 * 1000;
export const HOLD_MS = 6 * 60 * 60 * 1000;

export function evaluateHold({lastRunAt, lastFinishedAt, holdUntil, nowMs}) {
  const last = Math.max(lastRunAt ?? 0, lastFinishedAt ?? 0);
  const hasGap = nowMs < last || nowMs - last > MAX_RUN_GAP_MS;
  const nextHoldUntil = hasGap ? nowMs + HOLD_MS : (holdUntil ?? null);
  return {
    hasGap,
    holdUntil: nextHoldUntil,
    isHeld: nextHoldUntil !== null && nowMs < nextHoldUntil,
  };
}

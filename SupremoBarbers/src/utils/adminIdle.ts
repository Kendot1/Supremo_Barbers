/** Local tab idle guard only; does not validate or revoke a bearer. */
export const ADMIN_IDLE_MS = 15 * 60 * 1000;
export const ADMIN_IDLE_WARNING_MS = 60 * 1000;
export function isAdminIdleRole(role: unknown): role is 'admin' | 'staff' {
  return role === 'admin' || role === 'staff';
}
export type AdminIdleLease = {
  lastActivity: number;
  owns: () => boolean;
  persist: (last: number) => boolean;
};
type RetireReason = 'idle' | 'invalid' | 'stale';
export type AdminIdlePorts = {
  lease: AdminIdleLease;
  wall: () => number;
  monotonic: () => number;
  schedule: (fn: () => void, ms: number) => number;
  cancel: (id: number) => void;
  warn: (remainingMs: number) => void;
  dismissWarning: () => void;
  retire: (reason: RetireReason) => void;
};
export type AdminIdleController = ReturnType<typeof createAdminIdleController>;

/** All entry points check the same absolute deadline, even after timer throttling. */
export function createAdminIdleController(p: AdminIdlePorts) {
  let lastWall = p.lease.lastActivity;
  function safeNow(clock: () => number): number { try { return clock(); } catch { return NaN; } }
  let previousWall = safeNow(p.wall);
  let previousMono = safeNow(p.monotonic);
  let anchorMono = previousMono - (previousWall - lastWall);
  let timer: number | null = null;
  let attached = false;
  let disposed = false;
  let warned = false;
  let scheduleGeneration = 0;

  function cancelTimer() {
    ++scheduleGeneration;
    if (timer !== null) { try { p.cancel(timer); } catch { /* stale generation remains invalid */ } }
    timer = null;
  }
  function hideWarning() {
    if (!warned) return;
    warned = false;
    try { p.dismissWarning(); } catch { /* UI cleanup is best effort */ }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    attached = false;
    cancelTimer();
    hideWarning();
  }
  function retire(reason: RetireReason): false {
    if (disposed) return false;
    dispose();
    p.retire(reason);
    return false;
  }
  function owned(): boolean {
    try { return p.lease.owns() === true; } catch { return false; }
  }
  function sample(): { wall: number; mono: number; elapsed: number } | null {
    const wall = safeNow(p.wall), mono = safeNow(p.monotonic);
    if (!Number.isSafeInteger(lastWall) || lastWall <= 0 ||
        !Number.isSafeInteger(previousWall) || !Number.isSafeInteger(wall) || wall < previousWall || wall < lastWall ||
        !Number.isFinite(previousMono) || !Number.isFinite(mono) || mono < 0 || mono < previousMono ||
        !Number.isFinite(anchorMono)) return null;
    previousWall = wall;
    previousMono = mono;
    const elapsed = Math.max(wall - lastWall, mono - anchorMono);
    return Number.isFinite(elapsed) && elapsed >= 0 ? { wall, mono, elapsed } : null;
  }
  function check(): boolean {
    if (disposed) return false;
    if (!owned()) return retire('stale');
    const state = sample();
    if (!state) return retire('invalid');
    if (state.elapsed >= ADMIN_IDLE_MS) return retire('idle');
    if (attached && state.elapsed >= ADMIN_IDLE_MS - ADMIN_IDLE_WARNING_MS && !warned) {
      warned = true;
      try { p.warn(Math.ceil(ADMIN_IDLE_MS - state.elapsed)); } catch { /* a warning presentation failure cannot extend the deadline */ }
      if (!owned()) return retire('stale');
    }
    if (attached) {
      cancelTimer();
      const next = warned ? ADMIN_IDLE_MS : ADMIN_IDLE_MS - ADMIN_IDLE_WARNING_MS;
      const scheduled = scheduleGeneration;
      try {
        timer = p.schedule(() => {
          if (disposed || !attached || scheduled !== scheduleGeneration) return;
          timer = null;
          check();
        }, Math.max(1, Math.ceil(next - state.elapsed)));
        if (!Number.isFinite(timer)) return retire('invalid');
      } catch { return retire('invalid'); }
    }
    return true;
  }
  function activity(trusted: boolean): boolean {
    if (!attached || !check()) return false;
    if (trusted !== true) return true;
    const state = sample();
    if (!state) return retire('invalid');
    // A late real input at/after the deadline cannot resurrect the session.
    if (state.elapsed >= ADMIN_IDLE_MS) return retire('idle');
    if (!owned()) return retire('stale');
    try { if (p.lease.persist(state.wall) !== true) return retire('invalid'); }
    catch { return retire('invalid'); }
    lastWall = state.wall;
    anchorMono = state.mono;
    hideWarning();
    return check();
  }
  function attach(): boolean {
    if (disposed) return false;
    attached = true;
    return check();
  }
  function detach() {
    attached = false;
    cancelTimer();
    hideWarning();
  }
  return { check, activity, attach, detach, dispose };
}

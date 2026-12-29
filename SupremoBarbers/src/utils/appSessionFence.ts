// App-owned UI scope. The stored request fence is a retirement check, not server authorization.
export type AppRole = "admin" | "staff" | "barber" | "customer";
export type AppIdentity = Readonly<{ id: string; role: AppRole }>;
export type AppAttempt = Readonly<{ sequence: number }>;
export type AppScope = Readonly<{ sequence: number; identity: AppIdentity; storedFence: () => boolean }>;

export function appIdentity(value: unknown): AppIdentity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const user = value as Record<string, unknown>;
  if (typeof user.id !== "string" || !user.id || user.id.trim() !== user.id ||
      (user.role !== "admin" && user.role !== "staff" && user.role !== "barber" && user.role !== "customer") ||
      user.isActive === false || user.is_active === false) return null;
  return Object.freeze({ id: user.id, role: user.role });
}

export function matchesAppIdentity(value: unknown, expected: AppIdentity): boolean {
  const actual = appIdentity(value);
  return actual !== null && actual.id === expected.id && actual.role === expected.role;
}

function fenceHolds(check: () => boolean): boolean {
  try { return check() === true; } catch { return false; }
}

export function createAppSessionFence() {
  let sequence = 0;
  let guestRevision = 0;
  let pending: AppAttempt | null = null;
  let active: AppScope | null = null;
  // Cleanup leases follow attempts, not the current guest view. Weak keys
  // also avoid retaining old bearer closures beyond their attempt lifetime.
  const storedByAttempt = new WeakMap<AppAttempt, (() => boolean) | null>();
  return {
    guestRevision: () => guestRevision,
    begin(expectedGuestRevision: number): AppAttempt | null {
      if (active || pending || expectedGuestRevision !== guestRevision) return null;
      pending = Object.freeze({ sequence: ++sequence });
      return pending;
    },
    isPending(attempt: AppAttempt): boolean {
      return pending === attempt;
    },
    bindPendingStorage(attempt: AppAttempt, owns: (() => boolean) | null): boolean {
      if (pending !== attempt || storedByAttempt.has(attempt)) return false;
      storedByAttempt.set(attempt, owns);
      return true;
    },
    pendingStorage(): (() => boolean) | null {
      return pending === null ? null : storedByAttempt.get(pending) ?? null;
    },
    cancel(attempt: AppAttempt): boolean {
      if (pending !== attempt) return false;
      pending = null;
      return true;
    },
    navigate(expectedGuestRevision: number): number | null {
      if (active || expectedGuestRevision !== guestRevision) return null;
      pending = null;
      return ++guestRevision;
    },
    activate(attempt: AppAttempt, identity: AppIdentity, storedFence: () => boolean): AppScope | null {
      if (pending !== attempt || active || !matchesAppIdentity(identity, identity) || !fenceHolds(storedFence)) return null;
      active = Object.freeze({ sequence: attempt.sequence, identity: Object.freeze({ ...identity }), storedFence });
      pending = null;
      guestRevision++;
      return active;
    },
    owns(scope: AppScope | null): scope is AppScope {
      return scope !== null && active === scope;
    },
    isCurrent(scope: AppScope | null): scope is AppScope {
      return scope !== null && active === scope && fenceHolds(scope.storedFence);
    },
    retire(scope: AppScope): number | null {
      if (active !== scope) return null;
      active = null;
      pending = null;
      return ++guestRevision;
    },
    detach(): void {
      active = null;
      pending = null;
      guestRevision++;
    },
  };
}

export type AppSessionFence = ReturnType<typeof createAppSessionFence>;

export type AppSessionPorts<T> = {
  read: () => { token: string | null; user: T | null; loginTime: string | null };
  capture: (token: string) => () => boolean;
  verify: () => Promise<{ user: T }>;
  profile: (id: string) => Promise<T>;
  write: (user: T) => void;
};

// Only runs for a still-owned guest/boot attempt. The existing authenticated
// server verify binds the stored bearer to its actual id/role; a recent login
// timestamp, local profile, unsigned fallback token or callback alone cannot
// authorize rendering. Get the complete same-identity profile before adoption.
export async function verifyAppSession<T>(
  authority: AppSessionFence, attempt: AppAttempt, ports: AppSessionPorts<T>,
  handoff?: T
): Promise<{ user: T; identity: AppIdentity; storedFence: () => boolean } | null> {
  if (!authority.isPending(attempt)) return null;
  const stored = ports.read();
  if (!stored.token && !stored.user && handoff === undefined) return null;
  const identity = appIdentity(stored.user);
  if (typeof stored.token !== "string" || !stored.token || !identity ||
      (handoff !== undefined && !matchesAppIdentity(handoff, identity))) {
    throw new Error("Session verification required");
  }
  const token = stored.token;
  const storageFence = ports.capture(token);
  function stillOwned(): boolean {
    if (!authority.isPending(attempt)) return false;
    if (!fenceHolds(storageFence)) throw new Error("Session changed; verify again");
    return true;
  }
  if (!stillOwned()) return null;
  const verified = await ports.verify();
  if (!stillOwned()) return null;
  if (!matchesAppIdentity(verified?.user, identity)) throw new Error("Session verification required");
  const profile = await ports.profile(identity.id);
  if (!stillOwned()) return null;
  if (!matchesAppIdentity(profile, identity)) throw new Error("Session verification required");
  // Preserve the existing account-wide revocation timestamp check before rendering.
  const revocation = (profile as unknown as Record<string, unknown>).deviceRevocationTs;
  if (revocation !== undefined && revocation !== null && revocation !== "") {
    const login = stored.loginTime;
    const revokedAt = typeof revocation === "string" ? Date.parse(revocation) : NaN;
    if (typeof login !== "string" || !/^[0-9]+$/.test(login) ||
        !Number.isSafeInteger(Number(login)) || Number(login) <= 0 ||
        !Number.isFinite(revokedAt) || revokedAt > Number(login)) throw new Error("Session verification required");
  }
  // Adopt authoritative profile metadata only at this fresh verified boundary.
  // setStoredUser may intentionally advance the stored generation.
  ports.write(profile);
  if (!authority.isPending(attempt)) return null;
  const persisted = ports.read();
  if (persisted.token !== token || !matchesAppIdentity(persisted.user, identity) ||
      JSON.stringify(persisted.user) !== JSON.stringify(profile)) {
    throw new Error("Session verification required");
  }
  const verifiedFence = ports.capture(token);
  if (!fenceHolds(verifiedFence)) throw new Error("Session changed; verify again");
  return { user: profile, identity, storedFence: verifiedFence };
}

// Queued React updates are scope-tagged; even if accepted before a switch,
// an old updater can never write into the replacement session's state.
export function reduceScopedState<S extends { scope: AppScope }>(
  previous: S | null, scope: AppScope, update: (value: S) => S
): S | null {
  return previous?.scope === scope ? update(previous) : previous;
}

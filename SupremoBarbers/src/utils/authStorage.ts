const AUTH_TOKEN_KEY = "authToken";
const CURRENT_USER_KEY = "currentUser";
const LOGIN_TIME_KEY = "loginTime";
const REMEMBERED_USERNAME_KEY = "rememberedUsername";
const LEGACY_REMEMBERED_PASSWORD_KEY = "rememberedPassword";

// Browser-realm retirement fence, not server authority or a persisted ID.
let authGeneration = 0;
let sessionClosed = false;
let legacyMigrationPending = true;
let observedSession = false;
let observedToken: string | null = null;
let observedScope = "";

function userScope(user: unknown): string {
  if (!user || typeof user !== "object") return "";
  const value = user as Record<string, unknown>;
  return JSON.stringify([
    "id", "role", "branchId", "branch_id", "barberId", "barber_id",
    "isActive", "is_active", "deviceRevocationTs", "device_revocation_ts",
  ].map(key => {
    const field = value[key];
    return typeof field === "string" || typeof field === "boolean" || typeof field === "number"
      ? field : null;
  }));
}

// Observed token/scope transitions are irreversible generation boundaries.
// An entirely unobserved external A→B→A change cannot be inferred here.
function observeSession(token: string | null, user: unknown): void {
  const scope = userScope(user);
  if (observedSession && (observedToken !== token || observedScope !== scope)) {
    authGeneration++;
  }
  observedSession = true;
  observedToken = token;
  observedScope = scope;
}

function forgetObservedSession(): void {
  observedSession = true;
  observedToken = null;
  observedScope = "";
}

function read(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // Private browsing and blocked storage should not prevent sign-in.
  }
}

function remove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Storage cleanup is best-effort.
  }
}

function migrateLegacySession(): void {
  if (typeof window === "undefined") return;

  const legacyToken = read(window.localStorage, AUTH_TOKEN_KEY);
  const legacyUser = read(window.localStorage, CURRENT_USER_KEY);
  const legacyLoginTime = read(window.localStorage, LOGIN_TIME_KEY);

  if (legacyToken) write(window.sessionStorage, AUTH_TOKEN_KEY, legacyToken);
  if (legacyUser) write(window.sessionStorage, CURRENT_USER_KEY, legacyUser);
  if (legacyLoginTime) write(window.sessionStorage, LOGIN_TIME_KEY, legacyLoginTime);

  if (legacyToken || legacyUser || legacyLoginTime) {
    remove(window.localStorage, AUTH_TOKEN_KEY);
    remove(window.localStorage, CURRENT_USER_KEY);
    remove(window.localStorage, LOGIN_TIME_KEY);
  }

  // Remove the old plaintext credential if a previous build created it.
  remove(window.localStorage, LEGACY_REMEMBERED_PASSWORD_KEY);
}

export function getAuthSession<TUser = unknown>(): {
  token: string | null;
  user: TUser | null;
  loginTime: string | null;
} {
  if (typeof window === "undefined" || sessionClosed) {
    observeSession(null, null);
    return { token: null, user: null, loginTime: null };
  }

  // Never re-adopt legacy storage after an explicit session transition.
  if (legacyMigrationPending) {
    legacyMigrationPending = false;
    migrateLegacySession();
  }

  const token = read(window.sessionStorage, AUTH_TOKEN_KEY);
  const serializedUser = read(window.sessionStorage, CURRENT_USER_KEY);
  let user: TUser | null = null;

  if (serializedUser) {
    try {
      user = JSON.parse(serializedUser) as TUser;
    } catch {
      remove(window.sessionStorage, CURRENT_USER_KEY);
    }
  }

  observeSession(token, user);
  return {
    token,
    user,
    loginTime: read(window.sessionStorage, LOGIN_TIME_KEY),
  };
}

export function getStoredAuthToken(): string | null {
  return getAuthSession().token;
}

// The bearer is already needed by the request; never log or cache it.
// This closure is a discard check, not proof of identity or role.
export function captureStoredAuthRequestFence(token: string): () => boolean {
  const initial = getAuthSession();
  const generation = authGeneration;
  const scope = userScope(initial.user);
  let retired = sessionClosed || initial.token !== token;
  return () => {
    if (retired) return false;
    if (sessionClosed || generation !== authGeneration) {
      retired = true;
      return false;
    }
    // Reading the current storage also advances any observed scope change.
    const current = getAuthSession();
    if (sessionClosed || generation !== authGeneration ||
        current.token !== token || userScope(current.user) !== scope) {
      retired = true;
      return false;
    }
    return true;
  };
}

export function setAuthSession<TUser>(user: TUser, token: string): void {
  if (typeof window === "undefined") return;
  authGeneration++;
  sessionClosed = true;
  legacyMigrationPending = false;
  forgetObservedSession();
  const serialized = JSON.stringify(user);
  const loginTime = Date.now().toString();
  // An explicit new login must not be overwritten by stale legacy storage.
  remove(window.localStorage, AUTH_TOKEN_KEY);
  remove(window.localStorage, CURRENT_USER_KEY);
  remove(window.localStorage, LOGIN_TIME_KEY);
  remove(window.localStorage, LEGACY_REMEMBERED_PASSWORD_KEY);
  if (!serialized || !token) {
    clearAuthSession();
    return;
  }
  write(window.sessionStorage, CURRENT_USER_KEY, serialized);
  write(window.sessionStorage, AUTH_TOKEN_KEY, token);
  write(window.sessionStorage, LOGIN_TIME_KEY, loginTime);
  // Refuse to revive a previous bearer if the storage write was incomplete.
  if (read(window.sessionStorage, CURRENT_USER_KEY) !== serialized ||
      read(window.sessionStorage, AUTH_TOKEN_KEY) !== token ||
      read(window.sessionStorage, LOGIN_TIME_KEY) !== loginTime) {
    clearAuthSession();
    return;
  }
  sessionClosed = false;
  observeSession(token, user);
}

export function setStoredUser<TUser>(user: TUser): void {
  if (typeof window === "undefined" || sessionClosed) return;
  let previous: unknown = null;
  const prior = read(window.sessionStorage, CURRENT_USER_KEY);
  try { if (prior) previous = JSON.parse(prior); } catch { /* absent scope */ }
  const before = userScope(previous);
  const next = userScope(user);
  if (!before || !next || before !== next) authGeneration++;
  write(window.sessionStorage, CURRENT_USER_KEY, JSON.stringify(user));
}

export function setLoginTime(timestamp: number): void {
  if (typeof window === "undefined") return;
  write(window.sessionStorage, LOGIN_TIME_KEY, timestamp.toString());
}

export function clearAuthSession(): void {
  // Fence before best-effort removal; a failed remove cannot expose a retired
  // bearer through this module in the current browser realm.
  authGeneration++;
  sessionClosed = true;
  legacyMigrationPending = false;
  forgetObservedSession();
  if (typeof window === "undefined") return;
  remove(window.sessionStorage, AUTH_TOKEN_KEY);
  remove(window.sessionStorage, CURRENT_USER_KEY);
  remove(window.sessionStorage, LOGIN_TIME_KEY);
  remove(window.localStorage, AUTH_TOKEN_KEY);
  remove(window.localStorage, CURRENT_USER_KEY);
  remove(window.localStorage, LOGIN_TIME_KEY);
  remove(window.localStorage, LEGACY_REMEMBERED_PASSWORD_KEY);
}

export function getRememberedUsername(): string | null {
  if (typeof window === "undefined") return null;
  remove(window.localStorage, LEGACY_REMEMBERED_PASSWORD_KEY);
  return read(window.localStorage, REMEMBERED_USERNAME_KEY);
}

export function setRememberedUsername(username: string | null): void {
  if (typeof window === "undefined") return;
  remove(window.localStorage, LEGACY_REMEMBERED_PASSWORD_KEY);

  if (username) {
    write(window.localStorage, REMEMBERED_USERNAME_KEY, username);
  } else {
    remove(window.localStorage, REMEMBERED_USERNAME_KEY);
  }
}

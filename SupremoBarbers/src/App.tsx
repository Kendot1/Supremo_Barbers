import { LoadingFallback } from "./components/feedback/LoadingFallback";
import { ErrorBoundary } from "./components/feedback/ErrorBoundary";
import { AIChatbot } from "./features/chat/AIChatbot";
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from "react";
import { Toaster } from "sonner";
import { toast } from "sonner";
import API from "./services/api.service";
import { logUserLogout } from "./services/audit-notification.service";
import { logAppointmentCreated } from "./services/audit-notification.service";
import {
  captureStoredAuthRequestFence,
  captureAdminIdleLease,
  clearAuthSession,
  getAuthSession,
  setStoredUser,
} from "./utils/authStorage";

import {
  type AppScope, type AppAttempt,
  createAppSessionFence, matchesAppIdentity, reduceScopedState, verifyAppSession,
} from "./utils/appSessionFence";
import { ADMIN_IDLE_WARNING_MS, createAdminIdleController, isAdminIdleRole, type AdminIdleController } from "./utils/adminIdle";

// Lazy load heavy components for code splitting
// Note: These components use named exports, so we need to wrap them for lazy loading
const LandingPage = lazy(() => import("./features/marketing/LandingPage").then(module => ({ default: module.LandingPage })));
const LoginPage = lazy(() => import("./features/auth/LoginPage"));
const ImprovedSuperAdminDashboard = lazy(() => import("./features/admin/AdminWorkspace").then(module => ({ default: module.AdminWorkspace })));
const BarberDashboard = lazy(() => import("./features/barber/BarberWorkspace").then(module => ({ default: module.BarberWorkspace })));
const CustomerDashboard = lazy(() => import("./features/customer/CustomerWorkspace").then(module => ({ default: module.CustomerWorkspace })));
const TermsAndConditions = lazy(() => import("./features/legal/TermsAndConditions").then(module => ({ default: module.TermsAndConditions })));
const PrivacyPolicy = lazy(() => import("./features/legal/PrivacyPolicy").then(module => ({ default: module.PrivacyPolicy })));

import type { Appointment, Notification, User } from "./types/domain";

type View = "landingpage" | "login" | "register" | "terms" | "privacy";

// Same explicit build flag as API service. There is no approved local verifier.
const USE_LOCAL_BACKEND = Boolean((import.meta as ImportMeta & { env?: { VITE_USE_LOCAL_BACKEND?: string } }).env?.VITE_USE_LOCAL_BACKEND === 'true');
type ScopedSession = { scope: AppScope; user: User; appointments: Appointment[]; notifications: Notification[] };
const EMPTY_APPOINTMENTS: Appointment[] = [];
const EMPTY_NOTIFICATIONS: Notification[] = [];
function sessionChanged(): Error {
  return new Error("Session changed. Please sign in again.");
}
// A retired App can dispose its own screen without owning the credential
// currently in storage. Recheck the exact captured storage generation at the
// synchronous clear (including after optional telemetry); never clear by user ID.
function clearOwnedAppStorage(owns: (() => boolean) | null): boolean {
  try {
    if (!owns || owns() !== true) return false;
    clearAuthSession();
    return true;
  } catch { return false; }
}
function errorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object") {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

function App() {
  const authority = useRef(createAppSessionFence()).current;
  const adminIdleScopes = useRef(new WeakMap<AppScope, AdminIdleController>()).current;
  const [session, setSession] = useState<ScopedSession | null>(null);
  const activeScope = session?.scope ?? null;
  const currentUser = session?.user ?? null;
  const appointments = session?.appointments ?? EMPTY_APPOINTMENTS;
  const notifications = session?.notifications ?? EMPTY_NOTIFICATIONS;
  const [guestRevision, setGuestRevision] = useState(0);
  const [currentView, setCurrentView] = useState<View>("landingpage");
  const [isLoading, setIsLoading] = useState(true);
  const [preSelectedServiceId, setPreSelectedServiceId] = useState<string | null>(null);
  const [preSelectedServiceIds, setPreSelectedServiceIds] = useState<string[]>([]);

  // Close local authority synchronously before any deferred work. A stale
  // dashboard callback cannot close a replacement session.
  const closeScope = useCallback((scope: AppScope, userToLog?: User) => {
    const wasCurrent = authority.isCurrent(scope);
    const nextGuestRevision = authority.retire(scope);
    if (nextGuestRevision === null) return false;
    adminIdleScopes.get(scope)?.dispose();
    adminIdleScopes.delete(scope);
    setSession(prev => prev?.scope === scope ? null : prev);
    setCurrentView("landingpage");
    setGuestRevision(nextGuestRevision);
    setPreSelectedServiceId(null);
    setPreSelectedServiceIds([]);
    setIsLoading(false);
    // One existing unverified report may start while the old bearer is still
    // current. Do not await, retry or report it as a confirmed logout.
    try {
      if (wasCurrent && userToLog && matchesAppIdentity(userToLog, scope.identity)) {
        void logUserLogout(userToLog.id, userToLog.role as 'customer' | 'barber' | 'admin',
          userToLog.name, userToLog.email).catch(() => {});
      }
    } finally {
      // API.auth.logout is itself only this local clear. No server revocation.
      if (wasCurrent) clearOwnedAppStorage(scope.storedFence);
    }
    return true;
  }, [authority, adminIdleScopes]);

  const checkScope = useCallback((scope: AppScope | null): scope is AppScope => {
    if (!authority.owns(scope)) return false;
    if (!authority.isCurrent(scope)) {
      closeScope(scope);
      return false;
    }
    // Enforce the local idle deadline even when a hidden-tab timer was delayed.
    if (isAdminIdleRole(scope.identity.role)) {
      const idle = adminIdleScopes.get(scope);
      if (!idle) { closeScope(scope); return false; }
      if (!idle.check()) return false;
    }
    return true;
  }, [authority, closeScope, adminIdleScopes]);

  const commitScope = useCallback((scope: AppScope, update: (state: ScopedSession) => ScopedSession) => {
    if (!checkScope(scope)) return false;
    setSession(prev => reduceScopedState(prev, scope, update));
    return true;
  }, [checkScope]);

  const handleScopeError = useCallback((scope: AppScope, error: unknown, profile = false) => {
    if (!checkScope(scope)) return false;
    const status = errorStatus(error);
    // Do not infer auth failure from arbitrary message text or unrelated 403.
    if (status === 401 || (profile && status === 404)) {
      if (closeScope(scope)) toast.error("Session Expired", { description: "Please sign in again." });
      return false;
    }
    return true;
  }, [checkScope, closeScope]);

  const handleLogout = useCallback(async () => {
    if (activeScope) closeScope(activeScope, currentUser ?? undefined);
  }, [activeScope, currentUser, closeScope]);

  // Recent stored login is not verification. Both boot and the existing
  // completed LoginPage handoff must pass exact current bearer/user binding.
  const adoptVerifiedSession = useCallback(async (attempt: AppAttempt, handoff?: User) => {
    if (!authority.isPending(attempt)) return;
    let ownsAttemptStorage: (() => boolean) | null = null;
    let idleUnavailable = false;
    let activatedScope: AppScope | null = null;
    try {
      const initial = getAuthSession<User>();
      // Even local-mode refusal must never wipe a later login. A tokenless
      // fragment has no request fence; it cannot authorize destructive cleanup.
      ownsAttemptStorage = typeof initial.token === "string" && initial.token.length > 0 ? captureStoredAuthRequestFence(initial.token) : null;
      if (!authority.bindPendingStorage(attempt, ownsAttemptStorage)) return;
      if (USE_LOCAL_BACKEND) throw new Error("Local session verification unavailable");
      const verified = await verifyAppSession(authority, attempt, {
        read: () => getAuthSession<User>(),
        capture: captureStoredAuthRequestFence,
        verify: () => API.auth.verify(),
        profile: id => API.users.getById(id),
        write: user => setStoredUser(user),
      }, handoff);
      if (!authority.isPending(attempt)) return;
      if (!verified) {
        authority.cancel(attempt);
        setIsLoading(false);
        return;
      }
      // Profile verification may refresh storage generation; only the verified
      // exact fence can authorize cleanup of an expired restored admin session.
      ownsAttemptStorage = verified.storedFence;
      const idleRole = verified.identity.role;
      const idleLease = isAdminIdleRole(idleRole)
        ? captureAdminIdleLease(verified.storedFence, idleRole) : null;
      if (isAdminIdleRole(idleRole) && !idleLease) { idleUnavailable = true; throw new Error("Inactivity session unavailable"); }
      const scope = authority.activate(attempt, verified.identity, verified.storedFence);
      if (!scope) throw sessionChanged();
      activatedScope = scope;
      if (idleLease) {
        // Use the toast library-issued ID, unique even across an App remount.
        let warningId: string | number | undefined;
        const idle = createAdminIdleController({
          lease: { ...idleLease, owns: () => authority.isCurrent(scope) && idleLease.owns() },
          wall: () => Date.now(), monotonic: () => performance.now(),
          schedule: (fn, ms) => window.setTimeout(fn, ms), cancel: id => window.clearTimeout(id),
          warn: remainingMs => {
            if (authority.isCurrent(scope)) warningId = toast.warning("Session ends soon", {
              duration: Math.min(ADMIN_IDLE_WARNING_MS, remainingMs),
              description: "Keep working to stay signed in. Inactivity will sign you out here.",
            });
          },
          dismissWarning: () => {
            if (warningId !== undefined) toast.dismiss(warningId);
            warningId = undefined;
          },
          retire: reason => {
            const wasCurrent = authority.isCurrent(scope);
            // No provider revoke or account-wide sign-out. Retire only this UI.
            if (closeScope(scope) && wasCurrent && reason !== "stale") {
              toast.error(reason === "idle" ? "Signed out here due to inactivity" : "Session unavailable", {
                description: "Please sign in again.",
              });
            }
          },
        });
        adminIdleScopes.set(scope, idle);
        if (!idle.check()) return;
      }
      setSession({ scope, user: verified.user, appointments: [], notifications: [] });
      setGuestRevision(authority.guestRevision());
      setIsLoading(false);
    } catch {
      // A local controller setup failure after activation cannot strand an
      // App scope or authorize cleanup of a replacement session.
      if (activatedScope) {
        const wasCurrent = authority.isCurrent(activatedScope);
        if (closeScope(activatedScope) && wasCurrent) toast.error("Session unavailable. Please sign in again.");
        return;
      }
      // A retired boot/login attempt must never clear a newer session.
      if (!authority.cancel(attempt)) return;
      const clearedOwnStorage = clearOwnedAppStorage(ownsAttemptStorage);
      setIsLoading(false);
      if (clearedOwnStorage && idleUnavailable) toast.error("Session unavailable. Please sign in again.");
      else if (handoff !== undefined && clearedOwnStorage) toast.error("Could not verify session. Please sign in again.");
    }
  }, [authority, adminIdleScopes, closeScope]);

  useEffect(() => {
    const revision = authority.guestRevision();
    setGuestRevision(revision);
    const attempt = authority.begin(revision);
    if (attempt) void adoptVerifiedSession(attempt);
    return () => authority.detach();
  }, [authority, adoptVerifiedSession]);

  const navigateGuest = useCallback((view: View, expectedRevision: number) => {
    // A guest view alone owns no credentials. If it cancels a pending
    // attempt, it may clear only the storage that attempt captured.
    const ownsCancelledStorage = authority.pendingStorage();
    const revision = authority.navigate(expectedRevision);
    if (revision === null) return false;
    clearOwnedAppStorage(ownsCancelledStorage);
    setGuestRevision(revision);
    setCurrentView(view);
    // A new guest navigation retires any abandoned booking choice. Only the
    // successful service-card action below sets a fresh selection afterward.
    setPreSelectedServiceId(null);
    setPreSelectedServiceIds([]);
    setIsLoading(false);
    return true;
  }, [authority]);

  const handleLogin = useCallback(async (user: User) => {
    if (currentView !== "login" && currentView !== "register") return;
    const attempt = authority.begin(guestRevision);
    if (!attempt) return;
    setIsLoading(true);
    await adoptVerifiedSession(attempt, user);
  }, [authority, guestRevision, currentView, adoptVerifiedSession]);

  // Helper function to transform appointment data from API to UI format
  // Memoized to prevent recreation on every render
  const transformAppointment = useCallback((apt: any): Appointment => {
    // Map database payment_status to UI paymentStatus
    // Database: pending, partial, paid, refunded
    // UI: pending, verified, rejected
    let uiPaymentStatus = 'pending';
    const dbPaymentStatus = apt.payment_status || apt.paymentStatus || 'pending';

    if (dbPaymentStatus === 'paid') {
      uiPaymentStatus = 'verified';
    } else if (dbPaymentStatus === 'refunded') {
      uiPaymentStatus = 'rejected';
    } else if (dbPaymentStatus === 'partial') {
      uiPaymentStatus = 'pending';
    } else {
      uiPaymentStatus = dbPaymentStatus; // pending or any other status
    }

    return {
      // Legacy fields for UI display
      id: apt.id,
      userId: apt.customer_id || apt.userId || '',
      service: apt.service_name || apt.service || '',
      barber: apt.barber_name || apt.barber || '',
      date: apt.appointment_date || apt.date || '',
      time: apt.appointment_time || apt.time || '',
      price: apt.total_amount || apt.service_price || apt.price || 0,
      duration: apt.service_duration || apt.duration || 0,
      status: apt.status || 'pending',
      canCancel: apt.canCancel !== undefined ? apt.canCancel : apt.status === 'pending' || apt.status === 'confirmed',
      customerName: apt.customer_name || apt.customerName || '',
      paymentProof: apt.paymentProof,
      paymentStatus: uiPaymentStatus,
      downPaymentPaid: apt.downPaymentPaid !== undefined ? apt.downPaymentPaid : apt.down_payment > 0,
      remainingBalance: apt.remaining_amount || apt.remainingBalance || 0,
      rescheduledCount: apt.rescheduled_count || apt.rescheduledCount || 0,
      // Database fields
      customerId: apt.customer_id,
      customer_id: apt.customer_id,
      barberId: apt.barber_id,
      barber_id: apt.barber_id,
      serviceId: apt.service_id,
      service_id: apt.service_id,
      appointment_date: apt.appointment_date || apt.date,
      appointment_time: apt.appointment_time || apt.time,
      total_amount: apt.total_amount || apt.price,
      down_payment: apt.down_payment,
      remaining_amount: apt.remaining_amount,
      payment_status: apt.payment_status || apt.paymentStatus,
      // Additional fields
      customer_name: apt.customer_name,
      barber_name: apt.barber_name,
      service_name: apt.service_name,
      service_price: apt.service_price,
      service_duration: apt.service_duration,
      notes: apt.notes,
      created_at: apt.created_at,
      paymentVerifiedAt: apt.paymentVerifiedAt,
      paymentVerifiedBy: apt.paymentVerifiedBy,
      cancellationReason: apt.cancellation_reason || apt.cancellationReason,
      cancellation_reason: apt.cancellation_reason || apt.cancellationReason,
      cancelledBy: apt.cancelled_by || apt.cancelledBy,
      cancelled_by: apt.cancelled_by || apt.cancelledBy,
      cancelledAt: apt.cancelled_at || apt.cancelledAt,
    };
  }, []);

  // Helper function to transform UI appointment back to database format
  // Memoized to prevent recreation on every render
  const transformAppointmentToDatabase = useCallback((apt: Appointment): any => {
    // Map UI paymentStatus back to database payment_status
    // UI: pending, verified, rejected
    // Database: pending, partial, paid, refunded
    let dbPaymentStatus = 'pending';
    if (apt.paymentStatus === 'verified') {
      dbPaymentStatus = 'paid';
    } else if (apt.paymentStatus === 'rejected') {
      dbPaymentStatus = 'refunded';
    } else if (apt.paymentStatus === 'pending') {
      dbPaymentStatus = 'pending';
    }

    // Only include database fields, not UI-only fields
    const dbData: any = {};

    // Map fields to database column names
    if (apt.appointment_date !== undefined) dbData.appointment_date = apt.appointment_date;
    if (apt.appointment_time !== undefined) dbData.appointment_time = apt.appointment_time;
    if (apt.status !== undefined) dbData.status = apt.status;
    if (apt.paymentStatus !== undefined) dbData.payment_status = dbPaymentStatus;
    if (apt.total_amount !== undefined) dbData.total_amount = apt.total_amount;
    if (apt.down_payment !== undefined) dbData.down_payment = apt.down_payment;
    if (apt.remaining_amount !== undefined) dbData.remaining_amount = apt.remaining_amount;
    if (apt.notes !== undefined) dbData.notes = apt.notes;
    if (apt.barber_id !== undefined) dbData.barber_id = apt.barber_id;
    if (apt.service_id !== undefined) dbData.service_id = apt.service_id;
    if (apt.customer_id !== undefined) dbData.customer_id = apt.customer_id;
    if (apt.rescheduledCount !== undefined) dbData.rescheduled_count = apt.rescheduledCount;
    else if (apt.rescheduled_count !== undefined) dbData.rescheduled_count = apt.rescheduled_count;
    if (apt.cancellationReason !== undefined) dbData.cancellation_reason = apt.cancellationReason;
    else if (apt.cancellation_reason !== undefined) dbData.cancellation_reason = apt.cancellation_reason;

    return dbData;
  }, []);

  // Every entry and post-await continuation is bound to the exact App scope.
  const fetchAppointments = useCallback(async (scope: AppScope) => {
    if (!checkScope(scope)) return;
    const { id: userId, role: userRole } = scope.identity;
    try {
      let fetchedAppointments: any[];
      if (userRole === 'admin' || userRole === 'staff') {
        fetchedAppointments = await API.appointments.getAll();
      } else if (userRole === 'barber') {
        try {
          const barberProfile = await API.barbers.getByUserId(userId);
          if (!checkScope(scope)) return;
          fetchedAppointments = await API.appointments.getByBarberId(barberProfile?.id || userId);
        } catch (barberLookupError) {
          if (!handleScopeError(scope, barberLookupError)) return;
          // Preserve the existing same-scope fallback only for a live scope.
          fetchedAppointments = await API.appointments.getByBarberId(userId);
        }
      } else {
        fetchedAppointments = await API.appointments.getByCustomerId(userId);
      }
      if (!checkScope(scope)) return;
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const transformed = fetchedAppointments.filter((apt: any) => apt.id && uuidRegex.test(apt.id)).map(transformAppointment);
      commitScope(scope, state => ({ ...state, appointments: transformed }));
    } catch (error) {
      if (!handleScopeError(scope, error)) return;
      console.error("Error fetching appointments");
      commitScope(scope, state => ({ ...state, appointments: [] }));
    }
  }, [checkScope, commitScope, handleScopeError, transformAppointment]);

  const fetchNotifications = useCallback(async (scope: AppScope) => {
    if (!checkScope(scope)) return;
    try {
      const fetchedNotifications = await API.notifications.getByUserId(scope.identity.id);
      if (!checkScope(scope)) return;
      const filtered = fetchedNotifications.filter((notif: any) => {
        const message = notif.message || '';
        return !(notif.title?.includes('Payment Verified') &&
          (message.includes('Beard Trim') || message.includes('Premium Cut') || message.includes('Gupit Supremo')));
      });
      commitScope(scope, state => ({ ...state, notifications: filtered }));
    } catch (error) {
      if (!handleScopeError(scope, error)) return;
      console.error("Error fetching notifications");
      commitScope(scope, state => ({ ...state, notifications: [] }));
    }
  }, [checkScope, commitScope, handleScopeError]);

  const refreshUserProfile = useCallback(async (scope: AppScope) => {
    if (!checkScope(scope)) return;
    try {
      const freshUser = await API.users.getById(scope.identity.id);
      if (!checkScope(scope)) return;
      if (!matchesAppIdentity(freshUser, scope.identity)) {
        if (closeScope(scope)) toast.error("Session changed. Please sign in again.");
        return;
      }
      setStoredUser(freshUser);
      // An authority-relevant profile change can retire the stored fence.
      // Only a fresh verified boot/login may adopt a new scope.
      if (!checkScope(scope)) return;
      commitScope(scope, state => ({ ...state, user: freshUser }));
    } catch (error) {
      if (handleScopeError(scope, error, true)) console.error("Error refreshing user profile");
    }
  }, [checkScope, closeScope, commitScope, handleScopeError]);

  // One scoped listener set. Browser focus/visibility only check the deadline,
  // never reset activity. Synthetic events and background API polling do not count.
  useEffect(() => {
    if (!activeScope || !isAdminIdleRole(activeScope.identity.role) || !checkScope(activeScope)) return;
    const idle = adminIdleScopes.get(activeScope);
    if (!idle || !idle.attach()) return;
    let listening = true;
    const activity = (event: Event) => { if (listening) idle.activity(event.isTrusted); };
    const recheck = () => { if (listening) idle.check(); };
    const inputs = ["pointerdown", "keydown", "touchstart", "wheel", "click"] as const;
    for (const input of inputs) window.addEventListener(input, activity, { capture: true, passive: true });
    window.addEventListener("focus", recheck);
    window.addEventListener("pageshow", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      listening = false;
      for (const input of inputs) window.removeEventListener(input, activity, true);
      window.removeEventListener("focus", recheck);
      window.removeEventListener("pageshow", recheck);
      document.removeEventListener("visibilitychange", recheck);
      idle.detach();
    };
  }, [activeScope, adminIdleScopes, checkScope]);

  useEffect(() => {
    if (!activeScope || !checkScope(activeScope)) return;
    const scope = activeScope;
    void fetchAppointments(scope);
    const delay = setTimeout(() => {
      if (checkScope(scope)) void fetchNotifications(scope);
    }, 100);
    return () => clearTimeout(delay);
  }, [activeScope, checkScope, fetchAppointments, fetchNotifications]);

  // Existing refresh cadence is not idle expiry. Scope retirement also
  // suppresses revocation callbacks/error notifications from the old session.
  useEffect(() => {
    if (!activeScope || !checkScope(activeScope)) return;
    const scope = activeScope;
    const { id, role } = scope.identity;
    const intervalId = setInterval(async () => {
      if (!checkScope(scope)) return;
      try {
        const freshUser: any = await API.users.getById(id);
        if (!checkScope(scope)) return;
        if (!matchesAppIdentity(freshUser, scope.identity)) {
          if (closeScope(scope)) toast.error("Session Expired", { description: "Your account or role changed. Please sign in again." });
          return;
        }
        if (freshUser.deviceRevocationTs) {
          const revocationTs = new Date(freshUser.deviceRevocationTs).getTime();
          const loginTime = parseInt(getAuthSession().loginTime || '0', 10);
          if (!checkScope(scope)) return;
          if (loginTime > 0 && revocationTs > loginTime) {
            if (closeScope(scope)) toast.error("Session Expired", { description: "You have been signed out because 'Sign out from all devices' was used." });
            return;
          }
        }
        if (role === 'customer') {
          try {
            const devices = await API.users.getDevices(id);
            if (!checkScope(scope)) return;
            const thisDevice = (devices || []).find((d: any) => d.userAgent === navigator.userAgent);
            if (devices && devices.length > 0 && !thisDevice) {
              const trustedKey = `trusted_device_${freshUser.email.toLowerCase()}`;
              try {
                localStorage.removeItem(trustedKey);
                localStorage.removeItem(`${trustedKey}_ts`);
              } catch { /* device rejection must still close the UI scope */ }
              if (closeScope(scope)) toast.error("Device Removed", { description: "This device has been removed from your account. Please log in again." });
              return;
            }
          } catch (deviceErr) {
            if (!handleScopeError(scope, deviceErr)) return;
            console.warn('Device check error (non-critical)');
          }
        }
      } catch (error) {
        if (!handleScopeError(scope, error, true)) return;
        console.error("Auto-refresh revocation check error");
      }
      if (!checkScope(scope)) return;
      void fetchAppointments(scope);
      void fetchNotifications(scope);
    }, role === 'customer' ? 15000 : 30000);
    return () => clearInterval(intervalId);
  }, [activeScope, checkScope, closeScope, fetchAppointments, fetchNotifications, handleScopeError]);

  // Child callbacks cannot switch identity/role or write an unauthoritative
  // profile to storage. Refresh from the existing same-user endpoint instead.
  const handleUserUpdate = useCallback((updatedUser: User) => {
    const scope = activeScope;
    if (!checkScope(scope)) return;
    if (!matchesAppIdentity(updatedUser, scope.identity)) {
      if (closeScope(scope)) toast.error("Session changed. Please sign in again.");
      return;
    }
    void refreshUserProfile(scope);
  }, [activeScope, checkScope, closeScope, refreshUserProfile]);

  const handleAddAppointment = useCallback(async (appointment: Appointment) => {
    const scope = activeScope;
    if (!checkScope(scope)) throw sessionChanged();
    try {
      const activeStatuses = ['pending', 'confirmed', 'verified', 'upcoming'];
      const isDuplicate = appointments.some(apt => {
        const isCurrentCustomer = apt.userId === appointment.userId || apt.customer_id === appointment.customer_id;
        const isSameService = apt.service === appointment.service || apt.service_id === appointment.service_id;
        return isCurrentCustomer && isSameService && activeStatuses.includes(apt.status);
      });
      if (isDuplicate) {
        toast.error(`You already have an active booking for ${appointment.service}. Please cancel or wait for it to complete.`);
        throw new Error('Duplicate appointment');
      }
      const createdAppointment = await API.appointments.create(appointment);
      if (!checkScope(scope)) throw sessionChanged();
      const transformedAppointment = transformAppointment(createdAppointment);
      if (!commitScope(scope, state => ({ ...state, appointments: [...state.appointments, transformedAppointment] }))) throw sessionChanged();
      if (currentUser && matchesAppIdentity(currentUser, scope.identity) && checkScope(scope)) {
        void logAppointmentCreated(
          currentUser.id, currentUser.role as 'customer' | 'barber' | 'admin', currentUser.name, currentUser.email,
          createdAppointment.id, {
            service: transformedAppointment.service || appointment.service || '',
            barber: transformedAppointment.barber || appointment.barber || '',
            barberId: transformedAppointment.barberId || transformedAppointment.barber_id || appointment.barberId || appointment.barber_id || '',
            date: transformedAppointment.date || appointment.date || '',
            time: transformedAppointment.time || appointment.time || '',
            price: transformedAppointment.price || appointment.price || 0,
          }, () => checkScope(scope)
        ).catch(() => { if (checkScope(scope)) console.error("Failed to log appointment creation"); });
      }
      if (!checkScope(scope)) throw sessionChanged();
      return createdAppointment;
    } catch (error) {
      if (!handleScopeError(scope, error)) throw sessionChanged();
      console.error("Error creating appointment");
      toast.error("We could not confirm whether an appointment was created. Check your appointment history or contact the shop.");
      throw error;
    }
  }, [activeScope, appointments, currentUser, checkScope, commitScope, handleScopeError, transformAppointment]);

  const handleUpdateAppointments = useCallback(async (updatedAppointments: Appointment[]) => {
    const scope = activeScope;
    if (!checkScope(scope)) throw sessionChanged();
    if (!commitScope(scope, state => ({ ...state, appointments: updatedAppointments }))) throw sessionChanged();
    try {
      const changedAppointments = updatedAppointments.filter(apt => {
        const existing = appointments.find(a => a.id === apt.id);
        return !existing || JSON.stringify(existing) !== JSON.stringify(apt);
      });
      for (const apt of changedAppointments) {
        if (!checkScope(scope)) throw sessionChanged();
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        if (!uuidRegex.test(apt.id)) continue;
        await API.appointments.update(apt.id, transformAppointmentToDatabase(apt));
        if (!checkScope(scope)) throw sessionChanged();
      }
      if (!checkScope(scope)) throw sessionChanged();
      void fetchAppointments(scope);
    } catch (error) {
      if (!handleScopeError(scope, error)) throw sessionChanged();
      console.error("Error updating appointments");
      void fetchAppointments(scope);
      throw error;
    }
  }, [activeScope, appointments, checkScope, commitScope, handleScopeError, fetchAppointments, transformAppointmentToDatabase]);

  const handleRefreshAppointments = useCallback(async () => {
    if (checkScope(activeScope)) await fetchAppointments(activeScope);
  }, [activeScope, checkScope, fetchAppointments]);

  const handleAddNotification = useCallback(async (notification: Notification) => {
    const scope = activeScope;
    if (!checkScope(scope)) return;
    try {
      const createdNotification = await API.notifications.create(notification);
      if (!checkScope(scope)) return;
      commitScope(scope, state => ({ ...state, notifications: [...state.notifications, createdNotification] }));
    } catch (error) {
      if (handleScopeError(scope, error)) console.error("Error creating notification");
    }
  }, [activeScope, checkScope, commitScope, handleScopeError]);

  const handleMarkNotificationAsRead = useCallback(async (notificationId: string) => {
    const scope = activeScope;
    if (!checkScope(scope)) return;
    try {
      await API.notifications.markAsRead(notificationId);
      if (!checkScope(scope)) return;
      const readAt = new Date().toISOString();
      commitScope(scope, state => ({ ...state, notifications: state.notifications.map(n => n.id === notificationId ? { ...n, isRead: true, read: true, readAt } : n) }));
    } catch (error) {
      if (handleScopeError(scope, error)) console.error("Error marking notification as read");
    }
  }, [activeScope, checkScope, commitScope, handleScopeError]);

  const handleMarkAllNotificationsAsRead = useCallback(async (userId: string) => {
    const scope = activeScope;
    if (!checkScope(scope) || userId !== scope.identity.id) return;
    try {
      await API.notifications.markAllAsRead(userId);
      if (!checkScope(scope)) return;
      const readAt = new Date().toISOString();
      commitScope(scope, state => ({ ...state, notifications: state.notifications.map(n => n.userId === userId ? { ...n, isRead: true, read: true, readAt } : n) }));
    } catch (error) {
      if (handleScopeError(scope, error)) toast.error('Failed to mark all as read');
    }
  }, [activeScope, checkScope, commitScope, handleScopeError]);

  const handleDeleteNotification = useCallback(async (notificationId: string) => {
    const scope = activeScope;
    if (!checkScope(scope)) return;
    try {
      await API.notifications.delete(notificationId);
      if (!checkScope(scope)) return;
      commitScope(scope, state => ({ ...state, notifications: state.notifications.filter(n => n.id !== notificationId) }));
    } catch (error) {
      if (handleScopeError(scope, error)) toast.error('Failed to delete notification');
    }
  }, [activeScope, checkScope, commitScope, handleScopeError]);

  const handleClearAllNotifications = useCallback(async (userId: string) => {
    const scope = activeScope;
    if (!checkScope(scope) || userId !== scope.identity.id) return;
    try {
      await API.notifications.clearAll(userId);
      if (!checkScope(scope)) return;
      commitScope(scope, state => ({ ...state, notifications: state.notifications.filter(n => n.userId !== userId) }));
    } catch (error) {
      if (handleScopeError(scope, error)) toast.error('Failed to clear notifications');
    }
  }, [activeScope, checkScope, commitScope, handleScopeError]);

  // Filter notifications for current user - Memoized to prevent re-computation
  // IMPORTANT: This must be called before any conditional returns (Rules of Hooks)
  const userNotifications = useMemo(() => {
    if (!currentUser) return [];

    return notifications.filter(n => {
      if (currentUser.role === 'admin' || currentUser.role === 'staff') {
        return n.userId === 'admin' || n.userId === 'super-admin' || n.userId === currentUser.id;
      }
      if (currentUser.role === 'barber') {
        return n.userId === currentUser.name || n.userId === currentUser.id;
      }
      return n.userId === currentUser.id;
    });
  }, [notifications, currentUser]);

  // Ordinary barber workflow status updates have a narrower contract than the
  // shared appointment editor. Own-record and transition checks stay server-side.
  type BarberVisitStatus = "confirmed" | "completed";
  type BarberStatusAttempt = { row: Appointment; target: BarberVisitStatus; state: "pending" | "accepted" | "uncertain" };
  const barberStatusAuthority = useRef({
    snapshot: null as { scope: AppScope | null; rows: Appointment[] } | null,
    attempts: new WeakMap<AppScope, Map<string, BarberStatusAttempt>>(),
  }).current;
  useLayoutEffect(() => {
    const snapshot = { scope: activeScope, rows: appointments };
    barberStatusAuthority.snapshot = snapshot;
    return () => { if (barberStatusAuthority.snapshot === snapshot) barberStatusAuthority.snapshot = null; };
  }, [activeScope, appointments, barberStatusAuthority]);

  const handleBarberStatusIntent = useCallback(async (selected: Appointment, target: BarberVisitStatus) => {
    const scope = activeScope;
    if (!checkScope(scope) || scope.identity.role !== "barber") return;
    const snapshot = barberStatusAuthority.snapshot;
    const isCurrentSelection = () => checkScope(scope) && barberStatusAuthority.snapshot === snapshot
      && snapshot?.scope === scope && snapshot.rows === appointments;
    if (!isCurrentSelection()) {
      toast.error("The schedule changed. Open the current appointment before updating it.");
      return;
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!selected || typeof selected.id !== "string") return;
    const rows = appointments.filter(row => row.id === selected.id);
    const allowed = (target === "confirmed" && selected.status === "pending")
      || (target === "completed" && ["confirmed", "verified", "upcoming"].includes(selected.status));
    if (typeof selected.id !== "string" || !uuid.test(selected.id) || rows.length !== 1 || rows[0] !== selected || !allowed) {
      toast.error("This appointment is no longer ready for that action. Check the current schedule.");
      return;
    }
    const id = selected.id;
    let attempts = barberStatusAuthority.attempts.get(scope);
    if (!attempts) {
      attempts = new Map();
      barberStatusAuthority.attempts.set(scope, attempts);
    }
    const previous = attempts.get(id);
    // A successful previous step must be visible in a newly loaded row before
    // a genuinely different next step. An uncertain step cannot be blindly retried.
    if (previous && !(previous.state === "accepted" && previous.row !== selected
        && selected.status === previous.target && target !== previous.target)) {
      toast.info(previous.state === "uncertain"
        ? "We could not confirm the previous update. Check with the shop before trying again."
        : "A prior update is pending or waiting for the refreshed appointment. Check the schedule.");
      return;
    }
    const attempt: BarberStatusAttempt = { row: selected, target, state: "pending" };
    attempts.set(id, attempt);
    let writeStarted = false;
    try {
      const profile = await API.barbers.getByUserId(scope.identity.id);
      if (!isCurrentSelection() || attempts.get(id) !== attempt) {
        if (attempts.get(id) === attempt) attempts.delete(id);
        if (checkScope(scope)) toast.error("The schedule changed. No appointment update was sent.");
        return;
      }
      // Existing name-based display is not ownership evidence for a write.
      // Require the authenticated profile and selected record to agree.
      const barberId = profile?.id;
      if (typeof barberId !== "string" || !uuid.test(barberId)
          || profile?.user_id !== scope.identity.id
          || (profile?.userId !== undefined && profile.userId !== scope.identity.id)
          || selected.barber_id !== barberId
          || (selected.barberId !== undefined && selected.barberId !== barberId)) {
        attempts.delete(id);
        toast.error("Could not verify this appointment belongs to your barber record. No update was sent.");
        return;
      }
      writeStarted = true;
      const result = await API.appointments.updateBarberVisitStatus(id, target);
      if (!checkScope(scope) || attempts.get(id) !== attempt) return;
      const response = result as { success?: unknown; data?: { id?: unknown; status?: unknown; barber_id?: unknown; barberId?: unknown } } | null;
      const data = response?.data;
      // The server success branch returns only success and data; an explicit
      // error/code contradicts acknowledgement. Hold uncertainty without echoing it.
      if (!response || typeof response !== "object" || Array.isArray(response) || response.success !== true
          || "error" in response || "code" in response
          || !data || typeof data !== "object" || Array.isArray(data) || data.id !== id || data.status !== target
          || data.barber_id !== barberId || (data.barberId !== undefined && data.barberId !== barberId)) {
        attempt.state = "uncertain";
        toast.error("We could not confirm this appointment update. Check with the shop before trying again.");
        void fetchAppointments(scope);
        return;
      }
      attempt.state = "accepted";
      // Do not overwrite even a newer same-session snapshot or manufacture
      // optimistic status. The ordinary read refresh owns displayed rows.
      toast.info("The server acknowledged the status update. Refreshing the schedule.");
      void fetchAppointments(scope);
    } catch (error) {
      if (attempts.get(id) !== attempt) return;
      if (writeStarted) attempt.state = "uncertain";
      else attempts.delete(id);
      if (!handleScopeError(scope, error)) return;
      if (writeStarted) {
        toast.error("We could not confirm this appointment update. Check with the shop before trying again.");
        void fetchAppointments(scope);
      } else {
        toast.error("Could not verify your barber record. No appointment update was sent.");
      }
    }
  }, [activeScope, appointments, barberStatusAuthority, checkScope, handleScopeError, fetchAppointments]);

  // Show loading state
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FBF7EF]">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-[#DB9D47] border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="mt-4 text-[#5C4A3A]">Loading...</p>
        </div>
      </div>
    );
  }

  // Show landing/login pages when no user is logged in
  if (!currentUser) {
    if (currentView === "landingpage") {
      return (
        <>
          <Suspense fallback={<LoadingFallback />}>
            <LandingPage
              onGetStarted={() => navigateGuest("register", guestRevision)}
              onLogin={() => navigateGuest("login", guestRevision)}
              onServiceClick={(serviceId) => {
                if (navigateGuest("register", guestRevision)) setPreSelectedServiceId(serviceId);
              }}
              onNavigateToTerms={() => navigateGuest("terms", guestRevision)}
              onNavigateToPrivacy={() => navigateGuest("privacy", guestRevision)}
            />
          </Suspense>
          <AIChatbot currentUser={currentUser} />
          <Toaster />
        </>
      );
    }

    if (currentView === "terms") {
      return (
        <>
          <Suspense fallback={<LoadingFallback />}>
            <TermsAndConditions onBack={() => navigateGuest("landingpage", guestRevision)} />
          </Suspense>
          <AIChatbot currentUser={currentUser} appointments={appointments} onAddAppointment={handleAddAppointment} />
          <Toaster />
        </>
      );
    }

    if (currentView === "privacy") {
      return (
        <>
          <Suspense fallback={<LoadingFallback />}>
            <PrivacyPolicy onBack={() => navigateGuest("landingpage", guestRevision)} />
          </Suspense>
          <AIChatbot currentUser={currentUser} appointments={appointments} onAddAppointment={handleAddAppointment} />
          <Toaster />
        </>
      );
    }

    return (
      <>
        <Suspense fallback={<LoadingFallback />}>
          <LoginPage
            key={guestRevision}
            onLogin={handleLogin}
            onBack={() => navigateGuest("landingpage", guestRevision)}
            defaultTab={
              currentView === "register" ? "register" : "login"
            }
          />
        </Suspense>
        <AIChatbot currentUser={currentUser} />
        <Toaster />
      </>
    );
  }

  // Render dashboard based on user role
  const renderDashboard = () => {
    if (currentUser.role === "admin" || currentUser.role === "staff") {
      return (
        <Suspense fallback={<LoadingFallback />}>
          <ImprovedSuperAdminDashboard
            key={activeScope?.sequence}
            user={currentUser}
            onLogout={handleLogout}
            appointments={appointments}
            onUpdateAppointments={handleUpdateAppointments}
            onRefreshAppointments={handleRefreshAppointments}
            notifications={userNotifications}
            onMarkNotificationAsRead={handleMarkNotificationAsRead}
            onMarkAllNotificationsAsRead={() => handleMarkAllNotificationsAsRead(currentUser.id)}
            onDeleteNotification={handleDeleteNotification}
            onClearAllNotifications={() => handleClearAllNotifications(currentUser.id)}
            onAddNotification={handleAddNotification}
          />
        </Suspense>
      );
    }

    if (currentUser.role === "barber") {
      return (
        <Suspense fallback={<LoadingFallback />}>
          <BarberDashboard
            key={activeScope?.sequence}
            user={currentUser}
            onLogout={handleLogout}
            appointments={appointments}
            onUpdateAppointments={handleUpdateAppointments}
            onBarberStatusIntent={handleBarberStatusIntent}
            onUserUpdate={handleUserUpdate}
          />
        </Suspense>
      );
    }

    if (currentUser.role === "customer") {
      return (
        <Suspense fallback={<LoadingFallback />}>
          <CustomerDashboard
            key={activeScope?.sequence}
            user={currentUser}
            onLogout={handleLogout}
            appointments={appointments}
            onAddAppointment={handleAddAppointment}
            onUpdateAppointments={handleUpdateAppointments}
            onUserUpdate={handleUserUpdate}
            notifications={userNotifications}
            onMarkNotificationAsRead={handleMarkNotificationAsRead}
            onMarkAllNotificationsAsRead={() => handleMarkAllNotificationsAsRead(currentUser.id)}
            onDeleteNotification={handleDeleteNotification}
            onClearAllNotifications={() => handleClearAllNotifications(currentUser.id)}
            onAddNotification={handleAddNotification}
            preSelectedServiceId={preSelectedServiceId}
            onClearPreSelectedService={() => { if (checkScope(activeScope)) setPreSelectedServiceId(null); }}
            onSetPreSelectedService={(serviceId) => { if (checkScope(activeScope)) setPreSelectedServiceId(serviceId); }}
            preSelectedServiceIds={preSelectedServiceIds}
            onSetPreSelectedServiceIds={(serviceIds) => { if (checkScope(activeScope)) setPreSelectedServiceIds(serviceIds); }}
          />
        </Suspense>
      );
    }

    // Fallback for unknown roles
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FBF7EF]">
        <div className="text-center p-8 bg-white rounded-lg shadow-lg max-w-md">
          <h2 className="text-2xl font-bold text-[#5C4A3A] mb-4">Unknown User Role</h2>
          <p className="text-gray-600 mb-6">
            Your account role ({currentUser.role || 'undefined'}) is not recognized.
            Please contact support for assistance.
          </p>
          <button
            onClick={handleLogout}
            className="px-6 py-2 bg-[#DB9D47] text-white rounded-lg hover:bg-[#c58a3a] transition-colors"
          >
            Logout
          </button>
        </div>
      </div>
    );
  };

  return (
    <>
      {renderDashboard()}
      <AIChatbot key={activeScope?.sequence} currentUser={currentUser} appointments={appointments} onAddAppointment={handleAddAppointment} />
      <Toaster />
    </>
  );
}

export default function AppWithErrorBoundary() {
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

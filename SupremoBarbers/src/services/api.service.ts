/**
 * API Service - Supabase PostgreSQL Edition with Local Fallback
 * Handles all communication with Supabase backend
 * Falls back to local storage if Supabase is unavailable
 * 
 * Performance Optimizations:
 * - No shared response cache for account-sensitive or bearer-capable lists
 * - Automatic legacy cache invalidation on mutations
 */

import type { User, Appointment, Notification } from '../types/domain';
import { projectId, publicAnonKey } from '../utils/supabase/info';
import { LocalBackend } from './local-backend.service';
import { apiCache } from '../utils/apiCache';
import { normalizeR2Url } from '../utils/avatarUrl';
import { captureStoredAuthRequestFence, clearAuthSession, getStoredAuthToken } from '../utils/authStorage';
import { REVENUE_REPORT_LIMIT, readRevenueReportFirstPage, readLocalRevenueReport } from '../utils/revenueReportCoverage';

// Supabase Configuration
const SUPABASE_URL = `https://${projectId}.supabase.co`;

// Edge Functions URL (Supabase backend)
const EDGE_FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1/make-server-70e1fc66/api`;
const API_BASE_URL = EDGE_FUNCTIONS_URL; // Use Supabase Edge Functions

// Use Supabase backend (set to false to use local backend)
const USE_LOCAL_BACKEND = Boolean((import.meta as ImportMeta & { env?: { VITE_USE_LOCAL_BACKEND?: string } }).env?.VITE_USE_LOCAL_BACKEND === 'true');



// Get auth token from localStorage
function getAuthToken(): string | null {
  if (typeof window !== 'undefined') {
    const token = getStoredAuthToken();

    // Validate JWT format - should have 3 parts separated by dots
    if (token) {
      const parts = token.split('.');
      if (parts.length !== 3) {
        console.warn('⚠️ Invalid JWT token format detected (should have 3 parts), clearing...');
        clearAuthSession();
        return null;
      }

      // Check if token is too short (likely invalid)
      if (token.length < 20) {
        console.warn('⚠️ Invalid token detected in localStorage (too short), clearing...');
        clearAuthSession();
        return null;
      }

      // Try to decode and check expiration
      try {
        const encodedPayload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const paddedPayload = encodedPayload.padEnd(Math.ceil(encodedPayload.length / 4) * 4, '=');
        const payload = JSON.parse(atob(paddedPayload));
        if (payload.exp && payload.exp * 1000 < Date.now()) {
          console.warn('⚠️ JWT token expired, clearing...');
          clearAuthSession();
          return null;
        }
      } catch (e) {
        console.warn('⚠️ Could not decode JWT token, clearing...', e);
        clearAuthSession();
        return null;
      }
    }

    return token;
  }
  return null;
}

// Helper function to convert camelCase to snake_case
function toSnakeCase(obj: any): any {
  if (obj === null || typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) {
    return obj.map(item => toSnakeCase(item));
  }

  const snakeCaseObj: any = {};
  for (const key in obj) {
    if (obj.hasOwnProperty(key)) {
      const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
      snakeCaseObj[snakeKey] = toSnakeCase(obj[key]);
    }
  }
  return snakeCaseObj;
}

// Helper function to convert snake_case to camelCase
function toCamelCase(obj: any): any {
  if (obj === null || typeof obj !== 'object') return obj;

  if (Array.isArray(obj)) {
    return obj.map(item => toCamelCase(item));
  }

  const camelCaseObj: any = {};
  for (const key in obj) {
    if (obj.hasOwnProperty(key)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
      camelCaseObj[camelKey] = toCamelCase(obj[key]);
    }
  }
  return camelCaseObj;
}

// Display adapter only: a stored marker is never proof of origin while
// direct-table grants/RLS remain unverified. Every reserved namespaced row,
// including corrupt/missing markers, is projected BEFORE recursive conversion.
const CLIENT_REPORT_ACTIONS = new Set([
  'user_login', 'user_logout', 'user_registered', 'password_changed',
  'profile_updated', 'avatar_uploaded', 'sign_out_all_devices', 'new_device_login',
  'appointment_created', 'appointment_pending', 'appointment_approved',
  'appointment_verified', 'appointment_confirmed', 'appointment_upcoming',
  'appointment_completed', 'appointment_cancelled', 'appointment_rejected',
  'appointment_rescheduled', 'appointment_cancelled_by_barber',
  'appointment_cancelled_by_admin', 'payment_verified', 'payment_approved',
  'payment_rejected', 'payment_proof_uploaded', 'review_submitted',
  'service_created', 'service_updated', 'user_created', 'user_updated',
  'user_suspended', 'user_unsuspended', 'barber_created', 'barber_updated',
  'settings_changed', 'report_generated', 'data_exported',
].map(action => 'client_reported_' + action));

function normalizeAuditRows(data: any): any {
  if (!Array.isArray(data)) throw new Error('Invalid audit log response.');
  const own = (obj: any, key: string): unknown =>
    obj !== null && typeof obj === 'object' && !Array.isArray(obj)
      ? Object.getOwnPropertyDescriptor(obj, key)?.value
      : undefined;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const roles = ['customer', 'barber', 'staff', 'admin', 'super-admin'];
  const control = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
  return data.map((raw, index) => {
    const action = own(raw, 'action');
    if (typeof action !== 'string' || !action.startsWith('client_reported_')) {
      return toCamelCase(raw);
    }

    // Do not recurse into arbitrary report details or reuse the recorded
    // status, description, target, amount, reason, proof or metadata.
    const rawDetails = own(raw, 'details');
    const knownAction = CLIENT_REPORT_ACTIONS.has(action);
    const markerPresent = own(rawDetails, 'provenance') === 'client_reported_v1' &&
      own(rawDetails, 'verification') === 'unverified' &&
      !Object.prototype.hasOwnProperty.call(rawDetails, 'hasOwnProperty');
    const snakeId = own(raw, 'user_id');
    const camelId = own(raw, 'userId');
    const actorCandidate = snakeId === undefined ? camelId : snakeId;
    const actorId = typeof actorCandidate === 'string' && uuid.test(actorCandidate) &&
      (snakeId === undefined || camelId === undefined || snakeId === camelId)
      ? actorCandidate.toLowerCase() : '';
    const storedName = own(raw, 'username');
    const storedRole = own(raw, 'resource');
    const displayName = actorId && typeof storedName === 'string' && storedName.length <= 128 &&
      storedName.trim() && !control.test(storedName) ? storedName.trim() : 'Unavailable actor';
    const displayRole = actorId && typeof storedRole === 'string' && roles.includes(storedRole)
      ? storedRole : 'unknown';
    const validMarker = markerPresent && knownAction && !!actorId;
    const provenance = validMarker ? 'client_reported_v1' : 'client_reported_unknown_or_corrupt';
    const description = validMarker
      ? 'Unverified client activity report. No business outcome confirmed.'
      : 'Unverified client activity report (provenance unavailable or corrupt). No business outcome confirmed.';
    const recordId = own(raw, 'id');
    const rawTime = own(raw, 'created_at') ?? own(raw, 'createdAt');
    const createdAt = typeof rawTime === 'string' && rawTime.length <= 40 &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(rawTime) &&
      Number.isFinite(Date.parse(rawTime)) ? rawTime : '';
    return {
      id: typeof recordId === 'string' && uuid.test(recordId) ? recordId : 'client-report-unavailable-' + index,
      userId: actorId,
      userName: displayName,
      userRole: displayRole,
      action: knownAction ? action : 'client_reported_unknown',
      entityType: 'user',
      entityId: actorId,
      status: 'warning',
      description,
      details: { provenance, verification: 'unverified', description },
      createdAt,
    };
  });
}

// Helper function for API calls
function allowsAnonymousRequest(endpoint: string, method: string): boolean {
  const path = endpoint.split('?')[0];
  const publicAuthPaths = new Set([
    '/auth/login',
    '/auth/register',
    '/auth/send-otp',
    '/auth/verify-otp',
    '/auth/forgot-password',
    '/auth/verify-reset-otp',
    '/auth/reset-password',
    '/auth/check-email',
    '/auth/check-username',
  ]);

  if (publicAuthPaths.has(path)) return true;
  if (method === 'POST' && (path === '/send-inquiry' || path === '/ai-chat')) return true;
  return method === 'GET' && (
    path === '/barbers' ||
    path === '/services' ||
    path === '/reviews' ||
    path === '/settings'
  );
}

async function apiCall<T>(
  endpoint: string,
  options?: RequestInit,
  requiresAuth: boolean = false,
  authTokenOverride?: string,
  responseMode: 'data' | 'envelope' = 'data',
): Promise<T> {
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => timeoutController.abort(), 15_000);
  let assertCurrentSession: (() => void) | undefined;

  try {
    const token = authTokenOverride || getAuthToken();
    const method = (options?.method || 'GET').toUpperCase();
    const needsSession = requiresAuth || !allowsAnonymousRequest(endpoint, method);
    const hasUserBearer = !!token && token.trim() !== '' && token !== publicAnonKey;
    if (needsSession && !hasUserBearer) {
      throw new Error('Authentication required for this request');
    }

    // Preserve the explicit pre-login device verification override. Its
    // caller lifecycle is separate from this stored-session fence.
    if (!authTokenOverride && hasUserBearer && token) {
      const isCurrent = captureStoredAuthRequestFence(token);
      assertCurrentSession = () => {
        if (!isCurrent() || getAuthToken() !== token || !isCurrent()) {
          const retired = new Error('Session changed; discard this request') as Error & { code?: string };
          retired.code = 'SESSION_CHANGED';
          throw retired;
        }
      };
      assertCurrentSession();
    }

    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      'apikey': publicAnonKey,
      ...options?.headers,
    };

    // IMPORTANT: Supabase Edge Functions require Authorization header
    // Use user token if available, otherwise use anon key
    if (token && token.trim() !== '' && token !== publicAnonKey) {
      headers['Authorization'] = `Bearer ${token}`;
    } else {
      // For anonymous/public requests, use the anon key
      headers['Authorization'] = `Bearer ${publicAnonKey}`;
    }

    let requestSignal = timeoutController.signal;
    if (options?.signal) {
      if (typeof AbortSignal.any === 'function') {
        requestSignal = AbortSignal.any([timeoutController.signal, options.signal]);
      } else if (options.signal.aborted) {
        timeoutController.abort();
      } else {
        options.signal.addEventListener('abort', () => timeoutController.abort(), { once: true });
      }
    }

    const response = await fetch(`${API_BASE_URL}${endpoint}`, {
      ...options,
      headers,
      signal: requestSignal,
    });
    assertCurrentSession?.();

    if (!response.ok) {
      // Try to parse error response
      let errorMessage = 'API request failed';
      let errorCode: string | undefined;
      try {
        const error = await response.json();
        errorMessage = error.error || error.message || errorMessage;
        errorCode = error.code;
      } catch {
        errorMessage = `HTTP ${response.status}: ${response.statusText}`;
      }

      // The error body is asynchronous; suppress retired errors too.
      assertCurrentSession?.();
      const apiError = new Error(errorMessage) as Error & {
        status?: number;
        code?: string;
      };
      apiError.status = response.status;
      apiError.code = errorCode;
      throw apiError;
    }

    const responseText = await response.text();
    assertCurrentSession?.();
    const json = responseText ? JSON.parse(responseText) : null;

    // Revenue reporting must retain the exact success and pagination envelope.
    if (responseMode === 'envelope') return json as T;

    // If response has the standardized format { success, data }, extract data
    if (json && typeof json === 'object' && 'success' in json && 'data' in json) {
      return json.data as T;
    }

    // Otherwise return the raw response
    return json as T;
  } catch (error) {
    // Do not expose old server error details to a newer session. A result
    // that has already been delivered still needs a caller/UI fence.
    assertCurrentSession?.();
    if (process.env.NODE_ENV === 'development') {
      console.error('❌ API Call Error:', error);
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

// ==================== API EXPORTS ====================

const API = {
  // ==================== AUTHENTICATION ====================
  auth: {
    login: async (email: string, password: string) => {
      if (USE_LOCAL_BACKEND) {
        return LocalBackend.auth.login(email, password);
      }

      const result = await apiCall<{ user: User; token: string }>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        },
        false
      );

      // DO NOT store in localStorage here - let LoginPage handle it after OTP verification
      // This prevents auto-login on refresh during OTP step

      return result;
    },

    loginWithUsername: async (username: string, password: string) => {
      if (USE_LOCAL_BACKEND) {
        // Fallback to email-based login for local backend
        return LocalBackend.auth.login(username, password);
      }

      const result = await apiCall<{ user: User; token: string }>(
        '/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        },
        false
      );

      // DO NOT store in localStorage here - let LoginPage handle it after OTP verification
      // This prevents auto-login on refresh during OTP step

      return result;
    },

    register: async (data: { email: string; username: string; password: string; name: string; phone?: string; role?: string }) => {
      if (USE_LOCAL_BACKEND) {
        return LocalBackend.auth.register(data.email, data.password, data.name, data.phone);
      }

      const result = await apiCall<{ user: User; token: string }>(
        '/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        false
      );

      // DO NOT store in localStorage here - let LoginPage handle it after OTP verification
      // Registration is called after OTP is verified, so LoginPage manages the storage

      return result;
    },

    checkEmailExists: async (email: string) => {
      if (USE_LOCAL_BACKEND) {
        const exists = await LocalBackend.auth.checkEmail(email);
        return { exists };
      }

      return apiCall<{ exists: boolean }>(
        '/auth/check-email',
        {
          method: 'POST',
          body: JSON.stringify({ email }),
        },
        false
      );
    },

    checkUsernameExists: async (username: string) => {


      if (USE_LOCAL_BACKEND) {
        // For local backend, always return false (username not taken)
        return { exists: false };
      }

      return apiCall<{ exists: boolean }>(
        '/auth/check-username',
        {
          method: 'POST',
          body: JSON.stringify({ username }),
        },
        false
      );
    },

    verify: async () => {
      return apiCall<{ user: User }>(
        '/auth/verify',
        {
          method: 'POST',
        },
        true
      );
    },

    verifyPassword: async (password: string) => {
      return apiCall<{ verified: boolean }>(
        '/auth/verify-password',
        {
          method: 'POST',
          body: JSON.stringify({ password }),
        },
        true
      );
    },

    logout: async () => {
      clearAuthSession();
      return Promise.resolve();
    },
  },

  // ==================== USERS ====================
  users: {
    getAll: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.users.getAll();

      return apiCall<any>('/users', undefined, true).then(res => res.data || res);
    },

    getById: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.users.getById(id);
      return apiCall<User>(`/users/${id}`, undefined, true);
    },

    create: async (data: { name: string; email: string; username?: string; phone: string; password: string; role: string }) => {
      apiCache.invalidate('users:all');
      if (USE_LOCAL_BACKEND) {
        // Use the register endpoint which creates users
        return LocalBackend.auth.register(data.email, data.password, data.name, data.phone, data.username);
      }
      // Use the register endpoint to create users
      return apiCall<{ user: User; token: string }>(
        '/auth/register',
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        true
      );
    },

    update: async (id: string, data: Partial<User>) => {
      if (USE_LOCAL_BACKEND) {
        throw new Error('A secure server connection is required to update your profile. No changes were made.');
      }
      apiCache.invalidate('users:all');
      return apiCall<User>(
        `/users/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(data),
        },
        true
      );
    },

    // Keep the acknowledgement envelope for the mounted barber's own profile form.
    // The existing server self-only route remains the authorization boundary.
    updateOwnBarberProfile: async (id: string, data: { name: string; phone: string; bio: string }) => {
      if (USE_LOCAL_BACKEND) {
        throw new Error('A secure server connection is required to update your profile. No changes were made.');
      }
      apiCache.invalidate('users:all');
      return apiCall<unknown>(
        `/users/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify({ name: data.name, phone: data.phone, bio: data.bio }),
        },
        true,
        undefined,
        'envelope'
      );
    },

    changePassword: async (id: string, data: { currentPassword: string; newPassword: string }) => {


      if (USE_LOCAL_BACKEND) {
        // For local backend, just update the password (simplified)
        return LocalBackend.users.update(id, { password: data.newPassword });
      }
      return apiCall<{ message: string }>(
        `/users/${id}/change-password`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        true
      );
    },

    changeEmail: async (id: string, data: { newEmail: string; password: string }) => {


      if (USE_LOCAL_BACKEND) {
        // For local backend, just update the email (simplified)
        return LocalBackend.users.update(id, { email: data.newEmail });
      }
      return apiCall<{ message: string; newEmail: string }>(
        `/users/${id}/change-email`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        true
      );
    },

    suspend: async (_id: string): Promise<User> => {
      throw new Error('Account status changes are not available through profile updates. No changes were made.');
    },

    unsuspend: async (_id: string): Promise<User> => {
      throw new Error('Account status changes are not available through profile updates. No changes were made.');
    },

    delete: async (_id: string): Promise<{ message: string }> => {
      throw new Error('Permanent user deletion is disabled. Records are retained.');
    },

    // Device management
    getDevices: async (userId: string, authToken?: string) => {
      return apiCall<any[]>(`/users/${userId}/devices`, undefined, true, authToken);
    },

    registerDevice: async (userId: string, deviceInfo: {
      deviceName: string;
      browser: string;
      os: string;
      deviceType: string;
      userAgent: string;
      ipAddress?: string;
      isTrusted: boolean;
    }) => {
      return apiCall<any>(
        `/users/${userId}/devices`,
        {
          method: 'POST',
          body: JSON.stringify(deviceInfo),
        },
        true
      );
    },

    removeDevice: async (userId: string, deviceId: string) => {
      return apiCall<{ message: string }>(
        `/users/${userId}/devices/${deviceId}`,
        {
          method: 'DELETE',
        },
        true
      );
    },

    signOutAllDevices: async (userId: string, currentUserAgent: string) => {
      return apiCall<{ message: string; deviceRevocationTs: string }>(
        `/users/${userId}/devices/sign-out-all`,
        {
          method: 'POST',
          body: JSON.stringify({ currentUserAgent }),
        },
        true
      );
    },
  },

  // ==================== BARBERS ====================
  barbers: {
    getAll: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.barbers.getAll();

      return apiCall<any[]>('/barbers', undefined, false);
    },

    getById: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.barbers.getById(id);
      return apiCall<any>(`/barbers/${id}`, undefined, false);
    },

    getByUserId: async (userId: string) => {
      if (USE_LOCAL_BACKEND) {
        // For local backend, find barber where user_id matches
        const all = LocalBackend.barbers.getAll();
        return all.find((b: any) => b.user_id === userId) || null;
      }
      return apiCall<any>(`/barbers/user/${userId}`, undefined, false);
    },

    getEarnings: async (id: string, params?: { startDate?: string; endDate?: string }) => {
      if (USE_LOCAL_BACKEND) {
        // For local backend, calculate from appointments
        const appointments = LocalBackend.appointments.getAll();
        const barberAppointments = appointments.filter((apt: any) =>
          apt.barberId === id && apt.status === 'completed'
        );

        const totalEarnings = barberAppointments.reduce((sum: number, apt: any) => sum + apt.price, 0);
        const totalAppointments = barberAppointments.length;
        const averageEarningPerAppointment = totalAppointments > 0 ? totalEarnings / totalAppointments : 0;

        // Group by date
        const earningsByDate = barberAppointments.reduce((acc: any, apt: any) => {
          if (!acc[apt.date]) {
            acc[apt.date] = { date: apt.date, amount: 0, count: 0 };
          }
          acc[apt.date].amount += apt.price;
          acc[apt.date].count += 1;
          return acc;
        }, {});

        return {
          totalEarnings,
          totalAppointments,
          averageEarningPerAppointment,
          earningsByDate: Object.values(earningsByDate),
        };
      }

      const queryParams = params ? '?' + new URLSearchParams(params as any).toString() : '';
      return apiCall<any>(`/barbers/${id}/earnings${queryParams}`, undefined, false);
    },

    getAvailability: async (id: string) => {
      if (USE_LOCAL_BACKEND) {
        // Return default availability for local backend
        return [
          { dayOfWeek: 0, isAvailable: false, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 1, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 2, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 3, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 4, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 5, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 6, isAvailable: true, startTime: "09:00", endTime: "17:00" },
        ];
      }
      try {
        const result = await apiCall<any>(`/barbers/${id}/availability`, undefined, false);
        // Backend returns default availability if none set, so we'll always get data
        return result || [];
      } catch (error) {
        console.warn(`Failed to fetch availability for barber ${id}, using defaults:`, error);
        // Return default availability on error
        return [
          { dayOfWeek: 0, isAvailable: false, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 1, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 2, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 3, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 4, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 5, isAvailable: true, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 6, isAvailable: true, startTime: "09:00", endTime: "17:00" },
        ];
      }
    },

    create: async (data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.barbers.create(data);
      const result = await apiCall<any>(
        '/barbers',
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        false
      );
      // Invalidate barbers cache
      apiCache.invalidate('barbers:all');
      return result;
    },

    update: async (id: string, data: any) => {
      if (USE_LOCAL_BACKEND) {
        throw new Error('A secure server connection is required to update barber details. No changes were made.');
      }
      const result = await apiCall<any>(
        `/barbers/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(data),
        },
        false
      );
      // Invalidate barbers cache
      apiCache.invalidate('barbers:all');
      apiCache.invalidatePattern(/^barbers:/);
      return result;
    },

    delete: async (_id: string): Promise<{ message: string }> => {
      throw new Error('Permanent barber deletion is disabled. Records are retained.');
    },
  },

  // ==================== SERVICES ====================
  services: {
    getAll: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.services.getAll();

      const data = await apiCall<any[]>('/services', undefined, false);
      return toCamelCase(data);
    },

    getById: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.services.getById(id);
      const data = await apiCall<any>(`/services/${id}`, undefined, false);
      // Convert snake_case to camelCase
      return toCamelCase(data);
    },

    create: async (data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.services.create(data);
      // Convert camelCase to snake_case before sending
      const snakeCaseData = toSnakeCase(data);
      const result = await apiCall<any>(
        '/services',
        {
          method: 'POST',
          body: JSON.stringify(snakeCaseData),
        },
        false
      );
      // Invalidate services cache when creating
      apiCache.invalidate('services:all');
      // Convert response back to camelCase
      return toCamelCase(result);
    },

    update: async (id: string, data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.services.update(id, data);
      // Convert camelCase to snake_case before sending
      const snakeCaseData = toSnakeCase(data);
      const result = await apiCall<any>(
        `/services/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(snakeCaseData),
        },
        false
      );
      // Invalidate services cache when updating
      apiCache.invalidate('services:all');
      apiCache.invalidate(`services:${id}`);
      // Convert response back to camelCase
      return toCamelCase(result);
    },

    delete: async (_id: string): Promise<{ message: string }> => {
      throw new Error('Permanent service deletion is disabled. Records are retained.');
    },
  },

  // ==================== APPOINTMENTS ====================
  appointments: {
    getAll: async (filters?: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.appointments.getAll();
      const queryParams = filters ? '?' + new URLSearchParams(filters).toString() : '';

      return apiCall<any>(`/appointments${queryParams}`, undefined, true).then(res => res.data || res);
    },

    getRevenueReportPage: async () => {
      if (USE_LOCAL_BACKEND) return readLocalRevenueReport(LocalBackend.appointments.getAll());
      const envelope = await apiCall<unknown>(`/appointments?page=1&limit=${REVENUE_REPORT_LIMIT}`, undefined, true, undefined, 'envelope');
      return readRevenueReportFirstPage(envelope);
    },

    getById: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.appointments.getById(id);
      return apiCall<Appointment>(`/appointments/${id}`, undefined, true);
    },

    getByCustomerId: async (customerId: string) => {
      if (USE_LOCAL_BACKEND) {
        const all = LocalBackend.appointments.getAll();
        return all.filter(a => a.customer_id === customerId);
      }
      return apiCall<Appointment[]>(`/appointments/customer/${customerId}`, undefined, true);
    },

    getByBarberId: async (barberId: string) => {
      if (USE_LOCAL_BACKEND) {
        const all = LocalBackend.appointments.getAll();
        return all.filter(a => a.barber_id === barberId);
      }
      return apiCall<Appointment[]>(`/appointments/barber/${barberId}`, undefined, true);
    },

    getByDate: async (date: string) => {
      if (USE_LOCAL_BACKEND) {
        const all = LocalBackend.appointments.getAll();
        return all.filter(a => a.appointment_date === date);
      }
      return apiCall<Appointment[]>(`/appointments/date/${date}`, undefined, true);
    },

    create: async (data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.appointments.create(data);

      const result = await apiCall<Appointment>(
        '/appointments',
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        true
      );

      // Invalidate appointments cache
      apiCache.invalidatePattern(/^appointments/);
      return result;
    },

    update: async (id: string, data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.appointments.update(id, data);

      const result = await apiCall<Appointment>(
        `/appointments/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(data),
        },
        true
      );

      // Invalidate appointments cache
      apiCache.invalidatePattern(/^appointments/);
      return result;
    },

    // Existing barber visit buttons must send only their specific status intent
    // and retain the exact success envelope instead of generic data unwrapping.
    updateBarberVisitStatus: async (id: string, status: "confirmed" | "completed"): Promise<unknown> => {
      if (USE_LOCAL_BACKEND) throw new Error('Verified barber status updates require the authenticated server');
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
          || (status !== "confirmed" && status !== "completed")) throw new Error('Invalid barber status intent');
      try {
        return await apiCall<unknown>(
          `/appointments/${id}`,
          { method: 'PUT', body: JSON.stringify({ status }) },
          true, undefined, 'envelope'
        );
      } finally {
        apiCache.invalidatePattern(/^appointments/);
      }
    },

    delete: async (_id: string): Promise<{ message: string }> => {
      throw new Error('Permanent appointment deletion is disabled. Records are retained.');
    },

    cancel: async (customerId: string, appointmentId: string, reason?: string) => {
      if (USE_LOCAL_BACKEND) {
        return LocalBackend.appointments.update(appointmentId, { status: 'cancelled' });
      }
      const result = await apiCall<Appointment>(
        `/customers/${customerId}/appointments/${appointmentId}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reason || 'Cancelled by customer' }),
        },
        true
      );
      apiCache.invalidatePattern(/^appointments/);
      return result;
    },
  },

  // ==================== ANALYTICS ====================
  analytics: {
    getDashboard: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.analytics.getDashboard();
      return apiCall<any>('/analytics/dashboard', undefined, false);
    },

    getRevenue: async (params?: { period?: 'day' | 'week' | 'month' | 'year' }) => {
      if (USE_LOCAL_BACKEND) {
        // Return empty predictions for local backend
        return {
          predictions: {
            predictedRevenue: 0,
            expectedBookings: 0,
            peakDay: 'N/A',
            trend: 'No Data',
            growthRate: 0,
          }
        };
      }
      const queryParams = params ? '?' + new URLSearchParams(params as any).toString() : '';
      return apiCall<any>(`/analytics/revenue${queryParams}`, undefined, false);
    },
  },

  // ==================== REVIEWS ====================
  reviews: {
    testConnection: async () => {

      const data = await apiCall<any>('/reviews/debug/test-connection', undefined, false);

      return data;
    },

    getAll: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.reviews.getAll();

      try {
        const data = await apiCall<any[]>('/reviews', undefined, false);

        // Check if data is valid
        if (!data) {
          console.warn('⚠️ API: Received null/undefined data');
          return [];
        }

        if (!Array.isArray(data)) {
          console.error('❌ API: Data is not an array!');
          throw new Error('Invalid response format: expected array of reviews');
        }

        const camelData = toCamelCase(data);

        return camelData;
      } catch (error: any) {
        console.error('❌ API: Failed to fetch reviews:', error.message);

        // Re-throw with better context
        const errorMessage = error.message || 'Unknown error fetching reviews';
        throw new Error(`Backend error: ${errorMessage}`);
      }
    },

    getRecent: async (limit: number = 10) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.reviews.getRecent(limit);
      const data = await apiCall<any[]>(`/reviews?limit=${limit}`, undefined, false);
      return toCamelCase(data);
    },

    getByBarberId: async (barberId: string) => {
      if (USE_LOCAL_BACKEND) {
        const all = LocalBackend.reviews.getAll();
        return all.filter(r => r.barber_id === barberId);
      }

      try {
        const data = await apiCall<any[]>(`/reviews?barberId=${barberId}`, undefined, false);

        if (!data) {
          console.warn('⚠️ API: Received null/undefined data for barber reviews');
          return [];
        }

        const camelData = toCamelCase(data);

        return camelData;
      } catch (error: any) {
        console.error('❌ API: Failed to fetch barber reviews');
        throw error;
      }
    },

    getByCustomerId: async (customerId: string) => {
      if (USE_LOCAL_BACKEND) {
        const all = LocalBackend.reviews.getAll();
        return all.filter(r => r.customer_id === customerId);
      }
      const data = await apiCall<any[]>(`/reviews?customer_id=${customerId}`, undefined, false);
      return toCamelCase(data);
    },

    create: async (data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.reviews.create(data);
      const snakeCaseData = toSnakeCase(data);
      const result = await apiCall<any>(
        '/reviews',
        {
          method: 'POST',
          body: JSON.stringify(snakeCaseData),
        },
        false
      );
      return toCamelCase(result);
    },

    update: async (id: string, data: any) => {
      const snakeCaseData = toSnakeCase(data);
      const result = await apiCall<any>(
        `/reviews/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(snakeCaseData),
        },
        false
      );
      return toCamelCase(result);
    },

    toggleShowOnLanding: async (id: string) => {
      const result = await apiCall<any>(
        `/reviews/${id}/toggle-landing`,
        {
          method: 'PUT',
        },
        false
      );
      return toCamelCase(result);
    },

    delete: async (id: string) => {
      return apiCall<{ message: string }>(
        `/reviews/${id}`,
        {
          method: 'DELETE',
        },
        false
      );
    },
  },

  // ==================== PAYMENTS ====================
  payments: {
    getAll: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.payments.getAll();
      return apiCall<any[]>('/payments', undefined, false);
    },

    create: async (data: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.payments.create(data);
      return apiCall<any>(
        '/payments',
        {
          method: 'POST',
          body: JSON.stringify(data),
        },
        false
      );
    },

    update: async (id: string, data: any) => {
      return apiCall<any>(
        `/payments/${id}`,
        {
          method: 'PUT',
          body: JSON.stringify(data),
        },
        false
      );
    },

    delete: async (id: string) => {
      return apiCall<{ message: string }>(
        `/payments/${id}`,
        {
          method: 'DELETE',
        },
        false
      );
    },
  },

  // ==================== SETTINGS ====================
  settings: {
    get: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.settings.getAll();
      return apiCall<any>('/settings', undefined, false);
    },

    update: async (data: any) => {
      if (USE_LOCAL_BACKEND) {
        Object.entries(data).forEach(([key, value]) => {
          LocalBackend.settings.update(key, value);
        });
        return data;
      }
      return apiCall<any>(
        '/settings',
        {
          method: 'PUT',
          body: JSON.stringify(data),
        },
        false
      );
    },
  },

  // ==================== FAVORITES ====================
  favorites: {
    getAll: async (userId: string) => {
      try {
        return apiCall<any[]>(`/favorites?user_id=${userId}`, undefined, false)
          .then(data => toCamelCase(data || []));
      } catch (error) {
        console.error('❌ API: Failed to fetch favorites', error);
        return [];
      }
    },

    add: async (userId: string, serviceId: string) => {
      const result = await apiCall<any>(
        '/favorites',
        {
          method: 'POST',
          body: JSON.stringify({ user_id: userId, service_id: serviceId }),
        },
        false
      );
      // Invalidate favorites cache for instant re-fetch
      apiCache.invalidate(`favorites:${userId}`);
      return toCamelCase(result);
    },

    remove: async (userId: string, serviceId: string) => {
      return apiCall<{ message: string }>(
        `/favorites/${userId}/${serviceId}`,
        {
          method: 'DELETE',
        },
        false
      );
    },

    removeMultiple: async (userId: string, serviceIds: string[]) => {
      // Remove favorites one by one
      const results = await Promise.all(
        serviceIds.map(serviceId =>
          apiCall<{ message: string }>(
            `/favorites/${userId}/${serviceId}`,
            {
              method: 'DELETE',
            },
            false
          )
        )
      );
      return results;
    },

    check: async (userId: string, serviceId: string) => {
      try {
        const result = await apiCall<{ isFavorite: boolean }>(
          `/favorites/check?user_id=${userId}&service_id=${serviceId}`,
          undefined,
          false
        );
        return result.isFavorite;
      } catch (error) {
        return false;
      }
    },
  },

  // ==================== IMAGE UPLOAD ====================
  uploadImage: async (formData: FormData): Promise<{ url: string; fileName: string }> => {
    try {
      const token = getAuthToken();
      const headers: HeadersInit = {
        'apikey': publicAnonKey,
      };

      // IMPORTANT: Supabase Edge Functions require Authorization header
      // Use user token if available, otherwise use anon key
      if (token && token.trim() !== '' && token !== publicAnonKey) {
        headers['Authorization'] = `Bearer ${token}`;
      } else {
        // For anonymous/public requests, use the anon key
        headers['Authorization'] = `Bearer ${publicAnonKey}`;
      }



      const response = await fetch(`${API_BASE_URL}/upload-image`, {
        method: 'POST',
        headers,
        body: formData,
      });


      if (!response.ok) {
        let errorMessage = 'Image upload failed';
        try {
          const error = await response.json();
          console.error('❌ Error response body:', error);
          errorMessage = error.error || error.message || errorMessage;
        } catch {
          const textError = await response.text();
          console.error('❌ Error response text:', textError);
          errorMessage = `HTTP ${response.status}: ${response.statusText}`;
        }
        throw new Error(errorMessage);
      }

      const responseText = await response.text();


      let json;
      try {
        json = JSON.parse(responseText);

      } catch (parseError) {
        console.error('❌ Failed to parse response as JSON:', parseError);
        throw new Error('Invalid response format from server');
      }

      // If response has the standardized format { success, data }, extract data
      if (json && typeof json === 'object' && 'success' in json && 'data' in json) {

        const data = json.data;
        // Normalize the URL to always be the public R2 CDN URL
        if (data && data.url) data.url = normalizeR2Url(data.url);
        return data;
      }

      // Check if response has url directly
      if (json && typeof json === 'object' && 'url' in json) {

        json.url = normalizeR2Url(json.url);
        return json;
      }

      console.error('❌ Response missing expected fields. Full response:', json);
      throw new Error('Invalid response format: missing url field');
    } catch (error) {
      console.error('❌ Image upload error:', error);
      throw error;
    }
  },

  // ==================== NOTIFICATIONS ====================
  notifications: {
    getAll: async (limit?: number) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.getAll();

      const query = limit ? `?limit=${limit}` : '';
      const data = await apiCall<any[]>(`/notifications${query}`, undefined, false);
      return toCamelCase(data);
    },

    getByUserId: async (userId: string, role?: string, limit?: number, offset?: number) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.getByUserId(userId);


      const params = new URLSearchParams();
      if (role) params.append('role', role);
      if (limit) params.append('limit', limit.toString());
      if (offset) params.append('offset', offset.toString());
      const query = params.toString() ? `?${params.toString()}` : '';
      const fullUrl = `/notifications/user/${userId}${query}`;

      const data = await apiCall<any[]>(fullUrl, undefined, false);

      const camelData = toCamelCase(data);

      return camelData;
    },

    getUnreadCount: async (userId: string, role?: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.getUnreadCount(userId);


      const query = role ? `?role=${role}` : '';
      const result = await apiCall<{ count: number }>(`/notifications/user/${userId}/unread-count${query}`, undefined, false);
      return result.count;
    },

    create: async (notification: any) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.create(notification);


      const snakeData = toSnakeCase(notification);
      const data = await apiCall<any>('/notifications', {
        method: 'POST',
        body: JSON.stringify(snakeData),
      }, false);
      return toCamelCase(data);
    },

    markAsRead: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.markAsRead(id);



      const data = await apiCall<any>(`/notifications/${id}/read`, {
        method: 'PATCH',
      }, false);


      const result = toCamelCase(data);


      return result;
    },

    markAllAsRead: async (userId: string, role?: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.markAllAsRead(userId);


      const query = role ? `?role=${role}` : '';
      await apiCall<void>(`/notifications/user/${userId}/read-all${query}`, {
        method: 'PATCH',
      }, false);
    },

    // The backend exposes deletion per notification. Keep the bulk action
    // behind one service method so callers do not need to know that detail.
    clearAll: async (userId: string, role?: string) => {
      if (USE_LOCAL_BACKEND) {
        const existing = LocalBackend.notifications.getByUserId(userId);
        existing.forEach((notification: any) => LocalBackend.notifications.delete(notification.id));
        return;
      }

      const existing = await API.notifications.getByUserId(userId, role, 1000, 0);
      await Promise.all((existing || []).map((notification: any) => API.notifications.delete(notification.id)));
    },

    delete: async (id: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.notifications.delete(id);


      await apiCall<void>(`/notifications/${id}`, {
        method: 'DELETE',
      }, false);
    },
  },

  // ==================== AUDIT LOGS ====================
  auditLogs: {
    getAll: async (limit?: number, action?: string, userId?: string) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.auditLogs.getAll();


      const params = new URLSearchParams();
      if (limit) params.append('limit', limit.toString());
      if (action) params.append('action', action);
      if (userId) params.append('userId', userId);

      const query = params.toString() ? `?${params.toString()}` : '';
      const data = await apiCall<any[]>(`/audit-logs${query}`, undefined, false);
      return normalizeAuditRows(data);
    },

    getByUserId: async (userId: string, limit?: number) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.auditLogs.getByUserId(userId);


      const query = limit ? `?limit=${limit}` : '';
      const data = await apiCall<any[]>(`/audit-logs/user/${userId}${query}`, undefined, false);
      return normalizeAuditRows(data);
    },

    getByEntity: async (entityType: string, entityId: string, limit?: number) => {
      if (USE_LOCAL_BACKEND) return LocalBackend.auditLogs.getByEntity(entityType, entityId);


      const query = limit ? `?limit=${limit}` : '';
      const data = await apiCall<any[]>(`/audit-logs/entity/${entityType}/${entityId}${query}`, undefined, false);
      return normalizeAuditRows(data);
    },

    create: async (log: any) => {
      // Never create an apparent authoritative audit entry in localStorage.
      if (USE_LOCAL_BACKEND) throw new Error('Client activity reports require the authenticated server.');
      if (!log || typeof log.action !== 'string') throw new Error('Invalid client activity report.');
      const category = log.entityType ?? log.entity_type;
      if (category !== undefined && typeof category !== 'string') throw new Error('Invalid client activity report.');
      const data = await apiCall<any>('/audit-logs', {
        method: 'POST',
        body: JSON.stringify({ action: log.action, ...(category === undefined ? {} : { entity_type: category }) }),
      }, false);
      return toCamelCase(data);
    },

    getStatistics: async () => {
      if (USE_LOCAL_BACKEND) return LocalBackend.auditLogs.getStatistics();


      const data = await apiCall<any>('/audit-logs/statistics', undefined, false);
      return toCamelCase(data);
    },
  },

};

export default API;

/** Booking presentation/preflight only. The existing server rules remain authoritative.
 * Calendar Date objects carry selected civil dates; now is an injected absolute clock.
 */
import { DEFAULT_BOOKING_HORIZON_DAYS, formatDateOnly, isAppointmentTimeAvailable, parseDateOnly, validateAppointmentDateTime } from "./appointmentRules.ts";
import { APPOINTMENT_TIME_ZONE, manilaTodayKey } from "./appointmentSchedule.ts";

export function bookingCivilDate(date: Date | undefined): string | null {
  if (!date || !Number.isFinite(date.getTime())) return null;
  const key = formatDateOnly(date);
  return parseDateOnly(key) ? key : null;
}

export function manilaBookingDateBounds(now: Date): { today: Date; last: Date } | null {
  const key = manilaTodayKey(now);
  const today = key ? parseDateOnly(key) : null;
  if (!today) return null;
  const last = new Date(today);
  last.setDate(last.getDate() + DEFAULT_BOOKING_HORIZON_DAYS);
  return { today, last };
}

export function isWithinManilaBookingDateRange(date: Date | undefined, now: Date): boolean {
  const key = bookingCivilDate(date);
  const bounds = manilaBookingDateBounds(now);
  if (!key || !bounds) return false;
  return key >= formatDateOnly(bounds.today) && key <= formatDateOnly(bounds.last);
}

/** Strict future start only, not barber hours or collision authority. */
export function isFutureManilaSlot(date: Date | undefined, time: string, now: Date): boolean {
  const key = bookingCivilDate(date);
  return key !== null && isAppointmentTimeAvailable(key, time, APPOINTMENT_TIME_ZONE, now);
}

export function bookingStartError(date: Date | undefined, time: string, now: Date): string | null {
  const key = bookingCivilDate(date);
  if (!key || !time) return "Please select both date and time";
  if (!isWithinManilaBookingDateRange(date, now)) return "Please select a date within the next 30 days";
  return validateAppointmentDateTime(key, time, now);
}

/** Never suggest an elapsed or occupied fallback when none is available. */
export function findNextManilaBookingSlot(times: readonly string[], now: Date,
  isOccupied: (dateKey: string, time: string) => boolean): { date: Date; time: string } | null {
  const bounds = manilaBookingDateBounds(now);
  if (!bounds) return null;
  for (let offset = 0; offset <= DEFAULT_BOOKING_HORIZON_DAYS; offset++) {
    const date = new Date(bounds.today);
    date.setDate(bounds.today.getDate() + offset);
    const key = bookingCivilDate(date);
    if (!key) continue;
    for (const time of times) {
      if (bookingStartError(date, time, now) === null && !isOccupied(key, time)) return { date, time };
    }
  }
  return null;
}

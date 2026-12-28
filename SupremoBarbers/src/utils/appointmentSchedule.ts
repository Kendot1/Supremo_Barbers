/**
 * Read-only presentation ordering for the three workspaces.
 * Civil dates and clock times refer to the Manila shop, not the browser zone.
 * Booking permission, overlap, opening hours, payment and status writes remain
 * the responsibility of the existing booking/server paths.
 */
import { isActiveAppointmentStatus, isAppointmentTimeAvailable, parseTimeToMinutes } from "./appointmentRules.ts";

export const APPOINTMENT_TIME_ZONE = "Asia/Manila";

type ScheduleFields = {
  date?: string | null;
  appointment_date?: string | null;
  time?: string | null;
  appointment_time?: string | null;
  status?: string | null;
};

const manilaDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: APPOINTMENT_TIME_ZONE,
  calendar: "gregory",
  numberingSystem: "latn",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** A strict civil YYYY-MM-DD key without host-local date parsing/rollover. */
function civilDate(value: unknown): string | null {
  if (typeof value !== "string" || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 100 || month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1] ? value : null;
}

function isAbsent(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** A missing legacy/DB alias can fall back; invalid or inconsistent values cannot. */
function agreed<T>(primary: unknown, alias: unknown, parse: (value: unknown) => T | null): T | null {
  if (isAbsent(primary)) return isAbsent(alias) ? null : parse(alias);
  const first = parse(primary);
  if (first === null || isAbsent(alias)) return first;
  return parse(alias) === first ? first : null;
}

export function appointmentDateKey(appointment: ScheduleFields): string | null {
  return agreed(appointment.date, appointment.appointment_date, civilDate);
}

function parsedMinute(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const minute = parseTimeToMinutes(value);
  return minute !== null && Number.isInteger(minute) && minute >= 0 && minute < 1440 ? minute : null;
}

/** Display an unambiguous civil date without introducing a timezone shift. */
export function appointmentDateLabel(appointment: ScheduleFields, long = false): string {
  const day = appointmentDateKey(appointment);
  if (day === null) return "Date unverified";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: long ? "long" : "short",
    month: long ? "long" : "short",
    day: "numeric",
  }).format(new Date(`${day}T00:00:00Z`));
}

export function appointmentStartMinute(appointment: ScheduleFields): number | null {
  return agreed(appointment.time, appointment.appointment_time, parsedMinute);
}

export function appointmentTimeLabel(appointment: ScheduleFields): string {
  const minute = appointmentStartMinute(appointment);
  if (minute === null) return "Time unverified";
  return appointment.time || appointment.appointment_time || "Time unverified";
}

export function manilaTodayKey(now: Date): string | null {
  if (!Number.isFinite(now.getTime())) return null;
  const parts = manilaDateFormatter.formatToParts(now);
  const year = parts.find(part => part.type === "year")?.value;
  const month = parts.find(part => part.type === "month")?.value;
  const day = parts.find(part => part.type === "day")?.value;
  return civilDate(`${year?.padStart(4, "0")}-${month}-${day}`);
}

/** Stable non-mutating order:
 * valid dates chronological; unknown/conflicting dates last;
 * within valid dates, known minutes chronological and unknown minutes last;
 * equal/malformed keys retain input order (including simultaneous visits).
 */
export function sortAppointmentsChronologically<T extends ScheduleFields>(appointments: readonly T[]): T[] {
  return appointments.map((appointment, index) => ({
    appointment,
    index,
    date: appointmentDateKey(appointment),
    minute: appointmentStartMinute(appointment),
  })).sort((left, right) => {
    if (left.date !== right.date) {
      if (left.date === null) return 1;
      if (right.date === null) return -1;
      return left.date < right.date ? -1 : 1;
    }
    if (left.date !== null && left.minute !== right.minute) {
      if (left.minute === null) return 1;
      if (right.minute === null) return -1;
      return left.minute - right.minute;
    }
    return left.index - right.index;
  }).map(row => row.appointment);
}

/** Today is a full operational queue, not merely future active visits. */
export function appointmentsOnManilaDay<T extends ScheduleFields>(appointments: readonly T[], now: Date): T[] {
  const day = manilaTodayKey(now);
  return day === null ? [] : sortAppointmentsChronologically(appointments.filter(appointment => appointmentDateKey(appointment) === day));
}

/** Future visits require recognized active status and an unambiguous date/time.
 * Reuse the shop's shared strict-start comparison; never infer a missing time.
 * The minute that has begun is no longer a future slot. Historical/elapsed
 * rows still remain in the full list and any current action/payment queue.
 */
export function upcomingManilaAppointments<T extends ScheduleFields>(appointments: readonly T[], now: Date): T[] {
  if (manilaTodayKey(now) === null) return [];
  return sortAppointmentsChronologically(appointments.filter(appointment => {
    if (!isActiveAppointmentStatus(appointment.status)) return false;
    const day = appointmentDateKey(appointment);
    const minute = appointmentStartMinute(appointment);
    if (day === null || minute === null) return false;
    const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    return isAppointmentTimeAvailable(day, time, APPOINTMENT_TIME_ZONE, now);
  }));
}

/** Schedule a wake at the next minute boundary using an absolute epoch. */
export function millisecondsToNextMinute(nowMs: number): number {
  if (!Number.isFinite(nowMs)) return 60000;
  const remainder = ((Math.floor(nowMs) % 60000) + 60000) % 60000;
  return 60000 - remainder;
}

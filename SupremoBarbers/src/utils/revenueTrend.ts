import type { Appointment } from "../types/domain";
import { appointmentDateKey, appointmentStartMinute, manilaTodayKey } from "./appointmentSchedule.ts";
import { receivedAppointmentDisplayAmount, type RevenueReportPage } from "./revenueReportCoverage.ts";

export type RevenueTrendPoint = { day: string; revenue: number; id: string };
export type RevenueTrendResult = {
  points: RevenueTrendPoint[];
  windowLabel: string;
  available: boolean;
  hourly: boolean;
  unknownDates: number;
  unknownTimes: number;
  unknownAmounts: number;
};

const dayMs = 86400000;
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dailyKey(today: string, daysBefore: number): string {
  return new Date(Date.parse(today + "T00:00:00Z") - daysBefore * dayMs).toISOString().slice(0, 10);
}

function monthKey(today: string, monthsBefore: number): string {
  const [year, month] = today.split("-").map(Number);
  const base = new Date(0);
  base.setUTCFullYear(year, month - 1 - monthsBefore, 1);
  return base.toISOString().slice(0, 7);
}

function getPoint(id: string, day: string): RevenueTrendPoint {
  return { id, day, revenue: 0 };
}

// Group loaded completed appointments by their actual shop schedule, not
// creation or payment timestamp. These are received display amounts, not
// verified service prices, settled payments or a complete history.
export function buildRevenueTrend(
  appointments: readonly Appointment[],
  period: string,
  now: Date,
  source: RevenueReportPage["source"]["kind"] | undefined,
): RevenueTrendResult {
  const today = manilaTodayKey(now);
  const result: RevenueTrendResult = {
    points: [],
    windowLabel: "Manila business date unavailable.",
    available: false,
    hourly: false,
    unknownDates: 0,
    unknownTimes: 0,
    unknownAmounts: 0,
  };
  if (!today) return result;
  if (source !== "first-page" && source !== "local") {
    result.windowLabel = "Loaded report source unavailable.";
    return result;
  }

  let firstDate: string;
  let buckets: Map<string, RevenueTrendPoint>;
  switch (period) {
    case "day": {
      firstDate = today;
      result.hourly = true;
      result.windowLabel = `Today in Manila (${today}), by scheduled appointment hour`;
      result.points = Array.from({ length: 24 }, (_, hour) => {
        const key = String(hour).padStart(2, "0");
        return getPoint(today + "T" + key, key + ":00");
      });
      buckets = new Map(result.points.map(p => [p.id, p]));
      break;
    }
    case "week":
    case "month": {
      const days = period === "week" ? 7 : 30;
      firstDate = dailyKey(today, days - 1);
      result.windowLabel = `Last ${days} Manila dates (${firstDate} to ${today})`;
      result.points = Array.from({ length: days }, (_, i) => {
        const date = dailyKey(today, days - 1 - i);
        const d = new Date(date + "T00:00:00Z");
        const md = `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
        return getPoint(date, period === "week" ? `${weekdays[d.getUTCDay()]} ${md}` : md);
      });
      buckets = new Map(result.points.map(p => [p.id, p]));
      break;
    }
    case "year": {
      firstDate = monthKey(today, 11) + "-01";
      result.windowLabel = `Last 12 Manila calendar months (including ${today.slice(0, 7)} through today)`;
      result.points = Array.from({ length: 12 }, (_, i) => {
        const key = monthKey(today, 11 - i);
        const [year, month] = key.split("-");
        return getPoint(key, `${months[Number(month) - 1]} ${year}`);
      });
      buckets = new Map(result.points.map(p => [p.id, p]));
      break;
    }
    default:
      result.windowLabel = "Revenue trend period unavailable.";
      return result;
  }
  result.available = true;

  for (const appointment of appointments) {
    if (appointment.status !== "completed") continue;
    const date = appointmentDateKey(appointment);
    if (date === null) {
      result.unknownDates++;
      continue;
    }
    if (date < firstDate || date > today) continue;
    let bucketKey = date;
    if (period === "day") {
      const minute = appointmentStartMinute(appointment);
      if (minute === null) {
        result.unknownTimes++;
        continue;
      }
      bucketKey = date + "T" + String(Math.floor(minute / 60)).padStart(2, "0");
    } else if (period === "year") {
      bucketKey = date.slice(0, 7);
    }
    const bucket = buckets.get(bucketKey);
    if (!bucket) continue;
    const amount = receivedAppointmentDisplayAmount(appointment, source);
    if (amount === null || !Number.isFinite(bucket.revenue + amount)) {
      result.unknownAmounts++;
      continue;
    }
    bucket.revenue += amount;
  }
  return result;
}

export type RevenuePeriodCards = {
  available: boolean;
  dailyRevenue: number;
  dailyGrowth: number | null;
  monthlyRevenue: number;
  monthlyGrowth: number | null;
  totalTransactions: number;
  transactionGrowth: number | null;
};

// The date cards use the same accepted loaded source and Manila clock as the
// trend, but do not require an hour. Month to date excludes future civil dates.
// Comparisons use loaded previous date or full prior calendar month only.
export function buildRevenuePeriodCards(
  appointments: readonly Appointment[],
  now: Date,
  source: RevenueReportPage["source"]["kind"] | undefined,
): RevenuePeriodCards {
  const unavailable: RevenuePeriodCards = {
    available: false, dailyRevenue: 0, dailyGrowth: null,
    monthlyRevenue: 0, monthlyGrowth: null,
    totalTransactions: 0, transactionGrowth: null,
  };
  const today = manilaTodayKey(now);
  if (!today || (source !== "first-page" && source !== "local")) return unavailable;

  const yesterday = dailyKey(today, 1);
  const currentMonth = today.slice(0, 7);
  const priorMonth = monthKey(today, 1);
  let dailyRevenue = 0;
  let yesterdayRevenue = 0;
  let monthlyRevenue = 0;
  let lastMonthRevenue = 0;
  let totalTransactions = 0;
  let priorTransactions = 0;

  for (const appointment of appointments) {
    if (appointment.status !== "completed") continue;
    const date = appointmentDateKey(appointment);
    const amount = receivedAppointmentDisplayAmount(appointment, source);
    // The report reader rejects malformed completed rows before this point.
    // Also hold rather than present a partial date-card total if called directly.
    if (date === null || amount === null) return unavailable;
    if (date > today) continue;
    if (date === today) dailyRevenue += amount;
    if (date === yesterday) yesterdayRevenue += amount;
    const month = date.slice(0, 7);
    if (month === currentMonth) {
      monthlyRevenue += amount;
      totalTransactions++;
    } else if (month === priorMonth) {
      lastMonthRevenue += amount;
      priorTransactions++;
    }
  }
  if (![dailyRevenue, yesterdayRevenue, monthlyRevenue, lastMonthRevenue].every(Number.isFinite)) {
    return unavailable;
  }
  function growth(current: number, prior: number): number | null {
    if (prior <= 0) return null;
    const value = Math.round(((current - prior) / prior) * 100);
    return Number.isFinite(value) ? value : null;
  }

  return {
    available: true, dailyRevenue, dailyGrowth: growth(dailyRevenue, yesterdayRevenue),
    monthlyRevenue, monthlyGrowth: growth(monthlyRevenue, lastMonthRevenue),
    totalTransactions, transactionGrowth: growth(totalTransactions, priorTransactions),
  };
}

export function revenueTrendExclusions(result: RevenueTrendResult): string {
  if (!result.available) return "No chart is available.";
  const time = result.hourly ? `; ${result.unknownTimes} in the selected day with unverified scheduled times` : "";
  return `Excluded from this chart: ${result.unknownDates} loaded completed appointments with unverified dates${time}; ${result.unknownAmounts} in otherwise eligible chart buckets with unverified amounts. A zero total may mean no eligible loaded records or eligible loaded values of zero; it is not evidence of no business activity.`;
}

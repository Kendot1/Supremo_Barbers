import type { Appointment } from "../types/domain";
import { appointmentDateKey } from "./appointmentSchedule.ts";

export const REVENUE_REPORT_LIMIT = 100;

type Source =
  | { kind: "first-page"; reportedTotal: number; hasMore: boolean }
  | { kind: "local" };

export type RevenueReportPage = {
  appointments: Appointment[];
  source: Source;
};

export type LoadedRevenueReport = {
  page: RevenueReportPage;
  barbers: any[];
  isCurrent: () => boolean;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function fail(): never {
  throw new Error("Revenue report coverage could not be verified.");
}

function supportedAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// The exact hosted projection contains a separate numeric service price.
// Local records may instead carry the older numeric total_amount field.
// This matches the amount fields used by the report projection and trend.
// A received hosted zero may be the server default for missing service price,
// not a verified recorded price or payment amount.
export function receivedAppointmentDisplayAmount(row: Appointment, source: Source["kind"]): number | null {
  if (source !== "first-page" && source !== "local") return null;
  const price = row.price;
  const total = row.total_amount;
  if (source === "first-page") {
    if (!supportedAmount(price)) return null;
  } else if (!supportedAmount(price) && !supportedAmount(total)) {
    return null;
  }
  if ((price !== undefined && !supportedAmount(price)) ||
      (total !== undefined && !supportedAmount(total))) return null;
  const projected = price || total || 0;
  if (!supportedAmount(projected) ||
      (source === "first-page" && projected !== price)) return null;
  return projected;
}

function completedAmount(row: Record<string, unknown>, source: Source["kind"]): number {
  const appointment = row as unknown as Appointment;
  if (appointmentDateKey(appointment) === null) return fail();
  const amount = receivedAppointmentDisplayAmount(appointment, source);
  return amount === null ? fail() : amount;
}

function readRows(value: unknown, source: Source["kind"]): Appointment[] {
  if (!Array.isArray(value)) return fail();
  const seen = new Set<string>();
  let completedSum = 0;
  for (const candidate of value) {
    const row = record(candidate);
    if (!row || typeof row.id !== "string" || !row.id
        || row.id.trim() !== row.id || typeof row.status !== "string"
        || !row.status) return fail();
    const key = row.id.toLowerCase();
    if (seen.has(key)) return fail();
    seen.add(key);
    if (row.status === "completed") {
      completedSum += completedAmount(row, source);
      if (!Number.isFinite(completedSum)) return fail();
    }
  }
  return value as Appointment[];
}

// This checks the expected first-page envelope, not snapshot consistency,
// underlying count-query success, branch authorization or settled payments.
export function readRevenueReportFirstPage(value: unknown): RevenueReportPage {
  const envelope = record(value);
  const meta = record(envelope?.pagination);
  if (envelope?.success !== true || !meta) return fail();
  const rows = readRows(envelope.data,"first-page");
  const total = meta.total;
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0
      || meta.page !== 1 || meta.limit !== REVENUE_REPORT_LIMIT
      || meta.totalPages !== Math.ceil(total / REVENUE_REPORT_LIMIT)
      || meta.hasMore !== (total > REVENUE_REPORT_LIMIT)
      || rows.length !== Math.min(total, REVENUE_REPORT_LIMIT)) return fail();
  return {
    appointments: rows,
    source: { kind: "first-page", reportedTotal: total, hasMore: total > REVENUE_REPORT_LIMIT },
  };
}

export function readLocalRevenueReport(value: unknown): RevenueReportPage {
  return { appointments: readRows(value,"local"), source: { kind: "local" } };
}

// Keep both datasets bound to one caller lifecycle. A retired result is
// never accepted; error and empty results remain different states.
export async function loadRevenueReport(
  getPage: () => Promise<RevenueReportPage>,
  getBarbers: () => Promise<unknown>,
  isCurrent: () => boolean,
): Promise<LoadedRevenueReport | null> {
  if (!isCurrent()) return null;
  try {
    const [page, barbers] = await Promise.all([getPage(), getBarbers()]);
    if (!isCurrent()) return null;
    if (!Array.isArray(barbers)) return fail();
    return { page, barbers, isCurrent };
  } catch (error) {
    if (!isCurrent()) return null;
    throw error;
  }
}

// Display and exported summary share the same wording. Never claim all
// history or all branches, even on a reported last page.
export function revenueReportScope(page: RevenueReportPage): string {
  const loaded = `${page.appointments.length} appointments loaded`;
  const source = page.source.kind === "local"
    ? `Local data: ${loaded}.`
    : `${loaded} from first page (limit ${REVENUE_REPORT_LIMIT}); server reported ${page.source.reportedTotal} appointments. ${page.source.hasMore ? "Additional pages reported but not loaded." : "No additional pages reported."}`;
  return `${source} Full history and branch coverage are unverified; amounts are received appointment display values, not verified settled payments.${page.source.kind === "first-page" ? " The hosted response may default a missing service price to zero." : ""}`;
}

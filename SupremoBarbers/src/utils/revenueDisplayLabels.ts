/** Display-only normalization for revenue rows; never fall back to a raw identifier. */
type RecordShape = Record<string, unknown>;

function record(value: unknown): RecordShape | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as RecordShape : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const UNKNOWN_BARBER = "Unknown Barber";
const UNKNOWN_SERVICE = "Unknown Service";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function identity(values: unknown[]): { id?: string; ambiguous: boolean } {
  const ids = new Set<string>();
  for (const value of values) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" || !value.trim() || value.trim() !== value) {
      return { ambiguous: true };
    }
    ids.add(value);
  }
  return ids.size > 1 ? { ambiguous: true } : { id: [...ids][0], ambiguous: false };
}

// Ignore invisible control, format and default-ignorable characters for comparison. The
// displayed name itself is not rewritten, so legitimate scripts and
// spelling are preserved.
function comparisonKey(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").trim().toLowerCase();
}

function forbiddenIdentifiers(values: unknown[]): Set<string> {
  return new Set(values.flatMap(value => {
    const found = text(value);
    return found ? [comparisonKey(found)] : [];
  }));
}

function display(value: unknown, forbidden: Set<string>): string | undefined {
  const label = text(value);
  const key = label && comparisonKey(label);
  if (!key || forbidden.has(key) || UUID.test(key)
      || key === "unknown") return undefined;
  return label;
}

/**
 * The server appointment projection has a separate barberId/serviceId
 * and a string display name. LocalBackend instead supplies an object
 * joined by barber_id/service_id. Explicit *_name aliases are also
 * supported. Identifiers remain available to the caller's internal
 * sorting/keys but never become a display fallback.
 */
export function revenueDisplayLabels(
  appointment: unknown,
  barbers: unknown,
): { barber: string; serviceName: string } {
  const row = record(appointment) ?? {};
  const bRelation = record(row.barber);
  const sRelation = record(row.service);
  const cRelation = record(row.customer);
  const catalog = Array.isArray(barbers)
    ? barbers.map(record).filter((item): item is RecordShape => item !== undefined)
    : [];
  const forbidden = forbiddenIdentifiers([
    row.id, row.userId, row.customerId, row.customer_id,
    cRelation?.id, cRelation?.user_id, cRelation?.userId,
    row.barberId, row.barber_id, bRelation?.id, bRelation?.user_id, bRelation?.userId,
    row.serviceId, row.service_id, sRelation?.id,
    ...catalog.flatMap(item => [item.id, item.user_id, item.userId]),
  ]);
  const bId = identity([row.barberId, row.barber_id, bRelation?.id]);
  const sId = identity([row.serviceId, row.service_id, sRelation?.id]);

  let barber: string | undefined;
  if (!bId.ambiguous) {
    // Bound joined object name, followed by explicit named projection.
    if (bRelation && bId.id && bRelation.id === bId.id) {
      barber = display(bRelation.name, forbidden);
    }
    barber ??= display(row.barber_name, forbidden);
    // Exact remote shape: barberId is distinct from the joined name.
    if (!barber && bId.id && row.barberId === bId.id) {
      barber = display(row.barber, forbidden);
    }
    // Legacy reference or missing display value: use only a known match,
    // never the identifier itself, and do not attribute ambiguous IDs.
    const legacyId = bId.id ?? text(row.barber);
    if (!barber && legacyId) {
      const matches = catalog.filter(item => item.id === legacyId);
      if (matches.length === 1) barber = display(matches[0].name, forbidden);
    }
    // A string-only legacy value is usable only as a known display name.
    if (!barber && !bId.id && typeof row.barber === "string") {
      const label = display(row.barber, forbidden);
      if (label && catalog.some(item => display(item.name, forbidden) === label)) barber = label;
    }
  }

  let serviceName: string | undefined;
  if (!sId.ambiguous) {
    if (sRelation && sId.id && sRelation.id === sId.id) {
      serviceName = display(sRelation.name, forbidden);
    }
    serviceName ??= display(row.service_name, forbidden);
    if (!serviceName && sId.id && row.serviceId === sId.id) {
      serviceName = display(row.service, forbidden);
    }
  }

  return { barber: barber ?? UNKNOWN_BARBER, serviceName: serviceName ?? UNKNOWN_SERVICE };
}

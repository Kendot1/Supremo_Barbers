export interface AuditLogSortItem {
  id?: string | null;
  createdAt: string;
  userName?: string | null;
  action?: string | null;
  entityType?: string | null;
}

export function sortAuditLogs<T extends AuditLogSortItem>(
  logs: readonly T[],
  direction: 'asc' | 'desc',
): T[] {
  return logs.map((log, index) => ({ log, index })).sort((left, right) => {
    const a = left.log;
    const b = right.log;
    const timeA = Date.parse(a.createdAt);
    const timeB = Date.parse(b.createdAt);
    const validA = Number.isFinite(timeA);
    const validB = Number.isFinite(timeB);
    if (validA !== validB) return validA ? -1 : 1;
    if (validA && validB && timeA !== timeB) {
      return direction === 'asc' ? timeA - timeB : timeB - timeA;
    }
    const idOrder = String(a.id || '').localeCompare(String(b.id || ''));
    if (idOrder !== 0) return idOrder;
    const actorOrder = String(a.userName || '').localeCompare(String(b.userName || ''), undefined, { sensitivity: 'base' });
    if (actorOrder !== 0) return actorOrder;
    const actionOrder = String(a.action || '').localeCompare(String(b.action || ''));
    if (actionOrder !== 0) return actionOrder;
    const entityOrder = String(a.entityType || '').localeCompare(String(b.entityType || ''));
    return entityOrder || left.index - right.index;
  }).map(({ log }) => log);
}

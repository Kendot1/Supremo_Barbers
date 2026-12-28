export function matchesAuditStatus(status: string | null | undefined, filter: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'error') return status === 'error' || status === 'failed';
  return status === filter;
}

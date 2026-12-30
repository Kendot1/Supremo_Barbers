/**
 * Utility functions for exporting data to CSV format
 */

/** Convert data array to CSV format. */
export function convertToCSV(data: any[], headers: string[]): string {
  if (data.length === 0) return '';
  const encode = (value: unknown): string => {
    if (value === null || value === undefined) return '""';
    const raw = String(value);
    const dangerousPrefix = /^[\s\p{Cf}\p{Z}\u0000-\u001f\u007f-\u009f]*[=+@-]/u.test(raw)
          || /[\s\p{Cf}\p{Z}\u0000-\u001f\u007f-\u009f][\s\p{Cf}\p{Z}\u0000-\u001f\u007f-\u009f]*[=+@-]/u.test(raw);
    const safe = dangerousPrefix ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  return [headers, ...data.map((row) => headers.map((header) => row[header]))]
    .map((row) => row.map(encode).join(","))
    .join("\n");
}

/** The browser only accepts a download request; it never proves a completed save. */
export type CSVDownloadRequestResult = 'requested' | 'unsupported' | 'retired';

/**
 * Request a CSV download; the optional fence is checked before exposing bytes
 * and again immediately before clicking the owned temporary anchor.
 */
export function downloadCSV(
  csvContent: string,
  filename: string,
  isCurrent: () => boolean = () => true,
): CSVDownloadRequestResult {
  if (!isCurrent()) return 'retired';
  if (typeof document === 'undefined' || typeof Blob === 'undefined' ||
      typeof URL === 'undefined' || typeof window === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof URL.revokeObjectURL !== 'function' ||
      typeof window.setTimeout !== 'function' ||
      !document.body || typeof document.body.appendChild !== 'function' ||
      typeof document.body.removeChild !== 'function') return 'unsupported';

  const body = document.body;
  const link = document.createElement('a');
  if (typeof link.download !== 'string' || typeof link.click !== 'function') {
    return 'unsupported';
  }

  // Keep the existing UTF-8 BOM, MIME type, content and proposed filename.
  const BOM = '\uFEFF';
  const blob = new Blob([BOM + csvContent], { type: 'text/csv;charset=utf-8;' });
  if (!isCurrent()) return 'retired';
  const url = URL.createObjectURL(blob);
  const revoke = () => {
    try { URL.revokeObjectURL(url); } catch { /* best-effort browser cleanup */ }
  };
  let requested = false;
  try {
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.visibility = 'hidden';
    body.appendChild(link);
    if (!isCurrent()) return 'retired';
    link.click();
    requested = true;
    return 'requested';
  } finally {
    // No unrelated element is removed. The anchor may already be detached.
    try {
      if (link.parentNode === body) body.removeChild(link);
    } catch {
      try { if (link.parentNode === body) link.remove(); } catch { /* best effort */ }
    }
    if (requested) {
      // Preserve the delayed revocation for accepted browser requests.
      try { window.setTimeout(revoke, 1000); } catch { revoke(); }
    } else {
      revoke();
    }
  }
}

/** Request a CSV export without changing the existing encoded data. */
export function exportToCSV(
  data: any[],
  headers: string[],
  filename: string,
  isCurrent: () => boolean = () => true,
): CSVDownloadRequestResult {
  if (!isCurrent()) return 'retired';
  const csvContent = convertToCSV(data, headers);
  const timestamp = new Date().toISOString().split('T')[0];
  const fullFilename = `${filename}_${timestamp}.csv`;
  return downloadCSV(csvContent, fullFilename, isCurrent);
}

/**
 * Format date for export (YYYY-MM-DD format)
 */
export function formatDateForExport(dateString: string): string {
  try {
    const [year, month, day] = dateString.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: '2-digit', 
      day: '2-digit' 
    });
  } catch {
    return dateString;
  }
}

/**
 * Format currency for export
 */
export function formatCurrencyForExport(amount: number): string {
  return `₱${amount.toFixed(2)}`;
}

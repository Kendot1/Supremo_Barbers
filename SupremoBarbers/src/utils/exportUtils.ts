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

/**
 * Download CSV file
 */
export function downloadCSV(csvContent: string, filename: string): void {
  // Add BOM for proper Excel UTF-8 support
  const BOM = '\uFEFF';
  const blob = new Blob([BOM + csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  
  if (link.download !== undefined) {
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', filename);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/**
 * Export data to CSV file
 */
export function exportToCSV(data: any[], headers: string[], filename: string): void {
  const csvContent = convertToCSV(data, headers);
  const timestamp = new Date().toISOString().split('T')[0];
  const fullFilename = `${filename}_${timestamp}.csv`;
  downloadCSV(csvContent, fullFilename);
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

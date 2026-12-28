export interface RevenueExportRow {
  id: string;
  serviceName: string;
  barber: string;
  date: string;
  price: number;
}

export function sortRevenueRows(rows: readonly RevenueExportRow[]): RevenueExportRow[] {
  return [...rows].sort((a, b) => {
    const dateOrder = a.date.localeCompare(b.date);
    if (dateOrder !== 0) return dateOrder;
    const serviceOrder = a.serviceName.localeCompare(b.serviceName, undefined, { sensitivity: 'base' });
    if (serviceOrder !== 0) return serviceOrder;
    const barberOrder = a.barber.localeCompare(b.barber, undefined, { sensitivity: 'base' });
    if (barberOrder !== 0) return barberOrder;
    return a.id.localeCompare(b.id);
  });
}

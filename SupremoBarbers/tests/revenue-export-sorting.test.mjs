import assert from 'node:assert/strict';
import test from 'node:test';
import { sortRevenueRows } from '../src/utils/revenueExportSorting.ts';

test('revenue rows sort by date, service, barber, then ID deterministically', () => {
  const rows = [
    { id: 'z', serviceName: 'Cut', barber: 'Zed', date: '2026-01-02', price: 3 },
    { id: 'b', serviceName: 'Cut', barber: 'Amy', date: '2026-01-02', price: 2 },
    { id: 'a', serviceName: 'Cut', barber: 'Amy', date: '2026-01-02', price: 1 },
    { id: 'c', serviceName: 'Wash', barber: 'Amy', date: '2026-01-01', price: 4 },
  ];
  assert.deepEqual(sortRevenueRows(rows).map(row => row.id), ['c', 'a', 'b', 'z']);
  assert.deepEqual(rows.map(row => row.id), ['z', 'b', 'a', 'c']);
});

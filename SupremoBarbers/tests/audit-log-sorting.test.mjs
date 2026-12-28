import assert from 'node:assert/strict';
import test from 'node:test';
import { sortAuditLogs } from '../src/utils/auditLogSorting.ts';

test('audit sort orders timestamps in both directions and keeps ID ties stable', () => {
  const logs = [
    { id: 'b', createdAt: '2026-02-01T10:00:00Z' },
    { id: 'a', createdAt: '2026-02-01T10:00:00Z' },
    { id: 'c', createdAt: '2026-02-02T10:00:00Z' },
  ];
  assert.deepEqual(sortAuditLogs(logs, 'asc').map(log => log.id), ['a', 'b', 'c']);
  assert.deepEqual(sortAuditLogs(logs, 'desc').map(log => log.id), ['c', 'a', 'b']);
});

test('audit sort places invalid timestamps last and does not mutate input', () => {
  const logs = [
    { id: 'invalid', createdAt: 'not-a-date' },
    { id: 'later', createdAt: '2026-02-02T10:00:00Z' },
    { id: 'earlier', createdAt: '2026-02-01T10:00:00Z' },
  ];
  const original = logs.map(log => log.id);
  assert.deepEqual(sortAuditLogs(logs, 'asc').map(log => log.id), ['earlier', 'later', 'invalid']);
  assert.deepEqual(sortAuditLogs(logs, 'desc').map(log => log.id), ['later', 'earlier', 'invalid']);
  assert.deepEqual(logs.map(log => log.id), original);
});

test('audit sort uses actor/action/entity before original order when IDs collide', () => {
  const logs = [
    { id: 'same', createdAt: '2026-02-01T10:00:00Z', userName: 'Zed', action: 'update', entityType: 'booking' },
    { id: 'same', createdAt: '2026-02-01T10:00:00Z', userName: 'Amy', action: 'create', entityType: 'customer' },
    { id: 'same', createdAt: '2026-02-01T10:00:00Z', userName: 'Amy', action: 'delete', entityType: 'customer' },
  ];
  assert.deepEqual(sortAuditLogs(logs, 'asc').map(log => [log.userName, log.action]), [
    ['Amy', 'create'],
    ['Amy', 'delete'],
    ['Zed', 'update'],
  ]);
});

test('audit sort preserves input order when all timestamp and tie fields match', () => {
  const logs = [
    { id: 'same', createdAt: '2026-02-01T10:00:00Z', userName: 'Amy', action: 'update', entityType: 'booking', marker: 'first' },
    { id: 'same', createdAt: '2026-02-01T10:00:00Z', userName: 'Amy', action: 'update', entityType: 'booking', marker: 'second' },
  ];
  assert.deepEqual(sortAuditLogs(logs, 'asc').map(log => log.marker), ['first', 'second']);
  assert.deepEqual(sortAuditLogs(logs, 'desc').map(log => log.marker), ['first', 'second']);
});

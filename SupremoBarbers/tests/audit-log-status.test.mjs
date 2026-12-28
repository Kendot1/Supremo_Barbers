import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesAuditStatus } from '../src/utils/auditLogStatus.ts';

test('Failed audit filter includes current error status and legacy failed status', () => {
  assert.equal(matchesAuditStatus('error', 'error'), true);
  assert.equal(matchesAuditStatus('failed', 'error'), true);
  assert.equal(matchesAuditStatus('success', 'error'), false);
});

test('All audit filter includes any status', () => {
  assert.equal(matchesAuditStatus('failed', 'all'), true);
  assert.equal(matchesAuditStatus(undefined, 'all'), true);
});

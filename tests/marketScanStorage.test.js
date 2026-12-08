import test from 'node:test';
import assert from 'node:assert/strict';
import { createWriteGuard, parseStorageMetrics, tenantFromChallenge } from '../engines/marketScanStorage.js';

function metric(name, timestamp, values) {
  return {
    name: { value: name },
    timeseries: values.map((value) => ({ data: [{ timeStamp: timestamp, maximum: value }] }))
  };
}

test('storage calculation includes data and index usage across containers and regions', () => {
  const timestamp = '2026-01-01T12:00:00Z';
  const payload = { value: [metric('DataUsageV2', timestamp, [100, 200]), metric('IndexUsageV2', timestamp, [20, 30])] };
  assert.equal(parseStorageMetrics(payload, Date.parse(timestamp)), 350);
});

test('storage calculation fails closed when measurements are missing or stale', () => {
  const timestamp = '2026-01-01T12:00:00Z';
  const payload = { value: [metric('DataUsageV2', timestamp, [100]), metric('IndexUsageV2', timestamp, [20])] };
  assert.throws(() => parseStorageMetrics(payload, Date.parse('2026-01-01T12:16:00Z')), /stale/);
  assert.throws(() => parseStorageMetrics({ value: payload.value.slice(0, 1) }, Date.parse(timestamp)), /Missing/);
});

test('writes stop before the 22 GB threshold, including pending and index reserves', async () => {
  const guard = createWriteGuard({ verify: async () => {}, measure: async () => 21_999_995_000, now: () => 1 });
  await guard(100);
  await assert.rejects(() => guard(100), /threshold reached/);
});

test('writes fail closed when account or usage checks fail', async () => {
  const guard = createWriteGuard({ verify: async () => { throw new Error('no permission'); }, measure: async () => 0 });
  await assert.rejects(() => guard(100), /no permission/);
});

test('device login accepts only a Microsoft tenant-specific challenge', () => {
  const tenant = '12345678-1234-1234-1234-123456789abc';
  assert.equal(tenantFromChallenge(`Bearer authorization_uri="https://login.windows.net/${tenant}"`), tenant);
  assert.throws(() => tenantFromChallenge(`Bearer authorization_uri="https://example.com/${tenant}"`), /invalid/);
  assert.throws(() => tenantFromChallenge('Bearer authorization_uri="https://login.windows.net/common"'), /invalid/);
});

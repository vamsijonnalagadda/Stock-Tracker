import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchDailyBars, relativeStrength20 } from '../engines/technicalMarketData.js';

test('excludes the incomplete current session and records missing completed bars', async () => {
  const client = {
    async chart() {
      return { quotes: [
        { date: new Date('2026-01-05T14:30:00Z'), open: 10, high: 12, low: 9, close: null, volume: 100 },
        { date: new Date('2026-01-06T14:30:00Z'), open: 10, high: 12, low: 9, close: 11, volume: 100 }
      ] };
    }
  };
  const result = await fetchDailyBars(client, 'TEST', '2025-01-01', new Date('2026-01-06T19:00:00Z'));
  assert.equal(result.skippedBars, 1);
  assert.deepEqual(result.bars, []);
});

test('relative performance requires matching sessions', () => {
  const bars = Array.from({ length: 21 }, (_, index) => ({ date: `day-${index}`, close: 100 + index }));
  const benchmark = bars.map((bar) => ({ ...bar, close: 100 }));
  assert.equal(relativeStrength20(bars, benchmark), 20);
  benchmark[10].date = 'missing';
  assert.equal(relativeStrength20(bars, benchmark), null);
});

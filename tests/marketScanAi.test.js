import test from 'node:test';
import assert from 'node:assert/strict';
import { explainMarketScan } from '../engines/marketScanAi.js';

test('cloud AI cannot assert an unsupported volume signal', async () => {
  const items = [{ symbol: 'ABC', pattern: 'Double top', status: 'waiting', timeframe: 'daily',
    scoreBreakdown: { trend: 0, volume: 0 } }];
  const env = { MARKET_SCAN_GEMINI_API_KEY: 'test', MARKET_SCAN_GEMINI_MODEL: 'test-model',
    MARKET_SCAN_GEMINI_FREE_TIER_CONFIRMED: '1' };
  const request = async () => ({ ok: true, json: async () => ({
    candidates: [{ content: { parts: [{ text: '[{"symbol":"ABC","focus":"volume"}]' }] } }]
  }) });
  const result = await explainMarketScan(items, { env, request });
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.commentary, {});
});

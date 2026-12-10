import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOpportunity } from '../engines/opportunitySignals.js';

const stock = { assetType: 'Stock', currentPrice: 102, sma200: 100, m200Trend: 'Bullish', isNearSupport: true };

test('oversold entry needs a quote, nearby support, and a known bullish trend', () => {
  assert.equal(evaluateOpportunity({ ...stock, rsi: 26 }).action, 'Buy');
  assert.equal(evaluateOpportunity({ ...stock, rsi: 26, m200Trend: null }), null);
  assert.equal(evaluateOpportunity({ ...stock, rsi: 26, isNearSupport: false }), null);
  assert.equal(evaluateOpportunity({ ...stock, rsi: 26, currentPrice: null }), null);
});

test('overbought conditions are a watch signal and synthetic IV rank cannot trigger a trade', () => {
  assert.equal(evaluateOpportunity({ ...stock, rsi: 80, isNearResistance: true }).action, 'Watch');
  assert.equal(evaluateOpportunity({ ...stock, rsi: 50, ivRank: 90, isNearResistance: true }), null);
});

test('sector rotation needs aligned momentum and an available benchmark comparison', () => {
  const sector = { ...stock, assetType: 'Sector', relativeStrength20: -3 };
  assert.equal(evaluateOpportunity({ ...sector, rsi: 42 }).action, 'Sell');
  assert.equal(evaluateOpportunity({ ...sector, rsi: 56 }), null);
  assert.equal(evaluateOpportunity({ ...sector, rsi: 42, relativeStrength20: null }), null);
});

test('sector leadership needs positive returns and trend confirmation for a buy', () => {
  const sector = { ...stock, assetType: 'Sector', relativeStrength20: 3, rsi: 56, sma50: 101, return20: 4 };
  assert.equal(evaluateOpportunity(sector).action, 'Buy');
  assert.equal(evaluateOpportunity({ ...sector, return20: -1 }).action, 'Watch');
  assert.equal(evaluateOpportunity({ ...sector, sma50: 103 }).action, 'Watch');
  assert.equal(evaluateOpportunity({ ...sector, m200Trend: null }).action, 'Watch');
});

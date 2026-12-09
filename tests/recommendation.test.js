import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInvestorRecommendationScorecard } from '../engines/investorRecommendationEngine.js';
import { buildOptionsRecommendationScorecard } from '../engines/optionsRecommendationEngine.js';

test('a pullback target requires a level below the quote used', () => {
  const result = buildInvestorRecommendationScorecard({
    horizon: 'medium', spotPrice: 35.50, streetTargetPrice: 31,
    fiftyDayEma: 43, two00DayEma: 46, putWall: 42, maxPain: 40
  });
  assert.equal(result.metrics.strategicDipTarget, null);
  assert.match(result.portfolioGuidance.sideLineCapital, /No lower entry level.*\$35.50/);
});

test('oversold conditions and favorable valuation do not override a weak trend', () => {
  const result = buildInvestorRecommendationScorecard({
    spotPrice: 84.59, streetTargetPrice: 152.61, ema8: 88.08, fiftyDayEma: 109.33,
    two00DayEma: 121.37, rsi14: 19.8, gammaFlip: 98.85, putWall: 70,
    peRatio: 17.6, industryPeAvg: 36, yoyRevGrowth: 20.5
  });
  assert.equal(result.overallVerdict, 'LONG-TERM WATCH');
  assert.deepEqual(Object.values(result.timeline).map(({ verdict }) => verdict), ['WATCH', 'WATCH', 'WATCH']);
});

test('overbought RSI is shown without triggering a tactical sell on its own', () => {
  const input = { spotPrice: 100, rsi14: 70, ema8: 98, fiftyDayEma: 99 };
  const { timeline: { short } } = buildInvestorRecommendationScorecard(input);
  assert.equal(short.verdict, 'HOLD');
  assert.match(short.evidence, /RSI 70 \(overbought\)/);
  assert.equal(buildInvestorRecommendationScorecard({ ...input, gammaFlip: 105 }).timeline.short.verdict, 'SELL');
  assert.equal(buildInvestorRecommendationScorecard({ ...input, gammaFlip: 95, ema8: 101 }).timeline.short.verdict, 'BUY');
});

test('realized volatility without quoted near-the-money IV cannot trigger a trade', () => {
  const expiry = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const contracts = [80, 100, 120].map((strike) => ({
    type: 'put', expiration: expiry, strike, openInterest: 100, volume: 20,
    bid: 0, ask: 3, impliedVolatility: 0.4
  }));
  const historicalCloses = Array.from({ length: 45 }, (_, i) => 100 + Math.sin(i) * 2);
  const result = buildOptionsRecommendationScorecard({ spotPrice: 100, contracts, historicalCloses });
  assert.ok(result.ivContext.realizedVol > 0);
  assert.equal(result.ivContext.impliedToRealizedRatio, null);
  assert.equal(result.overallVerdict, 'NO TRADE');
  assert.deepEqual(result.topTrades, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTechnicalPatterns, recentPriceLevels } from '../engines/technicalPatternEngine.js';

function makeBars(points, length = 240) {
  const start = Date.UTC(2025, 0, 1);
  return Array.from({ length }, (_, index) => {
    let section = 1;
    while (section < points.length - 1 && index > points[section][0]) section++;
    const [x0, y0] = points[section - 1];
    const [x1, y1] = points[section];
    const price = y0 + (y1 - y0) * (index - x0) / (x1 - x0);
    return {
      date: new Date(start + index * 86400000).toISOString().slice(0, 10),
      open: price,
      high: price + 0.5,
      low: price - 0.5,
      close: price,
      volume: 1000
    };
  });
}

test('recent price levels preserve the swing date and omit levels breached by a later close', () => {
  const bars = makeBars([[0, 100], [5, 90], [12, 110], [19, 100]], 20);
  const support = { type: 'support', date: bars[5].date, price: 89.5 };
  const resistance = { type: 'resistance', date: bars[12].date, price: 110.5 };
  assert.deepEqual(recentPriceLevels(bars), [support, resistance]);
  const last = bars.at(-1);
  bars[19] = { ...last, low: 89, close: 89 };
  assert.deepEqual(recentPriceLevels(bars), [resistance]);
});

test('double top remains waiting until the neckline breaks', () => {
  const bars = makeBars([[0, 85], [180, 120], [195, 100], [230, 119], [239, 109]]);
  const before = analyzeTechnicalPatterns(bars);
  const waiting = before.patterns.find((pattern) => pattern.pattern === 'Double top');
  assert.equal(waiting?.status, 'waiting');
  assert.equal(waiting.direction, 'bearish');
  bars[239] = { ...bars[239], open: 98, high: 99, low: 97, close: 98 };
  const after = analyzeTechnicalPatterns(bars);
  const confirmed = after.patterns.find((pattern) => pattern.pattern === 'Double top');
  assert.equal(confirmed?.status, 'bearish');
  assert.equal(confirmed.confirmationDate, bars[239].date);
});

test('a waiting setup expires when its formation falls outside the latest ten sessions', () => {
  const bars = makeBars([[0, 85], [180, 120], [195, 100], [230, 119], [240, 108]], 241);
  assert.equal(analyzeTechnicalPatterns(bars.slice(0, 240)).patterns[0]?.endDate, bars[230].date);
  assert.equal(analyzeTechnicalPatterns(bars).patterns.some((item) => item.endDate === bars[230].date), false);
});

test('double bottom confirms only on a close above its neckline', () => {
  const bars = makeBars([[0, 120], [180, 80], [195, 100], [230, 81], [239, 94]]);
  const waiting = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Double bottom');
  assert.equal(waiting?.status, 'waiting');
  bars[239] = { ...bars[239], open: 102, high: 103, low: 101, close: 102 };
  const confirmed = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Double bottom');
  assert.equal(confirmed?.status, 'bullish');
});

test('only confirmations within the four supplied market sessions are shown, while waiting setups remain', () => {
  const makeConfirmed = (index) => {
    const bars = makeBars([[0, 85], [180, 120], [195, 100], [230, 119], [239, 109]]);
    for (let i = index; i < bars.length; i++) {
      bars[i] = { ...bars[i], open: 98, high: 99, low: 97, close: 98 };
    }
    return bars;
  };
  const recent = makeConfirmed(236);
  const sessionDates = recent.slice(-4).map((bar) => bar.date);
  const allowed = analyzeTechnicalPatterns(recent, new Date(), { sessionDates });
  assert.equal(allowed.patterns.find((pattern) => pattern.pattern === 'Double top')?.confirmationDate, recent[236].date);
  const old = analyzeTechnicalPatterns(makeConfirmed(235), new Date(), { sessionDates });
  assert.equal(old.patterns.some((pattern) => pattern.pattern === 'Double top'), false);
  assert.equal(old.expiredConfirmation?.confirmationExpired, true);
  const olderFormation = [...recent, { ...recent.at(-1), date: '2026-12-31' }];
  const agedOut = analyzeTechnicalPatterns(olderFormation);
  assert.equal(agedOut.patterns.length, 0);
  assert.equal(agedOut.expiredConfirmation?.formationExpired, true);
  const missingMarketSession = analyzeTechnicalPatterns(recent, new Date(), {
    sessionDates: [recent[235].date, ...sessionDates.slice(1)]
  });
  assert.equal(missingMarketSession.patterns.some((pattern) => pattern.pattern === 'Double top'), false);
  const withoutCalendar = analyzeTechnicalPatterns(recent, new Date(), { sessionDates: [] });
  assert.equal(withoutCalendar.patterns.some((pattern) => pattern.confirmationDate), false);
  const waitingBars = makeBars([[0, 85], [180, 120], [195, 100], [230, 119], [239, 109]]);
  const waiting = analyzeTechnicalPatterns(waitingBars, new Date(), { sessionDates: [] });
  assert.equal(waiting.patterns.find((pattern) => pattern.pattern === 'Double top')?.status, 'waiting');
});

test('cup and handle detects pullback before confirmation', () => {
  const bars = makeBars([[0, 80], [170, 100], [195, 70], [205, 70.1], [225, 99], [232, 92], [239, 96]]);
  const waiting = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Cup and handle');
  assert.equal(waiting?.status, 'waiting');
  bars[239] = { ...bars[239], open: 101, high: 102, low: 100, close: 101 };
  const confirmed = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Cup and handle');
  assert.equal(confirmed?.status, 'bullish');
});

test('detects a multi-year daily cup even with many intervening pivots', () => {
  const bars = makeBars([[0, 80], [30, 100], [500, 70], [580, 70.1], [1080, 99], [1112, 92], [1114, 96]], 1115);
  for (let i = 61; i < 1050; i++) {
    const noise = 0.7 * Math.sin(i * 2 * Math.PI / 25);
    for (const field of ['open', 'high', 'low', 'close']) bars[i][field] += noise;
  }
  const result = analyzeTechnicalPatterns(bars, new Date(bars.at(-1).date + 'T22:00:00Z'));
  const cup = result.patterns.find((pattern) => pattern.pattern === 'Cup and handle' && pattern.timeframe === 'daily');
  assert.equal(cup?.startDate, bars[30].date);
  assert.equal(cup?.status, 'waiting');
});

test('reports calendar-month and calendar-year price trends with missing-data safeguards', () => {
  const bars = makeBars([[0, 100], [399, 499]], 400)
    .filter((bar) => bar.date !== '2026-01-04');
  const result = analyzeTechnicalPatterns(bars);
  assert.deepEqual(result.trends.month, {
    direction: 'up', changePercent: 6.85, startDate: '2026-01-03', endDate: '2026-02-04'
  });
  assert.deepEqual(result.trends.year, {
    direction: 'up', changePercent: 272.39, startDate: '2025-02-04', endDate: '2026-02-04'
  });
  const shortHistory = analyzeTechnicalPatterns(bars.slice(-240));
  assert.equal(shortHistory.trends.year, null);
  const missingMonth = analyzeTechnicalPatterns(bars.filter((bar) =>
    bar.date < '2025-12-27' || bar.date > '2026-01-04'));
  assert.equal(missingMonth.trends.month, null);
});

test('head and shoulders requires a neckline breakdown', () => {
  const bars = makeBars([[0, 85], [165, 110], [180, 95], [195, 120], [210, 95], [231, 111], [239, 103]]);
  const waiting = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Head and shoulders');
  assert.equal(waiting?.status, 'waiting');
  bars[239] = { ...bars[239], open: 94, high: 95, low: 93, close: 94 };
  const confirmed = analyzeTechnicalPatterns(bars).patterns.find((pattern) => pattern.pattern === 'Head and shoulders');
  assert.equal(confirmed?.status, 'bearish');
  assert.deepEqual(confirmed.pivots.map(({ label }) => label),
    ['Left shoulder', 'First neckline swing', 'Head', 'Second neckline swing', 'Right shoulder']);
  assert.equal(confirmed.pivots[2].date, bars[195].date);
});

test('a nominal head is rejected when another bar exceeds it between the shoulders', () => {
  const bars = makeBars([[0, 85], [165, 110], [180, 95], [195, 120], [210, 95], [231, 111], [239, 103]]);
  bars[198] = { ...bars[198], high: 125 };
  const patterns = analyzeTechnicalPatterns(bars).patterns;
  assert.ok(patterns.every((pattern) => pattern.pattern !== 'Head and shoulders'
    || pattern.timeframe !== 'daily' || pattern.pivots[2].date !== bars[195].date));
});

test('a breakdown flags a prior support swing and a close back above it', () => {
  const bars = makeBars([[0, 85], [165, 110], [180, 99], [195, 120], [210, 94], [231, 111], [239, 103]]);
  bars[239] = { ...bars[239], open: 94, high: 97, low: 92, close: 95 };
  const pattern = analyzeTechnicalPatterns(bars).patterns.find((item) => item.pattern === 'Head and shoulders');
  assert.equal(pattern.levelContext.type, 'support');
  assert.equal(pattern.levelContext.price, 93.5);
  assert.equal(pattern.levelContext.levelDate, bars[210].date);
  assert.equal(pattern.levelContext.touchedOn, bars[239].date);
  assert.equal(pattern.levelContext.closeSide, 'above');
  assert.equal(pattern.levelContext.doubleBreak, undefined);

  const inverse = bars.map((bar) => ({ ...bar, open: 200 - bar.open, close: 200 - bar.close,
    high: 200 - bar.low, low: 200 - bar.high }));
  const breakout = analyzeTechnicalPatterns(inverse).patterns.find((item) => item.pattern === 'Inverse head and shoulders');
  assert.equal(breakout.levelContext.type, 'resistance');
  assert.equal(breakout.levelContext.price, 106.5);
  assert.equal(breakout.levelContext.closeSide, 'below');

  const followThrough = { date: '2025-08-29', open: 95, high: 96, low: 90, close: 91, volume: 1000 };
  const breakdown = analyzeTechnicalPatterns([...bars, followThrough]).patterns.find((item) => item.pattern === 'Head and shoulders');
  assert.equal(breakdown.levelContext.doubleBreak.testedOn, bars[239].date);
  assert.equal(breakdown.levelContext.doubleBreak.confirmedOn, followThrough.date);
  assert.match(breakdown.levelContext.doubleBreak.reason, /tested \$93.50 support.*closed below that level at \$91.00/);

  const bullishFollowThrough = { ...followThrough, open: 105, high: 110, low: 104, close: 109 };
  const bullish = analyzeTechnicalPatterns([...inverse, bullishFollowThrough]).patterns.find((item) => item.pattern === 'Inverse head and shoulders');
  assert.match(bullish.levelContext.doubleBreak.reason, /tested \$106.50 resistance.*closed above that level at \$109.00/);

  const directBreak = bars.map((bar, index) => index === 239 ? { ...bar, close: 93 } : bar);
  const direct = analyzeTechnicalPatterns([...directBreak, followThrough]).patterns.find((item) => item.pattern === 'Head and shoulders');
  assert.equal(direct.levelContext.doubleBreak, undefined);
});

test('a breached invalidation level prevents a later confirmation', () => {
  const bars = makeBars([[0, 85], [180, 120], [195, 100], [230, 119], [239, 109]]);
  bars[230] = { ...bars[230], open: 125, high: 126, low: 124, close: 125 };
  bars[239] = { ...bars[239], open: 98, high: 99, low: 97, close: 98 };
  const result = analyzeTechnicalPatterns(bars);
  assert.equal(result.patterns.some((pattern) => pattern.pattern === 'Double top' && pattern.startDate === bars[180].date), false);
});

test('reports insufficient and invalid data explicitly', () => {
  assert.equal(analyzeTechnicalPatterns([]).status, 'insufficient_data');
  const bars = makeBars([[0, 100], [239, 110]]);
  bars[10].date = bars[9].date;
  assert.throws(() => analyzeTechnicalPatterns(bars), /unique, increasing/);
});

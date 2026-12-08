import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { analyzeTechnicalPatterns } from '../engines/technicalPatternEngine.js';

const directory = process.argv[2] || './data/market-scan';
const horizons = [5, 10, 20];
const prefix = 'market-scan-history-';
const readBars = async (file) => JSON.parse(await readFile(path.join(directory, file), 'utf8')).bars;
const benchmark = await readBars(prefix + 'SPY.json');
const report = JSON.parse(await readFile(path.join(directory, 'market-scan-latest.json'), 'utf8'));
const failed = new Set(report.coverage.failures.map(({ symbol }) => symbol));
const asOf = benchmark.findIndex(({ date }) => date === report.asOf);
if (asOf < 140) throw new Error('Insufficient benchmark history for a six-month baseline');

const files = (await readdir(directory))
  .filter((file) => file.startsWith(prefix) && file.endsWith('.json') && file !== prefix + 'SPY.json'
    && !failed.has(file.slice(prefix.length, -5)))
  .map((file) => ({ file, hash: createHash('sha256').update(file).digest('hex') }))
  .sort((a, b) => a.hash.localeCompare(b.hash)).slice(0, 100);
const first = asOf - 125;
const stats = new Map();
let confirmations = 0;

function record(group, horizon, stockReturn, benchmarkReturn, invalidated) {
  const key = `${group}:${horizon}`;
  const statsForGroup = stats.get(key) ?? { count: 0, wins: 0, relativeWins: 0, sum: 0, relativeSum: 0, invalidated: 0 };
  statsForGroup.count++;
  statsForGroup.wins += Number(stockReturn > 0);
  statsForGroup.relativeWins += Number(stockReturn > benchmarkReturn);
  statsForGroup.sum += stockReturn;
  statsForGroup.relativeSum += stockReturn - benchmarkReturn;
  statsForGroup.invalidated += Number(invalidated);
  stats.set(key, statsForGroup);
}

for (const { file } of files) {
  const bars = await readBars(file);
  const dateIndex = new Map(bars.map(({ date }, index) => [date, index]));
  const seen = new Set();
  for (let session = first; session < asOf; session++) {
    const { date } = benchmark[session];
    const index = dateIndex.get(date);
    if (index == null || index < 199) continue;
    const sessions = benchmark.slice(session - 3, session + 1).map((bar) => bar.date);
    // A 22:00 UTC snapshot is after the regular US close in either DST regime.
    const analysis = analyzeTechnicalPatterns(bars.slice(0, index + 1), new Date(date + 'T22:00:00Z'), { sessionDates: sessions });
    const setup = analysis.patterns[0];
    if (!setup?.confirmationDate) continue;
    const key = JSON.stringify([setup.pattern, setup.timeframe, setup.confirmationDate]);
    if (seen.has(key)) continue;
    seen.add(key);
    confirmations++;
    const direction = setup.direction === 'bullish' ? 1 : -1;
    for (const horizon of horizons) {
      if (session + horizon > asOf) continue;
      const next = benchmark.slice(session + 1, session + horizon + 1);
      const path = next.map((bar) => bars[dateIndex.get(bar.date)]);
      if (path.some((bar) => !bar)) continue;
      const stockReturn = direction * (path.at(-1).close / path[0].open - 1);
      const benchmarkReturn = direction * (next.at(-1).close / next[0].open - 1);
      const invalidated = path.some((bar) => direction * (bar.close - setup.invalidation) < 0);
      const scoreGroup = setup.score >= 90 ? 'score 90–100' : 'score below 90';
      for (const group of ['all', scoreGroup, setup.timeframe]) record(group, horizon, stockReturn, benchmarkReturn, invalidated);
    }
  }
}

const percent = (value) => Number((value * 100).toFixed(2));
console.log(JSON.stringify({
  firstObservation: benchmark[first].date,
  lastObservation: benchmark[asOf - 1].date,
  lastOutcomeDate: report.asOf,
  sampledSymbols: files.length,
  confirmations,
  method: 'Best setup per sampled symbol as observable at each close. Entry next session open, exit at session 5, 10 or 20 close.',
  limitations: [
    'Uses a deterministic sample of current cached constituents, including survivorship bias.',
    'A directional underlying-price study. No historical market-cap boosts, options fills, trading costs, or open positions modeled.',
    'Invalidation is measured at closes and is reported separately from fixed-horizon returns.'
  ],
  outcomes: Object.fromEntries([...stats].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => [key, {
    count: v.count, winPct: percent(v.wins / v.count), beatSpyPct: percent(v.relativeWins / v.count),
    meanReturnPct: percent(v.sum / v.count), meanExcessVsSpyPct: percent(v.relativeSum / v.count),
    invalidatedPct: percent(v.invalidated / v.count)
  }]))
}, null, 2));

import * as cheerio from 'cheerio';
import YahooFinance from 'yahoo-finance2';
import { analyzeTechnicalPatterns, PATTERN_FORMATION_SESSIONS } from './technicalPatternEngine.js';
import { fetchDailyBars, fiveYearsAgo, relativeStrength20 } from './technicalMarketData.js';
import { createMarketScanStorage, MarketScanSafetyError } from './marketScanStorage.js';
import { emailMarketScan } from './marketScanReport.js';
import { explainMarketScan } from './marketScanAi.js';

const SP_URL = 'https://en.wikipedia.org/wiki/List_of_S%26P_500_companies';
const QQQ_URL = 'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/QQQ/holdings/fund?idType=ticker&productType=ETF';
export const scanDirectory = process.env.MARKET_SCAN_DIR || './data/market-scan';
let storage;
function getStorage() {
  if (!storage) storage = createMarketScanStorage(scanDirectory);
  return storage;
}

function symbolKey(value) {
  return String(value || '').trim().toUpperCase().replace(/\./g, '-');
}

export async function fetchUniverse() {
  const [spResponse, qqqResponse] = await Promise.all([
    fetch(SP_URL, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'StockTracker/1.0 (personal research)' } }),
    fetch(QQQ_URL, { signal: AbortSignal.timeout(20000) })
  ]);
  if (!spResponse.ok || !qqqResponse.ok) throw new Error(`Index source HTTP error: S&P ${spResponse.status}, QQQ ${qqqResponse.status}`);
  const $ = cheerio.load(await spResponse.text());
  const sp = [];
  $('#constituents tbody tr').each((_, row) => {
    const cells = $(row).find('td');
    const symbol = symbolKey(cells.eq(0).text());
    const name = cells.eq(1).text().trim();
    const sector = cells.eq(2).text().trim() || null;
    if (/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(symbol) && name) sp.push({ symbol, name, sector });
  });
  const holdings = await qqqResponse.json();
  const qqq = (holdings.holdings || [])
    .filter((item) => ['COM', 'ADR', 'DRNY'].includes(item.securityTypeCode) && item.currency === 'USD')
    .map((item) => ({ symbol: symbolKey(item.ticker), name: String(item.issuerName || '').trim() }))
    .filter((item) => /^[A-Z0-9][A-Z0-9-]{0,11}$/.test(item.symbol) && item.name);
  if (sp.length < 400 || qqq.length < 90 || !holdings.effectiveDate) {
    throw new Error(`Incomplete index source: S&P=${sp.length}, QQQ=${qqq.length}`);
  }
  const ageDays = (Date.now() - Date.parse(`${holdings.effectiveDate}T00:00:00Z`)) / 86400000;
  if (!Number.isFinite(ageDays) || ageDays < -1 || ageDays > 14) {
    throw new Error(`QQQ holdings are stale or have an invalid date: ${holdings.effectiveDate}`);
  }
  const items = new Map();
  for (const item of [...sp, ...qqq]) {
    if (!items.has(item.symbol)) items.set(item.symbol, item);
  }
  return {
    items: [...items.values()],
    spCount: sp.length,
    qqqCount: qqq.length,
    qqqAsOf: holdings.effectiveDate,
    note: 'Nasdaq-100 membership is approximated using Invesco QQQ holdings; duplicate normalized tickers are included once.'
  };
}

const yahooSectorNames = {
  Technology: 'Information Technology',
  Healthcare: 'Health Care',
  'Financial Services': 'Financials',
  'Consumer Cyclical': 'Consumer Discretionary',
  'Consumer Defensive': 'Consumer Staples',
  'Basic Materials': 'Materials',
  'Communication Services': 'Communication Services',
  Energy: 'Energy',
  Industrials: 'Industrials',
  'Real Estate': 'Real Estate',
  Utilities: 'Utilities'
};

async function candidateSector(client, item) {
  if (item.sector) return item.sector;
  try {
    const profile = await client.quoteSummary(item.symbol, { modules: ['assetProfile'] });
    return yahooSectorNames[profile.assetProfile?.sector] || null;
  } catch {
    return null;
  }
}

function earlier(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
}

async function updateHistory(client, symbol, now, store, sessionDates) {
  const id = `market-scan-history-${symbol}`;
  const previous = await store.read(id);
  const priorBars = previous?.bars || [];
  const start = priorBars.length ? earlier(priorBars.at(-1).date, 90) : fiveYearsAgo(now);
  let fullReload = priorBars.length === 0;
  let downloaded = await fetchDailyBars(client, symbol, start, now);
  if (!downloaded.bars.length) throw new Error(`${symbol}: no daily data returned`);
  if (priorBars.length) {
    const old = new Map(priorBars.map((bar) => [bar.date, bar]));
    const revised = downloaded.bars.some((bar) => {
      const before = old.get(bar.date);
      return before && ['open', 'high', 'low', 'close'].some((key) =>
        Math.abs(before[key] - bar[key]) > Math.max(0.01, Math.abs(before[key]) * 0.0001));
    });
    if (revised) {
      downloaded = await fetchDailyBars(client, symbol, fiveYearsAgo(now), now);
      if (!downloaded.bars.length) throw new Error(`${symbol}: full history refresh returned no daily data`);
      fullReload = true;
    }
  }
  const merged = new Map(priorBars.map((bar) => [bar.date, bar]));
  if (fullReload) merged.clear();
  for (const bar of downloaded.bars) merged.set(bar.date, bar);
  const bars = [...merged.values()].filter((bar) => bar.date >= fiveYearsAgo(now))
    .sort((a, b) => a.date.localeCompare(b.date));
  const analysis = analyzeTechnicalPatterns(bars, now, { sessionDates });
  await store.write(id, { source: 'Yahoo Finance daily chart', updatedAt: now.toISOString(), bars });
  return { analysis, bars, skippedBars: downloaded.skippedBars };
}

async function rankCandidates(client, results) {
  const marketCaps = new Map();
  let failedBatches = 0;
  const candidateSymbols = [...new Set(results.map((item) => item.symbol))];
  for (let offset = 0; offset < candidateSymbols.length; offset += 50) {
    const symbols = candidateSymbols.slice(offset, offset + 50);
    try {
      const quotes = await client.quote(symbols, { fields: ['symbol', 'marketCap', 'currency'], return: 'array' });
      if (!Array.isArray(quotes)) throw new Error('Invalid Yahoo quote response');
      for (const quote of quotes) {
        if (quote.currency === 'USD' && Number.isFinite(quote.marketCap) && quote.marketCap > 0) {
          marketCaps.set(symbolKey(quote.symbol), quote.marketCap);
        }
      }
    } catch (error) {
      failedBatches++;
      console.error('[MarketScan] Market-cap quote batch unavailable:', error.code || error.name || 'request_error');
    }
  }
  for (const item of results) {
    const marketCap = marketCaps.get(item.symbol) ?? null;
    const volumePoints = item.averageDollarVolume20 >= 100_000_000 ? 10
      : item.averageDollarVolume20 >= 10_000_000 ? 5 : 0;
    const marketCapPoints = marketCap == null ? null : marketCap >= 100_000_000_000 ? 10
      : marketCap >= 10_000_000_000 ? 5 : 0;
    item.ranking = { score: item.score + volumePoints + (marketCapPoints ?? 0),
      averageDollarVolume20: item.averageDollarVolume20, volumePoints, marketCap, marketCapPoints };
    delete item.averageDollarVolume20;
  }
  const compare = (a, b) => b.ranking.score - a.ranking.score || b.score - a.score
    || b.endDate.localeCompare(a.endDate) || a.symbol.localeCompare(b.symbol);
  results.sort(compare);
  const marketCapAvailable = candidateSymbols.filter((symbol) => marketCaps.has(symbol)).length;
  return { marketCapStatus: marketCapAvailable < candidateSymbols.length ? 'partial' : 'complete',
    candidates: candidateSymbols.length, marketCapAvailable, failedBatches };
}

// Store one compact row per qualifying pattern to keep the report small in Cosmos.
const catalogFields = ['symbol', 'pattern', 'timeframe', 'direction', 'status', 'startDate', 'endDate',
  'confirmationDate', 'trigger', 'invalidation', 'score', 'reason', 'levelContext', 'sector'];

export function expandMarketScanCatalog(catalog) {
  return catalog.map(([values, rankScore]) => ({
    ...Object.fromEntries(catalogFields.map((key, index) => [key, values[index]])),
    rankScore
  }));
}

export async function readMarketScanHistory(symbol) {
  if (!/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(symbol)) return null;
  const history = await getStorage().read(`market-scan-history-${symbol}`);
  return history?.bars ?? null;
}

export async function readMarketScan() {
  return getStorage().read('market-scan-latest');
}

export async function runMarketScan({
  now = new Date(), sessionDate = null,
  client = new YahooFinance({ suppressNotices: ['yahooSurvey'] }),
  store = getStorage(), universeProvider = fetchUniverse,
  pause = () => new Promise((resolve) => setTimeout(resolve, 400)),
  deliver = emailMarketScan, explain = explainMarketScan
} = {}) {
  const release = await store.lock();
  try {
    const benchmark = await updateHistory(client, 'SPY', now, store);
    if (benchmark.analysis.status !== 'ok') throw new Error('Insufficient SPY history to determine the latest session');
    const asOf = benchmark.analysis.asOf;
    const confirmationSessions = benchmark.bars.slice(-4).map((bar) => bar.date);
    if (sessionDate && asOf !== sessionDate) return { skipped: true, reason: `No completed session for ${sessionDate}; latest SPY bar is ${asOf}` };
    if (sessionDate) {
      const previous = await store.read('market-scan-latest');
      if (previous?.asOf === sessionDate && previous.engineVersion === benchmark.analysis.engineVersion && Array.isArray(previous.catalog)
          && previous.catalog.every(([values]) => values.length === catalogFields.length)
          && JSON.stringify(previous.confirmationSessions) === JSON.stringify(confirmationSessions)) {
        return { skipped: true, reason: `A report already exists for ${sessionDate}` };
      }
    }
    const universe = await universeProvider();
    if (!Array.isArray(universe.items) || universe.items.length === 0) throw new Error('Empty market scan universe');
    const failures = [];
    const results = [];
    const overallBest = new Set();
    const weeklyBest = new Set();
    for (const item of universe.items) {
      try {
        const { analysis, bars, skippedBars } = await updateHistory(client, item.symbol, now, store, confirmationSessions);
        if (analysis.status !== 'ok' || analysis.asOf !== asOf) {
          failures.push({ symbol: item.symbol, reason: analysis.status !== 'ok' ? analysis.status : `stale data: ${analysis.asOf}` });
        } else {
          const pattern = analysis.patterns[0];
          if (pattern) {
            const sector = await candidateSector(client, item);
            const details = { symbol: item.symbol, name: item.name, sector, trends: analysis.trends,
              averageDollarVolume20: bars.slice(-20).reduce((sum, bar) => sum + bar.close * bar.volume, 0) / 20,
              relativeStrength20: relativeStrength20(bars, benchmark.bars), skippedBars };
            const setups = analysis.patterns.map((entry) => ({ ...details, ...entry }));
            results.push(...setups);
            overallBest.add(setups[0]);
            const weekly = setups.find((entry) => entry.timeframe === 'weekly');
            if (weekly) weeklyBest.add(weekly);
          }
        }
      } catch (error) {
        if (error instanceof MarketScanSafetyError) throw error;
        failures.push({ symbol: item.symbol, reason: error.message || String(error) });
      }
      await pause();
    }
    const processed = universe.items.length - failures.length;
    if (processed / universe.items.length < 0.9) {
      throw new Error(`Scan coverage below 90%: ${processed}/${universe.items.length}; last report preserved`);
    }
    const ranking = await rankCandidates(client, results);
    const report = {
      generatedAt: new Date().toISOString(),
      engineVersion: benchmark.analysis.engineVersion,
      asOf,
      confirmationSessions,
      formationWindowSessions: PATTERN_FORMATION_SESSIONS,
      universe: { count: universe.items.length, spCount: universe.spCount, qqqCount: universe.qqqCount,
        qqqAsOf: universe.qqqAsOf, note: universe.note },
      coverage: { processed, failed: failures.length, failures },
      ranking,
      source: 'Yahoo Finance daily chart',
      items: results.filter((item) => overallBest.has(item)).slice(0, 10),
      weeklyItems: results.filter((item) => weeklyBest.has(item)).slice(0, 10),
      catalog: results.map((item) => [catalogFields.map((key) => item[key]), item.ranking.score]),
      email: { status: 'pending' }
    };
    report.ai = await explain(report.items);
    const previous = await store.read('market-scan-latest');
    if (previous?.asOf === asOf && previous.email && previous.email.status !== 'not_configured') {
      report.email = previous.email;
      await store.write('market-scan-latest', report);
      return report;
    }
    await store.write('market-scan-latest', report);
    report.email = await deliver(report);
    await store.write('market-scan-latest', report);
    return report;
  } finally {
    await release();
  }
}

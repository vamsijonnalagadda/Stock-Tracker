import test from 'node:test';
import assert from 'node:assert/strict';
import { expandMarketScanCatalog, fetchUniverse, runMarketScan } from '../engines/marketScan.js';

test('universe includes both indexes and deduplicates normalized tickers', async () => {
  const sp = [
    ...Array.from({ length: 400 }, (_, i) => [`S${i}`, `Company ${i}`]),
    ['AAPL', 'Apple Inc.', 'Information Technology'], ['BRK.B', 'Berkshire Hathaway'], ['GOOG', 'Alphabet']
  ];
  const qqq = [
    ...Array.from({ length: 90 }, (_, i) => ({ ticker: `Q${i}`, issuerName: `Issuer ${i}` })),
    { ticker: 'aapl', issuerName: 'Apple' },
    { ticker: 'BRK-B', issuerName: 'Berkshire Hathaway Inc.' },
    { ticker: 'GOOGL', issuerName: 'Alphabet' }
  ].map((item) => ({ ...item, securityTypeCode: 'COM', currency: 'USD' }));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => url.includes('wikipedia.org')
    ? new Response(`<table id="constituents"><tbody>${sp.map(([symbol, name, sector = '']) =>
      `<tr><td>${symbol}</td><td>${name}</td><td>${sector}</td></tr>`).join('')}</tbody></table>`)
    : Response.json({ holdings: qqq, effectiveDate: new Date().toISOString().slice(0, 10) });
  try {
    const universe = await fetchUniverse();
    assert.equal(universe.items.length, 494);
    assert.equal(universe.items.filter((item) => item.symbol === 'AAPL').length, 1);
    assert.equal(universe.items.find((item) => item.symbol === 'AAPL').name, 'Apple Inc.');
    assert.equal(universe.items.find((item) => item.symbol === 'AAPL').sector, 'Information Technology');
    assert.equal(universe.items.filter((item) => item.symbol === 'BRK-B').length, 1);
    assert.ok(universe.items.some((item) => item.symbol === 'GOOG'));
    assert.ok(universe.items.some((item) => item.symbol === 'GOOGL'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function quotes() {
  const end = Date.parse('2026-01-06T14:30:00Z');
  const points = [[0, 85], [180, 120], [195, 100], [230, 119], [239, 109]];
  return Array.from({ length: 240 }, (_, index) => {
    let section = 1;
    while (section < points.length - 1 && index > points[section][0]) section++;
    const [x0, y0] = points[section - 1];
    const [x1, y1] = points[section];
    const price = y0 + (y1 - y0) * (index - x0) / (x1 - x0);
    return { date: new Date(end - (239 - index) * 86400000), open: price, high: price + 0.5,
      low: price - 0.5, close: price, volume: 1000 };
  });
}

test('scan excludes stale symbols, caps output at ten, and persists the report', async () => {
  const data = new Map();
  let released = false;
  const store = {
    read: async (id) => data.get(id) || null,
    write: async (id, value) => { data.set(id, value); },
    lock: async () => async () => { released = true; }
  };
  const client = {
    async chart(symbol) {
      const all = quotes();
      if (symbol === 'S0') all.at(-1).volume = 2000;
      if (symbol === 'S1') for (const quote of all) quote.volume = 1_000_000;
      return { quotes: symbol === 'S11' ? all.slice(0, -1) : all };
    },
    async quoteSummary() {
      return { assetProfile: { sector: 'Technology' } };
    },
    async quote(symbols) {
      return symbols.filter((symbol) => symbol !== 'S2').map((symbol) => ({
        symbol, currency: 'USD', marketCap: symbol === 'S1' ? 200_000_000_000 : 1_000_000_000
      }));
    }
  };
  const items = Array.from({ length: 12 }, (_, index) => ({ symbol: `S${index}`, name: `Company ${index}` }));
  const report = await runMarketScan({
    now: new Date('2026-01-06T22:00:00Z'),
    store, client, pause: async () => {},
    universeProvider: async () => ({ items, spCount: 500, qqqCount: 100, qqqAsOf: '2026-01-05', note: 'test' })
  });
  assert.equal(report.coverage.processed, 11);
  assert.equal(report.coverage.failed, 1);
  assert.deepEqual(report.confirmationSessions, ['2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06']);
  assert.equal(report.items.length, 10);
  const catalog = expandMarketScanCatalog(report.catalog);
  assert.ok(catalog.length > report.items.length);
  assert.ok(catalog.some((item) => item.symbol === 'S10'));
  assert.equal(catalog.find((item) => item.symbol === 'S10').sector, 'Information Technology');
  assert.equal(catalog.find((item) => item.symbol === 'S1').rankScore, report.items[0].ranking.score);
  assert.equal(report.coverage.failures[0].symbol, 'S11');
  assert.equal(report.items[0].symbol, 'S1');
  assert.equal(report.items[0].ranking.volumePoints, 10);
  assert.equal(report.items[0].ranking.marketCapPoints, 10);
  assert.ok(report.items[0].score < report.items.find((item) => item.symbol === 'S0').score);
  assert.equal(report.ranking.marketCapStatus, 'partial');
  assert.equal(report.ranking.marketCapAvailable, report.ranking.candidates - 1);
  assert.equal(report.items.find((item) => item.symbol === 'S2')?.ranking.marketCap, null);
  assert.equal(data.get('market-scan-latest'), report);
  assert.equal(released, true);
});

test('scheduled scans skip holidays and never publish an older session', async () => {
  const data = new Map();
  let fetchedUniverse = false;
  const store = {
    read: async (id) => data.get(id) || null,
    write: async (id, value) => { data.set(id, value); },
    lock: async () => async () => {}
  };
  const result = await runMarketScan({
    now: new Date('2026-01-07T22:00:00Z'), sessionDate: '2026-01-07',
    store, client: { chart: async () => ({ quotes: quotes() }) },
    universeProvider: async () => { fetchedUniverse = true; throw new Error('unexpected'); }
  });
  assert.equal(result.skipped, true);
  assert.equal(fetchedUniverse, false);
  assert.equal(data.has('market-scan-latest'), false);
});

test('a same-day report without the new confirmation window is refreshed once', async () => {
  const data = new Map([['market-scan-latest', { asOf: '2026-01-06', email: { status: 'sent' } }]]);
  const store = {
    read: async (id) => data.get(id) || null,
    write: async (id, value) => { data.set(id, value); },
    lock: async () => async () => {}
  };
  const options = {
    now: new Date('2026-01-06T22:00:00Z'), sessionDate: '2026-01-06', store,
    client: {
      chart: async () => ({ quotes: quotes() }),
      quote: async (symbols) => symbols.map((symbol) => ({ symbol, currency: 'USD', marketCap: 1e11 }))
    },
    pause: async () => {},
    universeProvider: async () => ({ items: [{ symbol: 'S0', name: 'Company' }], spCount: 1, qqqCount: 0 }),
    deliver: async () => { throw new Error('Already-sent report must not be emailed again'); }
  };
  const updated = await runMarketScan(options);
  assert.equal(updated.confirmationSessions.length, 4);
  assert.equal(updated.email.status, 'sent');
  const repeated = await runMarketScan(options);
  assert.equal(repeated.skipped, true);
});

test('a failed market-cap batch is reported and does not invent a cap boost', async () => {
  const data = new Map();
  const report = await runMarketScan({
    now: new Date('2026-01-06T22:00:00Z'),
    store: {
      read: async (id) => data.get(id) || null,
      write: async (id, value) => { data.set(id, value); },
      lock: async () => async () => {}
    },
    client: {
      chart: async () => ({ quotes: quotes() }),
      quote: async () => { throw new Error('quote unavailable'); }
    },
    pause: async () => {},
    universeProvider: async () => ({ items: [{ symbol: 'S0', name: 'Company' }], spCount: 1, qqqCount: 0 })
  });
  assert.equal(report.ranking.marketCapStatus, 'partial');
  assert.equal(report.ranking.failedBatches, 1);
  assert.equal(report.items[0].ranking.marketCapPoints, null);
});

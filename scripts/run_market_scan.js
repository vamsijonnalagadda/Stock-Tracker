import { runMarketScan, scanDirectory } from '../engines/marketScan.js';
import { createMarketScanStorage } from '../engines/marketScanStorage.js';

try {
  const now = new Date();
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const part = (name) => dateParts.find((entry) => entry.type === name).value;
  const sessionDate = process.argv.includes('--scheduled')
    ? `${part('year')}-${part('month')}-${part('day')}` : null;
  let store;
  if (process.argv.includes('--preflight')) {
    store = createMarketScanStorage(scanDirectory);
    if (!store.inspect) throw new Error('Preflight requires Cosmos storage');
    const usage = await store.inspect();
    console.log(`[MarketScan] Free tier verified. Provisioned: ${usage.throughput} RU/s across ${usage.regions} region(s); `
      + `account total: ${usage.billableThroughput} RU/s. Storage: ${(usage.storageBytes / 1e9).toFixed(3)} GB; `
      + `stop threshold: ${(usage.storageLimitBytes / 1e9).toFixed(0)} GB.`);
  }
  const report = await runMarketScan({ now, sessionDate, ...(store ? { store } : {}) });
  if (report.skipped) console.log(`[MarketScan] ${report.reason}`);
  else console.log(`[MarketScan] ${report.asOf}: ${report.coverage.processed}/${report.universe.count} analyzed, ${report.items.length} setups`);
} catch (error) {
  console.error('[MarketScan] Failed:', error.message || error);
  process.exitCode = 1;
}

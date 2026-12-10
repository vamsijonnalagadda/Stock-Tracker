import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeNewsWeights } from '../news/newsWeight.js';

test('headline weights average each direction and exclude mixed, undated and stale stories', () => {
  const publishedAt = '2026-12-08T12:00:00Z';
  const now = Date.parse(publishedAt);
  const articles = [
    { title: 'Acme raises guidance', source: 'Reuters', publishedAt },
    { title: 'Acme raises outlook', source: 'Reuters', publishedAt },
    { title: 'Broker downgrades Acme', source: 'Local News', publishedAt },
    { title: 'Acme beats estimates but lowers guidance', source: 'Reuters', publishedAt },
    { title: 'Acme schedules earnings release', source: 'Reuters', publishedAt },
    { title: 'Acme raises guidance', source: 'Reuters', publishedAt: '2026-12-04T12:00:00Z' },
    { title: 'Acme raises guidance', source: 'Reuters' }
  ];
  assert.deepEqual(summarizeNewsWeights(articles, now), {
    windowHours: 72,
    bullish: { count: 2, averageWeight: 62.5 },
    bearish: { count: 1, averageWeight: 20 },
    unclassifiedCount: 2
  });
  assert.deepEqual(summarizeNewsWeights([], now).bullish, { count: 0, averageWeight: null });
});

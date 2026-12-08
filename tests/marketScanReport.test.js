import test from 'node:test';
import assert from 'node:assert/strict';
import { emailMarketScan, renderMarketScanPdf } from '../engines/marketScanReport.js';

test('outdated reports cannot be downloaded as if they used the four-session filter', async () => {
  await assert.rejects(() => renderMarketScanPdf({ items: [] }), /predates the four-session confirmation filter/);
});

test('Gmail receives the generated PDF attachment', async () => {
  let message;
  const result = await emailMarketScan({ asOf: '2026-01-06' }, {
    env: { MARKET_SCAN_GMAIL_USER: 'sender@example.test', MARKET_SCAN_GMAIL_APP_PASSWORD: 'test',
      MARKET_SCAN_EMAIL_TO: 'recipient@example.test' },
    render: async () => Buffer.from('pdf'),
    send: { sendMail: async (value) => { message = value; return { accepted: ['recipient@example.test'], rejected: [] }; } }
  });
  assert.equal(result.status, 'sent');
  assert.equal(message.attachments[0].content.toString(), 'pdf');
  assert.equal(message.attachments[0].filename, 'market-scan-2026-01-06.pdf');
});

test('incomplete Gmail configuration is reported instead of silently skipped', async () => {
  const result = await emailMarketScan({ asOf: '2026-01-06' }, { env: { MARKET_SCAN_GMAIL_USER: 'sender@example.test' } });
  assert.equal(result.status, 'failed');
});

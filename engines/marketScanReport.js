import puppeteer from 'puppeteer';
import nodemailer from 'nodemailer';

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

export async function renderMarketScanPdf(report) {
  if (!Array.isArray(report.confirmationSessions) || report.confirmationSessions.length !== 4) {
    throw new Error('Market scan report predates the four-session confirmation filter; run a new scan');
  }
  const trend = (value) => value && Number.isFinite(value.changePercent)
    ? `${value.direction} ${value.changePercent > 0 ? '+' : ''}${value.changePercent}% (${value.startDate} to ${value.endDate})`
    : 'N/A';
  const rows = report.items.map((item) => `<tr><td>${escapeHtml(item.symbol)}</td><td>${escapeHtml(item.status)}</td>`
    + `<td>${escapeHtml(item.pattern)} (${escapeHtml(item.timeframe)})`
    + `${item.confirmationDate && item.direction === 'bullish' ? '<br><strong>Breakout</strong>' : ''}`
    + `${item.confirmationDate && item.direction === 'bearish' ? '<br><strong>Breakdown</strong>' : ''}</td>`
    + `<td>${escapeHtml(item.reason)}<br>Trigger: ${escapeHtml(item.trigger)}; invalidation: ${escapeHtml(item.invalidation)}`
    + (item.levelContext?.doubleBreak ? `<br><strong>Double break</strong> · ${escapeHtml(item.levelContext.doubleBreak.reason)}` : '')
    + `<br>RSI: ${escapeHtml(item.indicators?.rsi14 ?? 'N/A')}; SMA50: ${escapeHtml(item.indicators?.sma50 ?? 'N/A')}; `
    + `SMA200: ${escapeHtml(item.indicators?.sma200 ?? 'N/A')}; 20-day vs SPY: ${escapeHtml(item.relativeStrength20 ?? 'N/A')}`
    + `<br>1-month price trend: ${escapeHtml(trend(item.trends?.month))}; 1-year price trend: ${escapeHtml(trend(item.trends?.year))}`
    + (item.ranking ? `<br>Rank score: ${escapeHtml(item.ranking.score)}/120; 20-day average daily trading value: $${escapeHtml(Math.round(item.ranking.averageDollarVolume20))}`
      + ` (+${escapeHtml(item.ranking.volumePoints)}); market cap: ${item.ranking.marketCap == null ? 'unavailable'
        : `$${escapeHtml(item.ranking.marketCap)} (+${escapeHtml(item.ranking.marketCapPoints)})`}` : '')
    + `${report.ai?.commentary?.[item.symbol] ? `<br>AI focus: ${escapeHtml(report.ai.commentary[item.symbol])}` : ''}</td>`
    + `<td>${escapeHtml(item.score)}</td></tr>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body { font: 11px sans-serif; color: #172033; } table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px; border: 1px solid #ccc; text-align: left; vertical-align: top; }
    th { background: #e8eef5; } h1 { font-size: 20px; }
    </style></head><body><h1>Market Scan</h1>
    <p>As of ${escapeHtml(report.asOf)}. Coverage: ${escapeHtml(report.coverage.processed)}/${escapeHtml(report.universe.count)}.
    Source: ${escapeHtml(report.source)}.</p>
    <p>Confirmations from the latest four trading sessions; waiting setups included.</p>
    <table><thead><tr><th>Symbol</th><th>Status</th><th>Pattern</th><th>Reason</th><th>Score</th></tr></thead>
    <tbody>${rows}</tbody></table>
    ${report.ranking?.marketCapStatus === 'partial' ? '<p>Market cap was unavailable for some candidates; no market-cap boost was applied to them.</p>' : ''}
    <p>QQQ holdings as of ${escapeHtml(report.universe.qqqAsOf)}. ${escapeHtml(report.universe.note)}</p>
    <p>Patterns are approximate and are not personalized investment advice.</p></body></html>`;
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    return Buffer.from(await page.pdf({ format: 'A4', printBackground: true }));
  } finally {
    await browser.close();
  }
}

export async function emailMarketScan(report, { env = process.env, render = renderMarketScanPdf, send } = {}) {
  const { MARKET_SCAN_GMAIL_USER: user, MARKET_SCAN_GMAIL_APP_PASSWORD: password, MARKET_SCAN_EMAIL_TO: to } = env;
  if (!user && !password && !to) return { status: 'not_configured' };
  if (!user || !password || !to) return { status: 'failed', error: 'Gmail delivery is incompletely configured' };
  try {
    const pdf = await render(report);
    const transport = send || nodemailer.createTransport({ service: 'gmail', auth: { user, pass: password } });
    const result = await transport.sendMail({
      from: user, to, subject: `Market Scan — ${report.asOf}`,
      text: `The market scan for ${report.asOf} is attached. Patterns are not investment advice.`,
      attachments: [{ filename: `market-scan-${report.asOf}.pdf`, content: pdf, contentType: 'application/pdf' }]
    });
    if (!Array.isArray(result.accepted) || result.accepted.length === 0 || result.rejected?.length) {
      throw new Error('Email was not accepted for all recipients');
    }
    return { status: 'sent' };
  } catch (error) {
    console.error('[MarketScan] PDF email delivery failed:', error.code || error.name || 'delivery_error');
    return { status: 'failed', error: 'PDF generation or Gmail delivery failed; check server logs' };
  }
}

# Market Talk

A lightweight market web app that scrapes financial data directly from Yahoo Finance and GuruFocus webpages, eliminating the need for API keys.

## What it includes

- `server.js` — Express backend that scrapes financial data from websites using Puppeteer
- `index.html` — frontend with a search box and comprehensive metric display
- `package.json` — project manifest with required dependencies
- `DATA_SOURCES.md` — documentation for the data sources used by the app

## Current Status

✅ **Web Scraping Implementation:**
- Scrapes Yahoo Finance and GuruFocus pages directly (no API keys needed)
- Falls back to API sources (EODHD, Alpha Vantage, Finnhub, FMP) if scraping fails
- TradingView consensus ratings and RSI values (API-based, free/lightweight)
- **Note**: Web scraping may be slower (15-20 seconds per request) due to browser automation

## Data Metrics Available

✅ **Available from Web Scraping:**
- P/E ratio
- PEG ratio
- Market cap
- Price target (analyst consensus)
- Company name and exchange

✅ **Available from Fallback APIs:**
- EBITDA, FCF, OCF, EV/EBITDA (from EODHD)
- Additional financial metrics from multiple sources

✅ **Available from TradingView:**
- Buy/Hold/Sell Consensus Rating
- RSI (Relative Strength Index)

## Benefits of Web Scraping Approach

✅ **No API keys required** — Everything works out of the box
✅ **No rate limiting** — Use any ticker without worrying about quotas
✅ **Direct data source** — Scrapes what users see on the page
✅ **Graceful fallbacks** — Falls back to APIs if scraping fails
✅ **Comprehensive** — Combines multiple sources automatically

⚠️ **Trade-offs:**
- Slower than APIs (website load + data extraction time)
- May break if website layouts change
- Heavier resource usage (browser automation)

## Local setup

### Prerequisites
- Node.js v20.20.2+ and npm (locally installed at `~/local/node/bin/` if system Node unavailable)
- No API keys needed for web scraping (optional for enhanced fallbacks)

### Quick Start

```bash
cd ~/market-talk
npm install
npm start
```

No environment variables needed for basic functionality! Web scraping works out of the box.

For optional fallback APIs, set these (but scrapers will be tried first):

```bash
export ALPHA_VANTAGE_API_KEY=your_key_here
export FINNHUB_API_KEY=your_key_here
export FINNHUB_WEBHOOK_SECRET=your_secret_here
export FMP_API_KEY=your_key_here
export EODHD_API_KEY=your_key_here
npm start
```

Or run server directly:

```bash
PATH=~/local/node/bin:$PATH \
~/local/node/bin/node server.js
```

Then open a separate terminal and serve the frontend:

```bash
cd ~/stock-tracker
python3 -m http.server 8000
```

Open `http://localhost:8000/index.html` in your browser. The backend API runs on `http://localhost:4000`.

### Usage

Enter any ticker symbol like `AAPL`, `MSFT`, or `TSLA` and click Search. The app will:
1. Scrape Yahoo Finance and GuruFocus webpages for primary metrics  
2. Enhance with TradingView consensus data
3. Fall back to APIs if scraping needs enhancement

Displayed metrics include:
- Forward P/E Ratio
- PEG Ratio
- EV / EBITDA (if available from fallback sources)
- FCF Yield (if available)
- OCF Yield (if available)
- Market Cap
- Average Price Target
- TradingView Consensus Rating (Strong Buy / Buy / Hold / Sell / Strong Sell)
- TradingView RSI value

## Data Sources

### Primary (Web Scraping)
1. **Yahoo Finance** — Direct webpage scraping using Puppeteer
2. **GuruFocus** — Direct webpage scraping using Puppeteer

### Fallback (APIs - used if scraping insufficient or fails)
3. **EOD Historical Data** — Free API with comprehensive metrics
4. **Alpha Vantage** — Stock fundamentals API
5. **Finnhub** — Financial metrics API
6. **Financial Modeling Prep** — Company profile API
7. **Nasdaq API** — Public data (basic metrics)

### Additional
- **TradingView Scanner** — Consensus ratings and RSI (API-based)

## Data Sources & Fallback Chain

The backend tries sources in this order:

1. **Yahoo Finance** (web scraped) — Try to get metrics directly from Yahoo pages
2. **GuruFocus** (web scraped) — Try to get metrics directly from GuruFocus pages
3. **EOD Historical Data** (API) — Comprehensive financial metrics if scraping insufficient
4. **Alpha Vantage** (API) — Stock fundamentals and technical data
5. **Finnhub** (API) — Financial metrics and company data
6. **Financial Modeling Prep** (API) — Company profile data
7. **Nasdaq API** (API) — Public data (most basic metrics)

## Technical Architecture

- **Backend**: Express.js with Puppeteer for web scraping
- **Browser Automation**: Puppeteer (headless Chromium) for parsing JavaScript-heavy pages
- **Frontend**: Vanilla HTML/CSS/JavaScript with client-side API calls
- **API Endpoints**:
  - `GET /api/ticker/:symbol` — Fetch all metrics for a ticker (uses scraping + fallback APIs)
  - `GET /api/trending` — Fast cached top-10 trending symbols with live price enrichment
  - `GET /api/options/active` — Alpha Vantage most-active base symbols + Yahoo nearest expiry contract activity
  - `GET /api/options/:symbol` — Yahoo nearest expiry options chain snapshot for one ticker
  - `POST /webhook/finnhub` — Receive real-time updates from Finnhub
  - `GET /api/cache/:symbol` — View cached Finnhub trade data

## Trending Poller

The server now runs a background trending refresh loop:

- Polls StockTwits trending symbols every 5 minutes
- Enriches top 10 with live quote/session data
- Persists latest snapshot to `data/trending.json`
- Serves cached data from `GET /api/trending`

### Environment variable

- `TRENDING_POLL_INTERVAL_MS` (optional): polling interval in milliseconds, default `300000`

## Instant Trending Hydration

The root HTML response injects `window.INITIAL_TRENDING_DATA` so social trending chips can render immediately before the first fetch completes.

## Active Options Cache

- Active options strip cache TTL: 1 hour
- Per-ticker options cache TTL: 1 hour
- Persisted files:
  - `data/active_options.json`
  - `data/options_by_ticker.json`

## Performance Notes

- **First request**: ~15-20 seconds (browser startup + page load + parsing)
- **Subsequent requests**: ~10-15 seconds each (browser reuse optimizations)
- **If scraping fails**: Falls back to APIs (~2-5 seconds)
- **TradingView data**: ~1-2 seconds (lightweight API call)

## Advantages Over API-Only Approach

| Feature | Web Scraping | API Keys |
|---------|-------------|----------|
| Setup complexity | ✅ Zero | ❌ Multiple keys needed |
| Rate limiting | ✅ None | ⚠️ Varies by provider |
| Data availability | ✅ What users see | ⚠️ Limited by free tier |
| Reliability | ✅ Matches website | ⚠️ API changes/deprecation |
| Performance | ⚠️ Slower | ✅ Fast |
| Maintenance | ⚠️ Page changes | ✅ Stable |

## Troubleshooting

**"Connection timeout" error?**
- Puppeteer might need more resources or the website is slow
- Server falls back to APIs automatically

**Some metrics show "N/A"?**
- Scraping may miss some metrics; fallback APIs provide additional data
- Different sources track different metrics

**Want to speed things up?**
- Add API keys in environment variables to enable faster fallback paths
- Or configure Puppeteer pool for parallel requests (advanced)

## Notes

- This app uses web scraping (primary) and free/official APIs (fallback)
- For production use, add proper caching, rate limiting, and error monitoring
- See `DATA_SOURCES.md` for detailed source documentation and limitations

## Market Scan

The Opportunities strip has a Market Scan subtab. The existing per-ticker
Technicals tab also shows chart patterns for the searched symbol. The scan
uses daily Yahoo OHLCV bars, derived completed weekly bars, and up to five years
of history. It recognizes double tops and bottoms, cup and handle, and head and
shoulders (including inverse). Results are approximate rule-based screenings,
not financial advice or a forecast. A close beyond the trigger confirms a setup;
otherwise qualifying setups near the trigger are marked waiting. The score is a
ranking heuristic, not a probability.

The initial rules use three-bar pivots. Double-pattern peaks or troughs must be
within 3% of each other and separated by at least 10 bars; the intervening depth must
be 5–50%. Cup-and-handle and head-and-shoulders use additional shape and depth
checks. Confirmed signals must fall within the latest four SPY trading sessions
(including the latest); waiting setups must be within 10% of the trigger.
If the per-ticker SPY session dates are unavailable or misaligned, confirmed
signals are hidden and the UI reports that freshness could not be verified.
Up to five years of daily history
limits the longest detectable pattern. Daily analysis requires 200 bars and
weekly analysis requires 50 completed weeks. Scores add 40 for a qualifying
pattern, 20 for confirmation, 15 for aligned SMA50 trend, 15 for volume at least
1.2 times its prior 20-bar average, and 5–10 for recency.

The scan and per-ticker analysis also report one-month and one-year price changes
from the latest close to the latest close on or before the corresponding calendar
date. A comparison is unavailable if no close is within seven days before that
date. These descriptive trends do not affect the score. Confirmed bullish
patterns are labeled Breakout and confirmed bearish patterns Breakdown.

**Explore all setups** filters the qualifying daily and weekly patterns by type,
confirmation status, and formation length before the top-10 cutoff. Each setup
can open an annotated chart of its cached daily closes.

Run `node scripts/backtest_market_scan.js` against the local scan cache for a
repeatable baseline. It samples current cached constituents, reconstructs
historical scan snapshots, and reports directional returns, comparisons against
SPY, and invalidation rates over 5, 10, and 20 sessions. It excludes historical
market-cap boosts, option fills, and trading costs. Using current constituents
introduces survivorship bias.

For the top 10, the pattern score remains out of 100; a separate rank score adds
up to 10 points for the 20-session average daily trading value (close multiplied
by shares traded: 5 points at $10 million, 10 at $100 million), and up to 10 for
Yahoo's current USD market cap (5 points at $10 billion, 10 at $100 billion).
The rank score is out of 120. Quotes are fetched in batches for pattern candidates;
missing market caps receive no market-cap boost and are flagged in the report.
These boosts are ranking preferences, not signal confirmation or probabilities.

The universe uses the Wikipedia S&P 500 list and Invesco QQQ holdings as a
**proxy** for Nasdaq-100 membership. Stocks on either list are included, with
duplicate normalized tickers counted once; distinct share classes remain separate.
Fund holdings are not guaranteed to exactly match index membership. The report exposes the holdings
date, coverage and failed symbols; scans below 90% coverage preserve the previous
report. Yahoo data may be incomplete or throttled and its use is subject to
Yahoo's terms. Indicators use Yahoo prices as supplied, not a guaranteed match
to another provider. Price revisions in the 90-day overlap trigger a full
five-year refresh.

### Storage and cost safeguards

The default scan storage is an **existing Cosmos DB for NoSQL** container with
partition key `/pk`. It does not create or change Cosmos resources. Set these
environment variables through your deployment's secret mechanism:

- `MARKET_SCAN_COSMOS_CONNECTION_STRING`: rotated Cosmos connection string.
- `MARKET_SCAN_COSMOS_RESOURCE_ID`: full Azure resource ID for that same account.
- `MARKET_SCAN_COSMOS_DATABASE` and `MARKET_SCAN_COSMOS_CONTAINER`: optional;
  default to `stocktracker` and `cache`.

The scanner's Azure identity must have read access to the account's resource
configuration and Azure Monitor metrics. `DefaultAzureCredential` uses the
configured managed identity in Azure or an Azure CLI login locally. Before writes,
the scanner checks that free tier is enabled, verifies provisioned throughput
across NoSQL databases and containers including regions is at most 1,000 RU/s,
and reads Azure Monitor data and index usage across the account. It stops writes
at 22 GB, or if checks fail or metrics are older than 15 minutes. Estimated
pending writes and indexing are conservatively reserved as well.

For an interactive local run without Azure CLI, set
`MARKET_SCAN_AZURE_DEVICE_LOGIN=1` and run the scan with `--preflight`; follow the
Microsoft device-code sign-in prompt. The signed-in identity needs the same
account configuration and monitoring read permissions. Device-code login is for
interactive runs, not unattended scheduling.

These are **not Azure-enforced hard caps**: metrics are delayed, other writers
can add data, and another administrator can change throughput between checks.
Keep the account dedicated to this scan, monitor costs and storage independently,
and do not add resources or regions without reassessing the free allowance.
Azure Monitor metric API calls have a subscription-wide free allowance and may
be billed beyond it; verify current pricing and other usage before enabling scans.
For local development only, `MARKET_SCAN_STORAGE=local` stores scan documents in
`data/market-scan` (or `MARKET_SCAN_DIR`) instead.

Run a scan manually with `node scripts/run_market_scan.js`. Set
`MARKET_SCAN_SCHEDULE_ENABLED=1` to run it after 7 p.m. America/Chicago on
weekdays **while the app process is running**. The latest SPY session is checked
to avoid publishing a new scan on a market holiday. A stopped local app or an
Azure Container App scaled to zero cannot run that timer. The opt-in GitHub
Actions workflow runs independently at 7 p.m. Central; set repository variable
`MARKET_SCAN_ENABLED` to `1`, configure the workflow's variables and secrets,
and set up an Azure federated identity with read access to account configuration
and monitoring. It shares Cosmos data with the app and runs only once per
session. GitHub schedules can be delayed or dropped, and the workflow and Azure
resources may incur costs if free allowances are exceeded. A scan lock prevents
overlapping writers; if a process crashes, verify it is no longer running before
removing a stale local lock or the `market-scan-lock` Cosmos document.

### PDF, Gmail and optional cloud AI

The report's PDF can be downloaded from the Market Scan tab. To email it on a
successful scan, configure `MARKET_SCAN_GMAIL_USER`,
`MARKET_SCAN_GMAIL_APP_PASSWORD`, and `MARKET_SCAN_EMAIL_TO` as secrets.
Gmail app passwords require two-step verification and may not be available on
every account. PDF generation requires the Chromium installed in the container.
Delivery status appears in the report; a pending or failed send is not
automatically retried, to avoid duplicate emails after an uncertain failure.

Cloud explanations are opt-in. Set `MARKET_SCAN_GEMINI_API_KEY`,
`MARKET_SCAN_GEMINI_MODEL`, and `MARKET_SCAN_GEMINI_FREE_TIER_CONFIRMED=1`
only after checking the chosen model and account are actually on a free tier.
The model sees only the public candidate symbols and computed signal flags,
selects an explanatory focus, and cannot change rankings or confirmation.
Invalid or unavailable output is discarded. Free-tier terms and quotas can
change; no paid fallback is configured. Do not send private account information.



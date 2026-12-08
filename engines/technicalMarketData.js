function easternParts(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute'))
  };
}

export async function fetchDailyBars(client, symbol, startDate, now = new Date()) {
  const eastern = easternParts(now);
  const end = new Date(`${eastern.date}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  const chart = await client.chart(symbol.replace(/\./g, '-'), {
    period1: startDate,
    period2: end.toISOString().slice(0, 10),
    interval: '1d'
  });
  if (!Array.isArray(chart?.quotes)) throw new Error('Yahoo chart did not contain daily quotes');
  let skippedBars = 0;
  const bars = chart.quotes.flatMap((quote) => {
    if (!quote.date) {
      skippedBars++;
      return [];
    }
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(quote.date));
    const get = (type) => parts.find((part) => part.type === type).value;
    const date = `${get('year')}-${get('month')}-${get('day')}`;
    if (date > eastern.date || (date === eastern.date && eastern.minutes < 16 * 60 + 15)) return [];
    const values = [quote.open, quote.high, quote.low, quote.close, quote.volume];
    if (values.some((value) => value == null || !Number.isFinite(Number(value)))) {
      skippedBars++;
      return [];
    }
    return [{ date, open: Number(quote.open), high: Number(quote.high), low: Number(quote.low),
      close: Number(quote.close), volume: Number(quote.volume) }];
  });
  return { bars, skippedBars };
}

export function fiveYearsAgo(now = new Date()) {
  const start = new Date(now);
  start.setUTCFullYear(start.getUTCFullYear() - 5);
  return start.toISOString().slice(0, 10);
}

export function relativeStrength20(bars, benchmarkBars) {
  if (bars.length < 21 || benchmarkBars.length < 21) return null;
  const stock = bars.slice(-21);
  const benchmark = benchmarkBars.slice(-21);
  if (stock.some((bar, index) => bar.date !== benchmark[index].date)
      || stock[0].close <= 0 || benchmark[0].close <= 0) return null;
  const stockReturn = stock.at(-1).close / stock[0].close - 1;
  const benchmarkReturn = benchmark.at(-1).close / benchmark[0].close - 1;
  return Math.round((stockReturn - benchmarkReturn) * 10000) / 100;
}

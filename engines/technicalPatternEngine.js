const ENGINE_VERSION = '6';
export const PATTERN_FORMATION_SESSIONS = 10;

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function rounded(value) {
  return Math.round(value * 100) / 100;
}

function validateBars(bars) {
  if (!Array.isArray(bars)) throw new TypeError('Expected an array of daily bars');
  let previousDate = '';
  return bars.map((bar) => {
    const date = String(bar.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date <= previousDate) {
      throw new Error('Bars must have unique, increasing ISO dates');
    }
    previousDate = date;
    const open = Number(bar.open);
    const high = Number(bar.high);
    const low = Number(bar.low);
    const close = Number(bar.close);
    const volume = Number(bar.volume);
    if (![open, high, low, close, volume].every(Number.isFinite)
        || low <= 0 || volume < 0 || high < Math.max(open, close, low)
        || low > Math.min(open, close)) {
      throw new Error(`Invalid OHLCV bar on ${date}`);
    }
    return { date, open, high, low, close, volume };
  });
}

function pivots(bars, kind, radius = 3) {
  const field = kind === 'high' ? 'high' : 'low';
  const compare = kind === 'high' ? (a, b) => a > b : (a, b) => a < b;
  const result = [];
  for (let i = radius; i < bars.length - radius; i++) {
    const value = bars[i][field];
    let extreme = true;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j !== i && !compare(value, bars[j][field])) {
        extreme = false;
        break;
      }
    }
    if (extreme) result.push(i);
  }
  return result;
}

export function recentPriceLevels(bars) {
  const recent = bars.slice(-252);
  return ['low', 'high'].flatMap((field) => {
    const support = field === 'low';
    return pivots(recent, field).flatMap((index) => {
      const bar = recent[index];
      const price = bar[field];
      const breached = recent.slice(index + 1).some((later) => support ? later.close < price : later.close > price);
      return breached ? [] : [{ type: support ? 'support' : 'resistance', price: rounded(price), date: bar.date }];
    });
  });
}

function rsi14(bars) {
  if (bars.length < 15) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= 14; i++) {
    const change = bars[i].close - bars[i - 1].close;
    gains += Math.max(change, 0);
    losses += Math.max(-change, 0);
  }
  gains /= 14;
  losses /= 14;
  for (let i = 15; i < bars.length; i++) {
    const change = bars[i].close - bars[i - 1].close;
    gains = (gains * 13 + Math.max(change, 0)) / 14;
    losses = (losses * 13 + Math.max(-change, 0)) / 14;
  }
  if (losses === 0) return gains === 0 ? 50 : 100;
  return rounded(100 - 100 / (1 + gains / losses));
}

function indicatorSummary(bars) {
  const close = bars.at(-1).close;
  const sma = (period) => bars.length >= period
    ? rounded(average(bars.slice(-period).map((bar) => bar.close)))
    : null;
  const averageVolume = bars.length >= 21
    ? average(bars.slice(-21, -1).map((bar) => bar.volume))
    : null;
  return {
    close,
    rsi14: rsi14(bars),
    sma50: sma(50),
    sma200: sma(200),
    volumeRatio20: averageVolume > 0 ? rounded(bars.at(-1).volume / averageVolume) : null
  };
}

function priceTrend(bars, months) {
  const latest = bars.at(-1);
  const end = new Date(`${latest.date}T00:00:00Z`);
  const target = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(end.getUTCDate(), lastDay));
  const targetDate = target.toISOString().slice(0, 10);
  const start = bars.findLast((bar) => bar.date <= targetDate);
  if (!start || target.getTime() - Date.parse(`${start.date}T00:00:00Z`) > 7 * 86400000) return null;
  const change = (latest.close / start.close - 1) * 100;
  return {
    direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    changePercent: rounded(change),
    startDate: start.date,
    endDate: latest.date
  };
}

function classify(bars, candidate, indicators) {
  const latest = bars.at(-1);
  const { direction, neckline, second, invalidation } = candidate;
  const bullish = direction === 'bullish';
  const after = bars.slice(second + 1);
  const crossed = after.findIndex((bar) => bullish ? bar.close > neckline : bar.close < neckline);
  const confirmationIndex = crossed < 0 ? null : second + 1 + crossed;
  const invalidated = after.some((bar) => bullish ? bar.close < invalidation : bar.close > invalidation);
  if (invalidated) return null;
  if (confirmationIndex == null && Math.abs(latest.close - neckline) / neckline > 0.1) return null;
  if (confirmationIndex != null && (bullish ? latest.close <= neckline : latest.close >= neckline)) return null;

  const status = confirmationIndex == null ? 'waiting' : direction;
  const trendAligned = indicators.sma50 != null
    && (bullish ? latest.close > indicators.sma50 : latest.close < indicators.sma50);
  const volumeAligned = indicators.volumeRatio20 != null && indicators.volumeRatio20 >= 1.2;
  const scoreBreakdown = {
    pattern: 40,
    confirmation: confirmationIndex == null ? 0 : 20,
    trend: trendAligned ? 15 : 0,
    volume: volumeAligned ? 15 : 0,
    recency: confirmationIndex == null ? 5 : 10
  };
  const action = confirmationIndex == null
    ? `Waiting for a close ${bullish ? 'above' : 'below'} ${rounded(neckline)}`
    : `Confirmed by a close ${bullish ? 'above' : 'below'} ${rounded(neckline)} on ${bars[confirmationIndex].date}`;
  return {
    pattern: candidate.pattern,
    direction,
    status,
    timeframe: 'daily',
    startDate: bars[candidate.first].date,
    endDate: bars[second].date,
    confirmationDate: confirmationIndex == null ? null : bars[confirmationIndex].date,
    pivots: candidate.pivots.map(([index, field, label]) => ({ date: bars[index].date, price: rounded(bars[index][field]), field, label })),
    trigger: rounded(neckline),
    invalidation: rounded(invalidation),
    score: Object.values(scoreBreakdown).reduce((a, b) => a + b, 0),
    scoreBreakdown,
    reason: `${candidate.pattern}: ${action}.`,
    indicators
  };
}

function doublePatterns(bars, indicators, kind) {
  const high = kind === 'high';
  const points = pivots(bars, kind);
  const candidates = [];
  for (let a = 0; a < points.length - 1; a++) {
    for (let b = a + 1; b < points.length; b++) {
      const first = points[a];
      const second = points[b];
      const duration = second - first;
      if (duration < 10 || bars.length - 1 - second > 40) continue;
      const field = high ? 'high' : 'low';
      const p1 = bars[first][field];
      const p2 = bars[second][field];
      if (Math.abs(p1 - p2) / ((p1 + p2) / 2) > 0.03) continue;
      const between = bars.slice(first + 1, second);
      const opposite = high ? 'low' : 'high';
      const neckline = high ? Math.min(...between.map((bar) => bar.low)) : Math.max(...between.map((bar) => bar.high));
      const swing = first + 1 + between.findIndex((bar) => bar[opposite] === neckline);
      const peak = (p1 + p2) / 2;
      const depth = Math.abs(peak - neckline) / peak;
      if (depth < 0.05 || depth > 0.5) continue;
      const extreme = high ? Math.max(...between.map((bar) => bar.high)) : Math.min(...between.map((bar) => bar.low));
      if (high ? extreme > Math.max(p1, p2) * 1.03 : extreme < Math.min(p1, p2) * 0.97) continue;
      const result = classify(bars, {
        pattern: high ? 'Double top' : 'Double bottom',
        direction: high ? 'bearish' : 'bullish',
        first,
        second,
        neckline,
        pivots: [[first, field, high ? 'First peak' : 'First low'], [swing, opposite, 'Neckline swing'],
          [second, field, high ? 'Second peak' : 'Second low']],
        invalidation: high ? Math.max(p1, p2) * 1.03 : Math.min(p1, p2) * 0.97
      }, indicators);
      if (result) candidates.push(result);
    }
  }
  return candidates;
}

function cupAndHandle(bars, indicators) {
  const highs = pivots(bars, 'high');
  const candidates = [];
  for (let a = 0; a < highs.length - 1; a++) {
    for (let b = a + 1; b < highs.length; b++) {
      const first = highs[a];
      const rim = highs[b];
      const duration = rim - first;
      if (duration < 20 || bars.length - 1 - rim < 4 || bars.length - 1 - rim > 40) continue;
      const left = bars[first].high;
      const right = bars[rim].high;
      if (Math.abs(left - right) / ((left + right) / 2) > 0.08) continue;
      const cup = bars.slice(first + 1, rim);
      const bottom = Math.min(...cup.map((bar) => bar.low));
      const bottomIndex = cup.findIndex((bar) => bar.low === bottom) + first + 1;
      const depth = (Math.min(left, right) - bottom) / Math.min(left, right);
      if (depth < 0.12 || depth > 0.5 || bottomIndex < first + duration * 0.2 || bottomIndex > first + duration * 0.8) continue;
      const lowerThird = bottom + (Math.min(left, right) - bottom) / 3;
      if (cup.filter((bar) => bar.low <= lowerThird).length < duration * 0.15) continue;
      const handle = bars.slice(rim + 1);
      const handleLow = Math.min(...handle.map((bar) => bar.low));
      const handleLowIndex = rim + 1 + handle.findIndex((bar) => bar.low === handleLow);
      if (handleLowIndex - rim < 2 || bars.length - 1 - handleLowIndex < 1) continue;
      if (bars.slice(rim + 1, handleLowIndex + 1).some((bar) => bar.close > right)) continue;
      if (handleLow < bottom + (Math.min(left, right) - bottom) * 0.5 || handleLow >= right * 0.98) continue;
      const result = classify(bars, {
        pattern: 'Cup and handle',
        direction: 'bullish',
        first,
        second: handleLowIndex,
        neckline: right,
        pivots: [[first, 'high', 'Left rim'], [bottomIndex, 'low', 'Cup low'],
          [rim, 'high', 'Right rim'], [handleLowIndex, 'low', 'Handle low']],
        invalidation: handleLow * 0.97
      }, indicators);
      if (result) candidates.push(result);
    }
  }
  return candidates;
}

function headAndShoulders(bars, indicators, kind) {
  const high = kind === 'high';
  const points = pivots(bars, kind);
  const recent = points.filter((point) => bars.length - 1 - point <= 40);
  const candidates = [];
  for (let a = 0; a < points.length - 2; a++) {
    for (let b = a + 1; b < points.length - 1; b++) {
      for (const second of recent) {
        const [first, head] = [points[a], points[b]];
        if (head - first < 5 || second - head < 5) continue;
        const field = high ? 'high' : 'low';
        const [left, middle, right] = [bars[first][field], bars[head][field], bars[second][field]];
        if (Math.abs(left - right) / ((left + right) / 2) > 0.06) continue;
        if (high ? middle < Math.max(left, right) * 1.04 : middle > Math.min(left, right) * 0.96) continue;
        const firstTrough = bars.slice(first + 1, head);
        const secondTrough = bars.slice(head + 1, second);
        const levels = high
          ? [Math.min(...firstTrough.map((bar) => bar.low)), Math.min(...secondTrough.map((bar) => bar.low))]
          : [Math.max(...firstTrough.map((bar) => bar.high)), Math.max(...secondTrough.map((bar) => bar.high))];
        if (Math.abs(levels[0] - levels[1]) / average(levels) > 0.08) continue;
        const neckline = average(levels);
        if (Math.abs(middle - neckline) / middle < 0.08) continue;
        const obscuredHead = firstTrough.some((bar) => high ? bar.high > middle : bar.low < middle)
          || secondTrough.some((bar) => high ? bar.high > middle : bar.low < middle);
        if (obscuredHead) continue;
        const result = classify(bars, {
          pattern: high ? 'Head and shoulders' : 'Inverse head and shoulders',
          direction: high ? 'bearish' : 'bullish',
          first,
          second,
          neckline,
          pivots: [[first, field, 'Left shoulder'],
            [first + 1 + firstTrough.findIndex((bar) => bar[high ? 'low' : 'high'] === levels[0]), high ? 'low' : 'high', 'First neckline swing'],
            [head, field, 'Head'],
            [head + 1 + secondTrough.findIndex((bar) => bar[high ? 'low' : 'high'] === levels[1]), high ? 'low' : 'high', 'Second neckline swing'],
            [second, field, 'Right shoulder']],
          invalidation: high ? middle * 1.03 : middle * 0.97
        }, indicators);
        if (result) candidates.push(result);
      }
    }
  }
  return candidates;
}

function findPatterns(bars, timeframe) {
  const indicators = indicatorSummary(bars);
  const patterns = [
    ...doublePatterns(bars, indicators, 'high'),
    ...doublePatterns(bars, indicators, 'low'),
    ...cupAndHandle(bars, indicators),
    ...headAndShoulders(bars, indicators, 'high'),
    ...headAndShoulders(bars, indicators, 'low')
  ].map((pattern) => ({ ...pattern, timeframe }));
  return patterns;
}

function holdsPatternLevels(pattern, bars) {
  const direction = pattern.direction === 'bullish' ? 1 : -1;
  const afterFormation = bars.filter((bar) => bar.date > pattern.endDate);
  if (afterFormation.some((bar) => direction * (bar.close - pattern.invalidation) < 0)) return false;
  const latestClose = bars.at(-1).close;
  return pattern.confirmationDate ? direction * (latestClose - pattern.trigger) > 0
    : Math.abs(latestClose - pattern.trigger) / pattern.trigger <= 0.1;
}

function weekStart(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

export function weeklyBars(bars, now) {
  const grouped = new Map();
  for (const bar of bars) {
    const week = weekStart(bar.date);
    const existing = grouped.get(week);
    if (!existing) grouped.set(week, { ...bar });
    else {
      existing.date = bar.date;
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    }
  }
  const eastern = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hourCycle: 'h23'
  }).formatToParts(now);
  const get = (type) => eastern.find((part) => part.type === type).value;
  const today = `${get('year')}-${get('month')}-${get('day')}`;
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  const weekCompleted = weekday === 6 || (weekday === 5 && Number(get('hour')) >= 16) || weekday === 0;
  return [...grouped.entries()]
    .filter(([week]) => week < weekStart(today) || (week === weekStart(today) && weekCompleted))
    .map(([, bar]) => bar);
}

function postConfirmationLevel(pattern, bars) {
  if (!pattern.confirmationDate) return null;
  const bullish = pattern.direction === 'bullish';
  const field = bullish ? 'high' : 'low';
  const direction = bullish ? 1 : -1;
  const inPath = (point) => direction * (point.price - pattern.trigger) > 0;
  const structural = pattern.pivots.filter((point) => point.field === field && inPath(point));
  const pivotHistory = bars.filter((bar) => bar.date < pattern.confirmationDate).slice(-252);
  const swings = pivots(pivotHistory, field).map((index) => ({
    date: pivotHistory[index].date, price: rounded(pivotHistory[index][field])
  })).filter(inPath);
  const repeated = swings.filter((point) => swings.some((other) => other !== point
    && Math.abs(other.price / point.price - 1) <= 0.01));
  const sinceConfirmation = bars.filter((bar) => bar.date >= pattern.confirmationDate);
  const latest = sinceConfirmation.at(-1);
  if (!latest) return null;
  const secondBreak = (point) => {
    let testedOn = null;
    for (const bar of sinceConfirmation) {
      if (direction * (bar.close - pattern.trigger) <= 0) return null;
      if (direction * (bar.close - point.price) > 0) {
        if (!testedOn) return null;
        const side = bullish ? 'above' : 'below';
        const type = bullish ? 'resistance' : 'support';
        return {
          testedOn, confirmedOn: bar.date, close: rounded(bar.close),
          reason: `Price first closed ${side} the $${pattern.trigger.toFixed(2)} pattern trigger on ${pattern.confirmationDate}. It tested $${point.price.toFixed(2)} ${type} on ${testedOn} and closed back on the approach side. On ${bar.date}, it closed ${side} that level at $${bar.close.toFixed(2)}.`
        };
      }
      if (!testedOn && direction * (bar[field] - point.price) >= 0
          && direction * (bar.close - point.price) < 0) testedOn = bar.date;
    }
    return null;
  };
  const closestReached = (candidates) => candidates
    .map((point) => {
      const touch = sinceConfirmation.find((bar) => direction * (bar[field] - point.price) >= 0);
      const near = Math.abs(latest.close / point.price - 1) <= 0.01;
      return touch || near ? { point, touch, doubleBreak: secondBreak(point) } : null;
    }).filter(Boolean)
    .sort((a, b) => Number(Boolean(b.doubleBreak)) - Number(Boolean(a.doubleBreak))
      || Math.abs(a.point.price - latest.close) - Math.abs(b.point.price - latest.close))[0];
  const structuralMatch = closestReached(structural);
  const repeatedMatch = structuralMatch?.doubleBreak ? null : closestReached(repeated);
  const match = repeatedMatch?.doubleBreak ? repeatedMatch : structuralMatch || repeatedMatch;
  if (!match) return null;
  const { point, touch } = match;
  return {
    type: bullish ? 'resistance' : 'support',
    price: point.price,
    levelDate: point.date,
    touchedOn: touch?.date || null,
    close: rounded(latest.close),
    closeDate: latest.date,
    closeSide: latest.close > point.price ? 'above' : latest.close < point.price ? 'below' : 'at',
    source: point.label || 'Repeated swing',
    ...(match.doubleBreak ? { doubleBreak: match.doubleBreak } : {})
  };
}

export function analyzeTechnicalPatterns(input, now = new Date(), { sessionDates } = {}) {
  const bars = validateBars(input);
  if (bars.length < 200) {
    return { engineVersion: ENGINE_VERSION, status: 'insufficient_data', barCount: bars.length, minimumBars: 200, patterns: [] };
  }
  const indicators = indicatorSummary(bars);
  const weekly = weeklyBars(bars, now);
  const recentSessions = new Set((sessionDates ?? bars.map((bar) => bar.date)).slice(-4));
  const earliestFormationDate = bars.at(-PATTERN_FORMATION_SESSIONS).date;
  const candidates = [...findPatterns(bars, 'daily'),
    ...(weekly.length >= 50 ? findPatterns(weekly, 'weekly') : [])];
  const patterns = candidates
    .filter((pattern) => pattern.endDate >= earliestFormationDate
      && (!pattern.confirmationDate || recentSessions.has(pattern.confirmationDate))
      && holdsPatternLevels(pattern, bars))
    .sort((a, b) => b.endDate.localeCompare(a.endDate)
      || Number(Boolean(b.confirmationDate)) - Number(Boolean(a.confirmationDate)) || b.score - a.score)
    .slice(0, 1)
    .map((pattern) => ({ ...pattern, levelContext: postConfirmationLevel(pattern, bars) }));
  const expired = patterns.length || !recentSessions.size ? null : candidates
    .filter((pattern) => pattern.confirmationDate && pattern.confirmationDate >= earliestFormationDate
      && holdsPatternLevels(pattern, bars))
    .sort((a, b) => b.confirmationDate.localeCompare(a.confirmationDate) || b.score - a.score)[0];
  return {
    engineVersion: ENGINE_VERSION,
    status: 'ok',
    asOf: bars.at(-1).date,
    barCount: bars.length,
    indicators,
    trends: { month: priceTrend(bars, 1), year: priceTrend(bars, 12) },
    patterns,
    ...(expired ? { expiredConfirmation: {
      pattern: expired.pattern,
      direction: expired.direction,
      endDate: expired.endDate,
      confirmationDate: expired.confirmationDate,
      trigger: expired.trigger,
      formationExpired: expired.endDate < earliestFormationDate,
      confirmationExpired: !recentSessions.has(expired.confirmationDate)
    } } : {})
  };
}

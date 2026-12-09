function toNum(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function round(value, digits = 2) {
  const n = toNum(value);
  if (!Number.isFinite(n)) return null;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

function pullbackLevel(spot, ...levels) {
  const price = round(spot);
  const candidates = levels.map((level) => round(level)).filter((level) => level > 0 && level < price);
  return candidates.length ? Math.max(...candidates) : null;
}

function priceLabel(price) {
  return Number.isFinite(price) ? `$${price.toFixed(2)}` : 'Unavailable';
}

function horizonVerdict(data) {
  const {
    spot,
    ema8,
    ema50,
    ema200,
    rsi,
    gammaFlip,
    maxPain,
    putWall,
    analystTarget,
    yoyGrowth,
    pe,
    industryPe,
    strategicDipTarget
  } = data;

  let short = { verdict: 'HOLD', allocation: '0%', targetZone: 'Neutral' };
  const overbought = Number.isFinite(rsi) && rsi >= 70;
  const oversold = Number.isFinite(rsi) && rsi <= 35;
  const belowFlip = Number.isFinite(spot) && Number.isFinite(gammaFlip) && spot < gammaFlip;
  const uptrendAboveFlip = Number.isFinite(spot) && Number.isFinite(gammaFlip) && spot > gammaFlip
    && Number.isFinite(ema8) && Number.isFinite(ema50) && ema8 > ema50;
  const weakTrend = (Number.isFinite(spot) && Number.isFinite(ema8) && spot < ema8)
    || (Number.isFinite(ema8) && Number.isFinite(ema50) && ema8 < ema50);
  if (oversold && (belowFlip || weakTrend)) {
    short = { verdict: 'WATCH', allocation: 'Wait for a reversal', targetZone: 'Oversold with weak momentum' };
  } else if (belowFlip) {
    short = {
      verdict: 'SELL',
      allocation: 'Reduce Tactical Units',
      targetZone: `Below the estimated gamma pivot at ${priceLabel(gammaFlip)}`
    };
  } else if ((oversold && Number.isFinite(ema8) && spot >= ema8) || uptrendAboveFlip) {
    short = {
      verdict: 'BUY',
      allocation: 'Aggressive Trading Allocation',
      targetZone: Number.isFinite(spot) ? `$${round(spot, 2)}` : 'Current Zone'
    };
  }

  let medium = { verdict: 'HOLD', allocation: 'Maintain Position', targetZone: 'Fair Value' };
  const distanceToMaxPain = Number.isFinite(spot) && Number.isFinite(maxPain) && spot !== 0
    ? ((spot - maxPain) / spot) * 100
    : null;
  if ((Number.isFinite(spot) && Number.isFinite(analystTarget) && spot > analystTarget)
      || (Number.isFinite(distanceToMaxPain) && distanceToMaxPain > 15)) {
    const dipTarget = pullbackLevel(spot, ema50, maxPain, putWall);
    medium = {
      verdict: 'ACCUMULATE ON DIP',
      allocation: 'Wait for Pullback / Staged Entry',
      targetZone: Number.isFinite(dipTarget) ? `Pullback near ${priceLabel(dipTarget)}` : 'No lower entry level identified'
    };
  } else if (Number.isFinite(spot) && Number.isFinite(analystTarget) && spot <= analystTarget * 0.9 && (!Number.isFinite(putWall) || spot > putWall)) {
    medium = Number.isFinite(ema50) && spot >= ema50
      ? { verdict: 'BUY', allocation: 'Core Accumulation', targetZone: `Current quote ${priceLabel(spot)}` }
      : { verdict: 'WATCH', allocation: 'Wait for price stabilization', targetZone: Number.isFinite(ema50)
        ? `Below the 50-day EMA at ${priceLabel(ema50)}` : '50-day EMA unavailable' };
  }

  let long = { verdict: 'HOLD', allocation: 'Core Hold', targetZone: 'Baseline' };
  // Loss-making companies (pe <= 0) have no meaningful multiple; treat as unknown.
  const peOk = Number.isFinite(pe) && pe > 0;
  const hasBenchmark = Number.isFinite(industryPe) && industryPe > 0;
  const fundamentallyElite = Number.isFinite(yoyGrowth) && peOk
    ? (yoyGrowth > 20 && pe <= (hasBenchmark ? industryPe * 1.25 : 30))
    : false;
  if (fundamentallyElite && Number.isFinite(spot) && Number.isFinite(ema200) && spot < ema200 * 0.85) {
    long = { verdict: 'WATCH', allocation: 'Wait for stabilization before adding', targetZone: 'Favorable fundamentals with a weak price trend' };
  } else if (fundamentallyElite && Number.isFinite(spot) && Number.isFinite(ema200) && spot <= ema200 * 1.08) {
    long = {
      verdict: 'BUY',
      allocation: 'Fundamentals screen passed',
      targetZone: `Current quote ${priceLabel(spot)}`
    };
  } else if (fundamentallyElite && Number.isFinite(spot) && Number.isFinite(ema200) && spot > ema200 * 1.15) {
    long = {
      verdict: 'ACCUMULATE ON DIP',
      allocation: 'Dollar-Cost Average',
      targetZone: Number.isFinite(strategicDipTarget) ? `Pullback near ${priceLabel(strategicDipTarget)}` : 'No lower entry level identified'
    };
  } else if (peOk && Number.isFinite(yoyGrowth) && yoyGrowth < 5 && pe > (hasBenchmark ? industryPe * 2 : 50)) {
    long = {
      verdict: 'SELL',
      allocation: 'Structural Underweight',
      targetZone: 'Overvalued Zone'
    };
  }

  short.evidence = `RSI ${round(rsi, 1) ?? 'unavailable'}${overbought ? ' (overbought)' : ''} · Gamma pivot ${priceLabel(gammaFlip)} · 8-day EMA ${priceLabel(ema8)} · 50-day EMA ${priceLabel(ema50)}`;
  medium.evidence = `Analyst target ${priceLabel(analystTarget)} · Options max pain ${priceLabel(maxPain)} · Put wall ${priceLabel(putWall)}`;
  long.evidence = `Revenue growth ${Number.isFinite(yoyGrowth) ? round(yoyGrowth, 1) + '%' : 'unavailable'} · Forward P/E ${peOk ? round(pe) : 'unavailable'} · Benchmark forward P/E ${hasBenchmark ? round(industryPe) : 'unavailable'} · 200-day EMA ${priceLabel(ema200)}`;
  const summaryReason = `Short-term momentum is ${short.verdict.toLowerCase()}, medium-term valuation is ${medium.verdict.toLowerCase()}, and the long-term view is ${long.verdict.toLowerCase()}. The entry guidance below uses the long-term view when All is selected.`;
  return { short, medium, long, summaryReason };
}

function pickOverallFromHorizon(horizon, timeline) {
  if (horizon === 'short') return `SHORT-TERM: ${timeline.short.verdict}`;
  if (horizon === 'medium') return `MEDIUM-TERM: ${timeline.medium.verdict}`;
  if (horizon === 'long') return `LONG-TERM: ${timeline.long.verdict}`;

  const longVerdict = timeline.long.verdict;
  const shortVerdict = timeline.short.verdict;
  if (longVerdict === 'BUY' && shortVerdict === 'SELL') return 'TACTICAL SPLIT (TRIM SHORT-TERM, BUY LONG-TERM)';
  if (longVerdict === 'SELL') return 'DEFENSIVE (LONG-TERM RISK)';
  if (longVerdict === 'BUY') return 'LONG-TERM BUY BIAS';
  if (longVerdict === 'WATCH') return 'LONG-TERM WATCH';
  return 'BALANCED HOLD';
}

export function buildInvestorRecommendationScorecard(input) {
  const horizonRaw = String(input?.horizon || 'all').toLowerCase();
  const horizon = ['short', 'medium', 'long', 'all'].includes(horizonRaw) ? horizonRaw : 'all';

  const spot = toNum(input?.spotPrice);
  const analystTarget = toNum(input?.streetTargetPrice);
  const ema8 = toNum(input?.ema8);
  const ema50 = toNum(input?.fiftyDayEma);
  const ema200 = toNum(input?.two00DayEma);
  const rsi = toNum(input?.rsi14);
  const putWall = toNum(input?.putWall);
  const gammaFlip = toNum(input?.gammaFlip);
  const maxPain = toNum(input?.maxPain);
  const pe = toNum(input?.peRatio);
  const industryPe = toNum(input?.industryPeAvg);
  const yoyGrowth = toNum(input?.yoyRevGrowth);

  const strategicDipTarget = pullbackLevel(spot, ema50, ema200, putWall, maxPain);

  const timeline = horizonVerdict({
    spot,
    ema8,
    ema50,
    ema200,
    rsi,
    gammaFlip,
    maxPain,
    putWall,
    analystTarget,
    yoyGrowth,
    pe,
    industryPe,
    strategicDipTarget
  });

  const selected = timeline[horizon === 'all' ? 'long' : horizon];
  let entryGuidance = 'Wait for a clearer entry signal.';
  if (!Number.isFinite(spot) || spot <= 0) {
    entryGuidance = 'A current quote is unavailable. Reassess entry when price data returns.';
  } else if (selected.verdict === 'BUY') {
    entryGuidance = `The buy signal applies near the current quote of ${priceLabel(spot)}.`;
  } else if (selected.verdict === 'ACCUMULATE ON DIP') {
    const level = horizon === 'medium' ? pullbackLevel(spot, ema50, maxPain, putWall) : strategicDipTarget;
    entryGuidance = Number.isFinite(level)
      ? `Watch for a pullback toward ${priceLabel(level)} from ${priceLabel(spot)}.`
      : `No lower entry level was identified below ${priceLabel(spot)}. Wait for a clearer setup.`;
  } else if (selected.verdict === 'WATCH') {
    entryGuidance = selected.allocation + '. ' + selected.targetZone + '.';
  } else if (selected.verdict === 'SELL') {
    entryGuidance = 'The selected horizon favors reducing exposure. Wait for the signal to improve before adding.';
  }

  const overallVerdict = pickOverallFromHorizon(horizon, timeline);
  const reason = horizon === 'all'
    ? timeline.summaryReason
    : (horizon === 'short' ? `Short-term ${timeline.short.verdict}: ${timeline.short.allocation}. Target zone ${timeline.short.targetZone}.`
      : horizon === 'medium' ? `Medium-term ${timeline.medium.verdict}: ${timeline.medium.allocation}. Target zone ${timeline.medium.targetZone}.`
        : `Long-term ${timeline.long.verdict}: ${timeline.long.allocation}. Target zone ${timeline.long.targetZone}.`);

  const coverageInputs = [spot, analystTarget, ema8, ema50, ema200, rsi, putWall, gammaFlip, maxPain, pe, industryPe, yoyGrowth];
  const dataCoverage = round(coverageInputs.filter((v) => Number.isFinite(v)).length / coverageInputs.length, 2);

  const pctToTarget = (Number.isFinite(spot) && Number.isFinite(analystTarget) && spot !== 0)
    ? round(((analystTarget - spot) / spot) * 100, 1)
    : null;

  return {
    track: 'INVESTOR',
    horizon,
    overallVerdict,
    reason: dataCoverage < 0.6 ? `${reason} (Limited data: ${Math.round(dataCoverage * 100)}% of inputs available, treat with caution.)` : reason,
    dataCoverage,
    metrics: {
      spotPrice: round(spot, 2),
      targetPrice: round(analystTarget, 2),
      strategicDipTarget,
      peRatio: round(pe, 2),
      industryPe: round(industryPe, 2),
      yoyRevenueGrowthPct: round(yoyGrowth, 1),
      rsi14: round(rsi, 1),
      shortTermTarget: pullbackLevel(spot, ema8),
      mediumTermAnchor: pullbackLevel(spot, ema50, maxPain, putWall),
      ema50: round(ema50, 2),
      ema200: round(ema200, 2),
      putWall: round(putWall, 2),
      gammaFlip: round(gammaFlip, 2),
      maxPain: round(maxPain, 2),
      pctToTarget
    },
    timeline: {
      short: timeline.short,
      medium: timeline.medium,
      long: timeline.long
    },
    portfolioGuidance: {
      currentHolders: selected.allocation,
      sideLineCapital: entryGuidance
    }
  };
}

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

function calculateIVRank(currentIV, historicalIVs) {
  const current = toNum(currentIV);
  const hist = Array.isArray(historicalIVs)
    ? historicalIVs.map(toNum).filter((v) => Number.isFinite(v))
    : [];
  if (!Number.isFinite(current) || hist.length === 0) return null;
  const minIV = Math.min(...hist);
  const maxIV = Math.max(...hist);
  if (!Number.isFinite(minIV) || !Number.isFinite(maxIV)) return null;
  if (maxIV === minIV) return 50;
  const rank = ((current - minIV) / (maxIV - minIV)) * 100;
  return Math.max(0, Math.min(100, round(rank, 1)));
}

function selectStructuralChain(chain, spotPrice) {
  const list = Array.isArray(chain) ? chain : [];
  const spot = toNum(spotPrice);
  if (!Number.isFinite(spot) || spot <= 0) return list;

  // Anchor structural levels to strikes near spot so deep-tail strikes do
  // not dominate max-pain/wall calculations.
  const nearSpot = list.filter((c) => {
    const strike = toNum(c?.strike);
    if (!Number.isFinite(strike)) return false;
    if (strike < spot * 0.8 || strike > spot * 1.2) return false;
    return true;
  });

  // Fall back to the original chain if the filtered universe is too small.
  const base = nearSpot.length >= 12 ? nearSpot : list;
  return focusFrontLiquidExpiry(base);
}

// Max pain and OI walls are defined per expiration. Mixing 10 expiries (7-90 DTE)
// blends unrelated pinning forces, so anchor on the first expiry with real open interest.
function focusFrontLiquidExpiry(chain) {
  const byExp = new Map();
  for (const c of chain) {
    const exp = c?.expiration || c?.expirationDate;
    if (!exp) continue;
    const oi = Math.max(0, toNum(c.openInterest) || 0);
    byExp.set(exp, (byExp.get(exp) || 0) + oi);
  }
  if (byExp.size <= 1) return chain;
  const exps = Array.from(byExp.keys()).sort();
  const maxOI = Math.max(...byExp.values());
  const threshold = Math.max(500, maxOI * 0.15);
  const front = exps.find((e) => byExp.get(e) >= threshold);
  if (!front) return chain;
  const subset = chain.filter((c) => (c?.expiration || c?.expirationDate) === front);
  return subset.length >= 12 ? subset : chain;
}

function calculateMaxPain(chain) {
  const strikes = Array.from(new Set(chain.map((c) => toNum(c.strike)).filter((v) => Number.isFinite(v)))).sort((a, b) => a - b);
  if (strikes.length === 0) return null;

  let bestStrike = strikes[0];
  let minPain = Number.POSITIVE_INFINITY;

  for (const testStrike of strikes) {
    let pain = 0;
    for (const contract of chain) {
      const strike = toNum(contract.strike);
      const oi = Math.max(0, toNum(contract.openInterest) || 0);
      if (!Number.isFinite(strike) || oi <= 0) continue;
      if (String(contract.type).toLowerCase() === 'call') {
        pain += Math.max(0, testStrike - strike) * oi;
      } else {
        pain += Math.max(0, strike - testStrike) * oi;
      }
    }
    if (pain < minPain) {
      minPain = pain;
      bestStrike = testStrike;
    }
  }

  return round(bestStrike, 2);
}

function findWalls(chain, spotPrice) {
  const spot = toNum(spotPrice);
  let bestCall = null;
  let bestPut = null;

  for (const c of chain) {
    const strike = toNum(c.strike);
    const oi = Math.max(0, toNum(c.openInterest) || 0);
    if (!Number.isFinite(strike)) continue;

    if (String(c.type).toLowerCase() === 'call') {
      // Call Wall must be at or above spot (true overhead ceiling)
      if (Number.isFinite(spot) && strike < spot) continue;
      if (!bestCall || oi > bestCall.oi) bestCall = { strike, oi };
    } else {
      // Put Wall must be at or below spot (true downside floor)
      if (Number.isFinite(spot) && strike > spot) continue;
      if (!bestPut || oi > bestPut.oi) bestPut = { strike, oi };
    }
  }

  return {
    callWall: bestCall ? round(bestCall.strike, 2) : null,
    putWall: bestPut ? round(bestPut.strike, 2) : null
  };
}

function bsGamma(spot, strike, iv, years) {
  if (!(spot > 0) || !(strike > 0) || !(iv > 0) || !(years > 0)) return 0;
  const sd = iv * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * iv * iv * years) / sd;
  const pdf = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI);
  return pdf / (spot * sd);
}

// Zero-gamma level: the underlying price at which aggregate dealer gamma exposure
// (calls +, puts -, standard dealer-long-calls / short-puts convention) changes sign.
// Gamma is Black-Scholes per contract (per-contract IV and time to expiry), re-evaluated
// on a grid of hypothetical spot prices, so it is a genuine gamma crossing rather than
// an OI x IV proxy.
function estimateGammaFlip(chain, spotPrice) {
  const spot = toNum(spotPrice);
  const usable = (Array.isArray(chain) ? chain : [])
    .map((c) => {
      const strike = toNum(c.strike);
      const oi = Math.max(0, toNum(c.openInterest) || 0);
      if (!Number.isFinite(strike) || strike <= 0 || oi <= 0) return null;
      const rawIv = toNum(c.impliedVolatility);
      const iv = Number.isFinite(rawIv) && rawIv >= 0.05 && rawIv <= 3 ? rawIv : 0.3;
      const dte = daysToExpiration(c.expiration || c.expirationDate);
      const years = Math.max(Number.isFinite(dte) ? dte : 30, 0.5) / 365;
      return { strike, oi, iv, years, sign: String(c.type).toLowerCase() === 'call' ? 1 : -1 };
    })
    .filter(Boolean);

  if (!Number.isFinite(spot) || spot <= 0) {
    if (!usable.length) return null;
    const strikes = usable.map((u) => u.strike).sort((a, b) => a - b);
    return round(strikes[Math.floor(strikes.length / 2)], 2);
  }
  if (usable.length === 0) return round(spot, 2);

  const netGexAt = (price) => {
    let total = 0;
    for (const u of usable) total += u.sign * u.oi * bsGamma(price, u.strike, u.iv, u.years) * price * price;
    return total;
  };

  const steps = 100;
  const lo = spot * 0.75;
  const hi = spot * 1.25;
  let best = null; // crossing closest to spot
  let prevP = lo;
  let prevV = netGexAt(lo);
  for (let i = 0; i <= steps; i += 1) {
    const price = lo + ((hi - lo) * i) / steps;
    const v = i === 0 ? prevV : netGexAt(price);
    if (i > 0 && prevV !== v && ((prevV < 0 && v >= 0) || (prevV > 0 && v <= 0))) {
      const cross = prevP + ((0 - prevV) / (v - prevV)) * (price - prevP);
      if (!best || Math.abs(cross - spot) < Math.abs(best - spot)) best = cross;
    }
    prevP = price;
    prevV = v;
  }
  if (best != null) return round(best, 2);
  // No crossing inside +/-25%: aggregate gamma keeps one sign over the whole range.
  // Positive at spot -> the flip is below the range (spot sits above it); negative -> above.
  return round(netGexAt(spot) >= 0 ? lo : hi, 2);
}

function rollingRealizedVolatility(closes, lookback = 20) {
  const vals = Array.isArray(closes) ? closes.map(toNum).filter((v) => Number.isFinite(v) && v > 0) : [];
  if (vals.length < lookback + 1) return [];

  const returns = [];
  for (let i = 1; i < vals.length; i += 1) {
    returns.push(Math.log(vals[i] / vals[i - 1]));
  }

  const out = [];
  for (let i = lookback; i <= returns.length; i += 1) {
    const window = returns.slice(i - lookback, i);
    const mean = window.reduce((sum, v) => sum + v, 0) / window.length;
    const variance = window.reduce((sum, v) => sum + (v - mean) ** 2, 0) / window.length;
    const dailyStd = Math.sqrt(variance);
    out.push(dailyStd * Math.sqrt(252));
  }
  return out.filter((v) => Number.isFinite(v));
}

function clampScore(v) {
  if (!Number.isFinite(v)) return 50;
  return Math.max(0, Math.min(100, round(v, 0)));
}

function percentDistance(a, b) {
  const x = toNum(a);
  const y = toNum(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x === 0) return null;
  return Math.abs((x - y) / x) * 100;
}

function structuralDislocationState({ spotPrice, maxPain, callWall, putWall }) {
  const spot = toNum(spotPrice);
  const pain = toNum(maxPain);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);

  const distanceToPainPct = percentDistance(spot, pain);
  const spanPct = Number.isFinite(spot) && Number.isFinite(cWall) && Number.isFinite(pWall) && spot !== 0
    ? ((cWall - pWall) / spot) * 100
    : null;
  const aboveCallWallPct = Number.isFinite(spot) && Number.isFinite(cWall) && spot !== 0
    ? ((spot - cWall) / spot) * 100
    : null;
  const belowPutWallPct = Number.isFinite(spot) && Number.isFinite(pWall) && spot !== 0
    ? ((pWall - spot) / spot) * 100
    : null;
  const callWallProximityPct = Number.isFinite(spot) && Number.isFinite(cWall) && spot !== 0
    ? ((cWall - spot) / spot) * 100
    : null;
  const putWallProximityPct = Number.isFinite(spot) && Number.isFinite(pWall) && spot !== 0
    ? ((spot - pWall) / spot) * 100
    : null;

  const isDislocated = (Number.isFinite(distanceToPainPct) && distanceToPainPct > 15)
    || (Number.isFinite(spanPct) && spanPct > 30)
    || (Number.isFinite(aboveCallWallPct) && aboveCallWallPct > 0)
    || (Number.isFinite(belowPutWallPct) && belowPutWallPct > 0)
    || (Number.isFinite(callWallProximityPct) && callWallProximityPct < 1)
    || (Number.isFinite(putWallProximityPct) && putWallProximityPct < 1);

  return {
    isDislocated,
    distanceToPainPct: round(distanceToPainPct, 2),
    spanPct: round(spanPct, 2)
  };
}

function triadVerdict({ spotPrice, gammaFlip, maxPain, callWall, putWall, flow }) {
  const spot = toNum(spotPrice);
  const flip = toNum(gammaFlip);
  const pain = toNum(maxPain);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);

  let bull = 0;
  let bear = 0;

  if (Number.isFinite(spot) && Number.isFinite(flip)) {
    if (spot >= flip) bull += 1;
    else bear += 1;
  }

  if (Number.isFinite(spot) && Number.isFinite(pain)) {
    if (spot <= pain) bull += 1;
    else bear += 1;
  }

  if (Number.isFinite(cWall) && Number.isFinite(spot) && cWall > spot) bull += 0.5;
  if (Number.isFinite(pWall) && Number.isFinite(spot) && pWall < spot) bear += 0.5;

  if (flow.callPutVolumeRatio != null) {
    if (flow.callPutVolumeRatio > 1.15) bull += 1;
    if (flow.callPutVolumeRatio < 0.85) bear += 1;
  }

  if (flow.netVolumeBias != null) {
    if (flow.netVolumeBias > 0) bull += 0.5;
    if (flow.netVolumeBias < 0) bear += 0.5;
  }

  // When spot is tightly pinned between key market-maker gravity levels,
  // directional triad should defer to a neutral/range regime.
  const pinnedToPain = Number.isFinite(spot) && Number.isFinite(pain) && spot !== 0
    ? Math.abs((spot - pain) / spot) * 100 <= 2
    : false;
  const pinnedToFlip = Number.isFinite(spot) && Number.isFinite(flip) && spot !== 0
    ? Math.abs((spot - flip) / spot) * 100 <= 2
    : false;
  if (pinnedToPain && pinnedToFlip) {
    return { verdict: 'Neutral', confidence: 78 };
  }

  const edge = Math.abs(bull - bear);
  const confidence = clampScore(50 + edge * 20);
  if (bull - bear >= 0.75) return { verdict: 'Bullish', confidence };
  if (bear - bull >= 0.75) return { verdict: 'Bearish', confidence };
  return { verdict: 'Neutral', confidence };
}

function isSpotNearMaxPain(spotPrice, maxPain, cushionPercent = 5) {
  const spot = toNum(spotPrice);
  const pain = toNum(maxPain);
  if (!Number.isFinite(spot) || !Number.isFinite(pain) || spot === 0) return false;
  const distancePct = Math.abs((spot - pain) / spot) * 100;
  return distancePct <= cushionPercent;
}

const CREDIT_VOL_RATIO = 1.2;
const DEBIT_VOL_RATIO = 1.05;

function advancedVerdict({ spotPrice, gammaFlip, maxPain, callWall, putWall, volatilityRatio, velocityScore, regimeScore }) {
  const spot = toNum(spotPrice);
  const flip = toNum(gammaFlip);
  const pain = toNum(maxPain);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);
  const dislocation = structuralDislocationState({ spotPrice, maxPain, callWall, putWall });
  if (!Number.isFinite(spot) || spot <= 0) {
    return { outlook: 'Unavailable', overallVerdict: 'NO TRADE', verdictReason: 'The underlying quote is unavailable.' };
  }

  const abovePivot = Number.isFinite(flip) && spot > flip;
  const belowPivot = Number.isFinite(flip) && spot < flip;
  const pivotGap = Number.isFinite(flip) ? Math.abs(spot - flip) / spot : 0;
  const bullish = abovePivot && (dislocation.isDislocated || (pivotGap > 0.05 && velocityScore > 70 && regimeScore > 60));
  const bearish = belowPivot && (dislocation.isDislocated || (pivotGap > 0.05 && velocityScore < 40 && regimeScore < 40));
  const neutral = !bullish && !bearish && !dislocation.isDislocated
    && Number.isFinite(pWall) && Number.isFinite(cWall) && pWall < spot && cWall > spot
    && isSpotNearMaxPain(spot, pain, 5);
  const outlook = bullish ? 'Bullish' : bearish ? 'Bearish' : neutral ? 'Range-bound' : 'Mixed';
  const structure = bullish || bearish
    ? `Spot is ${bullish ? 'above' : 'below'} the estimated gamma pivot at $${flip.toFixed(2)}.`
    : neutral ? `Spot is near max pain at $${pain.toFixed(2)} and between the two options walls.`
      : 'The model found no clear directional or range setup.';

  let overallVerdict = 'NO TRADE';
  let premiumReason = '';
  if (!Number.isFinite(volatilityRatio)) {
    premiumReason = 'There is insufficient data to compare near-the-money option IV with recent realized volatility.';
  } else {
    const comparison = `Near-the-money option IV is ${volatilityRatio.toFixed(2)}× recent 20-day realized volatility.`;
    if (volatilityRatio >= CREDIT_VOL_RATIO && (bullish || bearish || neutral)) {
      overallVerdict = bullish ? 'BULLISH (SELL PUT SPREADS)' : bearish ? 'BEARISH (SELL CALL SPREADS)' : 'NEUTRAL (IRON CONDORS)';
    } else if (volatilityRatio <= DEBIT_VOL_RATIO && (bullish || bearish)) {
      overallVerdict = bullish ? 'BULLISH (BUY CALLS)' : 'BEARISH (BUY PUTS)';
    }
    premiumReason = overallVerdict === 'NO TRADE' && outlook !== 'Mixed'
      ? comparison + ' The comparison does not meet the strategy threshold for this outlook.'
      : comparison;
  }

  return { outlook, overallVerdict, verdictReason: structure + ' ' + premiumReason };
}

function buildFlowTells(chain) {
  let callVolume = 0;
  let putVolume = 0;
  let callOI = 0;
  let putOI = 0;
  const unusual = [];

  for (const c of chain) {
    const type = String(c.type).toLowerCase();
    const volume = Math.max(0, toNum(c.volume) || 0);
    const oi = Math.max(0, toNum(c.openInterest) || 0);
    const ratio = oi > 0 ? volume / oi : (volume > 0 ? 999 : 0);

    if (type === 'call') {
      callVolume += volume;
      callOI += oi;
    } else {
      putVolume += volume;
      putOI += oi;
    }

    if (volume >= 100 && ratio >= 0.5) {
      unusual.push({
        type,
        strike: toNum(c.strike),
        expiration: c.expiration || c.expirationDate || null,
        volume,
        openInterest: oi,
        volumeOiRatio: round(ratio, 2)
      });
    }
  }

  unusual.sort((a, b) => (b.volumeOiRatio || 0) - (a.volumeOiRatio || 0));

  const callPutVolumeRatio = putVolume > 0 ? callVolume / putVolume : (callVolume > 0 ? null : 1);
  const rawPutCallOIRatio = callOI > 0 ? putOI / callOI : null;
  const putCallOIRatio = (() => {
    // Guardrail for stale/incomplete chain snapshots that produce pathological denominator values.
    if (!Number.isFinite(rawPutCallOIRatio)) return null;
    if (callOI < 100) return null;
    if (rawPutCallOIRatio > 20) return null;
    return rawPutCallOIRatio;
  })();
  const totalVolume = callVolume + putVolume;

  return {
    callVolume: round(callVolume, 0),
    putVolume: round(putVolume, 0),
    callOpenInterest: round(callOI, 0),
    putOpenInterest: round(putOI, 0),
    callPutVolumeRatio: callPutVolumeRatio == null ? null : round(callPutVolumeRatio, 2),
    putCallOIRatio: putCallOIRatio == null ? null : round(putCallOIRatio, 2),
    netVolumeBias: totalVolume > 0 ? round((callVolume - putVolume) / totalVolume, 3) : null,
    unusualContracts: unusual.slice(0, 5)
  };
}

function scoreEngine({ spotPrice, gammaFlip, maxPain, callWall, putWall, ivRank, flow, chain }) {
  const spot = toNum(spotPrice);
  const flip = toNum(gammaFlip);
  const pain = toNum(maxPain);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);

  const distanceToPainPct = Number.isFinite(spot) && Number.isFinite(pain) && spot !== 0
    ? Math.abs((spot - pain) / spot) * 100
    : null;
  const distanceToFlipPct = Number.isFinite(spot) && Number.isFinite(flip) && spot !== 0
    ? Math.abs((spot - flip) / spot) * 100
    : null;

  let velocity = 50;
  if (Number.isFinite(spot) && Number.isFinite(flip)) velocity += spot >= flip ? 20 : -20;
  if (flow.callPutVolumeRatio != null) velocity += (flow.callPutVolumeRatio - 1) * 18;
  if (Number.isFinite(cWall) && Number.isFinite(spot) && cWall > spot) velocity += 10;
  if (Number.isFinite(pWall) && Number.isFinite(spot) && pWall > spot) velocity -= 8;

  let reversion = 50;
  if (Number.isFinite(distanceToPainPct)) {
    reversion += distanceToPainPct <= 2 ? 25 : distanceToPainPct <= 5 ? 10 : -10;
  }

  let volatility = 50;
  if (ivRank != null) {
    if (ivRank <= 30) volatility = 75;
    else if (ivRank <= 60) volatility = 62;
    else if (ivRank <= 80) volatility = 45;
    else volatility = 30;
  }

  const liquidContracts = chain.filter((c) => (toNum(c.openInterest) || 0) >= 100 && (toNum(c.volume) || 0) >= 10).length;
  const liquidity = clampScore(30 + liquidContracts * 4);

  const regime = clampScore((clampScore(velocity) * 0.35) + (clampScore(reversion) * 0.25) + (clampScore(volatility) * 0.2) + (liquidity * 0.2));

  return {
    velocity: clampScore(velocity),
    reversion: clampScore(reversion),
    volatility: clampScore(volatility),
    liquidity,
    regime,
    distanceToMaxPainPct: round(distanceToPainPct, 2),
    distanceToGammaFlipPct: round(distanceToFlipPct, 2)
  };
}

function scoreRecommendation(contract, target, side, positionIntent = 'long') {
  const strike = toNum(contract.strike);
  const volume = Math.max(0, toNum(contract.volume) || 0);
  const oi = Math.max(0, toNum(contract.openInterest) || 0);
  const spread = (() => {
    const bid = toNum(contract.bid);
    const ask = toNum(contract.ask);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || ask <= 0) return 0.15;
    return Math.max(0, (ask - bid) / ask);
  })();

  const strikePenalty = Number.isFinite(strike) && Number.isFinite(target) ? Math.abs(strike - target) : 0;
  const liquidityScore = Math.min(70, (Math.log10(1 + oi) * 16) + (Math.log10(1 + volume) * 18));
  const spreadScore = Math.max(0, 20 - spread * 50);
  const sideBias = side === 'call' ? 5 : 3;
  const strikeWeight = positionIntent === 'short' ? 1.35 : 0.7;

  return round(liquidityScore + spreadScore + sideBias - strikePenalty * strikeWeight, 2);
}

function normalCdf(x) {
  // Abramowitz-Stegun approximation for standard normal CDF.
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x >= 0 ? 1 - p : p;
}

function estimateChanceOfProfit(contract, spotPrice, positionIntent = 'long') {
  const delta = toNum(contract?.delta);
  const strike = toNum(contract?.strike);
  const spot = toNum(spotPrice);
  const type = String(contract?.type || '').toLowerCase();
  const dte = daysToExpiration(contract?.expiration || contract?.expirationDate);
  const iv = Math.max(0.05, toNum(contract?.impliedVolatility) || 0.6);
  const t = Number.isFinite(dte) ? Math.max(dte, 1) / 365 : (30 / 365);
  const bid = toNum(contract?.bid);
  const ask = toNum(contract?.ask);
  const last = toNum(contract?.lastPrice ?? contract?.last);
  const premium = Number.isFinite(last) && last > 0
    ? last
    : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null);

  let absDelta = Number.isFinite(delta) ? Math.abs(delta) : null;
  if (!Number.isFinite(absDelta)
      && Number.isFinite(strike)
      && Number.isFinite(spot)
      && spot > 0
      && strike > 0
      && Number.isFinite(t)
      && t > 0) {
    const sigmaSqrtT = iv * Math.sqrt(t);
    if (sigmaSqrtT > 0) {
      const d1 = (Math.log(spot / strike) + (0.5 * iv * iv * t)) / sigmaSqrtT;
      if (type === 'call') absDelta = normalCdf(d1);
      if (type === 'put') absDelta = normalCdf(-d1);
    }
  }

  let longChance = Number.isFinite(absDelta) ? Math.round(absDelta * 100) : null;

  // For long options, adjust delta-based probability by breakeven distance.
  if (positionIntent === 'long' && Number.isFinite(longChance)) {
    if (Number.isFinite(strike) && Number.isFinite(spot) && Number.isFinite(premium) && premium > 0) {
      const breakeven = type === 'call'
        ? (strike + premium)
        : type === 'put'
          ? (strike - premium)
          : null;
      const needsMove = type === 'call'
        ? (Number.isFinite(breakeven) && breakeven > spot)
        : type === 'put'
          ? (Number.isFinite(breakeven) && breakeven < spot)
          : false;
      if (needsMove) longChance = Math.round(longChance * 0.8);
    }
  }

  // Final fallback when both delta and inferred delta are unavailable.
  if (!Number.isFinite(longChance)
      && Number.isFinite(strike)
      && Number.isFinite(spot)
      && spot > 0
      && strike > 0
      && Number.isFinite(t)
      && t > 0) {
    const sigmaSqrtT = iv * Math.sqrt(t);
    if (sigmaSqrtT > 0) {
      const d2 = (Math.log(spot / strike) - (0.5 * iv * iv * t)) / sigmaSqrtT;
      const callItmProb = normalCdf(d2);
      const putItmProb = normalCdf(-d2);
      if (type === 'call') longChance = Math.round(callItmProb * 100);
      if (type === 'put') longChance = Math.round(putItmProb * 100);
    }
  }

  if (!Number.isFinite(longChance)) longChance = 50;

  if (positionIntent === 'long') {
    longChance = Math.max(15, Math.min(55, Math.round(longChance)));
  }

  let chance = positionIntent === 'short' ? (100 - longChance) : longChance;

  // Longer-dated short premium has more time to be tested; apply a small term-risk penalty.
  if (positionIntent === 'short') {
    const shortDte = daysToExpiration(contract?.expiration || contract?.expirationDate);
    if (Number.isFinite(shortDte)) {
      const dtePenalty = Math.min(12, Math.sqrt(Math.max(shortDte, 1) / 7) * 3);
      chance -= dtePenalty;
    }
  }

  const maxCap = positionIntent === 'short' ? 98 : 55;
  const minCap = positionIntent === 'short' ? 5 : 15;
  return Math.max(minCap, Math.min(maxCap, Math.round(chance)));
}

function buildTradeSelectionProfile({ overallVerdict, spotPrice, maxPain, gammaFlip, callWall, putWall, riskMode = 'balanced' }) {
  const spot = toNum(spotPrice);
  const pain = toNum(maxPain);
  const flip = toNum(gammaFlip);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);

  const profile = {
    targetType: null,
    minDte: 7,
    maxDte: 45,
    minVolume: 1,
    minOpenInterest: 10,
    minPremium: null,
    minChanceOfProfit: null,
    positionIntent: 'long',
    strikeMatch: () => true,
    targetPrice: Number.isFinite(spot) ? spot : null
  };

  const mode = ['conservative', 'balanced', 'aggressive'].includes(String(riskMode || '').toLowerCase())
    ? String(riskMode).toLowerCase()
    : 'balanced';

  if (overallVerdict === 'BULLISH (BUY CALLS)') {
    profile.targetType = 'call';
    profile.positionIntent = 'long';
    profile.minDte = 7;
    profile.maxDte = 60;
    const lower = Number.isFinite(spot)
      ? (spot + (mode === 'conservative' ? -4 : mode === 'aggressive' ? -12 : -8))
      : (Number.isFinite(pain) ? pain * 0.98 : Number.NEGATIVE_INFINITY);
    const wallUpper = Number.isFinite(cWall)
      ? (cWall + (mode === 'aggressive' ? 5 : 0))
      : Number.POSITIVE_INFINITY;
    const spotUpper = Number.isFinite(spot)
      ? (spot + (mode === 'conservative' ? 8 : mode === 'aggressive' ? 16 : 12))
      : Number.POSITIVE_INFINITY;
    const upper = Math.min(wallUpper, spotUpper);
    profile.strikeMatch = (strike) => Number.isFinite(strike) && strike >= lower && strike <= upper;
    profile.minChanceOfProfit = mode === 'conservative' ? 35 : mode === 'aggressive' ? 15 : 25;
    profile.targetPrice = [cWall, pain, flip, spot].find((v) => Number.isFinite(v)) || null;
  } else if (overallVerdict === 'BEARISH (BUY PUTS)') {
    profile.targetType = 'put';
    profile.positionIntent = 'long';
    profile.minDte = 7;
    profile.maxDte = 60;
    const upper = Number.isFinite(pain) ? pain * 1.02 : Number.POSITIVE_INFINITY;
    const lower = Number.isFinite(pWall) ? pWall * 0.95 : Number.NEGATIVE_INFINITY;
    profile.strikeMatch = (strike) => Number.isFinite(strike) && strike >= lower && strike <= upper;
    profile.targetPrice = [pWall, pain, flip, spot].find((v) => Number.isFinite(v)) || null;
  } else if (overallVerdict === 'BULLISH (SELL PUT SPREADS)') {
    profile.targetType = 'put';
    profile.positionIntent = 'short';
    profile.minDte = 7;
    profile.maxDte = 45;
    // Mode-aware sweet-spot targeting between put wall and max pain.
    const lower = Number.isFinite(pWall) ? pWall : (Number.isFinite(spot) ? spot * 0.75 : Number.NEGATIVE_INFINITY);
    const painCeil = Number.isFinite(pain)
      ? pain
      : (Number.isFinite(spot) ? spot * 0.9 : Number.POSITIVE_INFINITY);
    const conservativeUpper = Number.isFinite(lower) ? (lower + 10) : painCeil;
    const aggressiveUpper = Number.isFinite(painCeil)
      ? (painCeil + 8)
      : (Number.isFinite(spot) ? spot * 0.95 : Number.POSITIVE_INFINITY);
    const upper = mode === 'conservative'
      ? Math.min(painCeil, conservativeUpper)
      : mode === 'aggressive'
        ? Math.max(lower, aggressiveUpper)
        : Math.max(lower, painCeil);
    profile.strikeMatch = (strike) => Number.isFinite(strike) && strike >= lower && strike <= upper;
    profile.targetPrice = mode === 'conservative'
      ? (Number.isFinite(lower) ? lower : [pWall, pain, flip, spot].find((v) => Number.isFinite(v)) || null)
      : Number.isFinite(pain)
        ? pain
        : [pWall, flip, spot].find((v) => Number.isFinite(v)) || null;
    profile.minPremium = mode === 'conservative' ? 0.25 : mode === 'aggressive' ? 0.35 : 0.5;
  } else if (overallVerdict === 'BEARISH (SELL CALL SPREADS)') {
    profile.targetType = 'call';
    profile.positionIntent = 'short';
    profile.minDte = 7;
    profile.maxDte = 45;
    const lower = Number.isFinite(cWall) ? cWall : (Number.isFinite(spot) ? spot * 1.05 : Number.NEGATIVE_INFINITY);
    const upper = Number.isFinite(cWall) ? (cWall + 15) : (Number.isFinite(lower) ? lower * 1.1 : Number.POSITIVE_INFINITY);
    profile.strikeMatch = (strike) => Number.isFinite(strike) && strike >= lower && strike <= upper;
    profile.targetPrice = Number.isFinite(cWall) ? cWall : [pain, flip, spot].find((v) => Number.isFinite(v)) || null;
  } else if (overallVerdict === 'NEUTRAL (IRON CONDORS)') {
    profile.targetType = null;
    profile.positionIntent = 'short';
    profile.minDte = 14;
    profile.maxDte = 45;
    const putUpper = Number.isFinite(pWall)
      ? Math.min(pWall, Number.isFinite(spot) ? spot * 0.995 : pWall)
      : (Number.isFinite(spot) ? spot * 0.97 : Number.POSITIVE_INFINITY);
    const putLower = Number.isFinite(pWall)
      ? Math.max(
        Number.isFinite(spot) ? spot * 0.75 : Number.NEGATIVE_INFINITY,
        pWall - ((Number.isFinite(spot) ? Math.max(10, spot * 0.08) : 10))
      )
      : (Number.isFinite(spot) ? spot * 0.8 : Number.NEGATIVE_INFINITY);
    const callLower = Number.isFinite(cWall)
      ? Math.max(cWall, Number.isFinite(spot) ? spot * 1.005 : cWall)
      : (Number.isFinite(spot) ? spot * 1.03 : Number.NEGATIVE_INFINITY);
    const callUpper = Number.isFinite(cWall)
      ? Math.min(
        Number.isFinite(spot) ? spot * 1.35 : Number.POSITIVE_INFINITY,
        cWall + ((Number.isFinite(spot) ? Math.max(10, spot * 0.08) : 10))
      )
      : (Number.isFinite(spot) ? spot * 1.25 : Number.POSITIVE_INFINITY);
    profile.strikeMatch = (strike, type) => {
      if (!Number.isFinite(strike) || !Number.isFinite(spot)) return false;
      if (type === 'put') return strike >= putLower && strike <= putUpper;
      if (type === 'call') return strike >= callLower && strike <= callUpper;
      return false;
    };
    profile.targetPrice = Number.isFinite(pain) ? pain : Number.isFinite(spot) ? spot : null;
  }

  return profile;
}

function estimateAbsDelta(contract, spotPrice) {
  const raw = toNum(contract?.delta);
  if (Number.isFinite(raw)) return Math.min(0.99, Math.max(0.01, Math.abs(raw)));

  const strike = toNum(contract?.strike);
  const spot = toNum(spotPrice);
  const type = String(contract?.type || '').toLowerCase();
  const dte = daysToExpiration(contract?.expiration || contract?.expirationDate);
  const iv = Math.max(0.05, toNum(contract?.impliedVolatility) || 0.6);
  const t = Number.isFinite(dte) ? Math.max(dte, 1) / 365 : (30 / 365);
  if (!Number.isFinite(strike) || !Number.isFinite(spot) || !Number.isFinite(t) || strike <= 0 || spot <= 0) return 0.3;

  const sigmaSqrtT = iv * Math.sqrt(t);
  if (!(sigmaSqrtT > 0)) return 0.3;
  const d1 = (Math.log(spot / strike) + (0.5 * iv * iv * t)) / sigmaSqrtT;
  if (type === 'call') return Math.min(0.99, Math.max(0.01, normalCdf(d1)));
  if (type === 'put') return Math.min(0.99, Math.max(0.01, normalCdf(-d1)));
  return 0.3;
}

function contractPremium(contract) {
  const bid = toNum(contract?.bid);
  const ask = toNum(contract?.ask);
  const last = toNum(contract?.lastPrice ?? contract?.last);
  if (Number.isFinite(last) && last > 0) return last;
  if (Number.isFinite(bid) && Number.isFinite(ask)) return (bid + ask) / 2;
  return null;
}

function shouldUseCallWallSpreadMode({ overallVerdict, spotPrice, callWall }) {
  if (overallVerdict !== 'BULLISH (BUY CALLS)') return false;
  const spot = toNum(spotPrice);
  const wall = toNum(callWall);
  if (!Number.isFinite(spot) || !Number.isFinite(wall) || !(spot > 0)) return false;
  const distanceToWall = wall - spot;
  return distanceToWall >= 0 && distanceToWall <= (spot * 0.02);
}

function generateBullCallSpreadTrades({ chain, spotPrice, callWall }) {
  const spot = toNum(spotPrice);
  const wall = toNum(callWall);
  if (!Number.isFinite(spot) || !Number.isFinite(wall)) return [];

  const callContracts = chain
    .filter((c) => String(c.type || '').toLowerCase() === 'call')
    .filter((c) => {
      const strike = toNum(c.strike);
      const dte = daysToExpiration(c.expiration || c.expirationDate);
      const oi = Math.max(0, toNum(c.openInterest) || 0);
      const vol = Math.max(0, toNum(c.volume) || 0);
      return Number.isFinite(strike)
        && Number.isFinite(dte)
        && dte >= 7
        && dte <= 120
        && oi >= 10
        && vol >= 1;
    });

  if (!callContracts.length) return [];

  const byExp = new Map();
  for (const c of callContracts) {
    const exp = c.expiration || c.expirationDate;
    if (!exp) continue;
    if (!byExp.has(exp)) byExp.set(exp, []);
    byExp.get(exp).push(c);
  }

  const pickNearest = (arr, target, side = null) => {
    if (!Array.isArray(arr) || !arr.length || !Number.isFinite(target)) return null;
    const filtered = arr.filter((c) => {
      const strike = toNum(c.strike);
      if (!Number.isFinite(strike)) return false;
      if (side === 'lte') return strike <= target;
      if (side === 'gte') return strike >= target;
      return true;
    });
    const pool = filtered.length ? filtered : arr;
    return pool
      .slice()
      .sort((a, b) => Math.abs((toNum(a.strike) || 0) - target) - Math.abs((toNum(b.strike) || 0) - target))[0] || null;
  };

  const candidates = [];
  for (const [exp, calls] of byExp.entries()) {
    const sorted = calls
      .slice()
      .filter((c) => Number.isFinite(toNum(c.strike)))
      .sort((a, b) => (toNum(a.strike) || 0) - (toNum(b.strike) || 0));
    if (!sorted.length) continue;

    const shortCallPrimary = pickNearest(sorted, wall, 'gte')
      || pickNearest(sorted, spot * 1.005, 'gte')
      || sorted.find((c) => (toNum(c.strike) || 0) > spot)
      || null;
    if (!shortCallPrimary) continue;

    const shortPrimaryStrike = toNum(shortCallPrimary.strike);
    const maxWallGap = Math.max(5, spot * 0.1);
    if (!Number.isFinite(shortPrimaryStrike)
      || shortPrimaryStrike < (spot * 0.95)
      || Math.abs(shortPrimaryStrike - wall) > maxWallGap) {
      continue;
    }

    const longCallWallTarget = pickNearest(
      sorted.filter((c) => (toNum(c.strike) || 0) < shortPrimaryStrike),
      spot,
      'lte'
    ) || pickNearest(sorted.filter((c) => (toNum(c.strike) || 0) < shortPrimaryStrike), shortPrimaryStrike - 1, 'lte');

    const longCallConservative = pickNearest(
      sorted.filter((c) => (toNum(c.strike) || 0) < shortPrimaryStrike),
      spot * 0.95,
      'lte'
    ) || longCallWallTarget;

    const structures = [
      { label: 'BULL CALL SPREAD (Wall Target)', longCall: longCallWallTarget, shortCall: shortCallPrimary },
      { label: 'BULL CALL SPREAD (Conservative)', longCall: longCallConservative, shortCall: shortCallPrimary }
    ];

    for (const cfg of structures) {
      const longCall = cfg.longCall;
      const shortCall = cfg.shortCall;
      if (!longCall || !shortCall) continue;

      const longStrike = toNum(longCall.strike);
      const shortStrike = toNum(shortCall.strike);
      if (!Number.isFinite(longStrike) || !Number.isFinite(shortStrike) || !(longStrike < shortStrike)) continue;
      if (longStrike < (spot * 0.8)) continue;

      const longPremium = contractPremium(longCall);
      const shortPremium = contractPremium(shortCall);
      if (!Number.isFinite(longPremium) || !Number.isFinite(shortPremium)) continue;

      const debit = round(longPremium - shortPremium, 2);
      if (!Number.isFinite(debit) || debit <= 0) continue;

      const width = shortStrike - longStrike;
      const maxProfit = round(width - debit, 2);
      if (!Number.isFinite(maxProfit) || maxProfit <= 0) continue;

      const shortAbsDelta = estimateAbsDelta(shortCall, spot);
      let chanceOfProfit = 50 + Math.round((0.55 - shortAbsDelta) * 25);
      chanceOfProfit = Math.max(18, Math.min(78, chanceOfProfit));

      const oi = Math.round(((toNum(longCall.openInterest) || 0) + (toNum(shortCall.openInterest) || 0)) / 2);
      const volume = Math.round(((toNum(longCall.volume) || 0) + (toNum(shortCall.volume) || 0)) / 2);
      const efficiency = maxProfit / debit;
      const distanceToWallPct = ((wall - spot) / spot) * 100;
      const score = clampScore(
        45
        + (Math.min(3, efficiency) * 10)
        + (chanceOfProfit * 0.15)
        + (Math.log10(1 + Math.max(0, oi)) * 5)
        + (Math.log10(1 + Math.max(0, volume)) * 4)
        - (Math.abs(distanceToWallPct) * 3)
      );

      candidates.push({
        type: 'bull-call-spread',
        strategy: cfg.label,
        strike: `${round(longStrike, 2)} / ${round(shortStrike, 2)}`,
        expiration: exp,
        currentPrice: round(debit, 2),
        priceLabel: `-$${round(debit, 2)} Debit`,
        volume: round(volume, 0),
        openInterest: round(oi, 0),
        chanceOfProfit,
        score: round(score, 1),
        legs: {
          longCall: { strike: round(longStrike, 2), contract: longCall.contract || null },
          shortCall: { strike: round(shortStrike, 2), contract: shortCall.contract || null }
        }
      });
    }
  }

  const deduped = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = `${c.expiration}|${c.strike}|${c.strategy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }

  deduped.sort((a, b) => (toNum(b.score) || 0) - (toNum(a.score) || 0));
  return deduped.slice(0, 3);
}

function generateIronCondorTrades({ chain, spotPrice, callWall, putWall, riskMode = 'balanced' }) {
  const spot = toNum(spotPrice);
  const cWall = toNum(callWall);
  const pWall = toNum(putWall);
  if (!Number.isFinite(cWall) || !Number.isFinite(pWall)) return [];

  const byExp = new Map();
  for (const c of chain) {
    const exp = c.expiration || c.expirationDate;
    const dte = daysToExpiration(exp);
    if (!exp || !Number.isFinite(dte) || dte < 14 || dte > 70) continue;
    if (!byExp.has(exp)) byExp.set(exp, { calls: [], puts: [] });
    const t = String(c.type || '').toLowerCase();
    if (t === 'call') byExp.get(exp).calls.push(c);
    if (t === 'put') byExp.get(exp).puts.push(c);
  }

  const pickNearest = (arr, target, side = null) => {
    if (!Array.isArray(arr) || arr.length === 0 || !Number.isFinite(target)) return null;
    const filtered = arr.filter((c) => {
      const s = toNum(c.strike);
      if (!Number.isFinite(s)) return false;
      if (side === 'lte') return s <= target;
      if (side === 'gte') return s >= target;
      return true;
    });
    const pool = filtered.length ? filtered : arr;
    return [...pool].sort((a, b) => Math.abs((toNum(a.strike) || 0) - target) - Math.abs((toNum(b.strike) || 0) - target))[0] || null;
  };

  const structures = [
    { label: 'IRON CONDOR (Balanced)', putShift: 0, callShift: 0, wing: 5 },
    { label: 'IRON CONDOR (Conservative)', putShift: -5, callShift: 5, wing: 5 },
    { label: 'IRON CONDOR (Aggressive)', putShift: 5, callShift: -5, wing: 5 }
  ];

  const candidates = [];
  for (const [exp, sideBook] of byExp.entries()) {
    for (const cfg of structures) {
      const shortPut = pickNearest(sideBook.puts, pWall + cfg.putShift, 'lte');
      const shortCall = pickNearest(sideBook.calls, cWall + cfg.callShift, 'gte');
      if (!shortPut || !shortCall) continue;

      const shortPutStrike = toNum(shortPut.strike);
      const shortCallStrike = toNum(shortCall.strike);
      if (!Number.isFinite(shortPutStrike) || !Number.isFinite(shortCallStrike) || shortPutStrike >= shortCallStrike) continue;

      const longPut = pickNearest(sideBook.puts, shortPutStrike - cfg.wing, 'lte');
      const longCall = pickNearest(sideBook.calls, shortCallStrike + cfg.wing, 'gte');
      if (!longPut || !longCall) continue;

      const longPutStrike = toNum(longPut.strike);
      const longCallStrike = toNum(longCall.strike);
      if (!Number.isFinite(longPutStrike) || !Number.isFinite(longCallStrike)) continue;
      if (!(longPutStrike < shortPutStrike) || !(longCallStrike > shortCallStrike)) continue;

      const pShortPut = contractPremium(shortPut);
      const pShortCall = contractPremium(shortCall);
      const pLongPut = contractPremium(longPut);
      const pLongCall = contractPremium(longCall);
      if (![pShortPut, pShortCall, pLongPut, pLongCall].every((v) => Number.isFinite(v))) continue;

      const observedNetCredit = (pShortPut + pShortCall) - (pLongPut + pLongCall);
      if (!(observedNetCredit > 0.05)) continue;

      const shortPutDelta = estimateAbsDelta(shortPut, spot);
      const shortCallDelta = estimateAbsDelta(shortCall, spot);
      const shortPutD = Number.isFinite(shortPutStrike) && Number.isFinite(spot) && spot > 0
        ? Math.max(0, (spot - shortPutStrike) / spot)
        : 0;
      const shortCallD = Number.isFinite(shortCallStrike) && Number.isFinite(spot) && spot > 0
        ? Math.max(0, (shortCallStrike - spot) / spot)
        : 0;
      const dte = daysToExpiration(exp);
      const dteFactor = Number.isFinite(dte) ? Math.sqrt(Math.max(dte, 1) / 30) : 1;
      const maxWingWidth = Math.max(shortPutStrike - longPutStrike, longCallStrike - shortCallStrike);
      const netCredit = round(observedNetCredit, 2);
      if (netCredit >= maxWingWidth) continue;

      let condorChance;
      if (cfg.label.includes('Conservative')) {
        condorChance = Math.round(90 - (dteFactor * 3));
      } else if (cfg.label.includes('Aggressive')) {
        condorChance = Math.round(65 - (dteFactor * 5));
      } else {
        condorChance = Math.round(80 - (dteFactor * 4));
      }

      // Bracket cushion and short-strike deltas fine-tune the baseline probability.
      const cushionAdj = Math.round(((shortPutD + shortCallD) * 100) * 0.12);
      const deltaAdj = Math.round((0.34 - ((shortPutDelta + shortCallDelta) / 2)) * 28);
      condorChance = condorChance + cushionAdj + deltaAdj;
      condorChance = Math.max(40, Math.min(92, condorChance));

      const avgOi = ([shortPut, shortCall, longPut, longCall]
        .map((c) => Math.max(0, toNum(c.openInterest) || 0))
        .reduce((s, v) => s + v, 0)) / 4;
      const comboVolume = ([shortPut, shortCall]
        .map((c) => Math.max(0, toNum(c.volume) || 0))
        .reduce((s, v) => s + v, 0));
      const width = shortCallStrike - shortPutStrike;
      const proximityBonus = Number.isFinite(spot) ? Math.max(0, 12 - Math.abs(((shortCallStrike + shortPutStrike) / 2) - spot) / 2) : 0;
      const score = clampScore(
        10
        + (condorChance * 0.35)
        + (Math.min(6, netCredit) * 3.2)
        + (Math.log10(1 + avgOi) * 3)
        + (Math.log10(1 + comboVolume) * 2)
        + (proximityBonus * 0.4)
        - Math.max(0, width - 35) * 0.2
      );

      candidates.push({
        type: 'iron-condor',
        strategy: cfg.label,
        strike: `${round(shortPutStrike, 2)} / ${round(shortCallStrike, 2)}`,
        expiration: exp,
        currentPrice: round(netCredit, 2),
        priceLabel: `+$${round(netCredit, 2)} Credit`,
        volume: round(comboVolume, 0),
        openInterest: round(avgOi, 0),
        chanceOfProfit: condorChance,
        score: round(score, 1),
        legs: {
          shortPut: { strike: round(shortPutStrike, 2), contract: shortPut.contract || null },
          longPut: { strike: round(longPutStrike, 2), contract: longPut.contract || null },
          shortCall: { strike: round(shortCallStrike, 2), contract: shortCall.contract || null },
          longCall: { strike: round(longCallStrike, 2), contract: longCall.contract || null }
        }
      });
    }
  }

  const bestByStructure = new Map();
  for (const c of candidates) {
    const key = String(c.strategy || 'IRON CONDOR');
    const prior = bestByStructure.get(key);
    if (!prior || (toNum(c.score) || 0) > (toNum(prior.score) || 0)) {
      bestByStructure.set(key, c);
    }
  }

  const mode = ['conservative', 'balanced', 'aggressive'].includes(String(riskMode || '').toLowerCase())
    ? String(riskMode).toLowerCase()
    : 'balanced';
  const orderByMode = mode === 'conservative'
    ? ['IRON CONDOR (Conservative)', 'IRON CONDOR (Balanced)', 'IRON CONDOR (Aggressive)']
    : mode === 'aggressive'
      ? ['IRON CONDOR (Aggressive)', 'IRON CONDOR (Balanced)', 'IRON CONDOR (Conservative)']
      : ['IRON CONDOR (Balanced)', 'IRON CONDOR (Conservative)', 'IRON CONDOR (Aggressive)'];

  const ordered = orderByMode.map((k) => bestByStructure.get(k)).filter(Boolean);

  if (ordered.length) return ordered.slice(0, 3);

  candidates.sort((a, b) => (toNum(b.score) || 0) - (toNum(a.score) || 0));
  return candidates.slice(0, 3);
}

function generateTopTrades({ chain, overallVerdict, spotPrice, maxPain, gammaFlip, callWall, putWall, riskMode = 'balanced' }) {
  if (shouldUseCallWallSpreadMode({ overallVerdict, spotPrice, callWall })) {
    return generateBullCallSpreadTrades({ chain, spotPrice, callWall });
  }

  const dislocation = structuralDislocationState({ spotPrice, maxPain, callWall, putWall });
  if (overallVerdict === 'NEUTRAL (IRON CONDORS)' && !dislocation.isDislocated) {
    return generateIronCondorTrades({ chain, spotPrice, callWall, putWall, riskMode });
  }
  if (overallVerdict === 'NO TRADE') return [];

  const profile = buildTradeSelectionProfile({ overallVerdict, spotPrice, maxPain, gammaFlip, callWall, putWall, riskMode });

  function completeTrades(candidates) {
    if (profile.positionIntent !== 'short') return candidates;
    return candidates.flatMap((short) => {
      const put = short.type === 'put';
      const wing = chain.filter((leg) => {
        const strike = toNum(leg.strike);
        const ask = toNum(leg.ask);
        return leg.type === short.type && (leg.expiration || leg.expirationDate) === short.expiration
          && Number.isFinite(strike) && (put ? strike < short.strike : strike > short.strike)
          && Number.isFinite(ask) && ask > 0;
      }).sort((a, b) => Math.abs(a.strike - short.strike) - Math.abs(b.strike - short.strike))
        .find((leg) => {
          const credit = round(short.bid - leg.ask);
          return credit > 0 && credit < Math.abs(leg.strike - short.strike);
        });
      if (!wing) return [];
      const credit = round(short.bid - wing.ask);
      return [{
        type: put ? 'bull-put-spread' : 'bear-call-spread',
        strategy: put ? 'Bull put credit spread' : 'Bear call credit spread',
        strike: `Short ${short.strike} / Long ${wing.strike}`,
        expiration: short.expiration,
        currentPrice: credit,
        priceLabel: `+$${credit.toFixed(2)} Credit`,
        score: short.score,
        legs: {
          short: { strike: short.strike, contract: short.contract },
          long: { strike: toNum(wing.strike), contract: wing.contract || null }
        }
      }];
    });
  }

  const filtered = chain.filter((contract) => {
    const type = String(contract?.type || '').toLowerCase();
    if (profile.targetType && type !== profile.targetType) return false;

    const dte = daysToExpiration(contract.expiration || contract.expirationDate);
    if (!Number.isFinite(dte) || dte < profile.minDte || dte > profile.maxDte) return false;

    const strike = toNum(contract.strike);
    if (!profile.strikeMatch(strike, type)) return false;

    const volume = Math.max(0, toNum(contract.volume) || 0);
    const openInterest = Math.max(0, toNum(contract.openInterest) || 0);
    if (volume < profile.minVolume && openInterest < profile.minOpenInterest) return false;

    if (Number.isFinite(profile.minPremium)) {
      const bid = toNum(contract.bid);
      const ask = toNum(contract.ask);
      const last = toNum(contract.lastPrice ?? contract.last);
      const premium = Number.isFinite(last) && last > 0
        ? last
        : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null);
      if (!Number.isFinite(premium) || premium < profile.minPremium) return false;
    }

    const bid = toNum(contract.bid);
    const ask = toNum(contract.ask);
    const last = toNum(contract.lastPrice ?? contract.last);
    const premium = Number.isFinite(last) && last > 0
      ? last
      : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null);
    if (Number.isFinite(premium) && Number.isFinite(spotPrice) && premium > (toNum(spotPrice) * 0.25)) return false;
    if (Number.isFinite(bid) && Number.isFinite(ask) && ask > 0 && bid > ask * 1.05) return false;

    if (Number.isFinite(profile.minChanceOfProfit)) {
      const chance = estimateChanceOfProfit(contract, spotPrice, profile.positionIntent);
      if (!Number.isFinite(chance) || chance < profile.minChanceOfProfit) return false;
    }

    return true;
  });

  const scored = filtered.map((contract) => {
    const type = String(contract.type || '').toLowerCase();
    const chanceOfProfit = estimateChanceOfProfit(contract, spotPrice, profile.positionIntent);
    const score = scoreRecommendation(contract, profile.targetPrice, type, profile.positionIntent);
    const bid = toNum(contract.bid);
    const ask = toNum(contract.ask);
    const last = toNum(contract.lastPrice ?? contract.last);
    const currentPrice = round(
      Number.isFinite(last) && last > 0 ? last
        : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null),
      2
    );
    return {
      contract: contract.contract || null,
      type,
      strike: round(contract.strike, 2),
      expiration: contract.expiration || contract.expirationDate || null,
      currentPrice,
      bid: round(bid, 2),
      ask: round(ask, 2),
      last: round(last, 2),
      volume: round(contract.volume, 0),
      openInterest: round(contract.openInterest, 0),
      impliedVolatility: round(contract.impliedVolatility, 4),
      delta: round(contract.delta, 4),
      gamma: round(contract.gamma, 4),
      chanceOfProfit,
      score
    };
  });

  scored.sort((a, b) => {
    const spot = toNum(spotPrice);
    const target = toNum(profile.targetPrice);
    const rankValue = (item) => {
      const premium = toNum(item.currentPrice) || 0;
      const strike = toNum(item.strike);
      const volume = toNum(item.volume) || 0;
      const oi = toNum(item.openInterest) || 0;
      const chance = toNum(item.chanceOfProfit) || 0;
      const baseScore = toNum(item.score) || 0;

      if (profile.positionIntent === 'long' && profile.targetType === 'call') {
        const itmPenalty = Number.isFinite(spot) && Number.isFinite(strike) && strike < spot
          ? ((spot - strike) / spot) * 140
          : 0;
        const targetPenalty = Number.isFinite(target) && Number.isFinite(strike)
          ? Math.abs(strike - target) * 1.1
          : 0;
        return (baseScore * 2.3)
          + (chance * 0.7)
          + (Math.log10(1 + volume) * 10)
          + (Math.log10(1 + oi) * 4)
          - (premium * 2.4)
          - itmPenalty
          - targetPenalty;
      }

      return (baseScore * 2.6)
        + (premium * 18)
        + (chance * 0.35)
        + Math.log10(1 + oi);
    };

    const bValue = rankValue(b);
    const aValue = rankValue(a);
    return bValue - aValue;
  });

  // Fallback: if strict strategy constraints produce too few contracts, relax strike window and widen DTE,
  // but preserve strategy type mapping and explicitly avoid same-day noise.
  const strictTrades = completeTrades(scored);
  if (strictTrades.length >= 3) return strictTrades.slice(0, 3);

  const relaxedMinDte = Math.max(2, Math.min(profile.minDte, 7));
  const relaxedMaxDte = Math.max(profile.maxDte, 90);

  const relaxed = chain
    .filter((contract) => {
      const type = String(contract?.type || '').toLowerCase();
      if (profile.targetType && type !== profile.targetType) return false;
      const dte = daysToExpiration(contract.expiration || contract.expirationDate);
      if (!Number.isFinite(dte) || dte < relaxedMinDte || dte > relaxedMaxDte) return false;
      const volume = Math.max(0, toNum(contract.volume) || 0);
      const openInterest = Math.max(0, toNum(contract.openInterest) || 0);
      if (volume < 1 && openInterest < 10) return false;

      const strike = toNum(contract.strike);
      if (profile.positionIntent === 'long' && profile.targetType === 'call') {
        const spot = toNum(spotPrice);
        const cWall = toNum(callWall);
        const lower = Number.isFinite(spot) ? (spot - 12) : Number.NEGATIVE_INFINITY;
        const upper = Number.isFinite(cWall)
          ? Math.min(cWall + 8, Number.isFinite(spot) ? (spot + 18) : Number.POSITIVE_INFINITY)
          : (Number.isFinite(spot) ? (spot + 18) : Number.POSITIVE_INFINITY);
        if (!Number.isFinite(strike) || strike < lower || strike > upper) return false;
      }
      if (profile.positionIntent === 'short' && Number.isFinite(strike) && Number.isFinite(profile.targetPrice)) {
        if (Math.abs(strike - profile.targetPrice) > 20) return false;
      }
      if (Number.isFinite(profile.minPremium)) {
        const bid = toNum(contract.bid);
        const ask = toNum(contract.ask);
        const last = toNum(contract.lastPrice ?? contract.last);
        const premium = Number.isFinite(last) && last > 0
          ? last
          : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null);
        if (!Number.isFinite(premium) || premium < profile.minPremium) return false;
      }
      const bid = toNum(contract.bid);
      const ask = toNum(contract.ask);
      const last = toNum(contract.lastPrice ?? contract.last);
      const premium = Number.isFinite(last) && last > 0
        ? last
        : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null);
      if (Number.isFinite(premium) && Number.isFinite(spotPrice) && premium > (toNum(spotPrice) * 0.25)) return false;
      if (Number.isFinite(bid) && Number.isFinite(ask) && ask > 0 && bid > ask * 1.05) return false;
      if (Number.isFinite(profile.minChanceOfProfit)) {
        const chance = estimateChanceOfProfit(contract, spotPrice, profile.positionIntent);
        if (!Number.isFinite(chance) || chance < profile.minChanceOfProfit) return false;
      }
      return true;
    })
    .map((contract) => {
      const type = String(contract.type || '').toLowerCase();
      const chanceOfProfit = estimateChanceOfProfit(contract, spotPrice, profile.positionIntent);
      const score = scoreRecommendation(contract, profile.targetPrice, type, profile.positionIntent);
      const bid = toNum(contract.bid);
      const ask = toNum(contract.ask);
      const last = toNum(contract.lastPrice ?? contract.last);
      const currentPrice = round(
        Number.isFinite(last) && last > 0 ? last
          : (Number.isFinite(bid) && Number.isFinite(ask) ? (bid + ask) / 2 : null),
        2
      );
      return {
        contract: contract.contract || null,
        type,
        strike: round(contract.strike, 2),
        expiration: contract.expiration || contract.expirationDate || null,
        currentPrice,
        bid: round(bid, 2),
        ask: round(ask, 2),
        last: round(last, 2),
        volume: round(contract.volume, 0),
        openInterest: round(contract.openInterest, 0),
        impliedVolatility: round(contract.impliedVolatility, 4),
        delta: round(contract.delta, 4),
        gamma: round(contract.gamma, 4),
        chanceOfProfit,
        score
      };
    });

  relaxed.sort((a, b) => {
    const spot = toNum(spotPrice);
    const target = toNum(profile.targetPrice);
    const rankValue = (item) => {
      const premium = toNum(item.currentPrice) || 0;
      const strike = toNum(item.strike);
      const volume = toNum(item.volume) || 0;
      const oi = toNum(item.openInterest) || 0;
      const chance = toNum(item.chanceOfProfit) || 0;
      const baseScore = toNum(item.score) || 0;

      if (profile.positionIntent === 'long' && profile.targetType === 'call') {
        const itmPenalty = Number.isFinite(spot) && Number.isFinite(strike) && strike < spot
          ? ((spot - strike) / spot) * 140
          : 0;
        const targetPenalty = Number.isFinite(target) && Number.isFinite(strike)
          ? Math.abs(strike - target) * 1.1
          : 0;
        return (baseScore * 2.3)
          + (chance * 0.7)
          + (Math.log10(1 + volume) * 10)
          + (Math.log10(1 + oi) * 4)
          - (premium * 2.4)
          - itmPenalty
          - targetPenalty;
      }

      return (baseScore * 2.6)
        + (premium * 18)
        + (chance * 0.35)
        + Math.log10(1 + oi);
    };

    const bValue = rankValue(b);
    const aValue = rankValue(a);
    return bValue - aValue;
  });

  const trades = [...strictTrades, ...completeTrades(relaxed)];
  return trades.filter((trade, index) => trades.findIndex((other) => other.strike === trade.strike
    && other.type === trade.type && other.expiration === trade.expiration) === index).slice(0, 3);
}

function daysToExpiration(expiration) {
  const d = expiration ? new Date(expiration) : null;
  if (!d || Number.isNaN(d.getTime())) return null;

  // Normalize expiry to end-of-day local time so same-date contracts are treated as near 0 DTE.
  const endOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
  return (endOfDay.getTime() - Date.now()) / (1000 * 60 * 60 * 24);
}

function generateRecommendations({ chain, verdict, maxPain, gammaFlip, callWall, putWall }) {
  const targetBull = [maxPain, gammaFlip, callWall].map(toNum).find((v) => Number.isFinite(v)) || null;
  const targetBear = [maxPain, gammaFlip, putWall].map(toNum).find((v) => Number.isFinite(v)) || null;

  const side = verdict === 'Bullish' ? 'call' : verdict === 'Bearish' ? 'put' : null;
  const primary = [];

  for (const c of chain) {
    const type = String(c.type).toLowerCase();
    const dte = daysToExpiration(c.expiration || c.expirationDate);
    const strike = toNum(c.strike);
    if (!Number.isFinite(strike) || !Number.isFinite(dte) || dte < 14 || dte > 300) continue;
    if ((toNum(c.openInterest) || 0) < 10 && (toNum(c.volume) || 0) < 1) continue;

    if (side === 'call' && type === 'call') {
      if (Number.isFinite(maxPain) && strike < maxPain * 0.92) continue;
      if (Number.isFinite(callWall) && strike > callWall * 1.04) continue;
      primary.push({ ...c, side: 'call', score: scoreRecommendation(c, targetBull, 'call') });
    }
    if (side === 'put' && type === 'put') {
      if (Number.isFinite(maxPain) && strike > maxPain * 1.08) continue;
      if (Number.isFinite(putWall) && strike < putWall * 0.96) continue;
      primary.push({ ...c, side: 'put', score: scoreRecommendation(c, targetBear, 'put') });
    }
  }

  primary.sort((a, b) => (b.score || 0) - (a.score || 0));
  return primary.slice(0, 5).map((c) => ({
    contract: c.contract || null,
    type: String(c.type).toLowerCase(),
    strike: round(c.strike, 2),
    expiration: c.expiration || c.expirationDate || null,
    bid: round(c.bid, 2),
    ask: round(c.ask, 2),
    last: round(c.lastPrice ?? c.last, 2),
    volume: round(c.volume, 0),
    openInterest: round(c.openInterest, 0),
    impliedVolatility: round(c.impliedVolatility, 4),
    score: round(c.score, 1)
  }));
}

// Shared options-structure levels (max pain, walls, gamma flip) so other engines
// (e.g. investor recommendations) use the same math instead of re-deriving proxies.
export function computeOptionsStructure(contracts, spotPrice) {
  const chain = (Array.isArray(contracts) ? contracts : [])
    .map((c) => ({ ...c, type: String(c?.type || '').toLowerCase() }))
    .filter((c) => c.type === 'call' || c.type === 'put');
  if (!chain.length) return { maxPain: null, callWall: null, putWall: null, gammaFlip: null };
  const structural = selectStructuralChain(chain, spotPrice);
  const { callWall, putWall } = findWalls(structural, spotPrice);
  return {
    maxPain: calculateMaxPain(structural),
    callWall,
    putWall,
    gammaFlip: estimateGammaFlip(chain, spotPrice)
  };
}

export function buildOptionsRecommendationScorecard({ symbol, spotPrice, contracts, historicalCloses = [], riskMode = 'balanced' }) {
  const chain = Array.isArray(contracts)
    ? contracts
      .map((c) => ({
        ...c,
        type: String(c.type || '').toLowerCase()
      }))
      .filter((c) => c.type === 'call' || c.type === 'put')
    : [];

  // The realized volatility percentile provides context for the recent stock-price regime.
  const rvHistory = rollingRealizedVolatility(historicalCloses, 20);
  const latestRV = rvHistory.length > 0 ? rvHistory[rvHistory.length - 1] : null;
  const ivRank = (() => {
    if (!Number.isFinite(latestRV) || rvHistory.length < 2) return null;
    const below = rvHistory.filter((v) => v <= latestRV).length;
    return Math.round((below / rvHistory.length) * 100);
  })();

  // Use the median near-the-money IV from quoted contracts expiring in 14–45 days.
  const avgCurrentIV = (() => {
    const spot = toNum(spotPrice);
    const isValidIV = (c) => {
      const iv = toNum(c.impliedVolatility);
      const ask = toNum(c.ask);
      const bid = toNum(c.bid);
      const dte = daysToExpiration(c.expiration || c.expirationDate);
      return Number.isFinite(iv) && iv >= 0.05 && iv <= 2.0
        && Number.isFinite(bid) && bid > 0 && Number.isFinite(ask) && ask >= bid
        && Number.isFinite(dte) && dte >= 14 && dte <= 45;
    };
    const atmVals = Number.isFinite(spot) && spot > 0
      ? chain
          .filter((c) => {
            const s = toNum(c.strike);
            return Number.isFinite(s) && Math.abs(s - spot) / spot <= 0.10 && isValidIV(c);
          })
          .map((c) => toNum(c.impliedVolatility))
          .filter((v) => Number.isFinite(v))
      : [];
    if (atmVals.length < 3) return null;
    const sorted = atmVals.sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  })();
  const structuralChain = selectStructuralChain(chain, spotPrice);
  const maxPain = calculateMaxPain(structuralChain);
  const { callWall, putWall } = findWalls(structuralChain, spotPrice);
  const gammaFlip = estimateGammaFlip(chain, spotPrice);
  const flow = buildFlowTells(chain);
  const triad = triadVerdict({ spotPrice, gammaFlip, maxPain, callWall, putWall, flow });
  const scorecard = scoreEngine({ spotPrice, gammaFlip, maxPain, callWall, putWall, ivRank, flow, chain });
  const volatilityRatio = Number.isFinite(avgCurrentIV) && Number.isFinite(latestRV) && latestRV > 0
    ? avgCurrentIV / latestRV : null;
  const advanced = advancedVerdict({ spotPrice, gammaFlip, maxPain, callWall, putWall, volatilityRatio,
    velocityScore: scorecard.velocity, regimeScore: scorecard.regime });
  const recommendations = generateRecommendations({
    chain,
    verdict: triad.verdict,
    maxPain,
    gammaFlip,
    callWall,
    putWall
  });
  const topTrades = generateTopTrades({
    chain,
    overallVerdict: advanced.overallVerdict,
    spotPrice,
    maxPain,
    gammaFlip,
    callWall,
    putWall,
    riskMode
  });

  const normalizedTopTrades = topTrades.map((trade) => {
    const premium = toNum(trade.currentPrice);
    return {
      ...trade,
      priceLabel: trade.priceLabel || (Number.isFinite(premium) ? `$${premium.toFixed(2)} Debit` : null)
    };
  });

  const verdictReason = normalizedTopTrades.length || advanced.overallVerdict === 'NO TRADE'
    ? advanced.verdictReason
    : advanced.verdictReason + ' No matching option setup passed the contract filters.';

  return {
    symbol,
    outlook: advanced.outlook,
    riskMode,
    spotPrice: round(spotPrice, 2),
    triadVerdict: triad,
    overallVerdict: advanced.overallVerdict,
    verdictReason,
    engineScorecard: scorecard,
    gammaLadder: {
      callWall,
      maxPain,
      gammaFlip,
      putWall
    },
    flowTells: flow,
    ivContext: {
      currentIV: round(avgCurrentIV, 4),
      realizedVol: round(latestRV, 4),
      ivRank,
      realizedVolPercentile: ivRank,
      impliedToRealizedRatio: round(volatilityRatio),
      historicalSampleSize: rvHistory.length
    },
    tradeCardContext: null,
    topTrades: normalizedTopTrades,
    recommendations,
    assumptions: [
      'Gamma Flip is the zero-crossing of aggregate dealer gamma exposure (Black-Scholes gamma x open interest, calls +, puts -) across a +/-25% spot grid.',
      'Max Pain and OI walls are computed on the front expiry that has meaningful open interest.',
      'Premium strategy uses an IV-to-realized-volatility heuristic. It does not measure fair option value or forecast future volatility.'
    ]
  };
}

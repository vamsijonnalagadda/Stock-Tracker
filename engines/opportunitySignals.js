export function evaluateOpportunity(metrics) {
  const { currentPrice, assetType, rsi, relativeStrength20, m200Trend, sma50, sma200, return20, isNearSupport, isNearResistance } = metrics;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(rsi)) return null;

  const signal = (action, primaryReason, technicalDetails) => ({
    ...metrics, action, primaryReason, technicalDetails
  });
  const rsiText = rsi.toFixed(1);
  if (assetType === 'Sector' && Number.isFinite(relativeStrength20)) {
    const relative = (relativeStrength20 > 0 ? '+' : '') + relativeStrength20.toFixed(1) + ' pp';
    if (relativeStrength20 >= 2 && rsi >= 50 && rsi < 72) {
      const missing = [
        !Number.isFinite(return20) ? 'Absolute 20-session return is unavailable' :
          return20 <= 0 ? `Absolute 20-session return is ${return20.toFixed(1)}%` : null,
        !Number.isFinite(sma50) ? '50-day average is unavailable' :
          currentPrice <= sma50 ? 'Price is at or below the 50-day average' : null,
        !m200Trend ? '200-day trend is unavailable' :
          m200Trend !== 'Bullish' ? 'Price is below the 200-day average' : null
      ].filter(Boolean);
      return missing.length
        ? signal('Watch', 'Sector leading SPY', `20-session relative return ${relative}. ${missing.join('. ')}.`)
        : signal('Buy', 'Sector leading SPY', `20-session relative return ${relative}. RSI ${rsiText}. Price is above its 50- and 200-day averages.`);
    }
    if (relativeStrength20 <= -2 && rsi <= 45) {
      return signal('Sell', 'Sector lagging SPY', `20-session relative return ${relative}. RSI ${rsiText} confirms weak momentum.`);
    }
  }
  if (rsi <= 30 && isNearSupport && m200Trend === 'Bullish') {
    return signal('Buy', 'Oversold near a recent low',
      `RSI ${rsiText}. Price is near its 20-session closing low and above the 200-day average of $${sma200.toFixed(2)}.`);
  }
  if (rsi >= 75 && isNearResistance) {
    return signal('Watch', 'Stretched near a recent high',
      `RSI ${rsiText}. Price is near its 20-session closing high. Watch for a reversal before treating this as a sell signal.`);
  }
  return null;
}

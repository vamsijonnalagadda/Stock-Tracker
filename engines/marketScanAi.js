export async function explainMarketScan(items, { env = process.env, request = fetch } = {}) {
  const key = env.MARKET_SCAN_GEMINI_API_KEY;
  const model = env.MARKET_SCAN_GEMINI_MODEL;
  if (!key && !model) return { status: 'not_configured', commentary: {} };
  if (!key || !model || env.MARKET_SCAN_GEMINI_FREE_TIER_CONFIRMED !== '1' || !/^[a-zA-Z0-9._-]+$/.test(model)) {
    return { status: 'disabled', commentary: {} };
  }
  if (!items.length) return { status: 'no_candidates', commentary: {} };
  const facts = items.map(({ symbol, pattern, status, timeframe, scoreBreakdown }) =>
    ({ symbol, pattern, status, timeframe, trendAligned: scoreBreakdown.trend > 0, highVolume: scoreBreakdown.volume > 0 }));
  try {
    const response = await request(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'For each supplied stock select one explanatory focus: pattern, trend, or volume. '
          + 'Choose trend only when trendAligned is true, volume only when highVolume is true. '
          + 'Return JSON as an array of objects with symbol and focus only. Do not rank or add facts. '
          + JSON.stringify(facts) }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0, maxOutputTokens: 1024 }
      })
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const result = await response.json();
    const text = result?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('');
    const choices = JSON.parse(text);
    if (!Array.isArray(choices) || choices.length !== items.length) throw new Error('Invalid Gemini response');
    const commentary = {};
    for (const choice of choices) {
      const item = items.find((entry) => entry.symbol === choice.symbol);
      if (!item || commentary[item.symbol] || !['pattern', 'trend', 'volume'].includes(choice.focus)) {
        throw new Error('Invalid Gemini response');
      }
      if ((choice.focus === 'trend' && !item.scoreBreakdown.trend)
        || (choice.focus === 'volume' && !item.scoreBreakdown.volume)) throw new Error('Unsupported Gemini focus');
      commentary[item.symbol] = choice.focus === 'trend' ? 'The current moving-average trend supports the pattern direction.'
        : choice.focus === 'volume' ? 'Recent volume is above its 20-session average.'
          : 'The pattern and its confirmation level are the main factors to watch.';
    }
    return { status: 'ok', commentary };
  } catch (error) {
    console.error('[MarketScan] Cloud explanation unavailable:', error.name || 'request_error');
    return { status: 'unavailable', commentary: {} };
  }
}

export const POWER_KEYWORDS = [
    // --- EMERGENCY & GEOPOLITICAL ---
    "WAR", "ATTACK", "CONFLICT", "MILITARY", "STRIKE", "GEOPOLITICAL", "TRUMP", "WHITE HOUSE", "ELECTION", "TARIFFS",

    // --- MACRO, LABOR & FED ---
    "JOBS", "UNEMPLOYMENT", "PAYROLLS", "FED", "RATE HIKE", "RATE CUT", "INFLATION", "CPI", "PCE", "DOLLAR INDEX", "DXY", "CURRENCY",

    // --- COMMODITIES, METALS & ENERGY ---
    "GOLD", "SILVER", "METALS", "COPPER", "OIL", "CRUDE", "NATURAL GAS",

    // --- FIXED INCOME & DEBT ---
    "TREASURY", "YIELD", "10-YEAR", "BONDS", "DEBT",

    // --- REGULATORY, CORPORATE & TECH ---
    "APPROVAL", "FDA", "SEC", "ANTITRUST", "EARNINGS", "MERGER", "ACQUISITION", "IPO", "BANKRUPTCY", "GUIDANCE", "AI", "SEMICONDUCTOR", "CHIP", "HOUSING", "RETAIL",

    // --- MARKET DYNAMICS ---
    "SELL-OFF", "RALLY", "CORRECTION", "VOLATILITY", "VIX", "UPGRADE", "DOWNGRADE", "BREAKING", "URGENT", "CRYPTO", "BITCOIN"
];

export const WEIGHTS = {
    EMERGENCY: 75,
    MACRO: 55,
    CORPORATE: 45,
    SECTOR: 30,
    RELIABILITY: 40
};

export const GOLD_STANDARD_SOURCES = [
    "BLOOMBERG", "REUTERS", "CNBC", "WSJ", "FINANCIAL TIMES",
    "BARRONS", "MARKETWATCH", "NDTV PROFIT", "FOX NEWS", "CNN",
    "FOX BUSINESS", "NBC NEWS", "BBC", "NEW YORK TIMES", "NY TIMES"
];

export function isGoldStandardSource(source) {
    const src = String(source || '').toUpperCase();
    return GOLD_STANDARD_SOURCES.some(s => src.includes(s));
}

export function getKeywordWeight(headline, source) {
    const title = ' ' + String(headline || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim() + ' ';
    const hasKeyword = (keyword) => title.includes(' ' + keyword.replace(/[^A-Z0-9]+/g, ' ') + ' ');
    let weight = 0;

    if (["WAR", "ATTACK", "CONFLICT", "STRIKE", "BREAKING", "URGENT", "BANKRUPTCY"].some(hasKeyword)) {
        weight += WEIGHTS.EMERGENCY;
    }

    if (["FED", "JOBS", "PAYROLLS", "INFLATION", "CPI", "PCE", "TREASURY", "YIELD", "TARIFFS", "TRUMP"].some(hasKeyword)) {
        weight += WEIGHTS.MACRO;
    }

    if (["EARNINGS", "GUIDANCE", "APPROVAL", "FDA", "SEC", "ANTITRUST", "MERGER", "ACQUISITION", "IPO"].some(hasKeyword)) {
        weight += WEIGHTS.CORPORATE;
    }

    if (["GOLD", "SILVER", "METALS", "OIL", "CRUDE", "NATURAL GAS", "AI", "SEMICONDUCTOR", "CHIP", "CRYPTO"].some(hasKeyword)) {
        weight += WEIGHTS.SECTOR;
    }

    if (["SELL-OFF", "RALLY", "CORRECTION", "VOLATILITY", "VIX", "UPGRADE", "UPGRADES", "UPGRADED", "DOWNGRADE", "DOWNGRADES", "DOWNGRADED"].some(hasKeyword)) {
        weight += 20;
    }

    if (isGoldStandardSource(source)) {
        weight += WEIGHTS.RELIABILITY;
    }

    return weight;
}

const BULLISH_EVENT = /\b(?:beats? (?:[\w-]+ ){0,3}(?:estimates|expectations|forecasts)|raises? (?:[\w-]+ ){0,3}(?:guidance|outlook|price target)|upgrades?\b|upgraded\b|(?:wins?|secures?|receives?) (?:fda |regulatory )?approval)\b/i;
const BEARISH_EVENT = /\b(?:miss(?:es|ed)? (?:[\w-]+ ){0,3}(?:estimates|expectations|forecasts)|(?:cuts?|lowers?) (?:[\w-]+ ){0,3}(?:guidance|outlook|price target)|downgrades?\b|downgraded\b|(?:files?|filed) for bankruptcy|(?:fda|regulator) rejects?)\b/i;

export function summarizeNewsWeights(articles, now = Date.now()) {
    const windowHours = 72;
    const bullish = { count: 0, total: 0 };
    const bearish = { count: 0, total: 0 };
    let unclassifiedCount = 0;

    for (const { title, source, publishedAt } of articles) {
        const age = now - Date.parse(publishedAt);
        if (!Number.isFinite(age) || age < 0 || age > windowHours * 3600000) continue;
        const positive = BULLISH_EVENT.test(title);
        const negative = BEARISH_EVENT.test(title);
        if (positive === negative) {
            unclassifiedCount++;
            continue;
        }
        const group = positive ? bullish : bearish;
        group.count++;
        group.total += getKeywordWeight(title, source);
    }

    const average = ({ count, total }) => ({ count, averageWeight: count ? Math.round(total * 10 / count) / 10 : null });
    return { windowHours, bullish: average(bullish), bearish: average(bearish), unclassifiedCount };
}

const YAHOO_IV_FLOOR = 0.00001;
const YAHOO_IV_FALLBACKS = Array.from({ length: 16 }, (_, step) =>
  YAHOO_IV_FLOOR + (1 - YAHOO_IV_FLOOR) / (2 ** step));

// Yahoo chains can contain solver fallback values on a binary grid instead of a fitted IV.
export function usableOptionVolatility(value) {
  if (!Number.isFinite(value) || value <= YAHOO_IV_FLOOR + Number.EPSILON) return null;
  return YAHOO_IV_FALLBACKS.some((candidate) => Math.abs(value - candidate) < 0.0000001)
    ? null : value;
}

const plainNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const maxNumberLength = 100;

// Leading zeros, signs like +, separators, currency, and exponents stay text.
function parseNumber(text) {
  if (text.length > maxNumberLength || !plainNumber.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return { digits: BigInt(whole + fraction), scale: fraction.length };
}

function scaled({ digits, scale }, target) {
  return digits * 10n ** BigInt(target - scale);
}

// Integer arithmetic keeps decimals exact, so 0.1 and 0.3 are 0.2 apart.
function withinTolerance(before, after, tolerance) {
  const first = parseNumber(before);
  const second = first && parseNumber(after);
  if (!second) return false;
  const scale = Math.max(first.scale, second.scale, tolerance.scale);
  const gap = scaled(first, scale) - scaled(second, scale);
  return (gap < 0n ? -gap : gap) <= scaled(tolerance, scale);
}

export function readTolerance(text) {
  const value = text.trim();
  if (value && (value.startsWith('-') || !parseNumber(value))) {
    throw new Error('Enter the number tolerance as a plain number, such as 0.5, or leave it blank.');
  }
  return value;
}

export function cellMatcher({ ignoreCase = false, ignoreSpace = false, tolerance = '' } = {}) {
  const allowed = readTolerance(tolerance);
  const limit = allowed ? parseNumber(allowed) : null;
  if (!ignoreCase && !ignoreSpace && !limit) return (before, after) => before === after;

  function normalize(value) {
    if (ignoreSpace) value = value.trim().replace(/\s+/g, ' ');
    return ignoreCase ? value.toLowerCase() : value;
  }
  return (before, after) => {
    if (before === after) return true;
    // A missing column is never the same as an empty cell.
    if (before === null || after === null) return false;
    const first = normalize(before);
    const second = normalize(after);
    return first === second || Boolean(limit && withinTolerance(first, second, limit));
  };
}

export function describeSettings({ ignoreCase, ignoreSpace, tolerance }) {
  return [
    ignoreCase && 'letter case ignored',
    ignoreSpace && 'extra spaces ignored',
    tolerance && `numbers within ${tolerance} treated as equal`,
  ].filter(Boolean);
}

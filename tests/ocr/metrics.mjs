/**
 * Scoring for the OCR benchmark.
 *
 * Three numbers, because each answers a different question:
 *
 *   CER -- character error rate. "How many characters did it get wrong?"
 *          The headline number, weighted by ground-truth length so a long page
 *          counts more than a receipt.
 *   WER -- word error rate. Closer to how a user notices mistakes.
 *   F1  -- word-multiset F1. Used for layouts where reading *order* is not the
 *          thing under test (a two-column page read column 2 first is not a
 *          recognition failure), so ordering noise does not hide real errors.
 */

/** NFC, all whitespace runs collapsed to one space, trimmed. Case preserved. */
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFC')
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function toChars(text) {
  return Array.from(text);
}

/** Levenshtein distance over code points, two rows, no recursion. */
export function editDistance(a, b) {
  const left = toChars(a);
  const right = toChars(b);
  if (left.length === 0) return right.length;
  if (right.length === 0) return left.length;

  let previous = new Uint32Array(right.length + 1);
  let current = new Uint32Array(right.length + 1);
  for (let j = 0; j <= right.length; j += 1) previous[j] = j;

  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i;
    const leftChar = left[i - 1];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = leftChar === right[j - 1] ? 0 : 1;
      const del = previous[j] + 1;
      const ins = current[j - 1] + 1;
      const sub = previous[j - 1] + cost;
      current[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[right.length];
}

/** Character error rate in the range 0..1 (can exceed 1 on pathological output). */
export function characterErrorRate(truth, hypothesis) {
  const reference = normalize(truth);
  const heard = normalize(hypothesis);
  if (reference.length === 0) return heard.length === 0 ? 0 : 1;
  return editDistance(reference, heard) / toChars(reference).length;
}

/**
 * Word-level edit distance, done on token arrays directly rather than by
 * joining with spaces: a word-level operation should not be charged for the
 * characters inside a word.
 */
export function wordEditDistance(referenceWords, heardWords) {
  if (referenceWords.length === 0) return heardWords.length;
  if (heardWords.length === 0) return referenceWords.length;
  let previous = new Uint32Array(heardWords.length + 1);
  let current = new Uint32Array(heardWords.length + 1);
  for (let j = 0; j <= heardWords.length; j += 1) previous[j] = j;
  for (let i = 1; i <= referenceWords.length; i += 1) {
    current[0] = i;
    for (let j = 1; j <= heardWords.length; j += 1) {
      const cost = referenceWords[i - 1] === heardWords[j - 1] ? 0 : 1;
      const del = previous[j] + 1;
      const ins = current[j - 1] + 1;
      const sub = previous[j - 1] + cost;
      current[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[heardWords.length];
}

export function wordRate(truth, hypothesis) {
  const reference = normalize(truth).split(' ').filter(Boolean);
  const heard = normalize(hypothesis).split(' ').filter(Boolean);
  if (reference.length === 0) return heard.length === 0 ? 0 : 1;
  return wordEditDistance(reference, heard) / reference.length;
}

/** Word-multiset F1: order-insensitive, so column order cannot mask errors. */
export function wordF1(truth, hypothesis) {
  const count = (text) => {
    const map = new Map();
    for (const word of normalize(text).split(' ').filter(Boolean)) {
      map.set(word, (map.get(word) ?? 0) + 1);
    }
    return map;
  };
  const reference = count(truth);
  const heard = count(hypothesis);
  let overlap = 0;
  for (const [word, n] of heard) {
    overlap += Math.min(n, reference.get(word) ?? 0);
  }
  const referenceTotal = [...reference.values()].reduce((sum, n) => sum + n, 0);
  const heardTotal = [...heard.values()].reduce((sum, n) => sum + n, 0);
  if (referenceTotal === 0) return heardTotal === 0 ? 1 : 0;
  if (heardTotal === 0) return 0;
  const precision = overlap / heardTotal;
  const recall = overlap / referenceTotal;
  if (precision + recall === 0) return 0;
  return (2 * precision * recall) / (precision + recall);
}

export function score(truth, hypothesis, { unordered = false } = {}) {
  const cer = characterErrorRate(truth, hypothesis);
  const wer = wordRate(truth, hypothesis);
  const f1 = wordF1(truth, hypothesis);
  return {
    cer,
    wer,
    f1,
    // Headline: character error for ordered text, F1-derived error for layouts
    // where reading order is not the property under test.
    headline: unordered ? 1 - f1 : cer,
  };
}

/** Length-weighted mean, so a short receipt cannot dominate a full page. */
export function aggregate(rows) {
  const withText = rows.filter((row) => row.truthChars > 0);
  const weight = withText.reduce((sum, row) => sum + row.truthChars, 0);

  const weighted = (key) =>
    weight > 0
      ? withText.reduce((sum, row) => sum + row[key] * row.truthChars, 0) / weight
      : 0;

  const headlineRows = withText.map((row) => row.headline).sort((a, b) => a - b);
  const median =
    headlineRows.length === 0
      ? 0
      : headlineRows.length % 2 === 1
        ? headlineRows[(headlineRows.length - 1) / 2]
        : (headlineRows[headlineRows.length / 2 - 1] + headlineRows[headlineRows.length / 2]) / 2;

  return {
    docs: rows.length,
    chars: weight,
    cer: weighted('cer'),
    wer: weighted('wer'),
    f1: weighted('f1'),
    headline: weighted('headline'),
    medianHeadline: median,
    totalMs: rows.reduce((sum, row) => sum + (row.ms ?? 0), 0),
    pages: rows.length,
  };
}

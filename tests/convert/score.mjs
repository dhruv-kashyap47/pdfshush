/**
 * Conversion benchmark: artifact readers and scoring.
 *
 * The scores are deliberately few and each answers a different question:
 *
 *   recall / precision / F1  did any text disappear or get duplicated?
 *   order                    are columns read left-to-right, not line-by-line?
 *   join                     are wrapped lines rejoined into paragraphs?
 *   structure                were tables, headings, images and runs preserved?
 *
 * Text is scored against the fixture's own truth model, never against a
 * rendered page: a converter is allowed to choose different fonts and spacing,
 * but it is not allowed to lose a word or invent one.
 *
 * Readers open the real Office ZIP containers and parse their XML. A file that
 * merely starts with `PK` proves nothing about whether Word can open it.
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const webRequire = createRequire(path.join(ROOT, 'apps', 'web', 'package.json'));
const { unzipSync, strFromU8 } = webRequire('fflate');

/* ------------------------------------------------------------------- text */

const WORD = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu;

/** Lowercase words without punctuation; the unit every text metric uses. */
export function tokenize(text) {
  const normalized = String(text ?? '')
    .normalize('NFC')
    .replace(/\u00ad/g, '')
    .toLowerCase();
  return normalized.match(WORD) ?? [];
}

function counts(tokens) {
  const map = new Map();
  for (const token of tokens) map.set(token, (map.get(token) ?? 0) + 1);
  return map;
}

/** Multiset F1, so a repeated word is neither free nor fatal. */
export function wordF1(truthTokens, hypothesisTokens) {
  if (truthTokens.length === 0 && hypothesisTokens.length === 0) {
    return { recall: 1, precision: 1, f1: 1 };
  }
  const truthCounts = counts(truthTokens);
  const hypCounts = counts(hypothesisTokens);
  let matched = 0;
  for (const [token, count] of truthCounts) {
    matched += Math.min(count, hypCounts.get(token) ?? 0);
  }
  const recall = truthTokens.length === 0 ? 1 : matched / truthTokens.length;
  const precision = hypothesisTokens.length === 0 ? 0 : matched / hypothesisTokens.length;
  const f1 = recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision);
  return { recall, precision, f1 };
}

function indexOfSequence(haystack, needle) {
  if (needle.length === 0 || needle.length > haystack.length) return -1;
  const first = needle[0];
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    if (haystack[start] !== first) continue;
    let offset = 1;
    while (offset < needle.length && haystack[start + offset] === needle[offset]) offset += 1;
    if (offset === needle.length) return start;
  }
  return -1;
}

const ORDERED_KINDS = new Set(['heading', 'paragraph', 'listItem', 'table', 'form']);

function allOccurrences(haystack, needle) {
  const starts = [];
  if (needle.length === 0) return starts;
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const found = indexOfSequence(haystack.slice(cursor), needle);
    if (found < 0) break;
    starts.push(cursor + found);
    cursor += found + needle.length;
  }
  return starts;
}

/**
 * Reading-order score: the share of truth blocks whose text appears in the same
 * relative order in the output.
 *
 * The anchor is the whole block (capped), not its first few words. Boilerplate
 * paragraphs share their opening words, and a short anchor silently maps every
 * one of them onto the first occurrence, which reads as a 50% order score on a
 * perfectly ordered document. Repeated blocks are also common in reports, so the
 * k-th copy of a block is matched to the k-th occurrence rather than to the
 * first one.
 */
export function orderScore(truthBlocks, hypothesisTokens) {
  const groups = new Map();
  truthBlocks
    .filter((block) => ORDERED_KINDS.has(block.kind))
    .forEach((block, index) => {
      const tokens = tokenize(block.text);
      if (tokens.length < 3) return;
      const anchor = tokens.slice(0, 60);
      const key = anchor.join(' ');
      if (!groups.has(key)) groups.set(key, { anchor, entries: [] });
      groups.get(key).entries.push(index);
    });

  const anchored = [];
  for (const { anchor, entries } of groups.values()) {
    const starts = allOccurrences(hypothesisTokens, anchor);
    entries.forEach((index, rank) => {
      if (rank < starts.length) anchored.push({ index, position: starts[rank] });
    });
  }

  // Grouping by anchor is what makes repeated paragraphs work, but it also
  // leaves the entries out of document order. Restore block order before the
  // pair comparison, or the metric scores the grouping, not the conversion.
  anchored.sort((a, b) => a.index - b.index);

  let pairs = 0;
  let correct = 0;
  for (let i = 0; i < anchored.length; i += 1) {
    for (let j = i + 1; j < anchored.length; j += 1) {
      pairs += 1;
      if (anchored[i].position < anchored[j].position) correct += 1;
    }
  }
  return { score: pairs === 0 ? null : correct / pairs, anchored: anchored.length };
}

/**
 * Paragraph-join score: for blocks long enough to wrap, does the whole block
 * appear unbroken on a single output line?
 *
 * Newlines are not tokens, so "does the paragraph appear contiguously" alone
 * would pass a hard-wrapped file. The line index is what makes the difference:
 * a wrapped paragraph spans several lines and fails, a rejoined one does not.
 */
export function joinScore(truthBlocks, hypothesisTokens, lineOfToken) {
  const eligible = truthBlocks.filter(
    (block) => (block.kind === 'paragraph' || block.kind === 'listItem') && tokenize(block.text).length >= 12,
  );
  if (eligible.length === 0) return { score: null, joined: 0, eligible: 0 };
  let joined = 0;
  for (const block of eligible) {
    const tokens = tokenize(block.text);
    if (tokens.length === 0) continue;
    const start = indexOfSequence(hypothesisTokens, tokens);
    if (start < 0) continue;
    const firstLine = lineOfToken[start];
    const lastLine = lineOfToken[start + tokens.length - 1];
    if (firstLine !== undefined && firstLine === lastLine) joined += 1;
  }
  return { score: joined / eligible.length, joined, eligible: eligible.length };
}

export function textMetrics(truth, hypothesis) {
  const truthTokens = tokenize(truth.text);
  // A list marker is structure, not content: Word writes it as numbering and a
  // text extractor writes it as "1.", so both are scored on the item text.
  const lines = String(hypothesis ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:\d{1,3}[.)]|[•▪◦●-])\s+/, ''));
  const hypothesisTokens = [];
  const lineOfToken = [];
  lines.forEach((line, lineIndex) => {
    for (const token of tokenize(line)) {
      hypothesisTokens.push(token);
      lineOfToken.push(lineIndex);
    }
  });
  const { recall, precision, f1 } = wordF1(truthTokens, hypothesisTokens);
  return {
    recall,
    precision,
    f1,
    order: orderScore(truth.blocks, hypothesisTokens),
    join: joinScore(truth.blocks, hypothesisTokens, lineOfToken),
    characters: hypothesis.length,
    lines: lines.length,
  };
}

/* ------------------------------------------------------------------ office */

function decodeXml(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Every `<tag>` value in a fragment, decoded, in document order. */
function valuesOfTag(xml, tag) {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  const values = [];
  for (const match of xml.matchAll(pattern)) values.push(decodeXml(match[1]));
  return values;
}

/** Text inside every `<tag>...</tag>` in a fragment, in document order. */
function textOfTag(xml, tag) {
  return valuesOfTag(xml, tag).join('');
}

/** Visible text of one Word paragraph, excluding deleted text and field codes. */
function paragraphText(xml) {
  const cleaned = xml
    .replace(/<w:delText[\s\S]*?<\/w:delText>/g, '')
    .replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<w:cr\/>/g, '\n');
  return textOfTag(cleaned, 'w:t');
}

export function readDocx(bytes) {
  const zip = unzipSync(bytes);
  const documentXml = zip['word/document.xml'];
  if (!documentXml) throw new Error('word/document.xml is missing');
  const xml = strFromU8(documentXml);

  const paragraphs = [];
  for (const match of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = match[1];
    const pStyle = /<w:pStyle w:val="([^"]+)"/.exec(inner)?.[1] ?? null;
    paragraphs.push({ style: pStyle, text: paragraphText(inner) });
  }

  const runs = [];
  for (const match of xml.matchAll(/<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g)) {
    const inner = match[1];
    const text = paragraphText(inner);
    if (text.trim().length === 0) continue;
    const properties = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(inner)?.[1] ?? '';
    const bold = /<w:b\b(?![^>]*w:val="(?:0|false)")/.test(properties);
    const italic = /<w:i\b(?![^>]*w:val="(?:0|false)")/.test(properties);
    runs.push({ text, bold, italic });
  }

  const tables = [];
  for (const match of xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)) {
    const rows = [];
    for (const rowMatch of match[1].matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
      const cells = [];
      for (const cellMatch of rowMatch[1].matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)) {
        // paragraphText already collects every <w:t> in the cell; asking it for
        // <w:t> a second time returned an empty string and scored every cell 0.
        cells.push(paragraphText(cellMatch[1]).trim());
      }
      rows.push(cells);
    }
    tables.push(rows);
  }

  const media = Object.keys(zip).filter((name) => name.startsWith('word/media/'));

  return {
    text: paragraphs.map((paragraph) => paragraph.text).join('\n'),
    paragraphs,
    runs,
    tables,
    media,
    headings: paragraphs.filter((paragraph) => /^Heading[1-6]$/.test(paragraph.style ?? '')).length,
  };
}

function columnIndex(letters) {
  let value = 0;
  for (const character of letters) value = value * 26 + (character.charCodeAt(0) - 64);
  return value - 1;
}

function numericSuffix(a, b) {
  const left = Number(/(\d+)\.xml$/.exec(a)?.[1] ?? 0);
  const right = Number(/(\d+)\.xml$/.exec(b)?.[1] ?? 0);
  return left - right;
}

export function readXlsx(bytes) {
  const zip = unzipSync(bytes);
  const shared = [];
  const sharedXml = zip['xl/sharedStrings.xml'];
  if (sharedXml) {
    for (const match of strFromU8(sharedXml).matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(textOfTag(match[1], 't'));
    }
  }

  const sheetKeys = Object.keys(zip)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort(numericSuffix);

  const sheets = sheetKeys.map((key) => {
    const xml = strFromU8(zip[key]);
    const cells = new Map();
    let maxRow = 0;
    let maxColumn = 0;

    for (const match of xml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attributes = match[1];
      const reference = /r="([A-Z]+)(\d+)"/.exec(attributes);
      if (!reference) continue;
      const column = columnIndex(reference[1]);
      const row = Number(reference[2]) - 1;
      const type = /t="([^"]+)"/.exec(attributes)?.[1];
      const raw = textOfTag(match[2], 't') || textOfTag(match[2], 'v');
      let value;
      let isNumber = false;
      if (type === 's') {
        value = shared[Number(raw)] ?? '';
      } else if (type === 'inlineStr' || type === 'str') {
        value = raw;
      } else if (type === 'b') {
        value = raw === '1' ? 'TRUE' : 'FALSE';
      } else {
        value = raw;
        isNumber = raw.length > 0;
      }
      cells.set(`${row}:${column}`, { value, isNumber });
      maxRow = Math.max(maxRow, row);
      maxColumn = Math.max(maxColumn, column);
    }

    const grid = Array.from({ length: maxRow + 1 }, () =>
      Array.from({ length: maxColumn + 1 }, () => ''),
    );
    for (const [key, cell] of cells) {
      const [row, column] = key.split(':').map(Number);
      grid[row][column] = cell.value;
    }

    return {
      grid,
      cells,
      merges: [...xml.matchAll(/<mergeCell ref="([^"]+)"\/>/g)].map((match) => match[1]),
    };
  });

  return { sheets };
}

export function readPptx(bytes) {
  const zip = unzipSync(bytes);
  const slideKeys = Object.keys(zip).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  let text = '';
  let pictures = 0;
  for (const key of slideKeys) {
    const xml = strFromU8(zip[key]);
    // Each addText call is its own shape. Joining the runs with no separator
    // fused the last word of one box to the first word of the next.
    text += `${valuesOfTag(xml, 'a:t').join('\n')}\n`;
    pictures += (xml.match(/<p:pic\b/g) ?? []).length;
  }
  return { slides: slideKeys.length, text, pictures };
}

/* ------------------------------------------------------------------ images */

function pngSize(buffer) {
  if (buffer.length < 24) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function jpegSize(buffer) {
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    const length = buffer.readUInt16BE(offset + 2);
    // SOF0-SOF15, excluding the code points that start something else.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

export function readImageZip(bytes) {
  const zip = unzipSync(bytes);
  const images = [];
  for (const [name, data] of Object.entries(zip)) {
    const buffer = Buffer.from(data);
    const size = name.toLowerCase().endsWith('.png') ? pngSize(buffer) : jpegSize(buffer);
    images.push({ name, bytes: buffer.length, ...(size ?? {}) });
  }
  return images;
}

/* ---------------------------------------------------------------- scoring */

function normalizedCell(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Cells are equal if their text is equal, or if both are the same number.
 * A writer that stores 8.40 as 8.4 has preserved the value; comparing strings
 * would report that as a failure.
 */
function cellEqual(truth, found) {
  const left = normalizedCell(truth);
  const right = normalizedCell(found);
  if (left === right) return true;
  if (left.length === 0 || right.length === 0) return false;
  const a = Number(left.replace(/,/g, ''));
  const b = Number(right.replace(/,/g, ''));
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

/**
 * Compares a truth grid with a produced grid, cell by cell.
 *
 * A row offset is allowed because the Excel writer can rescue a title line above
 * a table as the header row. That is a different decision about structure, not a
 * wrong cell, so the best alignment is scored rather than assuming row 0.
 */
export function cellAccuracy(truthRows, foundRows) {
  let expected = 0;
  for (const row of truthRows) expected += row.length;
  if (expected === 0) return { accuracy: null, matched: 0, expected: 0, offset: 0 };

  let best = { matched: -1, offset: 0 };
  for (let offset = -3; offset <= 3; offset += 1) {
    let matched = 0;
    truthRows.forEach((row, rowIndex) => {
      const foundRow = foundRows[rowIndex + offset] ?? [];
      row.forEach((cell, columnIndex) => {
        if (cellEqual(cell, foundRow[columnIndex])) matched += 1;
      });
    });
    if (matched > best.matched) best = { matched, offset };
  }

  return { accuracy: best.matched / expected, matched: best.matched, expected, offset: best.offset };
}

function boldShare(runs) {
  let bold = 0;
  let total = 0;
  for (const run of runs) {
    const length = run.text.replace(/\s/g, '').length;
    total += length;
    if (run.bold) bold += length;
  }
  return total === 0 ? 0 : bold / total;
}

function italicShare(runs) {
  let italic = 0;
  let total = 0;
  for (const run of runs) {
    const length = run.text.replace(/\s/g, '').length;
    total += length;
    if (run.italic) italic += length;
  }
  return total === 0 ? 0 : italic / total;
}

export function scoreDocx(truth, bytes) {
  const docx = readDocx(bytes);
  const text = textMetrics(truth, docx.text);

  const truthTables = truth.blocks.filter((block) => block.kind === 'table');
  const tableScores = truthTables.map((block, index) => {
    const rows = [block.table.head, ...block.table.rows];
    return cellAccuracy(rows, docx.tables[index] ?? []).accuracy;
  });
  const usableTables = tableScores.filter((value) => value !== null);

  return {
    ...text,
    headings: {
      found: docx.headings,
      expected: truth.blocks.filter((block) => block.kind === 'heading').length,
    },
    tables: {
      found: docx.tables.length,
      expected: truthTables.length,
      cellAccuracy:
        usableTables.length === 0
          ? null
          : usableTables.reduce((sum, value) => sum + value, 0) / usableTables.length,
    },
    styles: {
      boldExpected: boldShare(truth.blocks.flatMap((block) => block.runs ?? [])),
      boldFound: boldShare(docx.runs),
      italicExpected: italicShare(truth.blocks.flatMap((block) => block.runs ?? [])),
      italicFound: italicShare(docx.runs),
    },
    images: {
      found: docx.media.length,
      expected: truth.blocks.filter((block) => block.kind === 'image').length,
    },
  };
}

/** A cell is a number only under the same conservative rule the writer uses. */
function looksNumeric(text) {
  const value = normalizedCell(text);
  if (value.length === 0 || /^[+-]?0\d/.test(value)) return false;
  return /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?$/.test(value);
}

export function scoreXlsx(truth, bytes) {
  const xlsx = readXlsx(bytes);
  const truthTables = truth.blocks.filter((block) => block.kind === 'table');

  let expectedCells = 0;
  let matchedCells = 0;
  let expectedNumeric = 0;
  let storedNumeric = 0;

  truthTables.forEach((block, index) => {
    const rows = [block.table.head, ...block.table.rows];
    const sheet = xlsx.sheets[index];
    const score = cellAccuracy(rows, sheet?.grid ?? []);
    matchedCells += score.matched;
    expectedCells += score.expected;

    rows.forEach((row, rowIndex) => {
      row.forEach((cell, columnIndex) => {
        if (!looksNumeric(cell)) return;
        // The same row offset the cell comparison used: a rescued title row is
        // a structural choice, not a reason to report every number as text.
        const found = sheet?.cells.get(`${rowIndex + score.offset}:${columnIndex}`);
        if (!found) return;
        expectedNumeric += 1;
        if (found.isNumber) storedNumeric += 1;
      });
    });
  });

  return {
    tables: { found: xlsx.sheets.length, expected: truthTables.length },
    cellAccuracy: expectedCells === 0 ? null : matchedCells / expectedCells,
    numeric: {
      accuracy: expectedNumeric === 0 ? null : storedNumeric / expectedNumeric,
      matched: storedNumeric,
      expected: expectedNumeric,
    },
    merges: xlsx.sheets.reduce((sum, sheet) => sum + sheet.merges.length, 0),
  };
}

export function scorePptx(truth, bytes) {
  const pptx = readPptx(bytes);
  const truthCharacters = truth.text.replace(/\s/g, '');
  const editable = tokenize(pptx.text);
  const truthTokens = tokenize(truth.text);
  const { recall } = wordF1(truthTokens, editable);
  return {
    slides: { found: pptx.slides, expected: truth.pageCount },
    // Share of the document's words that exist as editable text, not pixels.
    editableRecall: recall,
    editableCharacters: pptx.text.replace(/\s/g, '').length,
    truthCharacters: truthCharacters.length,
    pictures: pptx.pictures,
  };
}

export function scoreImages(truth, bytes, expectedWidth) {
  const images = readImageZip(bytes);
  const first = truth.pages[0];
  const expectedRatio = first ? first.widthPt / first.heightPt : 1;
  let widthOk = 0;
  let ratioOk = 0;
  for (const image of images) {
    if (image.width === undefined) continue;
    if (Math.abs(image.width - expectedWidth) <= 1) widthOk += 1;
    const ratio = image.width / image.height;
    if (Math.abs(ratio - expectedRatio) / expectedRatio <= 0.02) ratioOk += 1;
  }
  return {
    count: { found: images.length, expected: truth.pageCount },
    width: { requested: expectedWidth, ok: widthOk, total: images.length },
    aspect: { ok: ratioOk, total: images.length },
    files: images.map((image) => ({
      name: image.name,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
    })),
  };
}

export function scoreText(truth, bytes) {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  return textMetrics(truth, text);
}

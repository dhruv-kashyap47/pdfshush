/**
 * PDF to Word end-to-end.
 *
 * Builds a multi-column, heading-rich PDF with a list and an image, plus a
 * scanned page with no text layer. Converts both in Edge, then opens the .docx
 * as a ZIP and inspects `word/document.xml` and its media folder. That proves
 * real Word structure rather than only the magic bytes.
 *
 *   pnpm dev
 *   node tests/e2e/pdf-to-word.mjs
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ARTIFACTS = path.join(HERE, 'artifacts');
const FIXTURES = path.join(HERE, 'fixtures');

const requireWeb = createRequire(path.join(ROOT, 'apps', 'web', 'package.json'));
const requireCore = createRequire(path.join(ROOT, 'packages', 'pdf-core', 'package.json'));
const { PDFDocument, StandardFonts } = requireCore('@cantoo/pdf-lib');
const { unzipSync, strFromU8 } = requireWeb('fflate');

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
);

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function buildRichPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const image = await doc.embedPng(PNG_1PX);

  const one = doc.addPage([595, 842]);
  one.drawText('Annual Report', { x: 50, y: 770, size: 24, font: bold });
  one.drawText('Prepared for the board', { x: 50, y: 740, size: 11, font });
  const left = [
    'Left column first line.',
    'Left column second line.',
    'Left column third line.',
    'Left column fourth line.',
  ];
  const right = [
    'Right column first line.',
    'Right column second line.',
    'Right column third line.',
    'Right column fourth line.',
  ];
  left.forEach((line, index) => {
    one.drawText(line, { x: 50, y: 690 - index * 18, size: 11, font });
    one.drawText(right[index], { x: 310, y: 690 - index * 18, size: 11, font });
  });
  one.drawImage(image, { x: 50, y: 520, width: 200, height: 100 });

  const two = doc.addPage([595, 842]);
  two.drawText('Checklist', { x: 50, y: 770, size: 20, font: bold });
  ['1. First item', '2. Second item', '3. Third item'].forEach((line, index) => {
    two.drawText(line, { x: 50, y: 720 - index * 22, size: 11, font });
  });
  two.drawText('Closing paragraph after the list.', { x: 50, y: 640, size: 11, font });

  return Buffer.from(await doc.save());
}

async function buildScannedPdf() {
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(PNG_1PX);
  const page = doc.addPage([595, 842]);
  page.drawImage(image, { x: 0, y: 0, width: 595, height: 842 });
  return Buffer.from(await doc.save());
}

function textOf(zip) {
  const xml = zip['word/document.xml'];
  if (!xml) return '';
  return strFromU8(xml)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const rich = path.join(FIXTURES, 'pdf-to-word-rich.pdf');
  const scanned = path.join(FIXTURES, 'pdf-to-word-scanned.pdf');
  await writeFile(rich, await buildRichPdf());
  await writeFile(scanned, await buildScannedPdf());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  const convert = async (file, label) => {
    await page.goto(`${BASE}/tools/pdf-to-word`, { waitUntil: 'networkidle' });
    await page.locator('input[type="file"]').setInputFiles([file]);
    await page.getByRole('button', { name: 'Convert to Word' }).click();
    try {
      await page.getByRole('button', { name: 'Download .docx' }).waitFor({ timeout: 180_000 });
    } catch (error) {
      console.log('console:', consoleErrors.slice(0, 8));
      console.log('body:', (await page.locator('body').innerText()).slice(0, 2000));
      await page.screenshot({ path: path.join(ARTIFACTS, `${label}-failure.png`), fullPage: true });
      throw error;
    }
    const [downloadEvent] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('button', { name: 'Download .docx' }).click(),
    ]);
    return { bytes: await readFile(await downloadEvent.path()), name: downloadEvent.suggestedFilename() };
  };

  try {
    console.log('\n1. Multi-column PDF with headings, list and image');
    await page.goto(`${BASE}/tools/pdf-to-word`, { waitUntil: 'networkidle' });
    await page.getByText('What you get, and what you do not').waitFor({ timeout: 15_000 });
    check('honest Word-scope disclosure is on the page', true);

    const richOut = await convert(rich, 'rich');
    check('download is a .docx ZIP', richOut.bytes.subarray(0, 2).toString('latin1') === 'PK', richOut.name);
    check('suggested name is .docx', /\.docx$/i.test(richOut.name));

    const zip = unzipSync(new Uint8Array(richOut.bytes));
    const text = textOf(zip);
    check('heading text survives', text.includes('Annual Report'), 'Annual Report');
    check('left column text survives', text.includes('Left column first line'));
    check('right column text survives', text.includes('Right column first line'));
    check('list text survives', text.includes('First item'));
    check('closing paragraph survives', text.includes('Closing paragraph after the list'));

    const documentXml = strFromU8(zip['word/document.xml']);
    check('heading style is written', /w:pStyle w:val="Heading[1-6]"/.test(documentXml));
    check('ordered-list numbering is written', /<w:numPr>/.test(documentXml));
    check(
      'image media is embedded',
      Object.keys(zip).some((name) => name.startsWith('word/media/')),
      Object.keys(zip).filter((name) => name.startsWith('word/media/')).join(', '),
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-word-rich.png') });

    console.log('\n2. Scanned page');
    const scanOut = await convert(scanned, 'scanned');
    check('scanned conversion still returns a .docx', scanOut.bytes.subarray(0, 2).toString('latin1') === 'PK');
    await page.getByText(/This PDF is \(partly\) a scan/i).waitFor({ timeout: 10_000 });
    check('scanned page is flagged', true);
    check(
      'OCR route is offered',
      (await page.getByRole('link', { name: 'Open OCR' }).count()) === 1,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-word-scanned.png') });

    const fatal = consoleErrors.filter((text) => /Failed to load resource/i.test(text) === false);
    check('no console/page errors', fatal.length === 0, fatal.slice(0, 2).join(' | '));
  } finally {
    await browser.close();
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

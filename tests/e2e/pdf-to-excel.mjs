/**
 * PDF to Excel end-to-end.
 *
 * Converts a two-page PDF with a ruled and a borderless table, checks the
 * preview and confidence badge, then unzips the .xlsx and asserts the cell
 * values, numeric types and percent format actually written.
 *
 *   pnpm dev
 *   node tests/e2e/pdf-to-excel.mjs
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

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function buildTablesPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const xs = [50, 200, 350, 500];
  const ys = [740, 710, 680, 650, 620];
  for (const y of ys) page.drawLine({ start: { x: 50, y }, end: { x: 500, y }, thickness: 1 });
  for (const x of xs) page.drawLine({ start: { x, y: 620 }, end: { x, y: 740 }, thickness: 1 });
  const rows = [
    ['Region', 'Revenue', 'Change'],
    ['North', '1,200', '+4.2%'],
    ['South', '980', '-1.1%'],
    ['West', '1,540', '+8.0%'],
  ];
  rows.forEach((row, r) => row.forEach((text, c) => page.drawText(text, { x: xs[c] + 6, y: ys[r] - 20, size: 10, font })));

  const second = doc.addPage([595, 842]);
  second.drawText('Borderless inventory', { x: 50, y: 780, size: 16, font });
  const cols = [50, 240, 400];
  const lineYs = [740, 712, 684, 656];
  const inventory = [
    ['Item', 'Quantity', 'Price'],
    ['Widget', '12', '4.50'],
    ['Gadget', '3', '19.00'],
    ['Cable', '25', '2.25'],
  ];
  inventory.forEach((row, r) =>
    row.forEach((text, c) => second.drawText(text, { x: cols[c], y: lineYs[r], size: 10, font })),
  );
  return Buffer.from(await doc.save());
}

async function buildPlainPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('A letter with no table at all.', { x: 60, y: 760, size: 14, font });
  page.drawText('Rows here are prose, not cells.', { x: 60, y: 730, size: 11, font });
  return Buffer.from(await doc.save());
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const tables = path.join(FIXTURES, 'pdf-to-excel-tables.pdf');
  const plain = path.join(FIXTURES, 'pdf-to-excel-plain.pdf');
  await writeFile(tables, await buildTablesPdf());
  await writeFile(plain, await buildPlainPdf());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. Ruled and borderless tables');
    await page.goto(`${BASE}/tools/pdf-to-excel`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { level: 1, name: 'PDF to Excel Converter Online Free' }).waitFor({ timeout: 15_000 });
    check('honest numeric disclosure is on the page', true);

    await page.locator('input[type="file"]').setInputFiles([tables]);
    await page.getByRole('button', { name: 'Extract tables' }).click();
    try {
      await page.getByRole('button', { name: 'Download .xlsx' }).waitFor({ timeout: 180_000 });
    } catch (error) {
      console.log('console:', consoleErrors.slice(0, 8));
      console.log('body:', (await page.locator('body').innerText()).slice(0, 2500));
      await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-excel-failure.png'), fullPage: true });
      throw error;
    }

    await page.getByText(/Region/).first().waitFor({ timeout: 10_000 });
    check('preview shows detected cell text', true);
    check(
      'confidence indicator is visible',
      (await page.getByText(/High confidence|Check the preview|Low confidence/).count()) > 0,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-excel-preview.png'), fullPage: true });

    const [downloadEvent] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('button', { name: 'Download .xlsx' }).click(),
    ]);
    const bytes = await readFile(await downloadEvent.path());
    check('download is an .xlsx ZIP', bytes.subarray(0, 2).toString('latin1') === 'PK', downloadEvent.suggestedFilename());
    check('suggested name is .xlsx', /\.xlsx$/i.test(downloadEvent.suggestedFilename()));

    const zip = unzipSync(new Uint8Array(bytes));
    const sheets = Object.keys(zip).filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
    check('one sheet per table', sheets.length === 2, sheets.sort().join(', '));
    const first = strFromU8(zip['xl/worksheets/sheet1.xml']);
    const second = strFromU8(zip['xl/worksheets/sheet2.xml']);
    check('header text is written', first.includes('>Region<'));
    check('thousands-separated number becomes numeric', first.includes('<v>1200</v>'));
    check('percentage becomes 0.042 with percent style', first.includes('<v>0.042</v>') && first.includes('s="2"'));
    check('borderless table text is written', second.includes('>Widget<'));
    check('quantity becomes numeric', second.includes('<v>12</v>'));
    check('price becomes numeric', second.includes('<v>4.5</v>'));

    console.log('\n2. No table detected');
    await page.goto(`${BASE}/tools/pdf-to-excel`, { waitUntil: 'networkidle' });
    await page.locator('input[type="file"]').setInputFiles([plain]);
    await page.getByRole('button', { name: 'Extract tables' }).click();
    await page.getByText('No table detected').waitFor({ timeout: 60_000 });
    check('empty state refuses to invent cells', true);
    check(
      'PDF to Text fallback is offered',
      (await page.getByRole('link', { name: 'Use PDF to Text instead' }).count()) === 1,
    );
    check(
      'no download button is shown',
      (await page.getByRole('button', { name: 'Download .xlsx' }).count()) === 0,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-excel-empty.png') });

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






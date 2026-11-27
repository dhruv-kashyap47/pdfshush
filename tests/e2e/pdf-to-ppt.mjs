/**
 * PDF to PowerPoint end-to-end.
 *
 * Converts a 3-page PDF, then opens the .pptx as a ZIP and asserts three slide
 * parts and three embedded images. Also checks the "one image per slide" copy.
 *
 *   pnpm dev
 *   node tests/e2e/pdf-to-ppt.mjs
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

async function buildPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 3; index += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Slide source page ${index + 1}`, { x: 60, y: 760, size: 22, font });
    page.drawText('Rendered as a picture, not editable text.', { x: 60, y: 720, size: 12, font });
  }
  return Buffer.from(await doc.save());
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const fixture = path.join(FIXTURES, 'pdf-to-ppt.pdf');
  await writeFile(fixture, await buildPdf());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. PDF to PowerPoint');
    await page.goto(`${BASE}/tools/pdf-to-ppt`, { waitUntil: 'networkidle' });
    await page.getByText('One image per slide, not editable').waitFor({ timeout: 15_000 });
    check('honest image-slide disclosure is on the page', true);

    await page.locator('input[type="file"]').setInputFiles([fixture]);
    await page.getByRole('button', { name: 'Convert to PowerPoint' }).click();
    try {
      await page.getByRole('button', { name: 'Download .pptx' }).waitFor({ timeout: 180_000 });
    } catch (error) {
      console.log('console:', consoleErrors.slice(0, 8));
      console.log('body:', (await page.locator('body').innerText()).slice(0, 2000));
      await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-ppt-failure.png'), fullPage: true });
      throw error;
    }

    const [downloadEvent] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      page.getByRole('button', { name: 'Download .pptx' }).click(),
    ]);
    const bytes = await readFile(await downloadEvent.path());
    check('download is a .pptx ZIP', bytes.subarray(0, 2).toString('latin1') === 'PK', downloadEvent.suggestedFilename());
    check('suggested name is .pptx', /\.pptx$/i.test(downloadEvent.suggestedFilename()));

    const zip = unzipSync(new Uint8Array(bytes));
    const slides = Object.keys(zip).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
    const media = Object.keys(zip).filter((name) => /^ppt\/media\/.+\.(png|jpe?g)$/i.test(name));
    check('three slides exist', slides.length === 3, slides.sort().join(', '));
    check('three page images exist', media.length === 3, media.sort().join(', '));

    const presentation = strFromU8(zip['ppt/presentation.xml']);
    check('slide size is written', /<p:sldSz[^>]*cx="\d+"[^>]*cy="\d+"/.test(presentation));
    const slide1 = strFromU8(zip['ppt/slides/slide1.xml']);
    check('slide 1 carries a picture', /<p:pic>/.test(slide1));
    check('slide 1 has no editable text run from the page', !/Slide source page 1/.test(slide1));

    await page.getByText(/Every slide is a picture of the page/i).waitFor({ timeout: 10_000 });
    check('result repeats the non-editable warning', true);
    await page.screenshot({ path: path.join(ARTIFACTS, 'pdf-to-ppt-result.png') });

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



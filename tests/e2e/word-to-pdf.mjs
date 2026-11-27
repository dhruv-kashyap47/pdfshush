/**
 * Word to PDF end-to-end.
 *
 * Builds a real .docx fixture at run time (headings, bold, a table, an image,
 * a header/footer and three explicit pages), drives the real tool in Edge, then
 * opens the downloaded PDF and asserts its page count and page size. The
 * fixture is generated rather than checked in so the shape is visible here.
 *
 *   pnpm dev
 *   node tests/e2e/word-to-pdf.mjs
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

const {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} = requireWeb('docx');
const { PDFDocument } = requireCore('@cantoo/pdf-lib');

/** A real 1x1 PNG; Word embeds it as a picture, not a link. */
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
);

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function buildDocx() {
  const cell = (text, bold = false) =>
    new TableCell({
      width: { size: 33, type: WidthType.PERCENTAGE },
      children: [new Paragraph({ children: [new TextRun({ text, bold })] })],
    });

  const doc = new Document({
    creator: 'PDFShush E2E',
    title: 'Word to PDF fixture',
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 }, // A4 in twips
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [new TextRun({ text: 'PDFShush fixture header', size: 18, color: '666666' })],
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                children: [new TextRun({ text: 'Confidential · page footer', size: 18, color: '666666' })],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({ text: 'Quarterly Report', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({
            children: [
              new TextRun({ text: 'Prepared for the board', bold: true }),
              new TextRun({ text: ' · ' }),
              new TextRun({ text: 'bold, regular and a table', italics: true }),
            ],
          }),
          new Paragraph({ children: [new TextRun({ text: ' ' })] }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [cell('Region', true), cell('Revenue', true), cell('Change', true)],
              }),
              new TableRow({ children: [cell('North'), cell('120,000'), cell('+4.2%')] }),
              new TableRow({ children: [cell('South'), cell('98,500'), cell('-1.1%')] }),
            ],
          }),
          new Paragraph({
            children: [
              new ImageRun({
                type: 'png',
                data: PNG_1PX,
                transformation: { width: 120, height: 60 },
                altText: { name: 'Fixture image', description: 'A one-pixel test image' },
              }),
            ],
          }),
          new Paragraph({ children: [new PageBreak()] }),
          new Paragraph({ text: 'Page two', heading: HeadingLevel.HEADING_2 }),
          new Paragraph({
            children: [
              new TextRun({ text: 'A paragraph on page two. ' }),
              new TextRun({ text: 'This line exists to prove the page break was preserved.', italics: true }),
            ],
          }),
          new Paragraph({ children: [new PageBreak()] }),
          new Paragraph({ text: 'Page three', heading: HeadingLevel.HEADING_2 }),
          new Paragraph({ text: 'First bullet', bullet: { level: 0 } }),
          new Paragraph({ text: 'Second bullet', bullet: { level: 0 } }),
          new Paragraph({ text: 'Third bullet', bullet: { level: 0 } }),
        ],
      },
    ],
  });

  return Packer.toBuffer(doc);
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const fixture = path.join(FIXTURES, 'word-to-pdf-fixture.docx');
  await writeFile(fixture, await buildDocx());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. Word to PDF');
    await page.goto(`${BASE}/tools/word-to-pdf`, { waitUntil: 'networkidle' });
    await page.getByText('What this keeps, and what it changes').waitFor({ timeout: 15_000 });
    check('honest raster disclosure is on the page', true);
    check(
      'page says text is not selectable',
      (await page.getByText(/not selectable unless you enable OCR/i).count()) > 0,
    );

    await page.locator('input[type="file"]').setInputFiles([fixture]);
    await page.getByRole('button', { name: 'Convert to PDF' }).waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Convert to PDF' }).click();

    try {
      await page.getByRole('button', { name: 'Download .pdf' }).waitFor({ timeout: 180_000 });
    } catch (error) {
      console.log('console:', consoleErrors.slice(0, 10));
      console.log('body:', (await page.locator('body').innerText()).slice(0, 2500));
      await page.screenshot({ path: path.join(ARTIFACTS, 'word-to-pdf-failure.png'), fullPage: true });
      throw error;
    }
    const [downloadEvent] = await Promise.all([
      page.waitForEvent('download', { timeout: 180_000 }),
      page.getByRole('button', { name: 'Download .pdf' }).click(),
    ]);
    const downloaded = await readFile(await downloadEvent.path());
    check(
      'download is a PDF',
      downloaded.subarray(0, 5).toString('latin1') === '%PDF-',
      `${downloadEvent.suggestedFilename()} ${downloaded.length}B`,
    );
    check('suggested name is .pdf', /\.pdf$/i.test(downloadEvent.suggestedFilename()));

    const opened = await PDFDocument.load(downloaded);
    check('page count is 3', opened.getPageCount() === 3, `${opened.getPageCount()} pages`);
    const first = opened.getPage(0).getSize();
    check(
      'A4 page size is preserved',
      Math.abs(first.width - 595.5) < 8 && Math.abs(first.height - 842.25) < 8,
      `${first.width.toFixed(1)} × ${first.height.toFixed(1)} pt`,
    );
    check('captured page has real image bytes', downloaded.length > 20_000, `${downloaded.length}B`);

    await page.getByText(/Text is an image/i).waitFor({ timeout: 10_000 });
    check('result discloses the image-only text', true);
    await page.screenshot({ path: path.join(ARTIFACTS, 'word-to-pdf-result.png') });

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



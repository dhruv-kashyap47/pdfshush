/**
 * Batch convert end-to-end.
 *
 * 1. PDF -> Word over three good PDFs and one corrupt one: three done rows, one
 *    failed row with Retry, and a ZIP containing exactly the three .docx files.
 * 2. Word -> PDF over a generated .docx: one done row, one PDF in the ZIP.
 *
 *   pnpm dev
 *   node tests/e2e/convert-batch.mjs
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
const { Document, Packer, Paragraph, TextRun } = requireWeb('docx');
const { unzipSync } = requireWeb('fflate');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function waitFor(fn, timeoutMs = 60_000, label = 'condition') {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

async function buildPdf(index) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText(`Batch source ${index}`, { x: 60, y: 760, size: 22, font });
  page.drawText('This paragraph becomes a Word paragraph.', { x: 60, y: 720, size: 11, font });
  return Buffer.from(await doc.save());
}

async function buildDocx() {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: 'Batch Word fixture' }),
          new Paragraph({ children: [new TextRun({ text: 'One page for the batch queue.', bold: true })] }),
        ],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

async function downloadZip(page, label) {
  const [downloadEvent] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.getByRole('button', { name: label }).click(),
  ]);
  const bytes = await readFile(await downloadEvent.path());
  return unzipSync(new Uint8Array(bytes));
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const pdfs = [];
  for (let index = 1; index <= 3; index += 1) {
    const file = path.join(FIXTURES, `batch-${index}.pdf`);
    await writeFile(file, await buildPdf(index));
    pdfs.push(file);
  }
  const broken = path.join(FIXTURES, 'batch-broken.pdf');
  await writeFile(broken, 'this is not a pdf');
  const docx = path.join(FIXTURES, 'batch-word.docx');
  await writeFile(docx, await buildDocx());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. PDF → Word: three good files and one failure');
    await page.goto(`${BASE}/tools/convert-batch`, { waitUntil: 'networkidle' });
    await page.getByText('PDF → Word (.docx)').waitFor({ timeout: 15_000 });

    const faq = page.getByTestId('tool-faq');
    await faq.waitFor({ timeout: 15_000 });
    const faqText = (await faq.textContent()) ?? '';
    check(
      'the batch Excel confidence FAQ renders',
      faqText.includes('Is a batch Excel extraction checked?') &&
        faqText.includes('without the single-file preview or confidence score'),
    );
    const faqSchema = await waitFor(
      async () => {
        const texts = await page
          .locator('script[type="application/ld+json"]')
          .evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ''));
        return (
          texts.find(
            (text) =>
              text.includes('"@type":"FAQPage"') &&
              text.includes('Is a batch Excel extraction checked?'),
          ) ?? false
        );
      },
      15_000,
      'FAQ structured data',
    );
    check('FAQ structured data carries the entry', Boolean(faqSchema));

    await page.locator('input[type="file"]').setInputFiles([...pdfs, broken]);
    await page.getByRole('button', { name: /Convert 4/ }).click();

    await waitFor(
      async () => (await page.locator('[data-testid="batch-row-done"]').count()) === 3,
      180_000,
      'three done rows',
    );
    await waitFor(
      async () => (await page.locator('[data-testid="batch-row-error"]').count()) === 1,
      60_000,
      'one failed row',
    );
    check('three files converted', true);
    check('the corrupt PDF is a named failure', true);
    check(
      'a Retry button is shown for the failure',
      (await page.getByRole('button', { name: 'Retry' }).count()) === 1,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'convert-batch-pdf.png'), fullPage: true });

    const zip = await downloadZip(page, /Download \.zip \(3\)/);
    const entries = Object.keys(zip).filter((name) => /\.docx$/i.test(name));
    check('ZIP contains three .docx files', entries.length === 3, entries.sort().join(', '));
    check(
      'every .docx is a ZIP container',
      entries.every((name) => zip[name] && zip[name][0] === 0x50 && zip[name][1] === 0x4b),
    );

    console.log('\n2. Word → PDF');
    await page.getByRole('button', { name: /Word \(\.docx\) → PDF/ }).click();
    await page.locator('input[type="file"]').setInputFiles([docx]);
    await page.getByRole('button', { name: /Convert 1/ }).click();
    await waitFor(
      async () => (await page.locator('[data-testid="batch-row-done"]').count()) === 1,
      180_000,
      'one done Word row',
    );
    const wordZip = await downloadZip(page, /Download \.zip \(1\)/);
    const pdfEntries = Object.keys(wordZip).filter((name) => /\.pdf$/i.test(name));
    check('ZIP contains one PDF', pdfEntries.length === 1, pdfEntries.join(', '));
    const pdf = pdfEntries[0] ? wordZip[pdfEntries[0]] : undefined;
    check(
      'the PDF has magic bytes',
      Boolean(pdf && new TextDecoder().decode(pdf.subarray(0, 5)) === '%PDF-'),
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'convert-batch-word.png'), fullPage: true });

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

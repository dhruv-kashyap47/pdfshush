/**
 * Sign workflow end-to-end.
 *
 * One sender page, two signer pages. The sender uploads a 2-page PDF, places a
 * field for each signer, and creates two links. Each signer draws and submits.
 * The sender then seals the PDF in the browser worker and downloads it. The
 * sealed file must have the original two pages plus the audit page.
 *
 * Requires the Worker on :8787 with R2 + D1 local bindings and a
 * SIGN_TOKEN_KEY in .dev.vars (the audit chain is keyed):
 *   pnpm db:local
 *   pnpm dev        # terminal 1
 *   pnpm dev:edge   # terminal 2
 *   node tests/e2e/sign-workflow.mjs
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

// Sign & route is off while the deployment has no R2 bucket. Keep the suite in
// the tree, but skip it unless the operator explicitly re-enabled the feature.
if (process.env.SIGN_ROUTE_E2E !== '1') {
  console.log('Sign & route E2E skipped: the feature is disabled until R2 is available.');
  console.log('After enabling SIGN_ROUTE_ENABLED=on and the DOCUMENTS binding, run with SIGN_ROUTE_E2E=1.');
  process.exit(0);
}

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ARTIFACTS = path.join(HERE, 'artifacts');
const FIXTURES = path.join(HERE, 'fixtures');

const requireCore = createRequire(path.join(ROOT, 'packages', 'pdf-core', 'package.json'));
const { PDFDocument, StandardFonts } = requireCore('@cantoo/pdf-lib');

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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last.message}` : ''}`);
}

async function drawStroke(page) {
  const canvas = page.getByTestId('signature-canvas-draw');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('signature canvas has no box');
  const y = box.y + box.height * 0.55;
  await page.mouse.move(box.x + box.width * 0.2, y);
  await page.mouse.down();
  for (let step = 1; step <= 12; step += 1) {
    const t = step / 12;
    await page.mouse.move(
      box.x + box.width * (0.2 + t * 0.6),
      y + Math.sin(t * Math.PI * 2) * box.height * 0.18,
      { steps: 2 },
    );
  }
  await page.mouse.up();
}

async function buildPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < 2; index += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText('Consulting agreement', { x: 60, y: 760, size: 22, font });
    page.drawText(`Page ${index + 1} of the agreement.`, { x: 60, y: 720, size: 11, font });
  }
  return Buffer.from(await doc.save());
}

async function signLink(page, link) {
  await page.goto(link, { waitUntil: 'networkidle' });
  await page.getByText('Review and sign').waitFor({ timeout: 30_000 }).catch(() => undefined);
  await page.locator('img[alt^="Page "]').first().waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Add signature' }).click();
  await page.getByTestId('signature-pad-dialog').waitFor({ timeout: 15_000 });
  await drawStroke(page);
  const use = page.getByTestId('signature-use');
  await waitFor(async () => ((await use.isEnabled()) ? true : null), 10_000, 'Use signature enabled');
  await use.click();
  await page.getByRole('button', { name: 'Sign document' }).click();
  await page.getByText('Your signature is recorded').waitFor({ timeout: 60_000 });
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const fixture = path.join(FIXTURES, 'sign-workflow.pdf');
  await writeFile(fixture, await buildPdf());

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const sender = await context.newPage();
  const consoleErrors = [];
  sender.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  sender.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. Sender prepares and sends');
    await sender.goto(`${BASE}/tools/sign-workflow`, { waitUntil: 'networkidle' });
    await sender.getByText('Prepare a document').waitFor({ timeout: 20_000 });
    await sender.getByTestId('sign-file').setInputFiles([fixture]);
    await sender.locator('img[alt="Page 1"]').waitFor({ timeout: 60_000 });
    await sender.locator('img[alt="Page 2"]').waitFor({ timeout: 60_000 });
    check('two page previews render', true);

    const name1 = sender.getByLabel('Signer 1 name');
    await name1.fill('Ada Lovelace');
    await sender.getByTestId('sign-add-signer').click();
    await sender.getByLabel('Signer 2 name').fill('Grace Hopper');

    await sender.getByRole('button', { name: 'Place field' }).nth(0).click();
    await sender.getByRole('button', { name: 'Page 1' }).click();
    await sender.getByRole('button', { name: 'Place field' }).nth(1).click();
    await sender.getByRole('button', { name: 'Page 2' }).click();
    check('two signature fields placed', (await sender.getByLabel('Remove field').count()) === 2);

    await sender.getByTestId('sign-send').click();
    await sender.getByText('Signing links created', { exact: true }).waitFor({ timeout: 90_000 });
    const links = await sender
      .locator('code')
      .filter({ hasText: '/sign/' })
      .allTextContents();
    check('two signing links were created', links.length === 2, `${links.length} links`);
    await sender.screenshot({ path: path.join(ARTIFACTS, 'sign-workflow-links.png'), fullPage: true });

    console.log('\n2. Two signers sign');
    const signerA = await context.newPage();
    await signLink(signerA, links[0]);
    check('first signer recorded', true);
    const signerB = await context.newPage();
    await signLink(signerB, links[1]);
    check('second signer recorded', true);
    await signerB.screenshot({ path: path.join(ARTIFACTS, 'sign-workflow-signed.png'), fullPage: true });

    console.log('\n3. Sender seals and downloads');
    await sender.bringToFront();
    await sender.getByRole('button', { name: 'Refresh' }).first().click();
    await waitFor(
      async () => (await sender.getByText('All signed, ready to seal').count()) > 0,
      30_000,
      'all-signed status',
    );
    await sender.getByRole('button', { name: 'Open' }).first().click();
    await sender.getByTestId('sign-detail').waitFor({ timeout: 15_000 });
    const chain = sender.getByTestId('sign-audit-chain');
    await chain.waitFor({ timeout: 15_000 });
    const chainText = (await chain.textContent()) ?? '';
    check('audit chain is shown as intact', chainText.includes('Audit chain intact'), chainText.slice(0, 80));
    await sender.screenshot({ path: path.join(ARTIFACTS, 'sign-workflow-detail.png'), fullPage: true });
    await sender.getByTestId('sign-finalize').click();
    await sender.getByRole('button', { name: 'Download sealed PDF' }).waitFor({ timeout: 180_000 });
    check('sealed PDF is ready', true);

    const [download] = await Promise.all([
      sender.waitForEvent('download', { timeout: 60_000 }),
      sender.getByRole('button', { name: 'Download sealed PDF' }).click(),
    ]);
    const bytes = await readFile(await download.path());
    check('download is a PDF', bytes.subarray(0, 5).toString('latin1') === '%PDF-', `${bytes.length}B`);
    const opened = await PDFDocument.load(bytes);
    check('sealed PDF has the two pages plus the audit page', opened.getPageCount() === 3, `${opened.getPageCount()} pages`);
    await sender.screenshot({ path: path.join(ARTIFACTS, 'sign-workflow-sealed.png'), fullPage: true });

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

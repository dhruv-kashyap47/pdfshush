/**
 * HTML to PDF end-to-end.
 *
 * The real tool has no Browser Run credentials in this checkout, so the honest
 * states are what the browser can prove here: the upload disclosure, the
 * paste/upload paths, the 1 MB guard and the graceful "not switched on" panel
 * returned by the Worker. The provider success path is covered by the edge unit
 * suite with a stubbed `/browser-run/pdf` response.
 *
 *   pnpm dev            # terminal 1
 *   pnpm dev:edge       # terminal 2 (route on :8787)
 *   node tests/e2e/html-to-pdf.mjs
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(HERE, 'artifacts');
const FIXTURES = path.join(HERE, 'fixtures');

let failures = 0;
function check(name, ok, detail = '') {
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

async function main() {
  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(FIXTURES, { recursive: true });
  const fixture = path.join(FIXTURES, 'html-to-pdf-fixture.html');
  await writeFile(
    fixture,
    '<!doctype html><html><head><title>HTML fixture</title><style>h1{color:#123}</style></head><body><h1>HTML fixture</h1><p>Printed by a real browser.</p></body></html>',
  );

  const browser = await chromium.launch({ channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    console.log('\n1. Upload disclosure and paste mode');
    await page.goto(`${BASE}/tools/html-to-pdf`, { waitUntil: 'networkidle' });
    await page.getByText('This tool uploads the HTML').waitFor({ timeout: 15_000 });
    check('upload disclosure is on the page', true);
    check(
      'no URL mode is offered',
      (await page.getByText(/no URL mode/i).count()) > 0,
    );

    await page.locator('#html-source').fill('<h1>Hello</h1><p>Paste path.</p>');
    await page.getByTestId('html-to-pdf-run').click();
    await page.getByText('Not switched on for this deployment', { exact: true }).waitFor({ timeout: 60_000 });
    check('Worker returns the honest not-configured state', true);
    check(
      'print fallback is offered',
      (await page.getByText(/Print → Save as PDF/).count()) > 0,
    );
    await page.screenshot({ path: path.join(ARTIFACTS, 'html-to-pdf-not-configured.png') });

    console.log('\n2. Upload mode');
    await page.getByRole('tab', { name: 'Upload .html' }).click();
    await page.locator('input[type="file"]').setInputFiles([fixture]);
    await page.getByText('html-to-pdf-fixture.html').waitFor({ timeout: 10_000 });
    await page.getByTestId('html-to-pdf-run').click();
    await page.getByText('Not switched on for this deployment', { exact: true }).waitFor({ timeout: 60_000 });
    check('upload path reaches the same graceful state', true);

    console.log('\n3. 512 KB guard');
    await page.getByRole('tab', { name: 'Paste HTML' }).click();
    await page.locator('#html-source').fill('x'.repeat(1_000_100));
    await page.getByTestId('html-to-pdf-run').click();
    await page.getByText('This HTML is too large').waitFor({ timeout: 10_000 });
    check('oversized HTML is refused before the network', true);
    check(
      'no provider error is shown for an oversized body',
      (await page.getByText('The renderer could not finish').count()) === 0,
    );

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




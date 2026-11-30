/**
 * Conversion benchmark runner.
 *
 * Drives the shipped tool pages in a real browser, downloads the artifact the
 * user would get, and scores it against the fixture's truth model. Nothing is
 * imported from `apps/web` directly: if a tool breaks in the UI, in the worker
 * pool or in the download path, this run fails the same way a user would.
 *
 *   pnpm dev
 *   node tests/convert/run.mjs
 *   node tests/convert/run.mjs --only invoice-ruled,table-borderless
 *   node tests/convert/run.mjs --tools pdf-to-text,pdf-to-word --out baseline
 *
 * The first run builds fixtures. `--rebuild` forces a fresh build; that is the
 * only step that needs the browser's print-to-PDF support rather than the
 * product itself.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preflight } from '../support/preflight.mjs';
import { buildAll, FIXTURE_DIR } from './build.mjs';
import { scoreDocx, scoreImages, scorePptx, scoreText, scoreXlsx } from './score.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACTS = path.join(HERE, 'artifacts');
const RESULTS = path.join(HERE, 'results');

/**
 * 127.0.0.1, not `localhost`: on a machine where another dev server owns
 * ::1:5173, `localhost` resolves to IPv6 and lands on the wrong app entirely.
 */
const BASE = (process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173').replace(/\/$/, '');
const CHANNEL = process.env.PW_CHANNEL ?? 'msedge';
const TIMEOUT_MS = Number(process.env.CONVERT_TIMEOUT_MS ?? 240_000);

/** The five converters, with the label each one gives its result button. */
const TOOLS = {
  'pdf-to-text': {
    name: 'Text',
    button: 'Extract text',
    download: 'Download .txt',
    extension: 'txt',
    score: (truth, bytes) => scoreText(truth, bytes),
  },
  'pdf-to-word': {
    name: 'Word',
    button: 'Convert to Word',
    download: 'Download .docx',
    extension: 'docx',
    score: (truth, bytes) => scoreDocx(truth, bytes),
  },
  'pdf-to-excel': {
    name: 'Excel',
    button: 'Extract tables',
    download: 'Download .xlsx',
    extension: 'xlsx',
    score: (truth, bytes) => scoreXlsx(truth, bytes),
  },
  'pdf-to-ppt': {
    name: 'PowerPoint',
    button: 'Convert to PowerPoint',
    download: 'Download .pptx',
    extension: 'pptx',
    score: (truth, bytes) => scorePptx(truth, bytes),
  },
  'pdf-to-jpg': {
    name: 'JPG',
    button: 'Convert to JPG',
    download: 'Download ZIP',
    extension: 'zip',
    // The tool opens at 1600 px; the width metric asserts the option is honoured.
    score: (truth, bytes) => scoreImages(truth, bytes, 1600),
  },
};

function parseArgs(argv) {
  const list = (flag) => {
    const index = argv.indexOf(flag);
    return index >= 0 && argv[index + 1] ? argv[index + 1].split(',').filter(Boolean) : null;
  };
  return {
    only: list('--only'),
    tools: list('--tools'),
    out: list('--out')?.[0] ?? 'latest',
    rebuild: argv.includes('--rebuild'),
  };
}

const percent = (value) => (value === null || value === undefined ? '  --  ' : `${(value * 100).toFixed(1).padStart(5)}%`);
const mean = (values) => {
  const usable = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
  return usable.length === 0 ? null : usable.reduce((sum, value) => sum + value, 0) / usable.length;
};

/**
 * Runs one conversion. Returns the downloaded bytes, or a typed result that the
 * table can print without special-casing each tool at the call site.
 */
async function convert(context, slug, tool, pdfPath) {
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/i.test(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  try {
    await page.goto(`${BASE}/tools/${slug}`, { waitUntil: 'networkidle', timeout: 60_000 });
    await page.locator('input[type="file"]').setInputFiles(pdfPath);
    // The convert button is enabled before a file is staged, so a click that
    // lands too early is silently ignored. Wait for the dropzone to show the
    // name the user would see, then act.
    await page
      .getByText(path.basename(pdfPath), { exact: false })
      .first()
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);

    const started = Date.now();
    await page.getByRole('button', { name: tool.button }).click({ timeout: 60_000 });
    const downloadControl = page
      .getByRole('button', { name: tool.download })
      .or(page.getByRole('link', { name: tool.download }));
    await downloadControl.first().waitFor({ timeout: TIMEOUT_MS });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60_000 }),
      downloadControl.first().click(),
    ]);
    const bytes = await readFile(await download.path());
    return { bytes, ms: Date.now() - started, name: download.suggestedFilename(), consoleErrors };
  } catch (error) {
    return { error: error instanceof Error ? error.message.split('\n')[0] : String(error), consoleErrors };
  } finally {
    await page.close();
  }
}

function printFixtureRow(fixtureId, scores) {
  const cells = [`  ${fixtureId.padEnd(20)}`];
  if (scores.error) {
    cells.push(`FAILED: ${scores.error}`);
    return cells.join(' ');
  }
  if (scores.skipped) {
    cells.push(`skipped (${scores.reason})`);
    return cells.join(' ');
  }
  cells.push(
    `text ${percent(scores.recall)} / ${percent(scores.precision)} / ${percent(scores.f1)}`,
    `order ${percent(scores.order?.score ?? null)}`,
    `join ${percent(scores.join?.score ?? null)}`,
  );
  if (scores.headings) cells.push(`headings ${scores.headings.found}/${scores.headings.expected}`);
  if (scores.tables) {
    cells.push(`tables ${scores.tables.found}/${scores.tables.expected}`);
    if (scores.tables.cellAccuracy !== undefined) {
      cells.push(`cells ${percent(scores.tables.cellAccuracy)}`);
    }
  }
  if (scores.cellAccuracy !== undefined) cells.push(`cells ${percent(scores.cellAccuracy)}`);
  if (scores.numeric) cells.push(`numeric ${percent(scores.numeric.accuracy)}`);
  if (scores.styles) {
    cells.push(
      `bold ${percent(scores.styles.boldFound)}/${percent(scores.styles.boldExpected)}`,
      `italic ${percent(scores.styles.italicFound)}/${percent(scores.styles.italicExpected)}`,
    );
  }
  if (scores.images) cells.push(`images ${scores.images.found}/${scores.images.expected}`);
  if (scores.slides) cells.push(`slides ${scores.slides.found}/${scores.slides.expected}`);
  if (scores.editableRecall !== undefined) cells.push(`editable ${percent(scores.editableRecall)}`);
  if (scores.count) cells.push(`images ${scores.count.found}/${scores.count.expected}`);
  if (scores.width) cells.push(`width ${scores.width.ok}/${scores.width.total}`);
  return cells.join(' ');
}

function summarize(toolSlug, results) {
  const rows = results.filter((result) => result.tool === toolSlug && !result.scores.error && !result.scores.skipped);
  const summary = {
    runs: rows.length,
    failures: results.filter((result) => result.tool === toolSlug && result.scores.error).length,
    skipped: results.filter((result) => result.tool === toolSlug && result.scores.skipped).length,
    recall: mean(rows.map((row) => row.scores.recall)),
    precision: mean(rows.map((row) => row.scores.precision)),
    f1: mean(rows.map((row) => row.scores.f1)),
    order: mean(rows.map((row) => row.scores.order?.score ?? null)),
    join: mean(rows.map((row) => row.scores.join?.score ?? null)),
    medianMs: (() => {
      const times = rows.map((row) => row.ms).filter(Number.isFinite).sort((a, b) => a - b);
      return times.length === 0 ? null : times[Math.floor(times.length / 2)];
    })(),
  };
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const healthy = await preflight();
  if (!healthy) process.exit(1);

  const manifestPath = path.join(FIXTURE_DIR, 'manifest.json');
  if (args.rebuild || !existsSync(manifestPath)) {
    console.log('\nBuilding fixtures...');
    await buildAll({ only: args.only });
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const fixtures = args.only ? manifest.filter((entry) => args.only.includes(entry.id)) : manifest;
  if (fixtures.length === 0) {
    console.error('No fixtures matched. Run without --only to build the full corpus.');
    process.exit(1);
  }
  const toolSlugs = args.tools ?? Object.keys(TOOLS);
  for (const slug of toolSlugs) {
    if (!TOOLS[slug]) {
      console.error(`Unknown tool: ${slug}. Known: ${Object.keys(TOOLS).join(', ')}`);
      process.exit(1);
    }
  }

  await mkdir(ARTIFACTS, { recursive: true });
  await mkdir(RESULTS, { recursive: true });

  const browser = await chromium.launch({ channel: CHANNEL });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const results = [];

  try {
    for (const slug of toolSlugs) {
      const tool = TOOLS[slug];
      console.log(`\n=== ${tool.name} (${slug}) ===`);
      for (const fixture of fixtures) {
        const truth = JSON.parse(await readFile(path.join(FIXTURE_DIR, fixture.truth), 'utf8'));
        const pdfPath = path.join(FIXTURE_DIR, fixture.pdf);
        const outcome = await convert(context, slug, tool, pdfPath);

        let scores;
        let bytes = 0;
        if (outcome.error) {
          const hasTables = truth.blocks.some((block) => block.kind === 'table');
          // "No table detected" is the correct answer for a document without
          // tables, so it is a skip rather than a failure for Excel only.
          scores =
            slug === 'pdf-to-excel' && !hasTables
              ? { skipped: true, reason: 'no tables in source' }
              : { error: outcome.error };
        } else {
          bytes = outcome.bytes.byteLength;
          await writeFile(
            path.join(ARTIFACTS, `${fixture.id}.${tool.extension}`),
            outcome.bytes,
          );
          try {
            scores = tool.score(truth, outcome.bytes);
          } catch (error) {
            scores = { error: `scorer: ${error instanceof Error ? error.message : error}` };
          }
        }

        const row = {
          fixture: fixture.id,
          tool: slug,
          ms: outcome.ms ?? null,
          bytes,
          consoleErrors: outcome.consoleErrors ?? [],
          scores,
        };
        results.push(row);
        console.log(printFixtureRow(fixture.id, scores));
      }
    }
  } finally {
    await browser.close();
  }

  console.log('\n=== Summary ===');
  console.log('tool              runs  fail  skip   recall  precision      f1   order    join   median');
  for (const slug of toolSlugs) {
    const summary = summarize(slug, results);
    console.log(
      `${TOOLS[slug].name.padEnd(16)} ${String(summary.runs).padStart(4)}  ${String(summary.failures).padStart(4)}  ${String(summary.skipped).padStart(4)}   ${percent(summary.recall)}  ${percent(summary.precision)}  ${percent(summary.f1)}  ${percent(summary.order)}  ${percent(summary.join)}  ${summary.medianMs === null ? '--' : `${(summary.medianMs / 1000).toFixed(1)}s`}`,
    );
  }

  const report = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    fixtures: fixtures.map((fixture) => fixture.id),
    results,
    summary: Object.fromEntries(toolSlugs.map((slug) => [slug, summarize(slug, results)])),
  };
  const output = path.join(RESULTS, `${args.out}.json`);
  await writeFile(output, JSON.stringify(report, null, 2));
  console.log(`\nWrote ${path.relative(ROOT, output)}`);
}

const ROOT = path.resolve(HERE, '..', '..');
main().catch((error) => {
  console.error(error);
  process.exit(1);
});

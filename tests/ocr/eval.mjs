/**
 * OCR benchmark runner.
 *
 * Generates the ground-truth corpus, recognizes every fixture with the same
 * Tesseract build the browser uses, and scores the text.
 *
 *   node tests/ocr/eval.mjs                       # full run, default label
 *   node tests/ocr/eval.mjs --out baseline        # save under a label
 *   node tests/ocr/eval.mjs --compare baseline    # show deltas
 *   node tests/ocr/eval.mjs --only clean-letter,skew-5deg
 *   node tests/ocr/eval.mjs --variant 4.0.0       # float "best" models
 *   node tests/ocr/eval.mjs --preprocess          # route through product preprocessing
 *
 * This measures *recognition*. The text-layer path (placement, fonts, PDF
 * extraction) is covered by tests/e2e/ocr.mjs in a real browser.
 */

import { canvas, tesseract, webResolve } from './deps.mjs';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURES } from './corpus.mjs';
import { degrade, renderDocument } from './harness.mjs';
import { aggregate, normalize, score } from './metrics.mjs';

// The benchmark imports the product's own preprocessing and orientation code.
// That is the whole point: a benchmark that reimplements the pipeline measures
// the reimplementation. The loader teaches Node the `.js` -> `.ts` specifier
// fallback the sources are written with.
register(new URL('./ts-loader.mjs', import.meta.url));

const { preprocessForOcr } = await import('../../packages/pdf-core/src/ocr/preprocess.ts');
const { recognizeOriented } = await import('../../packages/pdf-core/src/ocr/orientation.ts');

const { createCanvas, loadImage } = canvas;
const { createWorker, OEM } = tesseract;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const CORPUS_DIR = path.join(HERE, 'corpus');
const RESULTS_DIR = path.join(HERE, 'results');
const TESSDATA_DIR = path.join(HERE, 'tessdata');
const CACHE_DIR = path.join(HERE, '.cache');

/* ------------------------------------------------------------------- args */

function parseArgs(argv) {
  const options = {
    only: null,
    groups: null,
    variant: '4.0.0_best_int',
    label: 'current',
    compare: null,
    preprocess: false,
    profile: 'auto',
    contrastFloor: null,
    minDeskewDeg: null,
    orient: false,
    refresh: false,
    diff: false,
    psm: 'AUTO',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--only') options.only = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--group') options.groups = String(argv[++i]).split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--variant') options.variant = String(argv[++i]);
    else if (arg === '--out') options.label = String(argv[++i]);
    else if (arg === '--compare') options.compare = String(argv[++i]);
    else if (arg === '--preprocess') options.preprocess = true;
    else if (arg === '--orient') {
      options.orient = true;
      options.preprocess = true;
    }
    else if (arg === '--profile') {
      options.preprocess = true;
      options.profile = String(argv[++i]);
    }
    else if (arg === '--contrast-floor') {
      options.contrastFloor = Number(argv[++i]);
    }
    else if (arg === '--min-deskew') {
      options.minDeskewDeg = Number(argv[++i]);
    }
    else if (arg === '--refresh') options.refresh = true;
    else if (arg === '--diff') options.diff = true;
    else if (arg === '--psm') options.psm = String(argv[++i]);
  }
  return options;
}

/* ---------------------------------------------------------------- corpus */

function selectedFixtures(options) {
  return FIXTURES.filter((fixture) => {
    if (options.only && !options.only.includes(fixture.id)) return false;
    if (options.groups && !options.groups.includes(fixture.group)) return false;
    return true;
  });
}

/**
 * Renders a fixture to PNG. The cache key is the fixture definition itself, so
 * editing a fixture's text or damage list invalidates its image automatically.
 */
async function ensureFixtureImage(fixture, refresh) {
  mkdirSync(CORPUS_DIR, { recursive: true });
  const file = path.join(CORPUS_DIR, `${fixture.id}.png`);
  const key = createHash('sha1')
    .update(JSON.stringify({ b: fixture.blocks, p: fixture.page, d: fixture.dpi, m: fixture.marginIn, g: fixture.degrade }))
    .digest('hex')
    .slice(0, 12);
  const stampFile = path.join(CORPUS_DIR, `${fixture.id}.key`);

  if (!refresh && existsSync(file) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === key) {
    return file;
  }

  const { canvas, width, height, truth } = renderDocument({
    page: fixture.page ?? 'a4',
    dpi: fixture.dpi ?? 300,
    ...(fixture.marginIn !== undefined ? { marginIn: fixture.marginIn } : {}),
    blocks: fixture.blocks,
  });
  const damaged = await degrade(canvas, fixture.degrade);
  writeFileSync(file, await damaged.encode('png'));
  writeFileSync(stampFile, key);
  writeFileSync(path.join(CORPUS_DIR, `${fixture.id}.truth.txt`), truth);

  return file;
}

/* ------------------------------------------------------------- tessdata */

/**
 * Materializes `<lang>.traineddata.gz` for tesseract.js.
 *
 * Tesseract asks for `<langPath>/<lang>.traineddata.gz` and appends nothing
 * else, so each variant needs its own directory. Files are hardlinked from the
 * installed package to avoid duplicating 10 MB per language.
 */
function tessdataDirFor(lang, variant) {
  const dir = path.join(TESSDATA_DIR, variant);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${lang}.traineddata.gz`);
  if (existsSync(target) && statSync(target).size > 0) return dir;

  let packageJson;
  try {
    packageJson = webResolve.resolve(`@tesseract.js-data/${lang}/package.json`);
  } catch {
    return null;
  }
  const source = path.join(path.dirname(packageJson), variant, `${lang}.traineddata.gz`);
  if (!existsSync(source)) return null;
  try {
    linkSync(source, target);
  } catch {
    copyFileSync(source, target);
  }
  return dir;
}

/* -------------------------------------------------------------- pipeline */

let preprocessModule = null;
async function loadPreprocessor() {
  if (preprocessModule) return preprocessModule;
  preprocessModule = { preprocessForOcr };
  return preprocessModule;
}

/**
 * Reads a PNG into an RGBA buffer and optionally runs the product's
 * preprocessing over it.
 */
async function prepareImage(file, options) {
  const image = await loadImage(file);
  const canvasImage = createCanvas(image.width, image.height);
  const context = canvasImage.getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height);
  const input = { data: pixels.data, width: image.width, height: image.height };

  if (!options.preprocess) {
    return { image: input, preprocessMs: 0, skewDeg: 0 };
  }

  const started = performance.now();
  const result = preprocessForOcr(input, {
    profile: options.profile ?? 'auto',
    ...(options.contrastFloor !== null && Number.isFinite(options.contrastFloor)
      ? { contrastFloor: options.contrastFloor }
      : {}),
    ...(options.minDeskewDeg !== null && Number.isFinite(options.minDeskewDeg)
      ? { minDeskewDeg: options.minDeskewDeg }
      : {}),
  });
  return {
    image: { data: result.data, width: result.width, height: result.height },
    preprocessMs: performance.now() - started,
    skewDeg: result.skewDeg,
  };
}

/** RGBA -> PNG buffer, the same lossless hand-off the browser engine uses. */
async function encodePng(image) {
  const canvasImage = createCanvas(image.width, image.height);
  const context = canvasImage.getContext('2d');
  const pixels = context.createImageData(image.width, image.height);
  pixels.data.set(image.data);
  context.putImageData(pixels, 0, 0);
  return canvasImage.encode('png');
}

/** Tesseract blocks -> the product's `OcrPage` shape. */
function pageFromBlocks(data) {
  const lines = [];
  for (const block of data.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        const words = line.words
          .filter((word) => word.text.trim().length > 0)
          .map((word) => ({
            text: word.text,
            confidence: word.confidence,
            box: { x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1 },
          }));
        if (words.length === 0) continue;
        lines.push({
          text: line.text,
          confidence: line.confidence,
          box: { x0: line.bbox.x0, y0: line.bbox.y0, x1: line.bbox.x1, y1: line.bbox.y1 },
          ...(line.baseline
            ? {
                baseline: {
                  x0: line.baseline.x0,
                  y0: line.baseline.y0,
                  x1: line.baseline.x1,
                  y1: line.baseline.y1,
                },
              }
            : {}),
          words,
        });
      }
    }
  }
  return { lines, confidence: data.confidence };
}

function pageText(page) {
  return page.lines.map((line) => line.text).join('\n');
}

/* ------------------------------------------------------------------- run */

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const fixtures = selectedFixtures(options);
  if (fixtures.length === 0) {
    console.error('No fixtures matched.');
    process.exit(1);
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  mkdirSync(CACHE_DIR, { recursive: true });

  /** One worker per language, reused across fixtures. */
  const workers = new Map();
  const workerFor = async (lang) => {
    if (workers.has(lang)) return workers.get(lang);
    const dir = tessdataDirFor(lang, options.variant);
    if (!dir) {
      const promise = Promise.resolve(null);
      workers.set(lang, promise);
      return promise;
    }
    const promise = createWorker(lang, OEM.LSTM_ONLY, {
      langPath: dir,
      cachePath: CACHE_DIR,
      gzip: true,
      cacheMethod: 'none',
      logger: () => undefined,
    }).then(async (worker) => {
      // tesseract.js v7 defaults to SINGLE_BLOCK, which is wrong for whole pages:
      // it cannot rotate a sideways scan and flattens table structure.
      await worker.setParameters({
        tessedit_pageseg_mode: tesseract.PSM[options.psm] ?? tesseract.PSM.AUTO,
        preserve_interword_spaces: '1',
      });
      return worker;
    });
    workers.set(lang, promise);
    return promise;
  };

  const rows = [];
  const missing = [];

  for (const fixture of fixtures) {
    process.stdout.write(`  ${fixture.id.padEnd(20)} `);
    const worker = await workerFor(fixture.lang);
    if (!worker) {
      missing.push(fixture.lang);
      console.log(`skip (no ${fixture.lang} model installed)`);
      continue;
    }

    const file = await ensureFixtureImage(fixture, options.refresh);
    const truth = readFileSync(path.join(CORPUS_DIR, `${fixture.id}.truth.txt`), 'utf8');
    const prepared = await prepareImage(file, options);

    /**
     * Mirrors the browser engine: the true DPI is passed because Tesseract's
     * own estimate is unreliable and feeds its layout analysis.
     */
    let appliedDpi = null;
    const recognize = async (image, recognizeOptions) => {
      const dpi = recognizeOptions?.dpi;
      if (dpi && Number.isFinite(dpi)) {
        const rounded = Math.round(dpi);
        if (appliedDpi !== rounded) {
          await worker.setParameters({ user_defined_dpi: String(rounded) });
          appliedDpi = rounded;
        }
      }
      const png = await encodePng(image);
      // v7 leaves `blocks` out of the response unless it is asked for, and the
      // product's contract is built on word boxes.
      const { data } = await worker.recognize(png, {}, { blocks: true });
      return pageFromBlocks(data);
    };

    const started = performance.now();
    let page;
    let rotationDeg = 0;
    if (options.orient) {
      const oriented = await recognizeOriented(prepared.image, recognize, {
        dpi: fixture.dpi ?? 300,
      });
      page = oriented.page;
      rotationDeg = oriented.rotationDeg;
    } else {
      page = await recognize(prepared.image, { dpi: fixture.dpi ?? 300 });
    }
    const ms = performance.now() - started;
    const confidence = page.confidence;

    const heard = normalize(pageText(page));
    const result = score(truth, heard, { unordered: fixture.unordered === true });
    const row = {
      id: fixture.id,
      group: fixture.group,
      lang: fixture.lang,
      layer: fixture.layer,
      label: fixture.label,
      truthChars: normalize(truth).length,
      cer: result.cer,
      wer: result.wer,
      f1: result.f1,
      headline: result.headline,
      engineConfidence: confidence,
      skewDeg: prepared.skewDeg,
      rotationDeg,
      ms,
      preprocessMs: prepared.preprocessMs,
      outputChars: heard.length,
    };
    rows.push(row);

    console.log(
      `${(result.cer * 100).toFixed(2).padStart(6)}%  ${(result.wer * 100).toFixed(2).padStart(6)}%  ` +
        `F1 ${(result.f1 * 100).toFixed(1).padStart(5)}  conf ${String(Math.round(confidence)).padStart(3)}  ` +
        `${Math.round(ms).toString().padStart(5)} ms` +
        (rotationDeg ? `  turned ${rotationDeg}°` : ''),
    );

    if (options.diff && result.cer > 0.05) {
      printDiff(normalize(truth), heard);
    }
  }

  for (const [lang, workerPromise] of workers) {
    const worker = await workerPromise;
    if (worker) await worker.terminate().catch(() => undefined);
    void lang;
  }

  const summary = aggregate(rows);
  const payload = {
    label: options.label,
    variant: options.variant,
    psm: options.psm,
    preprocess: options.preprocess,
    profile: options.profile,
    orient: options.orient,
    createdAt: new Date().toISOString(),
    summary,
    rows,
  };
  writeFileSync(path.join(RESULTS_DIR, `${options.label}.json`), `${JSON.stringify(payload, null, 2)}\n`);

  printReport(rows, summary, options, missing);
}

function printDiff(truth, heard) {
  let at = 0;
  const limit = Math.min(truth.length, heard.length);
  while (at < limit && truth[at] === heard[at]) at += 1;
  const from = Math.max(0, at - 40);
  console.log(`      expected: …${truth.slice(from, at + 60)}`);
  console.log(`      heard:    …${heard.slice(from, at + 60)}`);
}

function printReport(rows, summary, options, missing) {
  console.log('');
  console.log(`variant ${options.variant}   preprocess ${options.preprocess ? options.profile : 'off'}   orient ${options.orient ? 'on' : 'off'}`);
  if (missing.length > 0) {
    console.log(`missing language models: ${[...new Set(missing)].join(', ')}`);
  }
  console.log('');
  console.log('group            docs   CER%    WER%    F1%     ms');
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.group)) groups.set(row.group, []);
    groups.get(row.group).push(row);
  }
  for (const [group, groupRows] of groups) {
    const stats = aggregate(groupRows);
    console.log(
      `${group.padEnd(16)} ${String(stats.docs).padStart(4)}  ${(stats.cer * 100).toFixed(2).padStart(6)}  ` +
        `${(stats.wer * 100).toFixed(2).padStart(6)}  ${(stats.f1 * 100).toFixed(1).padStart(5)}  ` +
        `${Math.round(stats.totalMs).toString().padStart(6)}`,
    );
  }
  console.log('');
  console.log(
    `ALL              ${String(summary.docs).padStart(4)}  ${(summary.cer * 100).toFixed(2).padStart(6)}  ` +
      `${(summary.wer * 100).toFixed(2).padStart(6)}  ${(summary.f1 * 100).toFixed(1).padStart(5)}  ` +
      `${Math.round(summary.totalMs).toString().padStart(6)}`,
  );
  console.log(
    `headline error ${(summary.headline * 100).toFixed(2)}%   median doc ${(summary.medianHeadline * 100).toFixed(2)}%   ` +
      `${summary.chars.toLocaleString()} reference characters`,
  );

  if (options.compare) {
    const baselineFile = path.join(RESULTS_DIR, `${options.compare}.json`);
    if (!existsSync(baselineFile)) {
      console.log(`\n(no baseline at ${path.relative(ROOT, baselineFile)})`);
      return;
    }
    const baseline = JSON.parse(readFileSync(baselineFile, 'utf8'));
    const byId = new Map(baseline.rows.map((row) => [row.id, row]));
    console.log(`\nchange vs ${options.compare} (negative is better):`);
    console.log('id                     CER before    CER now    delta');
    for (const row of rows) {
      const before = byId.get(row.id);
      if (!before) continue;
      const delta = (row.cer - before.cer) * 100;
      const flag = delta < -0.05 ? '  better' : delta > 0.05 ? '  WORSE' : '';
      console.log(
        `${row.id.padEnd(20)} ${(before.cer * 100).toFixed(2).padStart(9)}%  ${(row.cer * 100).toFixed(2).padStart(9)}%  ` +
          `${delta >= 0 ? '+' : ''}${delta.toFixed(2)}${flag}`,
      );
    }
    const delta = (summary.cer - baseline.summary.cer) * 100;
    console.log(
      `\noverall CER ${(baseline.summary.cer * 100).toFixed(2)}% -> ${(summary.cer * 100).toFixed(2)}% ` +
        `(${delta >= 0 ? '+' : ''}${delta.toFixed(2)} points)`,
    );
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

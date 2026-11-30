/**
 * Conversion benchmark: fixture builder.
 *
 * Fixtures are made the way most real PDFs are made: a styled document is
 * printed to PDF by Chromium. That matters more than it sounds. A hand-built
 * PDF with the standard 14 fonts carries no font metadata, so bold and italic
 * would be undetectable for a reason that has nothing to do with layout
 * quality. A browser-printed PDF embeds real font programs, real positions and
 * a real content stream, which is what the converters actually meet.
 *
 * The ground truth comes from the same declarative block list that produces the
 * HTML, so a fixture cannot drift from its own expectation.
 *
 *   node tests/convert/build.mjs
 *   node tests/convert/build.mjs --only invoice-ruled,table-borderless
 *
 * Output goes to `.fixtures/` and is not committed. Rebuilding is deterministic.
 */

import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FIXTURES, PAGE_SIZES } from './corpus.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const FIXTURE_DIR = path.join(HERE, '.fixtures');

const coreRequire = createRequire(path.join(ROOT, 'packages', 'pdf-core', 'package.json'));
const { PDFDocument } = coreRequire('@cantoo/pdf-lib');
const { createCanvas } = coreRequire('@napi-rs/canvas');

const MARGIN_PT = 56;

/* ------------------------------------------------------------------- html */

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function sampleImage(width, height) {
  const canvas = createCanvas(480, Math.round((480 * height) / width));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#eef2f7';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#8fb3d9';
  for (let i = 0; i < 5; i += 1) {
    ctx.fillRect(24, 24 + i * ((canvas.height - 48) / 5), (canvas.width - 48) * (0.35 + i * 0.13), 14);
  }
  ctx.strokeStyle = '#5b7fa6';
  ctx.lineWidth = 3;
  ctx.strokeRect(1.5, 1.5, canvas.width - 3, canvas.height - 3);
  const png = await canvas.encode('png');
  return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
}

function cssFor(size) {
  const [widthPt, heightPt] = PAGE_SIZES[size] ?? PAGE_SIZES.a4;
  return `
    @page { size: ${widthPt}pt ${heightPt}pt; margin: ${MARGIN_PT}pt; }
    html, body { margin: 0; padding: 0; }
    body { font-family: "Times New Roman", Times, serif; font-size: 10.8pt; line-height: 1.34; color: #000; }
    h1 { font-size: 18pt; margin: 0 0 12pt; }
    h2 { font-size: 13pt; margin: 0 0 9pt; }
    h3 { font-size: 11.5pt; margin: 0 0 8pt; }
    p { margin: 0 0 8pt; }
    ul, ol { margin: 0 0 8pt; padding-left: 18pt; }
    li { margin: 0 0 3pt; }
    table { border-collapse: collapse; width: 100%; margin: 0 0 12pt; font-size: 9.6pt; }
    td, th { padding: 2pt 3pt; text-align: left; vertical-align: top; font-weight: normal; }
    th { font-weight: 700; }
    table.ruled td, table.ruled th { border: 0.6pt solid #000; }
    .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20pt; margin: 0 0 8pt; }
    .cols > div { min-width: 0; }
    .page { break-after: page; }
    .page:last-child { break-after: auto; }
    .form td { padding: 4pt 3pt; }
    .form td.value { border-bottom: 0.6pt solid #000; }
    .caption { font-size: 9pt; margin: 0 0 10pt; }
    .rule { border: 0; border-top: 0.8pt solid #000; margin: 0 0 10pt; }
    .spacer { display: block; }
  `;
}

/**
 * Turns one page plan into HTML and a parallel truth block list. The two are
 * built in the same walk, so a block id in the HTML is the same id in the truth.
 */
async function renderPage(blocks, pageIndex, state) {
  const html = [];

  const blockId = () => {
    state.next += 1;
    return `b${state.next}`;
  };

  const push = (block, extra = {}) => {
    state.blocks.push({ id: block.id, page: pageIndex, ...block, ...extra });
  };

  const render = async (list) => {
    for (const block of list) {
      if (block.t === 'h1' || block.t === 'h2' || block.t === 'h3') {
        const id = blockId();
        const level = block.t === 'h1' ? 1 : block.t === 'h2' ? 2 : 3;
        html.push(`<${block.t} data-block="${id}">${escapeHtml(block.text)}</${block.t}>`);
        push({
          id,
          kind: 'heading',
          level,
          text: block.text,
          runs: [{ text: block.text, bold: true, italic: false, size: level === 1 ? 18 : 13 }],
        });
      } else if (block.t === 'p') {
        const id = blockId();
        const runs = block.runs ?? [{ text: block.text }];
        const inner = runs
          .map((run) => {
            const style = [
              run.bold ? 'font-weight:700' : '',
              run.italic ? 'font-style:italic' : '',
            ].filter(Boolean).join(';');
            const text = escapeHtml(run.text);
            return style ? `<span style="${style}">${text}</span>` : text;
          })
          .join('');
        html.push(`<p data-block="${id}">${inner}</p>`);
        push({
          id,
          kind: 'paragraph',
          text: runs.map((run) => run.text).join(''),
          runs: runs.map((run) => ({
            text: run.text,
            bold: Boolean(run.bold),
            italic: Boolean(run.italic),
            size: 10.8,
          })),
        });
      } else if (block.t === 'list') {
        const tag = block.ordered ? 'ol' : 'ul';
        html.push(`<${tag}>`);
        block.items.forEach((item) => {
          const id = blockId();
          html.push(`<li data-block="${id}">${escapeHtml(item)}</li>`);
          push({
            id,
            kind: 'listItem',
            ordered: Boolean(block.ordered),
            text: item,
            runs: [{ text: item, bold: false, italic: false, size: 10.8 }],
          });
        });
        html.push(`</${tag}>`);
      } else if (block.t === 'table') {
        const id = blockId();
        const columns = block.head.length;
        const widths = block.widths
          ? block.widths.map((share) => share * 100)
          : Array.from({ length: columns }, () => 100 / columns);
        const colgroup = `<colgroup>${widths
          .map((width) => `<col style="width:${width}%">`)
          .join('')}</colgroup>`;
        const head = `<thead><tr>${block.head
          .map((cell) => `<th>${escapeHtml(cell)}</th>`)
          .join('')}</tr></thead>`;
        const body = `<tbody>${block.rows
          .map(
            (row) =>
              `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`,
          )
          .join('')}</tbody>`;
        html.push(
          `<table data-block="${id}" class="${block.ruled === false ? 'plain' : 'ruled'}">${colgroup}${head}${body}</table>`,
        );
        push({
          id,
          kind: 'table',
          text: [block.head, ...block.rows]
            .map((row) => row.map(String).join('\t'))
            .join('\n'),
          table: {
            ruled: block.ruled !== false,
            head: block.head.map(String),
            rows: block.rows.map((row) => row.map(String)),
            merges: [],
          },
        });
      } else if (block.t === 'form') {
        html.push('<table class="form">');
        for (const [label, value] of block.rows) {
          const id = blockId();
          html.push(
            `<tr data-block="${id}"><td style="width:${block.labelWidthPt ?? 130}pt">${escapeHtml(label)}</td><td class="value">${escapeHtml(value)}</td></tr>`,
          );
          push({
            id,
            kind: 'form',
            text: `${label} ${value}`,
            runs: [{ text: `${label} ${value}`, bold: false, italic: false, size: 10.4 }],
          });
        }
        html.push('</table>');
      } else if (block.t === 'columns') {
        html.push('<div class="cols">');
        html.push('<div>');
        await render(block.cols[0]);
        html.push('</div><div>');
        await render(block.cols[1]);
        html.push('</div></div>');
      } else if (block.t === 'image') {
        const id = blockId();
        const src = await sampleImage(block.width, block.height);
        html.push(
          `<img data-block="${id}" src="${src}" style="width:${block.width}pt;height:${block.height}pt;display:block;margin:0 0 8pt">`,
        );
        push({ id, kind: 'image', text: '', image: { width: block.width, height: block.height } });
        if (block.caption) {
          const captionId = blockId();
          html.push(`<p class="caption" data-block="${captionId}">${escapeHtml(block.caption)}</p>`);
          push({
            id: captionId,
            kind: 'paragraph',
            text: block.caption,
            runs: [{ text: block.caption, bold: false, italic: false, size: 9 }],
          });
        }
      } else if (block.t === 'rule') {
        html.push('<hr class="rule">');
      } else if (block.t === 'spacer') {
        html.push(`<span class="spacer" style="height:${block.h ?? 10}pt"></span>`);
      }
    }
  };

  await render(blocks);
  return html.join('\n');
}

async function buildTextFixture(browser, fixture) {
  const state = { blocks: [], next: 0 };
  const pages = [];
  for (let index = 0; index < fixture.pages.length; index += 1) {
    pages.push(`<section class="page">${await renderPage(fixture.pages[index], index, state)}</section>`);
  }

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${cssFor(fixture.size)}</style></head><body>${pages.join('\n')}</body></html>`;

  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'load' });
    // Fonts must be resolved before printing or Chromium falls back silently and
    // the fixture stops representing the font it claims to use.
    await page.evaluate(() => document.fonts.ready);
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    return {
      pdf: Buffer.from(pdf),
      truth: {
        id: fixture.id,
        label: fixture.label,
        pageCount: fixture.pages.length,
        pages: Array.from({ length: fixture.pages.length }, (_, index) => ({
          index,
          widthPt: (PAGE_SIZES[fixture.size] ?? PAGE_SIZES.a4)[0],
          heightPt: (PAGE_SIZES[fixture.size] ?? PAGE_SIZES.a4)[1],
        })),
        blocks: state.blocks,
        text: state.blocks
          .filter((block) => block.text.length > 0)
          .map((block) => block.text)
          .join('\n'),
        hasTextLayer: true,
      },
    };
  } finally {
    await page.close();
  }
}

/**
 * A real scan: the page is rasterized by the OCR corpus's own renderer, so the
 * fixture has no text layer at all. Its truth is the text that was drawn, which
 * means the baseline scores what OCR would recover rather than what a text layer
 * would have handed over for free.
 */
async function buildScanFixture(fixture) {
  const { renderDocument } = await import('../ocr/harness.mjs');
  const blocks = [
    { t: 'h1', text: 'Facility Inspection Notice' },
    {
      t: 'p',
      text:
        'The annual inspection of the loading dock will take place on 14 September 2026 between eight in the morning and two in the afternoon. During that window, bay three will be closed and deliveries should be routed to bay one.',
    },
    {
      t: 'p',
      text:
        'Contractors must present photo identification at the gate and remain with an escort while inside the fence. Questions can be sent to the facilities desk before the inspection date.',
    },
  ];

  const rendered = renderDocument({ page: 'a4', dpi: 200, blocks });
  const png = await rendered.canvas.encode('png');

  const doc = await PDFDocument.create();
  const [widthPt, heightPt] = PAGE_SIZES[fixture.size] ?? PAGE_SIZES.a4;
  const page = doc.addPage([widthPt, heightPt]);
  const image = await doc.embedPng(png);
  page.drawImage(image, { x: 0, y: 0, width: widthPt, height: heightPt });

  return {
    pdf: Buffer.from(await doc.save()),
    truth: {
      id: fixture.id,
      label: fixture.label,
      pageCount: 1,
      pages: [{ index: 0, widthPt, heightPt }],
      blocks: rendered.truth.split('\n').map((text, index) => ({
        id: `s${index + 1}`,
        page: 0,
        kind: 'scanLine',
        text,
        runs: [{ text, bold: false, italic: false, size: 10 }],
      })),
      text: rendered.truth,
      hasTextLayer: false,
    },
  };
}

export async function buildFixture(browser, fixture) {
  return fixture.kind === 'scan' ? buildScanFixture(fixture) : buildTextFixture(browser, fixture);
}

export async function buildAll({ only = null, log = console.log } = {}) {
  const { chromium } = await import('playwright');
  await mkdir(FIXTURE_DIR, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge' });
  const manifest = [];
  try {
    for (const fixture of FIXTURES) {
      if (only && !only.includes(fixture.id)) continue;
      let built;
      try {
        built = await buildFixture(browser, fixture);
      } catch (error) {
        // The scan fixture needs the OCR harness's host fonts; a machine without
        // them still builds the text-layer corpus, which is the part that matters.
        log(`[build] skipped ${fixture.id}: ${error instanceof Error ? error.message : error}`);
        continue;
      }
      await writeFile(path.join(FIXTURE_DIR, `${fixture.id}.pdf`), built.pdf);
      await writeFile(
        path.join(FIXTURE_DIR, `${fixture.id}.truth.json`),
        JSON.stringify(built.truth, null, 2),
      );
      manifest.push({
        id: fixture.id,
        label: fixture.label,
        pdf: `${fixture.id}.pdf`,
        truth: `${fixture.id}.truth.json`,
        pageCount: built.truth.pageCount,
        hasTextLayer: built.truth.hasTextLayer,
        bytes: built.pdf.byteLength,
      });
      log(`[build] ${fixture.id}: ${built.truth.pageCount} page(s), ${built.pdf.byteLength} bytes`);
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(FIXTURE_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv.indexOf('--only');
  const only = flag > 0 && process.argv[flag + 1] ? process.argv[flag + 1].split(',').filter(Boolean) : null;
  buildAll({ only }).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

/**
 * OCR benchmark harness: renders ground-truth pages and degrades them the way
 * real scans degrade.
 *
 * Nothing here is part of the product. The point is to have a corpus whose
 * exact text we know, so a recognition change can be scored instead of guessed
 * at. Pages are drawn at a declared DPI, then optionally damaged (skew, JPEG,
 * noise, uneven light, fax thresholding, rotation) before recognition.
 *
 * Fonts come from the host OS. They are only used to *generate* fixtures here;
 * nothing rendered by this file ships.
 */

import { canvas } from './deps.mjs';
import path from 'node:path';

const { createCanvas, GlobalFonts, loadImage } = canvas;

const FONT_DIR = process.env.BENCH_FONT_DIR ?? 'C:\\Windows\\Fonts';

const FONT_FILES = [
  ['BenchSerif', 'times.ttf'],
  ['BenchSerifBold', 'timesbd.ttf'],
  ['BenchSerifItalic', 'timesi.ttf'],
  ['BenchSans', 'arial.ttf'],
  ['BenchSansBold', 'arialbd.ttf'],
  ['BenchMono', 'consola.ttf'],
  ['BenchCalibri', 'calibri.ttf'],
];

let fontsReady = false;

export function ensureFonts() {
  if (fontsReady) return;
  fontsReady = true;
  const missing = [];
  for (const [name, file] of FONT_FILES) {
    const resolved = path.join(FONT_DIR, file);
    if (!GlobalFonts.registerFromPath(resolved, name)) missing.push(file);
  }
  if (missing.length > 0) {
    throw new Error(
      `Benchmark fonts missing from ${FONT_DIR}: ${missing.join(', ')}. ` +
        'Set BENCH_FONT_DIR to a directory that has Times New Roman and Arial.',
    );
  }
}

/** Page size in inches, multiplied by DPI in `renderDocument`. */
export const PAGES = {
  a4: { widthIn: 8.27, heightIn: 11.69 },
  letter: { widthIn: 8.5, heightIn: 11 },
  receipt: { widthIn: 3.15, heightIn: 8 },
  a5: { widthIn: 5.83, heightIn: 8.27 },
};

const DEFAULT_FONT = 'BenchSerif';

function wrapText(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line === '' || ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [''];
}

/**
 * Draws one page.
 *
 * `blocks` is a small layout DSL; the returned `truth` is derived from the same
 * blocks, so a fixture cannot drift from its own ground truth. Whitespace is
 * not significant to the scorer, which is why wrapping does not affect truth.
 */
export function renderDocument({ page = 'a4', dpi = 300, marginIn = 0.9, blocks, background = '#ffffff' }) {
  ensureFonts();
  const size = PAGES[page] ?? PAGES.a4;
  const width = Math.round(size.widthIn * dpi);
  const height = Math.round(size.heightIn * dpi);
  const px = (points) => (points * dpi) / 72;
  const margin = Math.round(marginIn * dpi);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'top';

  const truth = [];
  const contentWidth = width - margin * 2;
  let y = margin;

  const fontString = (points, family, bold) =>
    `${bold ? 'bold ' : ''}${px(points)}px "${family}"`;

  const wrapAll = (text, points, family, bold, maxWidth) => {
    ctx.font = fontString(points, family, bold);
    return wrapText(ctx, text, maxWidth);
  };

  const drawLines = (lines, { points, family = DEFAULT_FONT, bold = false, x = margin, lineHeight = 1.32 }) => {
    ctx.font = fontString(points, family, bold);
    const step = px(points * lineHeight);
    for (const line of lines) {
      ctx.fillText(line, x, y);
      y += step;
    }
    return step;
  };

  const renderBlocks = (list, { maxWidth, x = margin }) => {
    for (const block of list) {
      const type = block.t ?? 'p';
      if (type === 'h1') {
        drawLines(wrapAll(block.text, 17, 'BenchSerifBold', true, maxWidth), {
          points: 17, family: 'BenchSerifBold', bold: true, x,
        });
        y += px(6);
        truth.push(block.text);
      } else if (type === 'h2') {
        drawLines(wrapAll(block.text, 12.5, 'BenchSansBold', true, maxWidth), {
          points: 12.5, family: 'BenchSansBold', bold: true, x,
        });
        y += px(4);
        truth.push(block.text);
      } else if (type === 'p') {
        const points = block.size ?? 10.8;
        const family = block.font ?? DEFAULT_FONT;
        drawLines(wrapAll(block.text, points, family, false, maxWidth), {
          points, family, x,
        });
        y += px(block.gapAfter ?? 5.5);
        truth.push(block.text);
      } else if (type === 'small') {
        const points = block.size ?? 7.2;
        drawLines(wrapAll(block.text, points, DEFAULT_FONT, false, maxWidth), {
          points, x, lineHeight: 1.28,
        });
        y += px(4);
        truth.push(block.text);
      } else if (type === 'list') {
        for (const item of block.items) {
          ctx.font = fontString(10.8, DEFAULT_FONT, false);
          ctx.fillText('\u2022', x, y);
          drawLines(wrapAll(item, 10.8, DEFAULT_FONT, false, maxWidth - px(14)), {
            points: 10.8, x: x + px(14),
          });
          truth.push(item);
        }
        y += px(5);
      } else if (type === 'spacer') {
        y += px(block.h ?? 10);
      } else if (type === 'rule') {
        ctx.fillRect(x, y, maxWidth, Math.max(1, px(0.7)));
        y += px(10);
      } else if (type === 'columns') {
        const gap = px(block.gap ?? 18);
        const colWidth = (maxWidth - gap) / 2;
        const startY = y;
        renderBlocks(block.cols[0], { maxWidth: colWidth, x });
        const leftEnd = y;
        y = startY;
        renderBlocks(block.cols[1], { maxWidth: colWidth, x: x + colWidth + gap });
        y = Math.max(leftEnd, y) + px(8);
      } else if (type === 'table') {
        const cols = block.head.length;
        const widths = block.widths
          ? block.widths.map((fraction) => fraction * maxWidth)
          : Array.from({ length: cols }, () => maxWidth / cols);
        const points = block.size ?? 9.6;
        const rowHeight = px(points * 1.9);
        const cellPad = px(3);

        const drawRow = (cells, bold) => {
          ctx.font = fontString(points, DEFAULT_FONT, bold);
          let cx = x;
          for (let index = 0; index < cols; index += 1) {
            const cellWidth = widths[index];
            const text = cells[index] ?? '';
            // Single-line cells keep the row grid stable; the corpus uses short cells.
            ctx.fillText(text, cx + cellPad, y + px(points * 0.45));
            cx += cellWidth;
          }
          // Ruled grid: real tables have lines, and line detection is part of the test.
          ctx.fillRect(x, y, maxWidth, Math.max(1, px(0.5)));
          cx = x;
          for (let index = 0; index <= cols; index += 1) {
            ctx.fillRect(cx, y, Math.max(1, px(0.5)), rowHeight);
            cx += widths[index] ?? 0;
          }
          ctx.fillRect(x, y + rowHeight, maxWidth, Math.max(1, px(0.5)));
          y += rowHeight;
          truth.push(cells.map((cell) => String(cell ?? '')).filter(Boolean).join(' '));
        };

        drawRow(block.head, true);
        for (const row of block.rows) drawRow(row, false);
        y += px(10);
      } else if (type === 'form') {
        const labelWidth = px(block.labelWidthPt ?? 120);
        const points = block.size ?? 10.4;
        for (const [label, value] of block.rows) {
          ctx.font = fontString(points, DEFAULT_FONT, false);
          ctx.fillText(label, x, y);
          ctx.fillText(value, x + labelWidth, y);
          // The ruled box the value sits in, like a printed form.
          ctx.fillRect(x + labelWidth, y + px(points * 1.45), maxWidth - labelWidth, Math.max(1, px(0.5)));
          y += px(points * 2.1);
          truth.push(`${label} ${value}`);
        }
        y += px(6);
      } else if (type === 'lines') {
        drawLines(block.lines, { points: block.size ?? 9, family: block.font ?? DEFAULT_FONT });
        truth.push(...block.lines);
      }
    }
  };

  renderBlocks(blocks, { maxWidth: contentWidth });

  return { canvas, width, height, dpi, truth: truth.join('\n') };
}

/* ------------------------------------------------------------ degradation */

/** Deterministic PRNG so a corpus rebuild reproduces the same damage. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloneCanvas(src) {
  const canvas = createCanvas(src.width, src.height);
  canvas.getContext('2d').drawImage(src, 0, 0);
  return canvas;
}

export function skew(canvas, degrees) {
  const out = createCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  const radians = (degrees * Math.PI) / 180;
  // Shrink just enough that the rotated page still fits inside the same frame.
  const fit = 1 / (Math.abs(Math.cos(radians)) + Math.abs(Math.sin(radians)));
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(radians);
  ctx.scale(fit * 0.995, fit * 0.995);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

export function rotate(canvas, degrees) {
  const swap = Math.abs(degrees) % 180 === 90;
  const out = createCanvas(swap ? canvas.height : canvas.width, swap ? canvas.width : canvas.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

export async function jpegArtifacts(canvas, quality) {
  const encoded = await canvas.encode('jpeg', quality);
  const image = await loadImage(encoded);
  const out = createCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(image, 0, 0);
  return out;
}

/** Separable box blur over the RGB channels; alpha is opaque throughout. */
export function blur(canvas, radius) {
  const out = cloneCanvas(canvas);
  const ctx = out.getContext('2d');
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const { data, width, height } = image;
  const source = Uint8ClampedArray.from(data);
  const pass = (src, dst, horizontal) => {
    const outer = horizontal ? height : width;
    const inner = horizontal ? width : height;
    const stride = horizontal ? 4 : width * 4;
    const rowStride = horizontal ? width * 4 : 4;
    for (let a = 0; a < outer; a += 1) {
      for (let b = 0; b < inner; b += 1) {
        let sum = 0;
        let count = 0;
        for (let k = -radius; k <= radius; k += 1) {
          const pos = b + k;
          if (pos < 0 || pos >= inner) continue;
          sum += src[a * rowStride + pos * stride];
          count += 1;
        }
        const value = Math.round(sum / count);
        dst[a * rowStride + b * stride] = value;
        dst[a * rowStride + b * stride + 1] = value;
        dst[a * rowStride + b * stride + 2] = value;
      }
    }
  };
  const tmp = Uint8ClampedArray.from(source);
  pass(source, tmp, true);
  pass(tmp, data, false);
  ctx.putImageData(image, 0, 0);
  return out;
}

export function gaussianNoise(canvas, sigma, seed = 1) {
  const out = cloneCanvas(canvas);
  const ctx = out.getContext('2d');
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const { data } = image;
  const random = mulberry32(seed);
  for (let i = 0; i < data.length; i += 4) {
    // Box-Muller; two uniforms per sample is fine at this scale.
    const u1 = Math.max(1e-9, random());
    const u2 = random();
    const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const delta = gauss * sigma;
    data[i] = Math.min(255, Math.max(0, data[i] + delta));
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + delta));
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + delta));
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

export function speckle(canvas, density, seed = 2) {
  const out = cloneCanvas(canvas);
  const ctx = out.getContext('2d');
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const { data } = image;
  const random = mulberry32(seed);
  const pixels = data.length / 4;
  const hits = Math.floor(pixels * density);
  for (let n = 0; n < hits; n += 1) {
    const index = Math.floor(random() * pixels) * 4;
    const value = random() < 0.62 ? 0 : 255;
    data[index] = value;
    data[index + 1] = value;
    data[index + 2] = value;
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** Phone-photo lighting: a diagonal brightness ramp plus a vignette. */
export function unevenLight(canvas, { low = 0.58, high = 1 } = {}) {
  const out = cloneCanvas(canvas);
  const ctx = out.getContext('2d');
  const image = ctx.getImageData(0, 0, out.width, out.height);
  const { data, width, height } = image;
  const cx = width / 2;
  const cy = height / 2;
  const maxRadius = Math.hypot(cx, cy);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const diagonal = (x / width) * 0.55 + (y / height) * 0.45;
      const vignette = 1 - 0.32 * Math.pow(Math.hypot(x - cx, y - cy) / maxRadius, 2.4);
      const gain = (low + (high - low) * diagonal) * vignette;
      const index = (y * width + x) * 4;
      data[index] = data[index] * gain;
      data[index + 1] = data[index + 1] * gain;
      data[index + 2] = data[index + 2] * gain;
    }
  }
  ctx.putImageData(image, 0, 0);
  return out;
}

/** Fax / photocopier look: blur slightly, then hard bilevel at Otsu. */
export function fax(canvas) {
  const blurred = blur(canvas, 1);
  const ctx = blurred.getContext('2d');
  const image = ctx.getImageData(0, 0, blurred.width, blurred.height);
  const { data } = image;
  const histogram = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    histogram[Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])] += 1;
  }
  const total = data.length / 4;
  let sum = 0;
  for (let v = 0; v < 256; v += 1) sum += v * histogram[v];
  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let threshold = 128;
  for (let v = 0; v < 256; v += 1) {
    weightBackground += histogram[v];
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;
    sumBackground += v * histogram[v];
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance = weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (variance > best) {
      best = variance;
      threshold = v;
    }
  }
  for (let i = 0; i < data.length; i += 4) {
    const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const value = luma >= threshold ? 255 : 0;
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
  }
  ctx.putImageData(image, 0, 0);
  return blurred;
}

/** Downscale then upscale: simulates a low-resolution capture, not a low-DPI render. */
export function lowCapture(canvas, targetWidth) {
  const scale = targetWidth / canvas.width;
  const small = createCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
  const smallCtx = small.getContext('2d');
  smallCtx.fillStyle = '#ffffff';
  smallCtx.fillRect(0, 0, small.width, small.height);
  smallCtx.imageSmoothingQuality = 'high';
  smallCtx.drawImage(canvas, 0, 0, small.width, small.height);

  const out = createCanvas(canvas.width, canvas.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, out.width, out.height);
  return out;
}

/**
 * Applies a named degradation list. Order matters and is part of the fixture.
 */
export async function degrade(canvas, steps) {
  let current = canvas;
  for (const step of steps ?? []) {
    const [name, arg] = Array.isArray(step) ? step : [step, undefined];
    if (name === 'skew') current = skew(current, arg ?? 2);
    else if (name === 'rotate') current = rotate(current, arg ?? 90);
    else if (name === 'jpeg') current = await jpegArtifacts(current, arg ?? 40);
    else if (name === 'blur') current = blur(current, arg ?? 1);
    else if (name === 'noise') current = gaussianNoise(current, arg ?? 18);
    else if (name === 'speckle') current = speckle(current, arg ?? 0.004);
    else if (name === 'light') current = unevenLight(current, arg ?? {});
    else if (name === 'fax') current = fax(current);
    else if (name === 'lowCapture') current = lowCapture(current, arg ?? 900);
    else throw new Error(`Unknown degradation: ${name}`);
  }
  return current;
}

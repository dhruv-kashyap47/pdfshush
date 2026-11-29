/**
 * Image preprocessing for OCR.
 *
 * Recognition accuracy on real scans is decided here more than inside the
 * recognizer. Tesseract does its own adaptive thresholding, but it assumes the
 * page is roughly uniformly lit, upright and free of scanner borders. A phone
 * photo of a photocopy violates all three, and the recognizer does not recover.
 *
 * Everything in this module is pure: typed arrays in, typed arrays out, no
 * canvas, no DOM, no imports. That keeps it testable in Node, usable in a Web
 * Worker, and safe to run over a page-sized bitmap.
 *
 * Pipeline (each stage optional, chosen by profile):
 *
 *   grayscale -> background flattening -> contrast stretch -> deskew -> binarize -> pad
 *
 * Geometry changes (deskew, padding) are described by `OcrPreprocessTransform`,
 * and `mapPreprocessedPointToSource` is the exact inverse of the sampling used
 * to produce the image. Recognized boxes therefore map back onto the original
 * page without a second, drifting approximation.
 */

/** RGBA pixel buffer, matching what a 2D canvas `getImageData` returns. */
export interface OcrImageData {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export type OcrPreprocessProfile = 'auto' | 'binary' | 'none';

export interface OcrPreprocessOptions {
  /**
   * 'auto'   -- grayscale, flatten lighting, stretch contrast, deskew.
   * 'binary' -- the same, then Sauvola binarization.
   * 'none'   -- pass through (still returns an RGBA buffer).
   */
  profile?: OcrPreprocessProfile;
  /** Give up on deskew beyond this angle; large angles are usually a wrong guess. */
  maxDeskewDeg?: number;
  /** Skip deskew below this angle: rotating for nothing only resamples glyphs. */
  minDeskewDeg?: number;
  /**
   * Only stretch contrast when the page's luminance span is below this
   * fraction of full range. Stretching a scan that is already well exposed
   * amplifies the anti-aliased fringes of small type. Measured on the
   * benchmark corpus: 0.72 damaged 8 pt footnotes, 0.6 did not, and nothing
   * below 0.6 changed any other fixture.
   */
  contrastFloor?: number;
  /** Upscale factor for very small text. 1 disables. */
  upscale?: number;
}

/**
 * Forward geometry: how the image handed to the recognizer relates to the
 * source image.
 *
 *   out = R(rotationDeg) * scale * (src - srcCentre) + outCentre
 *
 * The inverse is applied per output pixel when resampling and per recognized
 * box when placing text, so both directions are guaranteed consistent.
 */
export interface OcrPreprocessTransform {
  rotationDeg: number;
  scale: number;
  outWidth: number;
  outHeight: number;
  srcWidth: number;
  srcHeight: number;
}

export interface OcrPreprocessResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  transform: OcrPreprocessTransform;
  skewDeg: number;
  binarized: boolean;
  /** 0..1. Low values mean a washed-out scan that contrast stretching had to rescue. */
  contrast: number;
}

const WHITE = 255;

/* --------------------------------------------------------------- helpers */

export function grayscale(image: OcrImageData): Uint8Array {
  const { data, width, height } = image;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i += 1, p += 4) {
    // Integer luma, BT.601 weights rounded to 3/4/1 to stay in integer math.
    out[i] = (data[p]! * 77 + data[p + 1]! * 150 + data[p + 2]! * 29) >> 8;
  }
  return out;
}

function downscale(
  gray: Uint8Array,
  width: number,
  height: number,
  targetWidth: number,
): { data: Float32Array; width: number; height: number; fx: number; fy: number } {
  const factor = Math.max(1, Math.floor(width / Math.max(1, targetWidth)));
  const outWidth = Math.max(1, Math.floor(width / factor));
  const outHeight = Math.max(1, Math.floor(height / factor));
  const out = new Float32Array(outWidth * outHeight);

  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      let sum = 0;
      let count = 0;
      const y0 = y * factor;
      const x0 = x * factor;
      for (let dy = 0; dy < factor; dy += 1) {
        const sy = y0 + dy;
        if (sy >= height) break;
        for (let dx = 0; dx < factor; dx += 1) {
          const sx = x0 + dx;
          if (sx >= width) break;
          sum += gray[sy * width + sx]!;
          count += 1;
        }
      }
      out[y * outWidth + x] = count > 0 ? sum / count : WHITE;
    }
  }

  return { data: out, width: outWidth, height: outHeight, fx: width / outWidth, fy: height / outHeight };
}

/** Separable box blur over a float plane. */
function boxBlur(
  plane: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  if (radius < 1) return plane;
  const horizontal = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  const window = radius * 2 + 1;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let x = -radius; x <= radius; x += 1) {
      sum += plane[row + Math.min(width - 1, Math.max(0, x))]!;
    }
    for (let x = 0; x < width; x += 1) {
      horizontal[row + x] = sum / window;
      const leaving = plane[row + Math.min(width - 1, Math.max(0, x - radius))]!;
      const entering = plane[row + Math.min(width - 1, Math.max(0, x + radius + 1))]!;
      sum += entering - leaving;
    }
  }

  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -radius; y <= radius; y += 1) {
      sum += horizontal[Math.min(height - 1, Math.max(0, y)) * width + x]!;
    }
    for (let y = 0; y < height; y += 1) {
      out[y * width + x] = sum / window;
      const leaving = horizontal[Math.min(height - 1, Math.max(0, y - radius)) * width + x]!;
      const entering = horizontal[Math.min(height - 1, Math.max(0, y + radius + 1)) * width + x]!;
      sum += entering - leaving;
    }
  }

  return out;
}

/** Separable max filter: removes dark strokes smaller than the window. */
function maxFilter(
  plane: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  if (radius < 1) return plane;
  const horizontal = new Float32Array(width * height);
  const out = new Float32Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      let best = 0;
      const from = Math.max(0, x - radius);
      const to = Math.min(width - 1, x + radius);
      for (let k = from; k <= to; k += 1) {
        const value = plane[row + k]!;
        if (value > best) best = value;
      }
      horizontal[row + x] = best;
    }
  }

  for (let x = 0; x < width; x += 1) {
    for (let y = 0; y < height; y += 1) {
      let best = 0;
      const from = Math.max(0, y - radius);
      const to = Math.min(height - 1, y + radius);
      for (let k = from; k <= to; k += 1) {
        const value = horizontal[k * width + x]!;
        if (value > best) best = value;
      }
      out[y * width + x] = best;
    }
  }

  return out;
}

function bilinear(
  plane: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const clampedX = x < 0 ? 0 : x > width - 1 ? width - 1 : x;
  const clampedY = y < 0 ? 0 : y > height - 1 ? height - 1 : y;
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;
  const top = plane[y0 * width + x0]! * (1 - fx) + plane[y0 * width + x1]! * fx;
  const bottom = plane[y1 * width + x0]! * (1 - fx) + plane[y1 * width + x1]! * fx;
  return top * (1 - fy) + bottom * fy;
}

function otsuThreshold(gray: Uint8Array, stride = 1): number {
  const histogram = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < gray.length; i += stride) {
    histogram[gray[i]!]! += 1;
    total += 1;
  }
  let sum = 0;
  for (let value = 0; value < 256; value += 1) sum += value * histogram[value]!;

  let sumBackground = 0;
  let weightBackground = 0;
  let best = 0;
  let threshold = 128;
  for (let value = 0; value < 256; value += 1) {
    weightBackground += histogram[value]!;
    if (weightBackground === 0) continue;
    const weightForeground = total - weightBackground;
    if (weightForeground === 0) break;
    sumBackground += value * histogram[value]!;
    const meanBackground = sumBackground / weightBackground;
    const meanForeground = (sum - sumBackground) / weightForeground;
    const variance =
      weightBackground * weightForeground * (meanBackground - meanForeground) ** 2;
    if (variance > best) {
      best = variance;
      threshold = value;
    }
  }
  return threshold;
}

/** Fraction of pixels below the Otsu threshold: how much ink the page carries. */
function inkFraction(gray: Uint8Array): number {
  const threshold = otsuThreshold(gray, 7);
  let dark = 0;
  let sampled = 0;
  for (let i = 0; i < gray.length; i += 7) {
    if (gray[i]! < threshold) dark += 1;
    sampled += 1;
  }
  return sampled > 0 ? dark / sampled : 0;
}

/* ---------------------------------------------------------- colour stages */

/**
 * Flattens uneven lighting.
 *
 * The paper is the brightest thing on a document, so a max filter wider than a
 * stroke gives a background estimate that ignores text; blurring smooths the
 * result and dividing removes the lighting gradient. This is what rescues a
 * phone photo where one corner is at 45% brightness.
 *
 * Runs on a downscaled copy: the background is by definition smooth, and the
 * full-resolution version of this pass is far too slow.
 */
function flattenBackground(
  gray: Uint8Array,
  width: number,
  height: number,
): { out: Uint8Array; range: number } {
  const small = downscale(gray, width, height, 320);
  // Structuring element wide enough to span a stroke at this scale.
  const radius = Math.max(3, Math.round(Math.min(small.width, small.height) / 40));
  const background = boxBlur(maxFilter(small.data, small.width, small.height, radius), small.width, small.height, radius);

  // Reject a "background" that is not actually background: if the estimate
  // varies wildly, the page probably has a dark photograph on it rather than
  // uneven lighting, and dividing would invert the image region.
  let min = 255;
  let max = 0;
  for (let i = 0; i < background.length; i += 1) {
    const value = background[i]!;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = max > 0 ? (max - min) / 255 : 0;
  if (max < 40 || range > 0.85) {
    return { out: gray, range: 0 };
  }
  // Paper that is already flat needs no division. Dividing anyway is *nearly*
  // identity, but the rounding it introduces is enough to move the threshold
  // under an anti-aliased 8 pt glyph, and that is measurable on fine print.
  if (range < 0.1) {
    return { out: gray, range };
  }

  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = y / small.fy;
    for (let x = 0; x < width; x += 1) {
      const sx = x / small.fx;
      const paper = bilinear(background, small.width, small.height, sx, sy);
      const ink = gray[y * width + x]!;
      // A floor keeps a genuinely black stroke from being divided into noise.
      const value = paper > 8 ? (ink * 255) / Math.max(paper, 32) : ink;
      out[y * width + x] = value > 255 ? 255 : value < 0 ? 0 : value;
    }
  }
  return { out, range };
}

/**
 * Maps the 1st..99th luminance percentile onto 0..255.
 *
 * Faint scans (light grey type on off-white paper) sit in a narrow band that
 * adaptive thresholding handles badly. Stretching the band first gives both
 * Tesseract's thresholding and Sauvola a usable signal.
 */
function stretchContrast(
  gray: Uint8Array,
  floor = 0.72,
): { out: Uint8Array; contrast: number } {
  const histogram = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < gray.length; i += 3) {
    histogram[gray[i]!]! += 1;
    total += 1;
  }
  if (total === 0) return { out: gray, contrast: 1 };

  const lowTarget = total * 0.01;
  const highTarget = total * 0.99;
  let cumulative = 0;
  let low = 0;
  let high = 255;
  for (let value = 0; value < 256; value += 1) {
    cumulative += histogram[value]!;
    if (cumulative >= lowTarget) {
      low = value;
      break;
    }
  }
  cumulative = 0;
  for (let value = 0; value < 256; value += 1) {
    cumulative += histogram[value]!;
    if (cumulative >= highTarget) {
      high = value;
      break;
    }
  }

  const span = high - low;
  if (span < 8) return { out: gray, contrast: 0 };
  // A page that already spans the range needs no help; stretching a clean scan
  // only amplifies JPEG noise in the paper and the soft edge of every glyph.
  const contrast = span / 255;
  if (contrast > floor) return { out: gray, contrast };

  const out = new Uint8Array(gray.length);
  const scale = 255 / span;
  for (let i = 0; i < gray.length; i += 1) {
    const value = (gray[i]! - low) * scale;
    out[i] = value > 255 ? 255 : value < 0 ? 0 : value;
  }
  return { out, contrast };
}

/* ------------------------------------------------------------------ deskew */

/**
 * Estimates page skew from the horizontal projection profile.
 *
 * Text rows produce sharp peaks in the row-sum histogram when the page is
 * upright; rotating by the true skew maximises the sum of squared row sums.
 * The search runs on a downscaled binarized copy using dark-pixel coordinates
 * only, so the cost depends on ink, not on page area.
 */
export function estimateSkew(gray: Uint8Array, width: number, height: number): number {
  const small = downscale(gray, width, height, 1000);
  const plane = small.data;
  const threshold = otsuThreshold(
    Uint8Array.from(plane, (value) => value),
    1,
  );

  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = 0; y < small.height; y += 1) {
    for (let x = 0; x < small.width; x += 1) {
      if (plane[y * small.width + x]! < threshold) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 200) return 0;

  // Centering keeps the projection symmetric, which matters for wide pages.
  const cx = small.width / 2;
  const cy = small.height / 2;
  const centredX = new Float32Array(xs.length);
  const centredY = new Float32Array(ys.length);
  for (let i = 0; i < xs.length; i += 1) {
    centredX[i] = xs[i]! - cx;
    centredY[i] = ys[i]! - cy;
  }

  const scoreAt = (degrees: number): number => {
    const radians = (degrees * Math.PI) / 180;
    const sin = Math.sin(radians);
    const cos = Math.cos(radians);
    const bins = new Float32Array(small.height + 2);
    const offset = small.height / 2 + 1;
    for (let i = 0; i < centredX.length; i += 1) {
      const y = -centredX[i]! * sin + centredY[i]! * cos + offset;
      const bin = Math.round(y);
      if (bin >= 0 && bin < bins.length) bins[bin]! += 1;
    }
    // Sharpness of rows, not just total ink: squared sums reward alignment.
    let score = 0;
    for (let i = 0; i < bins.length; i += 1) score += bins[i]! * bins[i]!;
    return score;
  };

  let bestAngle = 0;
  let bestScore = -1;
  for (let angle = -8; angle <= 8.0001; angle += 0.5) {
    const score = scoreAt(angle);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = angle;
    }
  }
  for (let angle = bestAngle - 0.5; angle <= bestAngle + 0.5; angle += 0.1) {
    const score = scoreAt(angle);
    if (score > bestScore) {
      bestScore = score;
      bestAngle = angle;
    }
  }
  // Below a quarter of a degree the resampling costs more than it gains.
  return Math.abs(bestAngle) < 0.25 ? 0 : Math.round(bestAngle * 10) / 10;
}

/**
 * Rotates the plane and returns it with the transform that describes the
 * mapping, so recognized boxes can be inverted back onto the source image.
 */
function rotateAndScale(
  gray: Uint8Array,
  width: number,
  height: number,
  degrees: number,
  scale: number,
): { data: Uint8ClampedArray; width: number; height: number; transform: OcrPreprocessTransform } {
  const radians = (degrees * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const scaledWidth = width * scale;
  const scaledHeight = height * scale;

  const outWidth = Math.max(1, Math.ceil(Math.abs(scaledWidth * cos) + Math.abs(scaledHeight * sin)));
  const outHeight = Math.max(1, Math.ceil(Math.abs(scaledWidth * sin) + Math.abs(scaledHeight * cos)));
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);

  const srcCx = width / 2;
  const srcCy = height / 2;
  const outCx = outWidth / 2;
  const outCy = outHeight / 2;

  for (let y = 0; y < outHeight; y += 1) {
    const dy = y - outCy;
    for (let x = 0; x < outWidth; x += 1) {
      const dx = x - outCx;
      // Inverse of the documented forward map.
      const sx = (dx * cos + dy * sin) / scale + srcCx;
      const sy = (-dx * sin + dy * cos) / scale + srcCy;
      const target = (y * outWidth + x) * 4;
      if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) {
        out[target] = WHITE;
        out[target + 1] = WHITE;
        out[target + 2] = WHITE;
        out[target + 3] = 255;
        continue;
      }
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(width - 1, x0 + 1);
      const y1 = Math.min(height - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const top = gray[y0 * width + x0]! * (1 - fx) + gray[y0 * width + x1]! * fx;
      const bottom = gray[y1 * width + x0]! * (1 - fx) + gray[y1 * width + x1]! * fx;
      const value = top * (1 - fy) + bottom * fy;
      out[target] = value;
      out[target + 1] = value;
      out[target + 2] = value;
      out[target + 3] = 255;
    }
  }

  return {
    data: out,
    width: outWidth,
    height: outHeight,
    transform: {
      rotationDeg: degrees,
      scale,
      outWidth,
      outHeight,
      srcWidth: width,
      srcHeight: height,
    },
  };
}

/** Exact inverse of the resampling in `rotateAndScale`, for recognized boxes. */
export function mapPreprocessedPointToSource(
  x: number,
  y: number,
  transform: OcrPreprocessTransform,
): { x: number; y: number } {
  const radians = (transform.rotationDeg * Math.PI) / 180;
  const sin = Math.sin(radians);
  const cos = Math.cos(radians);
  const dx = x - transform.outWidth / 2;
  const dy = y - transform.outHeight / 2;
  return {
    x: (dx * cos + dy * sin) / transform.scale + transform.srcWidth / 2,
    y: (-dx * sin + dy * cos) / transform.scale + transform.srcHeight / 2,
  };
}

/* ------------------------------------------------------------ binarization */

/**
 * Sauvola adaptive thresholding.
 *
 * Otsu picks one global cut, which fails on a page with a lighting gradient or
 * a dark scanned photo next to text. Sauvola thresholds each pixel against its
 * local mean and deviation, so both regions threshold correctly.
 */
export function sauvola(
  gray: Uint8Array,
  width: number,
  height: number,
  options: { window?: number; k?: number } = {},
): Uint8Array {
  const window = options.window ?? Math.max(15, (Math.round(Math.min(width, height) / 44) | 1));
  const k = options.k ?? 0.22;
  const radius = Math.floor(window / 2);

  // Integral images for O(1) window statistics.
  const integral = new Float64Array((width + 1) * (height + 1));
  const integralSquares = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    let rowSquareSum = 0;
    for (let x = 0; x < width; x += 1) {
      const value = gray[y * width + x]!;
      rowSum += value;
      rowSquareSum += value * value;
      const index = (y + 1) * (width + 1) + (x + 1);
      integral[index] = integral[index - (width + 1)]! + rowSum;
      integralSquares[index] = integralSquares[index - (width + 1)]! + rowSquareSum;
    }
  }

  const out = new Uint8Array(width * height);
  const R = 128;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const count = (y1 - y0 + 1) * (x1 - x0 + 1);
      const stride = width + 1;
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)]! -
        integral[y0 * stride + (x1 + 1)]! -
        integral[(y1 + 1) * stride + x0]! +
        integral[y0 * stride + x0]!;
      const squareSum =
        integralSquares[(y1 + 1) * stride + (x1 + 1)]! -
        integralSquares[y0 * stride + (x1 + 1)]! -
        integralSquares[(y1 + 1) * stride + x0]! +
        integralSquares[y0 * stride + x0]!;
      const mean = sum / count;
      const variance = Math.max(0, squareSum / count - mean * mean);
      const deviation = Math.sqrt(variance);
      const threshold = mean * (1 + k * (deviation / R - 1));
      out[y * width + x] = gray[y * width + x]! < threshold ? 0 : 255;
    }
  }
  return out;
}

/** Uniform white margin: Tesseract's layout analysis likes text off the edge. */
function pad(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  border: number,
): { data: Uint8ClampedArray; width: number; height: number } {
  if (border <= 0) return { data: rgba, width, height };
  const outWidth = width + border * 2;
  const outHeight = height + border * 2;
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = WHITE;
    out[i + 1] = WHITE;
    out[i + 2] = WHITE;
    out[i + 3] = 255;
  }
  for (let y = 0; y < height; y += 1) {
    const from = y * width * 4;
    const to = ((y + border) * outWidth + border) * 4;
    out.set(rgba.subarray(from, from + width * 4), to);
  }
  return { data: out, width: outWidth, height: outHeight };
}

/* ------------------------------------------------------------- entry point */

/**
 * Runs the pipeline and returns RGBA ready for the recognizer.
 *
 * `contrast` deliberately stays grayscale unless the page is genuinely hard:
 * Tesseract's own thresholding is well tuned, and binarizing a clean scan only
 * removes the anti-aliased edge pixels it uses to settle ambiguous glyphs.
 */
export function preprocessForOcr(
  image: OcrImageData,
  options: OcrPreprocessOptions = {},
): OcrPreprocessResult {
  const profile = options.profile ?? 'auto';
  const width = image.width;
  const height = image.height;
  const identity: OcrPreprocessTransform = {
    rotationDeg: 0,
    scale: 1,
    outWidth: width,
    outHeight: height,
    srcWidth: width,
    srcHeight: height,
  };

  if (profile === 'none' || width < 8 || height < 8) {
    return {
      data: toRgba(image),
      width,
      height,
      transform: identity,
      skewDeg: 0,
      binarized: false,
      contrast: 1,
    };
  }

  let gray = grayscale(image);
  const flatten = flattenBackground(gray, width, height);
  gray = flatten.out;
  const stretched = stretchContrast(gray, options.contrastFloor ?? 0.6);
  gray = stretched.out;

  const maxDeskewDeg = options.maxDeskewDeg ?? 8;
  const minDeskewDeg = options.minDeskewDeg ?? 0.25;
  let skewDeg = profile === 'binary' || profile === 'auto' ? estimateSkew(gray, width, height) : 0;
  if (Math.abs(skewDeg) > maxDeskewDeg || Math.abs(skewDeg) < minDeskewDeg) skewDeg = 0;

  const upscale = options.upscale && options.upscale > 1 ? options.upscale : 1;
  // `estimateSkew` reports how far the *content* is rotated, so correcting it
  // means rotating the image by the negation of that angle.
  const rotated = rotateAndScale(gray, width, height, -skewDeg, upscale);

  // Binarize after rotation so the adaptive window sees upright text rows.
  if (profile === 'binary') {
    const plane = new Uint8Array(rotated.width * rotated.height);
    for (let i = 0, p = 0; i < plane.length; i += 1, p += 4) plane[i] = rotated.data[p]!;
    const binary = sauvola(plane, rotated.width, rotated.height);
    for (let i = 0, p = 0; i < binary.length; i += 1, p += 4) {
      const value = binary[i]!;
      rotated.data[p] = value;
      rotated.data[p + 1] = value;
      rotated.data[p + 2] = value;
    }
  }

  const border = Math.max(8, Math.round(Math.min(rotated.width, rotated.height) * 0.012));
  const bordered = pad(rotated.data, rotated.width, rotated.height, border);

  return {
    data: bordered.data,
    width: bordered.width,
    height: bordered.height,
    transform: {
      ...rotated.transform,
      // Padding is symmetric, so the centre is unchanged and the rotation math
      // above still holds at the new size.
      outWidth: bordered.width,
      outHeight: bordered.height,
    },
    skewDeg,
    binarized: profile === 'binary',
    contrast: stretched.contrast,
  };
}

function toRgba(image: OcrImageData): Uint8ClampedArray {
  if (image.data instanceof Uint8ClampedArray) {
    return Uint8ClampedArray.from(image.data);
  }
  return new Uint8ClampedArray(image.data);
}

/**
 * Rotates an already-preprocessed RGBA buffer.
 *
 * Used by orientation detection: when the first pass reads nonsense, the page
 * is retried at other quarter turns and the best reading wins. The returned
 * transform composes with the preprocessing transform, so boxes still map back
 * onto the source page.
 */
export function rotateOcrImage(
  image: OcrImageData,
  degrees: number,
): { data: Uint8ClampedArray; width: number; height: number; transform: OcrPreprocessTransform } {
  const width = image.width;
  const height = image.height;
  const plane = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < plane.length; i += 1, p += 4) plane[i] = image.data[p]!;
  return rotateAndScale(plane, width, height, degrees, 1);
}

/** Downscales an RGBA buffer for cheap probing. Width is the long side target. */
export function downscaleOcrImage(image: OcrImageData, targetWidth: number): OcrImageData {
  const width = image.width;
  const height = image.height;
  if (targetWidth >= width) return image;
  const scale = targetWidth / width;
  const outWidth = Math.max(1, Math.round(width * scale));
  const outHeight = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  const stepX = width / outWidth;
  const stepY = height / outHeight;

  for (let y = 0; y < outHeight; y += 1) {
    const sy0 = Math.floor(y * stepY);
    const sy1 = Math.min(height - 1, Math.max(sy0 + 1, Math.floor((y + 1) * stepY)));
    for (let x = 0; x < outWidth; x += 1) {
      const sx0 = Math.floor(x * stepX);
      const sx1 = Math.min(width - 1, Math.max(sx0 + 1, Math.floor((x + 1) * stepX)));
      let sum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        const row = sy * width;
        for (let sx = sx0; sx < sx1; sx += 1) {
          sum += image.data[(row + sx) * 4]!;
          count += 1;
        }
      }
      const value = count > 0 ? sum / count : WHITE;
      const target = (y * outWidth + x) * 4;
      out[target] = value;
      out[target + 1] = value;
      out[target + 2] = value;
      out[target + 3] = 255;
    }
  }

  return { data: out, width: outWidth, height: outHeight };
}

/** Exposed for tests: how much of the page is ink, after preprocessing. */
export function measureInk(rgba: Uint8ClampedArray, width: number, height: number): number {
  const gray = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) gray[i] = rgba[p]!;
  return inkFraction(gray);
}

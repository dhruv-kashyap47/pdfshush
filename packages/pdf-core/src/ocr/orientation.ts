/**
 * Orientation recovery.
 *
 * A page scanned sideways or upside down is not a rare accident: faxes, staple
 * double-feeds, phone photos and duplex scans all produce them. Tesseract's
 * automatic page segmentation recovers a 90 degree page on its own, but an
 * upside-down page reads as noise at roughly 30% confidence.
 *
 * The cheap way to detect that without shipping another ~10 MB model is to
 * notice that the first pass failed, then re-read the page at the other three
 * quarter turns and keep the best. A probe runs on a downscaled copy, so the
 * extra passes cost a fraction of a full one, and a page that read well the
 * first time pays nothing at all.
 *
 * The chosen rotation is returned as a transform rather than baked in, so
 * recognized boxes map back through it onto the original page.
 */

import {
  downscaleOcrImage,
  rotateOcrImage,
  type OcrImageData,
  type OcrPreprocessTransform,
} from './preprocess.js';
import type { OcrPage, OcrRecognizeOptions } from './types.js';

export type OcrQuarterTurn = 0 | 90 | 180 | 270;

export interface OrientedRecognition {
  page: OcrPage;
  /** Turn applied to the preprocessed image before the winning pass. */
  rotationDeg: OcrQuarterTurn;
  /** recognized-image -> preprocessed image, or null when `rotationDeg` is 0. */
  transform: OcrPreprocessTransform | null;
  /** Recognition passes actually made, including the first. */
  attempts: number;
}

export interface OrientedRecognizeOptions extends OcrRecognizeOptions {
  /** A page reading at least this well is accepted without further passes. */
  minConfidence?: number;
  /** Pages with fewer words than this are treated as a failed read. */
  minWords?: number;
  /** Width of the throwaway probe bitmap. */
  probeWidthPx?: number;
  /** A turn must beat the incumbent by this many confidence points to win. */
  margin?: number;
}

const QUARTER_TURNS: readonly OcrQuarterTurn[] = [90, 180, 270];

function countWords(page: OcrPage): number {
  let words = 0;
  for (const line of page.lines) {
    for (const word of line.words) {
      if (word.text.trim().length > 0) words += 1;
    }
  }
  return words;
}

/**
 * Confidence alone is a poor judge: a page with three crisp words can report
 * 95%. Weighting by how much text was found keeps a nearly-blank misread from
 * beating a full page read at slightly lower confidence.
 */
function score(page: OcrPage): number {
  const words = countWords(page);
  return page.confidence * Math.min(1, 0.25 + words / 60);
}

export async function recognizeOriented(
  image: OcrImageData,
  recognize: (image: OcrImageData, options?: OcrRecognizeOptions) => Promise<OcrPage>,
  options: OrientedRecognizeOptions = {},
): Promise<OrientedRecognition> {
  const minConfidence = options.minConfidence ?? 68;
  const minWords = options.minWords ?? 8;
  const probeWidthPx = options.probeWidthPx ?? 900;
  const margin = options.margin ?? 8;

  const first = await recognize(image, options);
  let attempts = 1;
  const firstWords = countWords(first);

  if (first.confidence >= minConfidence && firstWords >= minWords) {
    return { page: first, rotationDeg: 0, transform: null, attempts };
  }

  // Probing costs a downscale plus a small recognition pass, and only on a page
  // that already failed. It is cheaper than downloading an OSD model for every
  // user, and it is measured against real failures instead of assumed.
  const probe = downscaleOcrImage(image, probeWidthPx);
  const firstScore = score(first);
  // A downscaled probe has a different effective resolution, and Tesseract's
  // layout analysis depends on it, so the DPI is scaled with the pixels.
  const probeScale = image.width > 0 ? Math.min(1, probeWidthPx / image.width) : 1;
  const probeOptions =
    options.dpi !== undefined ? { ...options, dpi: options.dpi * probeScale } : options;

  const probeTurn = async (
    turn: OcrQuarterTurn,
  ): Promise<{ page: OcrPage; score: number } | null> => {
    if (options.signal?.aborted) return null;
    const rotated = rotateOcrImage(probe, turn);
    try {
      const page = await recognize(
        { data: rotated.data, width: rotated.width, height: rotated.height },
        probeOptions,
      );
      attempts += 1;
      return { page, score: score(page) };
    } catch {
      // One failed probe must not lose a page that already has a usable read.
      return null;
    }
  };

  /**
   * Ordering is deliberate. An inverted page is the common accident and the one
   * Tesseract's own segmentation cannot recover, so it is tried first: one probe
   * instead of three on the case that actually happens. A quarter turn is left
   * for last because `PSM.AUTO` already reads a sideways page correctly, and
   * each probe is a full recognition pass.
   */
  const accept = async (turn: OcrQuarterTurn, page: OcrPage): Promise<OrientedRecognition> => {
    // The probe was downscaled; re-read the verdict at full resolution.
    const full = rotateOcrImage(image, turn);
    let finalPage = page;
    try {
      finalPage = await recognize(
        { data: full.data, width: full.width, height: full.height },
        options,
      );
      attempts += 1;
    } catch {
      // Keep the probe result: it is still a correct turn, just coarser.
    }
    return { page: finalPage, rotationDeg: turn, transform: full.transform, attempts };
  };

  const inverted = await probeTurn(180);
  if (inverted && inverted.score > firstScore + margin) {
    return accept(180, inverted.page);
  }

  const bestOfFirstAndInverted =
    inverted && inverted.score > firstScore ? inverted : { page: first, score: firstScore };
  const stillBad =
    bestOfFirstAndInverted.page.confidence < minConfidence ||
    countWords(bestOfFirstAndInverted.page) < minWords;
  if (!stillBad) {
    return { page: first, rotationDeg: 0, transform: null, attempts };
  }

  let best = { turn: 0 as OcrQuarterTurn, page: bestOfFirstAndInverted.page, score: bestOfFirstAndInverted.score };
  for (const turn of QUARTER_TURNS) {
    if (turn === 180) continue;
    const candidate = await probeTurn(turn);
    if (candidate && candidate.score > best.score) {
      best = { turn, page: candidate.page, score: candidate.score };
    }
  }

  if (best.turn === 0 || best.score <= firstScore + margin) {
    return { page: first, rotationDeg: 0, transform: null, attempts };
  }
  return accept(best.turn, best.page);
}

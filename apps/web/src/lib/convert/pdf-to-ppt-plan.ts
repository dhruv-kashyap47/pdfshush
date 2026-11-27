/**
 * PDF -> PowerPoint plan (pure).
 *
 * One page becomes one slide image. This module owns the geometry so the slide
 * size choices are testable without pptxgenjs: 16:9 letterboxing, or a deck that
 * matches the first page's aspect ratio.
 */

export const PDF_TO_PPT_LIMITS = {
  maxPages: 200,
  maxFileBytes: 100 * 1024 * 1024,
  /** Image width in the rendered page; 1600 px is sharp on a projector. */
  renderWidthPx: 1600,
  jpegQuality: 0.9,
} as const;

export const SLIDE_16_9 = { width: 13.333, height: 7.5 } as const;

export interface SlideBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Contain-fits an image inside a slide, preserving its aspect ratio. */
export function containBox(
  imageWidth: number,
  imageHeight: number,
  slideWidth: number,
  slideHeight: number,
  margin = 0.15,
): SlideBox {
  const maxWidth = Math.max(0.1, slideWidth - margin * 2);
  const maxHeight = Math.max(0.1, slideHeight - margin * 2);
  const safeWidth = Math.max(1, imageWidth);
  const safeHeight = Math.max(1, imageHeight);
  const scale = Math.min(maxWidth / safeWidth, maxHeight / safeHeight);
  const width = safeWidth * scale;
  const height = safeHeight * scale;
  return {
    x: (slideWidth - width) / 2,
    y: (slideHeight - height) / 2,
    width,
    height,
  };
}

export type SlideSizeMode = 'wide' | 'match-first-page';

/**
 * The deck's slide size in inches. PowerPoint fixes one size per deck, so
 * "match" uses the first page and contain-fits every later page into it.
 */
export function slideSizeFor(
  firstPage: { width: number; height: number },
  mode: SlideSizeMode,
): { width: number; height: number } {
  if (mode === 'wide') return { ...SLIDE_16_9 };
  const ratio = firstPage.height > 0 ? firstPage.width / firstPage.height : 4 / 3;
  // Keep the long side at 13.333in so a portrait A4 page becomes about
  // 9.4 x 13.3in rather than a deck too tall for most projectors.
  if (ratio >= 1) {
    return { width: 13.333, height: Math.max(4, 13.333 / Math.max(0.2, ratio)) };
  }
  return { width: Math.max(4, 13.333 * Math.max(0.2, ratio)), height: 13.333 };
}

export function pptxNameFor(name: string): string {
  return `${name.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'slides'}.pptx`;
}

/** Base64 for pptxgenjs, without Buffer (this runs in a browser). */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

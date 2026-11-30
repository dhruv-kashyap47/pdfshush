/**
 * Text overlays opt into the engine's raster fallback.
 *
 * The standard PDF faces only encode WinAnsi. A glyph outside it -- the bullet
 * `▪` (U+25AA), an emoji, CJK -- cannot be drawn as text: pdf-lib would write
 * it silently mangled, so the engine refuses the save unless the object opts
 * into drawing that line as pixels instead (`rasterFallback`). Editor text is
 * the user's own content: silently losing a character is the worst outcome,
 * and refusing the save is a close second, so every editor text object opts in.
 *
 * This is applied to the objects handed to the worker rather than only where
 * they are created, because plans built by the assistant and drafts restored
 * from an older session can predate the flag.
 */

import type { EditorObject } from '@pdfshush/pdf-core';

/**
 * Returns `object` unchanged when it is not text or already opts in; otherwise
 * a copy with the raster fallback enabled.
 */
export function withTextRasterFallback(object: EditorObject): EditorObject {
  if (object.kind !== 'text' || object.rasterFallback === true) return object;
  return { ...object, rasterFallback: true };
}

/** Enables the raster fallback on every text object in the list. */
export function ensureTextRasterFallback(objects: readonly EditorObject[]): EditorObject[] {
  return objects.map(withTextRasterFallback);
}

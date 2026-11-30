import { describe, expect, it } from 'vitest';
import { validateEditObjects, type EditorObject } from '@pdfshush/pdf-core';
import { ensureTextRasterFallback, withTextRasterFallback } from './editor-text-fallback';

function textObject(text: string, overrides: Partial<EditorObject> = {}): EditorObject {
  return {
    id: 'text-1',
    kind: 'text',
    pageIndex: 0,
    x: 20,
    y: 20,
    width: 200,
    height: 24,
    text,
    fontSize: 14,
    ...overrides,
  } as EditorObject;
}

describe('editor text raster fallback', () => {
  // Regression: the engine refuses text the standard faces cannot encode, and
  // `▪` (U+25AA, the bullet used by many document lists) is outside WinAnsi.
  // The editor used to send such objects without the raster opt-in, so saving
  // failed with "cannot be drawn with the standard font".
  it('turns a bullet the standard font cannot draw into a saveable object', () => {
    const object = textObject('▪ First item');
    expect(() => validateEditObjects([object], 1)).toThrow(/cannot be drawn with the standard font/);

    const prepared = ensureTextRasterFallback([object]);
    expect(() => validateEditObjects(prepared, 1)).not.toThrow();
    expect(prepared[0]).toMatchObject({ kind: 'text', rasterFallback: true });
  });

  it('leaves objects that already opt in and non-text objects alone', () => {
    const optedIn = textObject('▪ First item', { rasterFallback: true });
    expect(withTextRasterFallback(optedIn)).toBe(optedIn);

    const shape = { ...textObject('ignored'), kind: 'rect', fill: '#000000' } as EditorObject;
    expect(withTextRasterFallback(shape)).toBe(shape);
  });
});

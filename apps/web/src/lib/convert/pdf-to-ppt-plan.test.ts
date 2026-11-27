import { describe, expect, it } from 'vitest';
import {
  arrayBufferToBase64,
  containBox,
  pptxNameFor,
  slideSizeFor,
} from './pdf-to-ppt-plan';

describe('PDF to PowerPoint plan', () => {
  it('contain-fits a portrait page on a 16:9 slide', () => {
    const box = containBox(1000, 1414, 13.333, 7.5);
    expect(box.height).toBeCloseTo(7.2, 2);
    expect(box.width).toBeLessThan(box.height);
    expect(box.x).toBeGreaterThan(0);
    expect(box.y).toBeCloseTo(0.15, 2);
  });

  it('contain-fits a wide page and never overflows', () => {
    const box = containBox(1600, 900, 13.333, 7.5);
    expect(box.width).toBeLessThanOrEqual(13.033);
    expect(box.height).toBeLessThanOrEqual(7.2);
    expect(box.x).toBeGreaterThanOrEqual(0.149);
  });

  it('matches the first page aspect ratio', () => {
    const size = slideSizeFor({ width: 1000, height: 1414 }, 'match-first-page');
    expect(size.height).toBeCloseTo(13.333, 2);
    expect(size.width).toBeLessThan(size.height);
    const wide = slideSizeFor({ width: 1600, height: 900 }, 'match-first-page');
    expect(wide.width).toBeCloseTo(13.333, 2);
    expect(wide.height).toBeCloseTo(7.5, 2);
  });

  it('names the deck and encodes image bytes without Buffer', () => {
    expect(pptxNameFor('Deck.pdf')).toBe('Deck.pptx');
    expect(pptxNameFor('a/b.pdf')).toBe('a-b.pptx');
    expect(arrayBufferToBase64(Uint8Array.from([0x68, 0x69]).buffer)).toBe('aGk=');
  });
});

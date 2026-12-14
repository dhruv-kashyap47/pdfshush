import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  PUBLISHED_LOCALES,
  REQUIRED_TRANSLATION_FIELDS,
  SUPPORTED_LOCALES,
  alternatesFor,
  isCompleteTranslation,
  localeDefinition,
  localizedRoute,
} from './locales.ts';

const EXPECTED_CODES = ['en', 'es', 'pt', 'fr', 'de', 'it', 'hi', 'ja', 'ko', 'zh-Hans', 'ar'];

describe('locale registry', () => {
  it('covers every language in the SEO brief exactly once', () => {
    expect(SUPPORTED_LOCALES.map((locale) => locale.code)).toEqual(EXPECTED_CODES);
    expect(new Set(SUPPORTED_LOCALES.map((locale) => locale.code)).size).toBe(EXPECTED_CODES.length);
    expect(DEFAULT_LOCALE).toBe('en');
  });

  it('marks Arabic as the only right-to-left locale', () => {
    expect(localeDefinition('ar')?.dir).toBe('rtl');
    expect(SUPPORTED_LOCALES.filter((locale) => locale.dir === 'rtl').map((locale) => locale.code)).toEqual(['ar']);
  });

  it('publishes no localized pages until translations are reviewed', () => {
    // This is the deliberate gate from seo_update_1.md: never publish an
    // incomplete translation. Remove this assertion in the same change that
    // adds complete, reviewed bundles to PUBLISHED_LOCALES.
    expect(PUBLISHED_LOCALES).toEqual([]);
  });

  it('requires the full translation field set', () => {
    expect([...REQUIRED_TRANSLATION_FIELDS]).toEqual([
      'title',
      'description',
      'h1',
      'intro',
      'steps',
      'faqs',
      'uiLabels',
    ]);
  });
});

describe('hreflang alternates', () => {
  it('emits only en and x-default while no locale is published', () => {
    expect(alternatesFor('/unlock-pdf')).toEqual([
      { lang: 'en', route: '/unlock-pdf' },
      { lang: 'x-default', route: '/unlock-pdf' },
    ]);
  });

  it('builds localized paths without a double slash', () => {
    expect(localizedRoute('es', '/unlock-pdf')).toBe('/es/unlock-pdf');
    expect(localizedRoute('fr', '/')).toBe('/fr');
  });
});

describe('translation completeness', () => {
  const complete = {
    title: 'Unlock PDF Online Free – Remove Password Without Upload',
    description:
      'Unlock a PDF you are allowed to open. Remove owner restrictions or enter a password you already know, locally in your browser.',
    h1: 'Unlock PDF Online Free',
    intro: [
      'A complete translated introduction with real content.',
      'A second paragraph covering the tool and its privacy behaviour.',
    ],
    steps: ['Open the tool.', 'Add your file.', 'Download the copy.'],
    faqs: [
      { question: 'Do I need the password?', answer: 'Yes, if the file has an open password; we never crack encryption.' },
      { question: 'Is my file uploaded?', answer: 'No, everything runs inside this browser tab.' },
      { question: 'Can I print the result?', answer: 'Yes, the unlocked copy has no owner restrictions.' },
    ],
    uiLabels: { drop: 'Drop a PDF', download: 'Download' },
  };

  it('accepts a complete bundle', () => {
    expect(isCompleteTranslation(complete)).toBe(true);
  });

  it('rejects stubs and partial translations', () => {
    expect(isCompleteTranslation({ ...complete, h1: '' })).toBe(false);
    expect(isCompleteTranslation({ ...complete, intro: [] })).toBe(false);
    expect(isCompleteTranslation({ ...complete, steps: ['Only one step'] })).toBe(false);
    expect(isCompleteTranslation({ ...complete, faqs: complete.faqs.slice(0, 2) })).toBe(false);
    expect(isCompleteTranslation({ ...complete, uiLabels: { drop: '' } })).toBe(false);
    expect(isCompleteTranslation(null)).toBe(false);
  });
});

/**
 * Locale registry for international SEO.
 *
 * INFRASTRUCTURE ONLY. `SUPPORTED_LOCALES` lists the eleven languages from the
 * SEO brief. `PUBLISHED_LOCALES` is deliberately empty: no localized URL exists
 * until a complete, human-reviewed translation has been authored. Every
 * hreflang helper reads from `PUBLISHED_LOCALES`, so the site never emits an
 * alternate link to a URL that would 404.
 *
 * React-free and browser-free by design: `build/prerender.ts`, the SPA head
 * hook and the sitemap generator all import these functions.
 */

export type LocaleDirection = 'ltr' | 'rtl';

export interface LocaleDef {
  /** BCP 47 language tag used in `hreflang` and `<html lang>`. */
  code: string;
  /** Locale tag used in `og:locale`. */
  ogLocale: string;
  /** Endonym, shown in a future language switcher. */
  name: string;
  dir: LocaleDirection;
}

export const DEFAULT_LOCALE = 'en';

export const SUPPORTED_LOCALES: readonly LocaleDef[] = [
  { code: 'en', ogLocale: 'en_US', name: 'English', dir: 'ltr' },
  { code: 'es', ogLocale: 'es_ES', name: 'Español', dir: 'ltr' },
  { code: 'pt', ogLocale: 'pt_PT', name: 'Português', dir: 'ltr' },
  { code: 'fr', ogLocale: 'fr_FR', name: 'Français', dir: 'ltr' },
  { code: 'de', ogLocale: 'de_DE', name: 'Deutsch', dir: 'ltr' },
  { code: 'it', ogLocale: 'it_IT', name: 'Italiano', dir: 'ltr' },
  { code: 'hi', ogLocale: 'hi_IN', name: 'हिन्दी', dir: 'ltr' },
  { code: 'ja', ogLocale: 'ja_JP', name: '日本語', dir: 'ltr' },
  { code: 'ko', ogLocale: 'ko_KR', name: '한국어', dir: 'ltr' },
  { code: 'zh-Hans', ogLocale: 'zh_CN', name: '简体中文', dir: 'ltr' },
  { code: 'ar', ogLocale: 'ar_AR', name: 'العربية', dir: 'rtl' },
];

/**
 * Only locales with a complete translation appear here. Adding a code is the
 * single gate that turns on localized URLs, hreflang alternates and sitemap
 * entries. Keep it empty until `isCompleteTranslation` passes for every field.
 */
export const PUBLISHED_LOCALES: readonly string[] = [];

/** Fields a localized page must supply before it may be published. */
export const REQUIRED_TRANSLATION_FIELDS = [
  'title',
  'description',
  'h1',
  'intro',
  'steps',
  'faqs',
  'uiLabels',
] as const;

export interface TranslationBundle {
  title: string;
  description: string;
  h1: string;
  intro: string[];
  steps: string[];
  faqs: Array<{ question: string; answer: string }>;
  uiLabels: Record<string, string>;
}

/** Rejects stub, partial or machine-empty translations. */
export function isCompleteTranslation(value: unknown): value is TranslationBundle {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== 'string' || record.title.trim().length < 10) return false;
  if (typeof record.description !== 'string' || record.description.trim().length < 40) return false;
  if (typeof record.h1 !== 'string' || record.h1.trim().length < 5) return false;
  if (!nonEmptyStrings(record.intro) || record.intro.length < 2) return false;
  if (!nonEmptyStrings(record.steps) || record.steps.length < 3) return false;
  if (!Array.isArray(record.faqs) || record.faqs.length < 3) return false;
  for (const faq of record.faqs) {
    if (typeof faq !== 'object' || faq === null) return false;
    const entry = faq as Record<string, unknown>;
    if (typeof entry.question !== 'string' || entry.question.trim().length < 5) return false;
    if (typeof entry.answer !== 'string' || entry.answer.trim().length < 15) return false;
  }
  if (typeof record.uiLabels !== 'object' || record.uiLabels === null) return false;
  return Object.values(record.uiLabels as Record<string, unknown>).every(
    (label) => typeof label === 'string' && label.trim().length > 0,
  );
}

function nonEmptyStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string' && item.trim().length > 0);
}

/** Build the localized path for a canonical route, e.g. `/es/unlock-pdf`. */
export function localizedRoute(locale: string, route: string): string {
  const clean = route === '/' || route === '' ? '' : `/${route.replace(/^\//, '')}`;
  return `/${locale}${clean}`;
}

export interface HreflangAlternate {
  lang: string;
  route: string;
}

/**
 * The reciprocal hreflang set for a canonical route. English and x-default
 * always point at the English route. Published locales point at their own
 * localized URL. Unpublished locales are absent by design.
 */
export function alternatesFor(route: string): HreflangAlternate[] {
  const entries: HreflangAlternate[] = [
    { lang: 'en', route },
    ...PUBLISHED_LOCALES.map((locale) => ({ lang: locale, route: localizedRoute(locale, route) })),
    { lang: 'x-default', route },
  ];
  return entries;
}

export function localeDefinition(code: string): LocaleDef | undefined {
  return SUPPORTED_LOCALES.find((locale) => locale.code === code);
}

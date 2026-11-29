/**
 * Recognizer languages that ship with the app.
 *
 * Each entry is a Tesseract traineddata set published as a static asset. Only
 * the language a run asks for is downloaded, so the list can be broad without
 * making every visitor pay for it.
 *
 * The `layer` field records what the *text layer* needs to carry the language:
 * Latin-1 documents can use a built-in PDF font, anything beyond that needs a
 * Unicode font embedded in the output. Polish, Turkish, Czech, Russian and
 * Ukrainian are all in the second group, which is why the OCR text layer embeds
 * a subsetted Unicode face rather than the standard Helvetica.
 */

export interface OcrLanguageInfo {
  /** Tesseract language code, also the traineddata file name. */
  code: string;
  /** English name, for the picker. */
  label: string;
  /** The language's own name, shown as a secondary label. */
  native: string;
  /** Narrowest text-layer encoding that can carry the language. */
  layer: 'winansi' | 'unicode';
  /** Rough download size of the compressed model, in megabytes. */
  approxMb: number;
}

export const OCR_LANGUAGES: readonly OcrLanguageInfo[] = [
  { code: 'eng', label: 'English', native: 'English', layer: 'winansi', approxMb: 3 },
  { code: 'deu', label: 'German', native: 'Deutsch', layer: 'winansi', approxMb: 3 },
  { code: 'fra', label: 'French', native: 'Français', layer: 'winansi', approxMb: 3 },
  { code: 'spa', label: 'Spanish', native: 'Español', layer: 'winansi', approxMb: 3 },
  { code: 'ita', label: 'Italian', native: 'Italiano', layer: 'winansi', approxMb: 3 },
  { code: 'por', label: 'Portuguese', native: 'Português', layer: 'winansi', approxMb: 3 },
  { code: 'nld', label: 'Dutch', native: 'Nederlands', layer: 'winansi', approxMb: 4 },
  { code: 'pol', label: 'Polish', native: 'Polski', layer: 'unicode', approxMb: 4 },
  { code: 'tur', label: 'Turkish', native: 'Türkçe', layer: 'unicode', approxMb: 4 },
  { code: 'ces', label: 'Czech', native: 'Čeština', layer: 'unicode', approxMb: 3 },
  { code: 'rus', label: 'Russian', native: 'Русский', layer: 'unicode', approxMb: 4 },
  { code: 'ukr', label: 'Ukrainian', native: 'Українська', layer: 'unicode', approxMb: 3 },
] as const;

export const DEFAULT_OCR_LANGUAGE = 'eng';

const BY_CODE = new Map(OCR_LANGUAGES.map((entry) => [entry.code, entry]));

export function isSupportedOcrLanguage(code: unknown): code is string {
  return typeof code === 'string' && BY_CODE.has(code);
}

export function ocrLanguageInfo(code: string): OcrLanguageInfo | undefined {
  return BY_CODE.get(code);
}

/** True when the language's script cannot be written with a standard PDF font. */
export function languageNeedsUnicodeLayer(code: string): boolean {
  return BY_CODE.get(code)?.layer === 'unicode';
}

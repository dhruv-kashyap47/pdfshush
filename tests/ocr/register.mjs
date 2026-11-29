/**
 * Installs the `.js` -> `.ts` resolve hook for the OCR benchmark.
 *
 * Used as `node --import ./tests/ocr/register.mjs ...`, and imported directly by
 * `eval.mjs` so a plain `node tests/ocr/eval.mjs` works too.
 */

import { register } from 'node:module';

register('./ts-loader.mjs', import.meta.url);

# OCR accuracy upgrade

**Status:** complete and verified in a browser.
**Date:** 2026-11-29
**Constraint:** everything stays client-side. No server, no new runtime
dependency, models served as same-origin static assets.

---

## 1. Result

Measured with `tests/ocr`, a 29-page ground-truth corpus of rendered and damaged
scans, scored against known text.

| Corpus | Before | After |
|---|---|---|
| English, 18 fixtures — CER | **20.34%** | **0.34%** |
| English, 18 fixtures — WER | 35.19% | **0.58%** |
| English, 18 fixtures — word F1 | 82.5% | **99.8%** |
| All 29 fixtures — CER | not measurable (English-only, no preprocessing) | **0.27%** |
| All 29 fixtures — WER | — | **0.52%** |
| All 29 fixtures — word F1 | — | **99.7%** |
| Median document error | — | **0.00%** |

Per fixture, the cases that were actually broken:

| Fixture | Before | After |
|---|---|---|
| `rotate-180` (upside down) | 87.48% | **0.00%** |
| `rotate-90` (sideways) | 93.56% | **0.00%** |
| `bad-photo` (photocopy of a photocopy) | 43.83% | **0.26%** |
| `uneven-light` (phone-photo lighting) | 30.42% | **0.00%** |
| `clean-invoice` (ruled table) | 29.06% | **0.14%** |
| `two-column` (report layout) | 41.34% | **1.93%** (100% word F1) |
| `skew-5deg` | 3.00% | **0.00%** |
| `numbers` (dense figures) | 7.46% | **0.00%** |
| `small-print` (8–9 pt footnotes) | 0.96% | 1.72% (99.8% word F1) |
| 11 languages (de/fr/es/it/pt/nl/pl/tr/cs/ru/uk) | not supported | **0.10%** |

`two-column` and `small-print` are the two fixtures that are not at zero. Both
have essentially perfect *word* accuracy (F1 99.8–100%); what remains is
character-level detail and reading order. They are documented as known limits
below rather than hidden.

Verified in the browser by `pnpm test:e2e:ocr`, which now also checks an
upside-down scan and a Polish scan through the real PDF:

```
6. An upside-down scan is turned upright and read
  [PASS] the correction is reported — … 1 page was turned upright
  [PASS] the upside-down page yields real text, not noise — INVOICE 2026 … TOTAL 42
7. Polish text keeps its diacritics in the PDF
  [PASS] the output embeds a Unicode font subset — 85318 bytes
  extracted: RAPORT ROCZNY ZAŻÓŁĆ GĘŚLĄ JAŹŃ PRZEBUDOWA ULICY ŹRÓDLANEJ ŁÓDŹ, 9 WRZEŚNIA 2026
```

---

## 2. What was wrong

Listed in the order the measurements ranked them, not the order they were
guessed.

### 2.1 Page segmentation was never set

`tesseract.js` v7 defaults to `SINGLE_BLOCK`, not `AUTO`. The product inherited
that default, and it is the wrong mode for a whole page: it cannot follow
columns, flattens ruled tables, and cannot turn a sideways scan. Setting
`PSM.AUTO` alone moved overall CER from 20.34% to 14.19%, took `rotate-90` from
93.6% to 0%, and `clean-invoice` from 29% to 0.14%.

### 2.2 No preprocessing

Pages now run through background flattening → contrast stretch → deskew before
recognition (`packages/pdf-core/src/ocr/preprocess.ts`, pure typed-array math,
no imports). This fixed `uneven-light` (30.4% → 0%), `bad-photo` (43.8% → 0.26%)
and `skew-5deg` (54% → 0%).

The two parameters that matter are measured, not guessed:

- **Contrast stretch only below a 0.6 luminance span.** At 0.72 it damaged 8 pt
  footnotes by amplifying anti-aliased glyph edges, and nothing else improved.
- **Background division is skipped when the paper is already flat** (span
  < 0.1). Dividing is *nearly* identity, but the rounding is enough to move the
  threshold under a fine glyph.

### 2.3 JPEG was fed to the recognizer

The pipeline rendered each page to JPEG and handed that to Tesseract, adding
ringing around every glyph edge — exactly the detail used to tell `rn` from
`m`. The engine now takes RGBA pixels and encodes losslessly (PNG) in memory at
the last moment.

### 2.4 No orientation recovery

A page that reads badly (confidence < 68 or too few words) is retried on a
downscaled probe and the best read wins. 180° is tried first because it is the
common accident and the one Tesseract cannot recover; 90/270 are tried only if
the page is still bad, because `PSM.AUTO` already handles a sideways page.
Worst case is 4 passes, normal case is 1.

### 2.5 The text layer could not write non-Latin-1 characters

Recognition of Polish, Turkish, Czech, Russian and Ukrainian is only half the
job: `StandardFonts.Helvetica` is WinAnsi, and the old `sanitizeOcrText`
**dropped every code point past Latin-1**. A perfect read of `Zażółć gęślą jaźń`
became `Zaó gl ja`.

Fixed by embedding a subsetted DejaVu Sans, fetched lazily **only when a page
contains a character WinAnsi cannot encode** — English documents never download
it and never grow. `@cantoo/fontkit` was already a dependency of pdf-core.
Output size is a few kilobytes: the 757 KB source face produced an 85 KB
one-page PDF in the e2e.

### 2.6 The output page was re-encoded

The standalone tool rebuilt every recognized page as a fresh JPEG at quality
≤ 0.92. It now copies the original page and appends the invisible layer, so a
scan keeps its image stream, compression and annotations. The raster rebuild
survives only as a fallback for pages pdf-lib cannot copy.

### 2.7 Resolution was guessed

Tesseract estimated **759 dpi** for a 205 dpi scan. The pipeline knows the true
value from the render, so `user_defined_dpi` is now always set; the estimate was
feeding its layout analysis the wrong scale (and logging a console error).

### 2.8 The SIMD core

`tesseract-core-simd-lstm` replaces the plain LSTM build: same output, roughly
twice the speed on the same input.

---

## 3. Model choice

The float "best" models and the `_best_int` requantization were scored against
each other over the whole corpus:

| Variant | CER | WER | F1 | Download per language |
|---|---|---|---|---|
| `4.0.0` (float) | 0.27% | 0.71% | 99.4% | ~10.9 MB |
| `4.0.0_best_int` | 0.27% | 0.71% | 99.4% | **~2.8 MB** |

Identical accuracy. `_best_int` ships, at a third of the download. A first run
is now roughly 6.7 MB (2.8 MB language model + 3.9 MB core), and the Unicode
font is 757 KB and optional.

Twelve languages ship: English, German, French, Spanish, Italian, Portuguese,
Dutch, Polish, Turkish, Czech, Russian, Ukrainian. Only the language the user
selects is ever fetched; the service worker caches it for offline use.

---

## 4. Files

### New

| File | Purpose |
|---|---|
| `packages/pdf-core/src/ocr/preprocess.ts` | Grayscale, background flattening, contrast stretch, skew estimation, rotation with an explicit transform, Sauvola, padding. No imports. |
| `packages/pdf-core/src/ocr/orientation.ts` | `recognizeOriented()`: staged quarter-turn probe, returns the winning read and its transform. |
| `packages/pdf-core/src/ocr/textfont.ts` | Chooses WinAnsi or an embedded Unicode face; reads coverage from the real font file. |
| `packages/pdf-core/src/ocr/languages.ts` | The 12 shipped languages and which need a Unicode layer. |
| `packages/pdf-core/test/ocr-unicode.test.ts` | Proves Polish/Cyrillic survive a save and a fresh pdf.js parse, and that the face is subsetted. |
| `tests/ocr/` | The benchmark: corpus, harness, metrics, runner, README. |
| `licenses/dejavu-fonts-Bitstream-Vera.txt` | Attribution for the embedded face. |

### Changed

`ocr.ts` and `textLayer.ts` (pixels + preprocess + orientation + font choice +
copy-original), `layout.ts` (transform chain, per-line angle, coverage filter),
`draw.ts` (applies the deskew angle), `types.ts`/`runtime.ts` (pixel input,
language, DPI, Unicode font loader), both OCR jobs (language option, rotated
pages, merged warnings), `index.ts` (exports), `ocr-engine.ts` (PSM, SIMD, DPI,
language, PNG hand-off), `job-worker.ts` (lazy font fetch), `vite.config.ts`
(emits 12 models + the font at fixed paths), `service-worker.js` (caches
`/fonts/`), `ocr-tool.tsx` (language picker, honest copy), plus FAQ and limit
copy.

---

## 5. How to verify

```bash
pnpm test:ocr                     # benchmark, product settings
pnpm --filter @pdfshush/pdf-core test
pnpm typecheck
pnpm build
pnpm dev                          # then, in another shell:
pnpm test:e2e:ocr
pnpm test:guardrails
node tests/bundle-boundary.mjs    # asserts fontkit stays in a worker chunk
```

`tests/ocr/results/` holds the runs cited above: `baseline-best-raw` (original
pipeline), `baseline-auto` (segmentation fix only), `final-v1` (final).

---

## 6. Known limits

- **`two-column` reading order (1.93% CER, 100% word F1).** Every word is
  correct; Tesseract interleaves the columns slightly. A geometric reading-order
  pass over the word boxes would fix it and would also make extracted text
  match what a human reads. Not done: it is a layout feature, not an accuracy
  one, and the word content is already perfect.
- **`small-print` (1.72% CER, 99.8% word F1).** Dense 8–9 pt footnotes. The
  residual is character-level; disabling preprocessing entirely scores 0.96%
  here but costs 44% → 0.26% on `bad-photo`, so the trade is clearly worth it.
- **`uk-cyrillic` (1.27% CER).** The Ukrainian model is genuinely weaker than
  the Russian one; nothing in the pipeline causes this.
- **One language per run.** Combining language codes makes recognition slower
  *and* less accurate, so the picker is single-select by design. A bilingual
  document is read with its dominant language.
- **Handwriting is out of scope.** Tesseract's LSTM is poor at it (roughly
  40–60%); fixing that needs a second engine at 30–100 MB, not a tuning change.
- **`quality` in the job options is now inert** for the output, because pages
  are copied rather than re-encoded. It still applies to the rare raster
  fallback. The UI presets are really recognition-resolution presets now and
  are labelled that way.
- **Orientation costs time on failure only**: ~4.6 s for an upside-down page
  versus ~2 s for a good one. A clean page pays nothing.

---

## 7. Notes for whoever touches this next

- **`tesseract.js` v7's default PSM is `SINGLE_BLOCK`.** If an upgrade changes
  it, re-run the benchmark before trusting either value.
- **`estimateSkew` returns the content's rotation**, so the image must be
  rotated by its negation. Getting the sign wrong *doubles* the skew and looked
  like a catastrophic regression (54% CER), not like an obvious bug.
- **The benchmark imports the product's code** through `tests/ocr/ts-loader.mjs`
  (a `.js` → `.ts` resolve hook). Do not replace that with a reimplementation;
  a benchmark that duplicates the pipeline measures the duplicate.
- **`preprocess.ts` must stay import-free.** Node's type stripping runs it
  directly, and that is what lets the benchmark score the shipping code.
- **Fixture text is real prose**, not random characters: Tesseract's language
  model is part of what is measured, and nonsense would score it unfairly.
- **Damaged fixtures reuse the clean letter's text**, so the delta between them
  is the damage and nothing else.

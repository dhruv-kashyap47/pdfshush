# OCR accuracy benchmark

A scored corpus, not a smoke test. It exists because "the OCR feels better now"
is not a claim anyone can check, and several of the fixes below were only
visible once there was a number for each page.

```bash
pnpm test:ocr                                        # full run, product settings
node tests/ocr/eval.mjs --out baseline               # save a baseline
node tests/ocr/eval.mjs --compare baseline           # show per-document deltas
node tests/ocr/eval.mjs --only two-column --diff     # one fixture, first mismatch
node tests/ocr/eval.mjs --group script               # the 11 non-English fixtures
node tests/ocr/eval.mjs --variant 4.0.0              # float models instead of int
node tests/ocr/eval.mjs --profile binary             # force Sauvola binarization
node tests/ocr/eval.mjs --refresh                    # rebuild fixture images
```

## What it measures

Recognition accuracy against known text, per page:

| Metric | Meaning |
|---|---|
| **CER** | Character error rate. The headline number, weighted by reference length so a long page counts more than a receipt. |
| **WER** | Word error rate, computed on word tokens rather than by diffing strings. |
| **F1** | Word-multiset F1. Order-insensitive, used for layouts where reading order is not the property under test. |

The text-layer path (placement, fonts, PDF extraction) is a different claim and
is covered by `tests/e2e/ocr.mjs` in a real browser. A page can recognize
perfectly and still produce a bad text layer; `packages/pdf-core/test/ocr-unicode.test.ts`
and the e2e both check the PDF, not just the recognizer.

## How it works

`corpus.mjs` declares 29 fixtures as a small layout DSL. `harness.mjs` renders
each one at a declared DPI with fonts from the host, then applies damage in a
fixed order (skew, rotation, JPEG, noise, speckle, lighting, fax thresholding,
low-resolution capture). The ground truth is derived from the same block list
that is drawn, so a fixture cannot drift from its own answer.

Damaged fixtures reuse the same letter text as the clean one, so the delta
between them is the damage and nothing else.

`eval.mjs` imports **the product's own** `preprocess.ts` and `orientation.ts`
through a Node resolve hook (`ts-loader.mjs`) that maps `.js` specifiers to
`.ts` sources. Do not replace that with a reimplementation: a benchmark that
duplicates the pipeline measures the duplicate.

State lives in ignored directories and is rebuilt on demand:

```
corpus/    rendered fixture PNGs + .truth.txt + a cache key
tessdata/  hardlinked language models, one directory per variant
.cache/    tesseract.js cache
results/   one JSON per run, including per-document rows
```

## Reading a result

The `ALL` row is the length-weighted total. `headline error` is the same
aggregate but uses F1-derived error for fixtures marked `unordered` (currently
only `two-column`, where a column read out of order is not a recognition
failure). `median doc` is there because a small number of hard pages can drag a
mean around.

Some fixtures are expected to be imperfect on purpose: `receipt` (narrow
monospace), `low-res` (900 px capture), `uk-cyrillic` (the Ukrainian model is
weaker than Russian's) and `two-column` (reading order). Treat a change there as
information, not as a gate.

## Adding a fixture

Add an entry to `FIXTURES` in `corpus.mjs`:

```js
{
  id: 'my-case',
  group: 'capture',          // clean | layout | typography | skew | orientation |
                             // compression | noise | lighting | capture | resolution | script
  lang: 'eng',               // must be in OCR_LANGUAGES to be scorable
  layer: 'winansi',          // or 'unicode', documenting the text-layer requirement
  label: 'One line shown in the report',
  page: 'a4', dpi: 300,
  blocks: [ /* layout DSL */ ],
  degrade: [['skew', 3], ['jpeg', 40]],
}
```

If the page needs a language model that is not installed, the run reports
`skip (no <lang> model installed)` rather than failing.

## Where the numbers came from

The first run of this corpus, against the original pipeline, put overall CER at
**20.34%**. It is now **0.27%**. The changes that produced that, in the order
the measurements ranked them, are recorded in `docs/OCR-UPGRADE.md`.

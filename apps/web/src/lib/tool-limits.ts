/**
 * The honest limit sentence for each live tool.
 *
 * The shared trust card used to say "No limits." and then contradict itself
 * with a global 500-page / 250 MB cap. That is the exact failure mode M5 exists
 * to remove: a claim a user can disprove in one run. The replacement keeps the
 * true part ("no account, no quota") and states the ceiling that actually
 * applies to *that* tool, because the ceiling is not the same everywhere:
 *
 *  - page operations edit the full 500-page client limit;
 *  - raster rebuilds (redaction, grayscale, dark mode, strong compression) stop
 *    at 150 pages, because every page becomes a bitmap;
 *  - combine/jpg-to-pdf bound the input count;
 *  - AI tools bound text characters and model turns, not pages;
 *  - workflows, the REST API and MCP are archived with the server tier.
 *
 * Numbers come from the engine constants wherever one exists, so a limit change
 * updates the copy in the same commit instead of leaving the page lying.
 */

import {
  BATES_LIMITS,
  IMAGE_LIMITS,
  LIMITS,
  OCR_LIMITS,
  PROTECT_LIMITS,
  RENAME_LIMITS,
  formatBytes,
} from '@pdfshush/pdf-core';
import { WORD_TO_PDF_LIMITS } from '@/lib/convert/docx-guard';
import { PDF_TO_WORD_LIMITS } from '@/lib/convert/pdf-to-word-plan';
import { PDF_TO_PPT_LIMITS } from '@/lib/convert/pdf-to-ppt-plan';
import { PDF_TO_EXCEL_LIMITS } from '@/lib/convert/pdf-to-excel-plan';
import { BATCH_LIMITS } from '@/lib/convert/batch-plan';
import { SIGN_LIMITS } from '@/lib/sign-workflow';

const { client, tool, ai } = LIMITS;

const mb = (bytes: number): string => formatBytes(bytes, 0);
const pages = client.maxPages.toLocaleString();
const perFile = mb(client.maxFileBytes);
const perRun = mb(client.maxTotalBytes);

/** The sentence shown after "No account or quota." */
export const TOOL_LIMIT_NOTES: Record<string, string> = {
  'merge-pdf': `Up to ${pages} pages and ${perRun} across all PDFs in one run (${perFile} per file).`,
  'organize-pdf': `Up to ${pages} pages per run. Reordering copies pages, so text stays selectable.`,
  'pdf-to-jpg': `Up to ${pages} pages per run, rendered at ${tool.defaultImageWidthPx.toLocaleString()} px wide by default (maximum ${tool.maxImagePixels.toLocaleString()} px).`,
  'delete-pages': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'extract-pages': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'rotate-pdf': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'split-by-pages': `Up to ${pages} pages per run, with at most ${tool.maxZipEntries} output files — raise the chunk size if the split would create more.`,
  'alternate-mix': `Two PDFs, up to ${pages} pages and ${perRun} combined.`,
  'split-in-half': `Up to ${pages} pages per run; every page becomes two documents.`,
  'page-numbers': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'crop-pdf': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'header-footer': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'n-up': `Up to ${pages} pages per run, arranged 2, 4 or 8 pages to a sheet.`,
  'edit-pdf': `Up to ${tool.maxEditObjects.toLocaleString()} overlay objects and ${tool.maxTextObjectChars.toLocaleString()} characters per text box in one export; embedded images up to ${mb(tool.maxImageBytes)} and ${tool.maxImagePixels.toLocaleString()} px per edge.`,
  'redact-pdf': `Up to ${tool.maxRedactPages} pages and ${tool.maxRedactRegions} regions per run; the rebuilt output must stay under ${mb(tool.maxRedactOutputBytes)}.`,
  'summarize-pdf': `Up to ${ai.clientMaxContextChars.toLocaleString()} characters of document text and ${ai.clientMaxTurns} model turns per run.`,
  'chat-with-pdf': `Up to ${ai.clientMaxContextChars.toLocaleString()} characters of document text and ${ai.clientMaxTurns} model turns per run.`,
  'edit-pdf-with-ai': `Up to ${ai.clientMaxContextChars.toLocaleString()} characters of document text and ${ai.clientMaxTurns} model turns per run.`,
  'fill-sign': `Up to ${tool.maxEditObjects.toLocaleString()} overlay objects in one export; signatures are drawn or typed in this browser and never uploaded.`,
  signature: 'Stored only in this browser. There is no account, no sync and no expiry.',
  'flip-pdf': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  watermark: `Up to ${pages} pages and ${perRun} per run; image watermarks must be PNG or JPEG up to ${mb(tool.maxImageBytes)}.`,
  'edit-metadata': 'Up to 500 characters per metadata field. Creation and modification dates are left untouched rather than invented.',
  'remove-annotations': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'pdf-to-text': `Up to ${pages} pages per run. Scanned pages have no text layer, so they come back empty rather than guessed.`,
  'grayscale-pdf': `Up to ${tool.maxRedactPages} pages per run — every page is rebuilt as an image, which is why the cap is lower than ${pages}.`,
  'resize-pdf': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'extract-images': `Up to ${pages} pages per run. Images the parser cannot decode safely are skipped, and the result says how many.`,
  'split-by-size': `Up to ${pages} pages, at most ${LIMITS.tool.maxZipEntries} output files, and a target of at least 100 KB. Sizes are measured, never promised.`,
  'flatten-pdf': `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'unlock-pdf': `Up to ${perFile} per file. An owner-restricted PDF unlocks without a password; a file with an open password needs that password.`,
  'jpg-to-pdf': `Up to ${IMAGE_LIMITS.maxImages} JPEG or PNG images per PDF, ${mb(tool.maxImageBytes)} and ${tool.maxImagePixels.toLocaleString()} px per image.`,
  'rename-pdf': `Up to ${RENAME_LIMITS.maxFiles} files at once, with a pattern up to ${RENAME_LIMITS.maxPatternChars} characters. Renaming changes the name only — the bytes are untouched.`,
  'bates-numbering': `Up to ${pages} pages per run; prefixes are capped at ${BATES_LIMITS.maxPrefixChars} characters and numbers at ${BATES_LIMITS.maxDigits} digits.`,
  'split-by-text': `Up to ${pages} pages per run. Matching is literal, not fuzzy, and a scan with no text layer cannot match.`,
  'compress-pdf': `Smart compression handles the full ${pages}-page limit; strong (raster) compression rebuilds pages as images and stops at ${tool.maxRedactPages} pages.`,
  'batch-run': `Runs one operation over up to ${tool.maxZipEntries} files, because the results are packed into a single ZIP. Each file still has to fit the ${pages}-page / ${perRun} client limit.`,
  stamp: `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`,
  'repair-pdf': `Up to ${perFile} per file. This rebuilds the cross-reference table and trailer; it does not reconstruct damaged content streams or missing fonts.`,
  'combine-pdf': `Up to ${tool.maxCombineFiles} files per run, ${pages} pages and ${perRun} in total. Office files are refused by name rather than silently dropped.`,
  'image-editor': `Images up to ${mb(tool.maxImageBytes)} and about 80 megapixels; the editor runs in this tab and exports a new image.`,
  'split-by-bookmarks': `Up to ${tool.maxBookmarkParts} parts from an outline of at most ${tool.maxOutlineEntries.toLocaleString()} bookmarks.`,
  'create-forms': `Up to ${tool.maxFormFields} new fields per run, with names up to ${tool.maxFormFieldNameChars} characters.`,
  'create-bookmarks': `Up to ${tool.maxOutlineEntries.toLocaleString()} bookmarks per run, with titles up to ${tool.maxBookmarkTitleChars} characters.`,
  'protect-pdf': `AES-256 encryption with an open password of ${PROTECT_LIMITS.minPasswordLength}–${PROTECT_LIMITS.maxPasswordLength} characters (${PROTECT_LIMITS.maxPasswordBytes} bytes, since multibyte text counts heavier). There is no recovery key, so keep the password.`,
  'dark-mode-pdf': `Up to ${tool.maxRedactPages} pages per run — every page is rebuilt as an image, which is why the cap is lower than ${pages}.`,
  deskew: `Up to ${tool.maxRedactPages} pages per run. Auto-detection searches −10° to +10°; the manual override accepts up to ±45°. Because pages are rebuilt as images, text stops being selectable.`,
  'ocr-pdf': `Up to ${OCR_LIMITS.maxPages} pages per run. The first run downloads about 15 MB of recognizer and English language data once, then works offline; recognition is English-only and probabilistic. Pages that already have a text layer are kept untouched.`,
  'word-to-pdf': `Up to ${WORD_TO_PDF_LIMITS.maxPages} pages and ${mb(WORD_TO_PDF_LIMITS.maxFileBytes)} per .docx. Pages are captured as 2× JPEGs, so text is not selectable unless you enable OCR; table-of-contents and field values are captured as Word last cached them.`,
  'pdf-to-word': `Up to ${client.maxPages} pages per run. Text, headings, lists, basic bold/italic and up to ${PDF_TO_WORD_LIMITS.maxImages} inline images; columns, floats and exact spacing are not reproduced, and a scan needs OCR first.`,
  'pdf-to-ppt': `Up to ${PDF_TO_PPT_LIMITS.maxPages} pages per run, each rendered at ${PDF_TO_PPT_LIMITS.renderWidthPx.toLocaleString()} px wide. Every slide is an image: text, tables and charts are not editable in PowerPoint.`,
  'pdf-to-excel': `Up to ${PDF_TO_EXCEL_LIMITS.maxPages} pages and ${PDF_TO_EXCEL_LIMITS.maxTables} tables per run, ${PDF_TO_EXCEL_LIMITS.maxRowsPerSheet.toLocaleString()} rows per sheet. Numbers are converted only when the whole cell parses safely; confidence is structural and the preview is shown before download.`,
  'html-to-pdf': `Up to 512 KB of HTML per conversion, a 60-second render timeout and one request every 10 seconds. The shared free budget is 60 renders per day (about 10 Browser Run minutes); remote images, stylesheets, fonts and scripts are blocked.`,
  'convert-batch': `Up to ${BATCH_LIMITS.maxFiles} files per batch, two PDF conversions at once (one for Word rendering), and only successful files enter the ZIP. Each file keeps its single-tool limit, so a 25 MB .docx or 100 MB PDF is still the per-file ceiling.`,
  'sign-workflow': `Up to 20 MB and 80 pages, ${SIGN_LIMITS.maxSigners} signers and ${SIGN_LIMITS.maxFields} fields. Links expire after 14 days; documents and signatures are deleted 30 days after sending. The sender seals the final PDF in this browser, and the sealed hash is recorded.`,
};

/** Falls back to the global client ceiling for a slug we forgot to describe. */
export function limitNoteFor(slug: string): string {
  return (
    TOOL_LIMIT_NOTES[slug] ??
    `Up to ${pages} pages and ${perRun} per run (${perFile} per file).`
  );
}


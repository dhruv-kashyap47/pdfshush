/**
 * Tool registry -- the information architecture of the product.
 *
 * Mirrors the Sejda catalog one-to-one (categories, slugs, naming) so every
 * URL and menu entry we ship on day one is final. `status: 'live'` tools are
 * wired to real jobs; 'declined' tools keep their URL and explain the decision
 * instead of promising a date.
 */

import type { LucideIcon } from 'lucide-react';
import type { Accent } from '@/tools/accents';
import {
  ArrowRightLeft,
  Bookmark,
  Combine,
  Columns2,
  Contrast,
  Crop,
  Droplets,
  Eraser,
  FileCode,
  FileImage,
  FileOutput,
  FileSpreadsheet,
  FileText,
  Files,
  FlipHorizontal,
  Gauge,
  Hash,
  Highlighter,
  Image,
  LayoutGrid,
  Link2,
  Lock,
  Mail,
  Merge,
  MessageSquare,
  Moon,
  Minimize2,
  PenTool,
  Presentation,
  Printer,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Rows2,
  Ruler,
  ScanText,
  Scissors,
  Signature,
  Sparkles,
  Stamp,
  Trash2,
  Type,
  Unlock,
  Wand2,
  Wrench,
  Workflow,
} from 'lucide-react';

/**
 * `live` runs here; `declined` is a parity decision with a "coming soon" page;
 * `archived` is a surface whose implementation moved to `archive/` (the server
 * tier) and is not available on this deployment. Archived pages stay reachable
 * with an honest explanation, but leave the catalog, menus and sitemap.
 */
export type ToolStatus = 'live' | 'declined' | 'archived';

export interface ToolDef {
  slug: string;
  name: string;
  /** One-line description shown on cards and tool pages. */
  description: string;
  category: string;
  status: ToolStatus;
  icon: LucideIcon;
  /** Permanent identity colour; see tools/accents.ts and tool-accent.css. */
  accent: Accent;
}

export type { Accent } from '@/tools/accents';

export interface ToolCategory {
  id: string;
  label: string;
  tools: ToolDef[];
}

const t = (
  slug: string,
  name: string,
  description: string,
  category: string,
  icon: LucideIcon,
  accent: Accent,
  status: ToolStatus = 'declined',
): ToolDef => ({ slug, name, description, category, status, icon, accent });

/**
 * Live tools. Phase 0 pilots, the ten Phase 1 tools, and the Phase 2 editor.
 */
const LIVE = new Set([
  // Phase 0
  'merge-pdf',
  'organize-pdf',
  'pdf-to-jpg',
  // Phase 1
  'delete-pages',
  'extract-pages',
  'rotate-pdf',
  'split-by-pages',
  'alternate-mix',
  'split-in-half',
  'page-numbers',
  'crop-pdf',
  'header-footer',
  'n-up',
  // Phase 2
  'edit-pdf',
  // Phase 5 (security)
  'redact-pdf',
  // Phase 5 (AI)
  'summarize-pdf',
  'chat-with-pdf',
  'edit-pdf-with-ai',
  // Phase 6 (e-sign, PLAN.md §25): same editor engine, signature mode first.
  'fill-sign',
  'signature',

  // Plain-tools batch (PLAN.md changelog, 2026-10-20): ten more client-side
  // tools over the existing engine, shipped in one wave.
  'flip-pdf',
  'watermark',
  'edit-metadata',
  'remove-annotations',
  'pdf-to-text',
  'grayscale-pdf',
  'resize-pdf',
  'extract-images',
  'split-by-size',
  'flatten-pdf',
  // Next-tools batch (2026-10-21): the fastest six left in the catalog.
  'unlock-pdf',
  'jpg-to-pdf',
  'rename-pdf',
  'bates-numbering',
  'split-by-text',
  'compress-pdf',
  // Bookmark batch (2026-10-25): easy remaining catalog entries.
  'batch-run',
  'stamp',
  'repair-pdf',
  'combine-pdf',
  'image-editor',
  'split-by-bookmarks',
  // Authoring batch (2026-10-26).
  'create-forms',
  'create-bookmarks',
  // Security batch (2026-10-27).
  'protect-pdf',
  // Dark-mode batch (2026-10-28): rasterize-remap-rebuild, ported from the
  // MIT-licensed chizkiyahu/pdf-dark-mode-converter.
  'dark-mode-pdf',
  // Scans batch (2026-11-05): projection-profile skew detection, raster rebuild.
  'deskew',
  // Scans batch (2026-11-08): Tesseract in the job worker, invisible text layer.
  'ocr-pdf',
  // Convert batch (2026-11-27): DOM-rendered .docx pages -> PDF.
  'word-to-pdf',
  // Convert batch (2026-11-27): reading-order layout -> real .docx.
  'pdf-to-word',
  // Convert batch (2026-11-27): one rendered page per slide.
  'pdf-to-ppt',
  // Convert batch (2026-11-27): benchmarked tables -> XLSX.
  'pdf-to-excel',
  // Convert batch (2026-11-27): HTML rendered by Cloudflare Browser Run.
  'html-to-pdf',
  // Automate batch (2026-11-27): queue over the live client-side conversions.
  'convert-batch',
  // Sign workflow (2026-11-27): D1 state, R2 documents, audit trail.
  'sign-workflow',
]);

/**
 * Surfaces whose implementation moved to `archive/` with the server tier.
 *
 * They keep a permanent URL and an honest explanation, but they are not part of
 * the catalog, the menus, the sitemap or the "live tools" count. A customer PDF
 * tool must never be presented as available when the deployment has no server.
 */
const ARCHIVED = new Set(['api', 'mcp', 'workflows']);

/**
 * Cross-pollination: which live tools each live tool should suggest on its
 * success screen. Only targets that are themselves LIVE are ever rendered as
 * links, so this map can point ahead without dangling chips.
 */
const TOOL_NEXT: Record<string, string[]> = {
  'edit-pdf': ['organize-pdf', 'page-numbers', 'delete-pages'],
  'merge-pdf': ['split-by-pages', 'alternate-mix'],
  'organize-pdf': ['delete-pages', 'extract-pages'],
  'pdf-to-jpg': ['merge-pdf', 'edit-pdf'],
  'delete-pages': ['organize-pdf', 'extract-pages'],
  'extract-pages': ['merge-pdf', 'organize-pdf'],
  'rotate-pdf': ['organize-pdf', 'edit-pdf'],
  'split-by-pages': ['merge-pdf', 'alternate-mix'],
  'alternate-mix': ['merge-pdf', 'split-in-half'],
  'split-in-half': ['split-by-pages', 'merge-pdf'],
  'page-numbers': ['header-footer', 'edit-pdf'],
  'crop-pdf': ['pdf-to-jpg', 'edit-pdf'],
  'header-footer': ['page-numbers', 'edit-pdf'],
  'n-up': ['pdf-to-jpg', 'organize-pdf'],
  'summarize-pdf': ['chat-with-pdf', 'redact-pdf'],
  'chat-with-pdf': ['summarize-pdf', 'redact-pdf'],
  'edit-pdf-with-ai': ['edit-pdf', 'organize-pdf'],
  // Plain-tools batch suggestions (live targets only render).
  'flip-pdf': ['rotate-pdf', 'organize-pdf'],
  'watermark': ['header-footer', 'edit-pdf'],
  'edit-metadata': ['organize-pdf', 'merge-pdf'],
  'remove-annotations': ['flatten-pdf', 'redact-pdf'],
  'pdf-to-text': ['summarize-pdf', 'extract-pages'],
  'grayscale-pdf': ['dark-mode-pdf', 'pdf-to-jpg', 'organize-pdf'],
  'resize-pdf': ['n-up', 'organize-pdf'],
  'extract-images': ['jpg-to-pdf', 'merge-pdf'],
  'split-by-size': ['merge-pdf', 'compress-pdf'],
  'flatten-pdf': ['fill-sign', 'remove-annotations'],
  // Next-tools batch (2026-10-21).
  'unlock-pdf': ['compress-pdf', 'edit-pdf'],
  'jpg-to-pdf': ['merge-pdf', 'compress-pdf'],
  'rename-pdf': ['edit-metadata', 'merge-pdf'],
  'bates-numbering': ['split-by-pages', 'compress-pdf'],
  'split-by-text': ['merge-pdf', 'organize-pdf'],
  'compress-pdf': ['split-by-size', 'merge-pdf'],
  // Bookmark batch (2026-10-25).
  'split-by-bookmarks': ['merge-pdf', 'split-by-pages'],
  stamp: ['watermark', 'page-numbers'],
  'repair-pdf': ['compress-pdf', 'unlock-pdf'],
  'combine-pdf': ['merge-pdf', 'jpg-to-pdf'],
  'image-editor': ['jpg-to-pdf', 'combine-pdf'],
  'batch-run': ['compress-pdf', 'merge-pdf'],
  workflows: ['batch-run', 'merge-pdf'],
  // Authoring batch (2026-10-26).
  'create-forms': ['fill-sign', 'edit-pdf'],
  'create-bookmarks': ['split-by-bookmarks', 'merge-pdf'],
  // Security batch (2026-10-27).
  'protect-pdf': ['unlock-pdf', 'compress-pdf'],
  // Dark-mode batch (2026-10-28).
  'dark-mode-pdf': ['compress-pdf', 'resize-pdf'],
  // Scans batch (2026-11-05).
  deskew: ['rotate-pdf', 'pdf-to-jpg'],
  // Scans batch (2026-11-08).
  'ocr-pdf': ['pdf-to-text', 'compress-pdf'],
  // Convert batch (2026-11-27).
  'word-to-pdf': ['pdf-to-word', 'compress-pdf', 'merge-pdf'],
  'pdf-to-word': ['word-to-pdf', 'ocr-pdf', 'pdf-to-text'],
  'pdf-to-ppt': ['pdf-to-jpg', 'pdf-to-word', 'compress-pdf'],
  'pdf-to-excel': ['pdf-to-text', 'pdf-to-word', 'ocr-pdf'],
  'html-to-pdf': ['pdf-to-word', 'compress-pdf', 'merge-pdf'],
  'convert-batch': ['pdf-to-word', 'word-to-pdf', 'batch-run'],
  'sign-workflow': ['fill-sign', 'signature', 'convert-batch'],
};

const tool = (
  slug: string,
  name: string,
  description: string,
  category: string,
  icon: LucideIcon,
  accent: Accent,
  status?: ToolStatus,
): ToolDef =>
  t(
    slug,
    name,
    description,
    category,
    icon,
    accent,
    status ?? (LIVE.has(slug) ? 'live' : ARCHIVED.has(slug) ? 'archived' : 'declined'),
  );

export const TOOL_CATEGORIES: ToolCategory[] = [
  {
    id: 'merge',
    label: 'Merge',
    tools: [
      tool('alternate-mix', 'Alternate & Mix', 'Interleave pages from two PDFs into one document.', 'merge', ArrowRightLeft, 'fuchsia'),
      tool('merge-pdf', 'Merge PDF files', 'Combine multiple PDFs into a single document, in any order.', 'merge', Merge, 'red'),
      tool('organize-pdf', 'Organize pages', 'Reorder, duplicate and delete pages with drag and drop.', 'merge', LayoutGrid, 'orange'),
    ],
  },
  {
    id: 'split',
    label: 'Split',
    tools: [
      tool('extract-pages', 'Extract Pages', 'Pull specific pages out into a brand-new PDF.', 'split', FileOutput, 'sky'),
      tool('split-by-pages', 'Split by pages', 'Break a PDF into fixed-size chunks (every 1, 5, 10 pages).', 'split', Scissors, 'blue'),
      tool('split-by-bookmarks', 'Split by bookmarks', 'Use the document outline to cut it into chapters.', 'split', Bookmark, 'indigo'),
      tool('split-in-half', 'Split in half', 'Cut every page down the middle into two documents.', 'split', Columns2, 'teal'),
      tool('split-by-size', 'Split by size', 'Split into parts under a target file size.', 'split', Gauge, 'cyan'),
      tool('split-by-text', 'Split by text', 'Break the document where matching text appears.', 'split', Type, 'violet'),
    ],
  },
  {
    id: 'edit-sign',
    label: 'Edit & Sign',
    tools: [
      tool('edit-pdf', 'Edit PDF', 'Add text, images, shapes and annotations directly on the page.', 'edit-sign', PenTool, 'green'),
      tool('fill-sign', 'Fill & Sign', 'Fill forms and sign documents with a drawn or typed signature.', 'edit-sign', Signature, 'amber'),
      tool('create-forms', 'Create Forms', 'Turn any PDF into a fillable form with text fields and checkboxes.', 'edit-sign', Highlighter, 'lime'),
      tool('delete-pages', 'Delete Pages', 'Remove pages you do not need: drag to select and remove.', 'edit-sign', Trash2, 'rose'),
    ],
  },
  {
    id: 'compress',
    label: 'Compress',
    tools: [
      tool('compress-pdf', 'Compress PDF', 'Shrink file size while keeping text sharp and images readable.', 'compress', Minimize2, 'orange'),
    ],
  },
  {
    id: 'security',
    label: 'Security',
    tools: [
      tool('redact-pdf', 'Redact PDF', 'Permanently destroy content so pages are rebuilt without it.', 'security', Eraser, 'rose'),
  tool('protect-pdf', 'Protect PDF', 'Encrypt with a password so only the holder can open it.', 'security', Lock, 'blue'),
      tool('unlock-pdf', 'Unlock PDF', 'Remove a password from a PDF you own.', 'security', Unlock, 'cyan'),
      tool('watermark', 'Watermark', 'Stamp text or an image over every page, tiled or centered.', 'security', Droplets, 'teal'),
      tool('flatten-pdf', 'Flatten PDF', 'Fuse form fields and annotations into static page content.', 'security', Eraser, 'violet'),
    ],
  },
  {
    id: 'convert-from',
    label: 'Convert from PDF',
    tools: [
      tool('pdf-to-word', 'PDF to Word', 'Convert PDF to an editable .docx file.', 'convert-from', FileText, 'blue'),
      tool('pdf-to-excel', 'PDF to Excel', 'Extract tables from a PDF into a spreadsheet.', 'convert-from', FileSpreadsheet, 'green'),
      tool('pdf-to-ppt', 'PDF to PowerPoint', 'Turn each page into an editable slide deck.', 'convert-from', Presentation, 'orange'),
      tool('pdf-to-jpg', 'PDF to JPG', 'Render every page as an image (JPG or PNG).', 'convert-from', Image, 'amber'),
      tool('pdf-to-text', 'PDF to Text', 'Strip a PDF down to plain text.', 'convert-from', FileText, 'violet'),
    ],
  },
  {
    id: 'convert-to',
    label: 'Convert to PDF',
    tools: [
      tool('jpg-to-pdf', 'JPG to PDF', 'Bundle photos and scans into a single PDF.', 'convert-to', FileImage, 'amber'),
      tool('word-to-pdf', 'Word to PDF', 'Convert .docx files to PDF.', 'convert-to', FileText, 'indigo'),
      tool('html-to-pdf', 'HTML to PDF', 'Render any web page into a print-perfect PDF.', 'convert-to', FileCode, 'orange'),
    ],
  },
  {
    id: 'ai',
    label: 'AI',
    tools: [
      tool('summarize-pdf', 'Summarize PDF', 'Get a grounded summary with page citations, using your own AI key.', 'ai', Sparkles, 'violet'),
      tool('chat-with-pdf', 'Chat with PDF', 'Ask questions and get answers cited from the pages. Your key stays in your browser.', 'ai', MessageSquare, 'cyan'),
      tool('edit-pdf-with-ai', 'Edit PDF with AI', 'Describe changes in natural language, then review and apply.', 'ai', Wand2, 'fuchsia'),
    ],
  },
  {
    id: 'other',
    label: 'Other',
    tools: [
      tool('bates-numbering', 'Bates Numbering', 'Sequential legal page numbering across a whole set.', 'other', Hash, 'indigo'),
      tool('create-bookmarks', 'Create Bookmarks', 'Generate an outline from page content automatically.', 'other', Bookmark, 'teal'),
      tool('crop-pdf', 'Crop PDF', 'Trim margins or crop to a custom region on every page.', 'other', Crop, 'green'),
      tool('dark-mode-pdf', 'Dark Mode PDF', 'Rewrite light pages for night reading with themes, not a raw negative.', 'other', Moon, 'violet'),
      tool('edit-metadata', 'Edit Metadata', 'Change title, author, subject and keywords.', 'other', Wrench, 'sky'),
      tool('extract-images', 'Extract Images', 'Pull every embedded image out of a PDF.', 'other', Files, 'amber'),
      tool('flip-pdf', 'Flip PDF', 'Mirror pages horizontally or vertically.', 'other', FlipHorizontal, 'pink'),
      tool('grayscale-pdf', 'Grayscale PDF', 'Convert color pages to clean black and white.', 'other', Contrast, 'rose'),
      tool('header-footer', 'Header & Footer', 'Add repeating headers and footers with page numbers.', 'other', Printer, 'blue'),
      tool('n-up', 'N-up', 'Arrange 2, 4 or 8 pages onto one sheet for printing.', 'other', Rows2, 'cyan'),
      tool('page-numbers', 'Page Numbers', 'Insert page numbers anywhere on the page.', 'other', Hash, 'green'),
      tool('rename-pdf', 'Rename PDF', 'Batch-rename files from metadata or a pattern.', 'other', Type, 'lime'),
      tool('repair-pdf', 'Repair PDF', 'Rebuild a damaged PDF into a readable file.', 'other', RefreshCw, 'red'),
      tool('resize-pdf', 'Resize PDF', 'Scale pages to A4, Letter or a custom size.', 'other', Ruler, 'blue'),
      tool('rotate-pdf', 'Rotate PDF', 'Rotate pages 90° and keep the rotation saved.', 'other', RotateCw, 'green'),
      tool('remove-annotations', 'Remove Annotations', 'Strip comments, highlights and ink in one pass.', 'other', Eraser, 'rose'),
    ],
  },
  {
    id: 'scans',
    label: 'Scans',
    tools: [
      tool('deskew', 'Deskew', 'Straighten crooked scans so text lines up with the page.', 'scans', RotateCcw, 'orange'),
      tool('ocr-pdf', 'OCR', 'Add a searchable, selectable text layer to scanned pages, in the browser.', 'scans', ScanText, 'teal'),
    ],
  },
  {
    id: 'automate', // "Workflows" on Sejda, renamed: Sejda's brand word, not their feature
    label: 'Automate',
    tools: [
      tool('workflows', 'Workflows', 'Chain tools together and re-run them on new files automatically.', 'automate', Workflow, 'violet', 'archived'),
      tool('batch-run', 'Batch run', 'Apply one operation to a whole folder of PDFs.', 'automate', Sparkles, 'amber'),
      tool('api', 'REST API', 'Call every tool from your own code with a public API key.', 'automate', Link2, 'blue', 'archived'),
      tool('mcp', 'MCP server', 'Drive pdfshush from any AI agent over the Model Context Protocol.', 'automate', Wand2, 'cyan', 'archived'),
      tool('sign-workflow', 'Sign & route', 'Collect signatures in order, then file the finished document.', 'automate', Mail, 'pink'),
      tool('convert-batch', 'Batch convert', 'Convert many files at once with shared settings.', 'automate', Combine, 'green'),
    ],
  },
  {
    id: 'editors',
    label: 'Editors',
    tools: [
      tool('image-editor', 'Image Editor', 'Crop, rotate and filter images before they become a PDF.', 'editors', Image, 'amber'),
      tool('signature', 'Signature', 'Create a signature and download it as PNG, JPG or PDF.', 'editors', Signature, 'green'),
      tool('stamp', 'Stamp', 'Apply APPROVED / DRAFT stamps across pages.', 'editors', Stamp, 'red'),
      tool('combine-pdf', 'Combine files', 'Merge PDFs with images and Office files in between.', 'editors', Combine, 'blue'),
    ],
  },
];

export const ALL_TOOLS: ToolDef[] = TOOL_CATEGORIES.flatMap((category) => category.tools);

export const TOOLS_BY_SLUG: Record<string, ToolDef> = Object.fromEntries(
  ALL_TOOLS.map((def) => [def.slug, def]),
);

/**
 * The catalog as a visitor sees it: live tools plus honest "coming soon" pages,
 * without the surfaces that moved to `archive/`. Menus, the home grid, search
 * and the static SEO index all read this, so an archived surface cannot leak
 * back in through one of them.
 */
export function catalogCategories(): ToolCategory[] {
  return TOOL_CATEGORIES.map((category) => ({
    ...category,
    tools: category.tools.filter((def) => def.status !== 'archived'),
  })).filter((category) => category.tools.length > 0);
}

export function catalogTools(): ToolDef[] {
  return catalogCategories().flatMap((category) => category.tools);
}

export function archivedTools(): ToolDef[] {
  return ALL_TOOLS.filter((def) => def.status === 'archived');
}

/** Homepage "Most popular" row, mirroring the Sejda landing grid. */
export const POPULAR_SLUGS = [
  'edit-pdf',
  'compress-pdf',
  'delete-pages',
  'merge-pdf',
  'split-by-pages',
  'crop-pdf',
  'fill-sign',
  'redact-pdf',
  'extract-pages',
];

export function popularTools(): ToolDef[] {
  return POPULAR_SLUGS.map((slug) => TOOLS_BY_SLUG[slug]).filter(
    (def): def is ToolDef => Boolean(def) && def?.status === 'live',
  );
}

export function getTool(slug: string | undefined): ToolDef | undefined {
  return slug ? TOOLS_BY_SLUG[slug] : undefined;
}

export function liveTools(): ToolDef[] {
  return ALL_TOOLS.filter((def) => def.status === 'live');
}

/** Live tools worth suggesting after `slug` succeeds (live targets only). */
export function nextFor(slug: string): ToolDef[] {
  return (TOOL_NEXT[slug] ?? [])
    .map((next) => TOOLS_BY_SLUG[next])
    .filter((def): def is ToolDef => def?.status === 'live');
}


/**
 * Word to PDF (raster path).
 *
 * The .docx is laid out and captured in this tab; the page JPEGs are packaged
 * by the PDF worker. That split is deliberate: Word layout is a DOM problem,
 * while building a PDF is pdf-lib's, and pdf-lib must not enter an app chunk.
 *
 * The page says what the raster path costs: text stops being selectable unless
 * the optional OCR pass is on, and cached fields/TOC values are captured as
 * Word last rendered them. Doing that honestly is better than a broken
 * "editable" export.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileText, Loader2, ScanText } from 'lucide-react';
import { toast } from 'sonner';
import {
  OCR_LIMITS,
  ocrTimeoutForPageCount,
  type JobProgress,
  type OcrJobOutput,
  type PageImagesOutput,
} from '@pdfshush/pdf-core';
import { FileDropzone } from '@/components/tools/file-dropzone';
import { JobProgressPanel } from '@/components/tools/job-progress';
import { ResultPanel } from '@/components/tools/result-panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useJobRunner } from '@/hooks/use-job-runner';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import { DOCX_ACCEPT, docxFileIssue, pdfNameFor, WORD_TO_PDF_LIMITS } from '@/lib/convert/docx-guard';
import { downloadBytes } from '@/lib/download';
import { largestBytes, shortName } from '@/lib/files';
import { recordRecent } from '@/tools/recent';

interface Output {
  data: ArrayBuffer;
  pageCount: number;
  fileName: string;
  ocr?: OcrJobOutput;
}

function isDocxFile(file: File): boolean {
  return /\.docx$/i.test(file.name);
}

export function WordToPdfTool() {
  const [file, setFile] = useState<File | null>(null);
  const [previewPages, setPreviewPages] = useState(0);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [ocr, setOcr] = useState(false);
  const [output, setOutput] = useState<Output | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const packer = useJobRunner<PageImagesOutput>('page-images-to-pdf');
  const ocrRunner = useJobRunner<OcrJobOutput>('ocr');
  const running = busy || packer.state.status === 'running' || ocrRunner.state.status === 'running';

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    packer.reset();
    ocrRunner.reset();
    previewRef.current?.replaceChildren();
    setFile(null);
    setPreviewPages(0);
    setProgress(null);
    setBusy(false);
    setOutput(null);
  }, [packer, ocrRunner]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    packer.cancel();
    ocrRunner.cancel();
    setBusy(false);
    setProgress(null);
  }, [packer, ocrRunner]);

  const handleFiles = async (incoming: File[]) => {
    if (incoming.length === 0) {
      reset();
      return;
    }
    const candidate = incoming[0]!;
    const verdict = checkClientCapacity({
      fileCount: 1,
      totalBytes: candidate.size,
      largestFileBytes: largestBytes([candidate]),
    });
    if (!verdict.ok) {
      toast.error(verdict.message);
      return;
    }
    announceCapacityWarning(verdict);

    const magic = new Uint8Array(await candidate.slice(0, 8).arrayBuffer());
    const issue = docxFileIssue({ name: candidate.name, size: candidate.size, magic });
    if (issue) {
      toast.error(issue);
      return;
    }

    packer.reset();
    ocrRunner.reset();
    previewRef.current?.replaceChildren();
    setFile(candidate);
    setOutput(null);
    setProgress(null);
    setPreviewPages(0);
  };

  const run = async () => {
    if (!file || running) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setOutput(null);

    try {
      const { renderDocxToPages } = await import('@/lib/convert/docx-render');
      const container = previewRef.current;
      if (!container) throw new Error('The preview surface is missing');

      const rendered = await renderDocxToPages(file, container, {
        signal: controller.signal,
        onProgress: setProgress,
        onRendered: (pages) => setPreviewPages(pages.length),
      });
      if (rendered.pageCount > WORD_TO_PDF_LIMITS.maxPages) {
        throw new Error(
          `This document has ${rendered.pageCount} pages; the limit is ${WORD_TO_PDF_LIMITS.maxPages}.`,
        );
      }

      setProgress({ phase: 'Packaging the PDF', ratio: 0.72 });
      const packed = await packer.run(rendered.images, {
        pages: rendered.pages,
        title: file.name.replace(/\.docx$/i, ''),
      });
      if (!packed.ok) {
        if (!packed.aborted) toast.error(packed.message);
        return;
      }

      let data = packed.result.data;
      let pageCount = packed.result.pageCount;
      let ocrResult: OcrJobOutput | undefined;

      if (ocr) {
        setProgress({
          phase: 'Adding a searchable text layer',
          ratio: 0.78,
          message: `The first OCR run downloads about 15 MB of recognizer data; ${OCR_LIMITS.maxPages} pages maximum.`,
        });
        const ocrOutcome = await ocrRunner.run(
          [
            {
              name: pdfNameFor(file.name),
              type: 'application/pdf',
              data: new Uint8Array(data),
            },
          ],
          { targetWidthPx: OCR_LIMITS.defaultWidthPx, quality: 0.9 },
          { timeoutMs: ocrTimeoutForPageCount(pageCount) },
        );
        if (!ocrOutcome.ok) {
          if (!ocrOutcome.aborted) {
            toast.warning(
              `${ocrOutcome.message} The image-only PDF is still available; download it without OCR or try again.`,
            );
            setOutput({
              data,
              pageCount,
              fileName: pdfNameFor(file.name),
            });
          }
          return;
        }
        data = ocrOutcome.result.data;
        pageCount = ocrOutcome.result.pageCount;
        ocrResult = ocrOutcome.result;
      }

      const fileName = pdfNameFor(file.name);
      setOutput({ data, pageCount, fileName, ...(ocrResult ? { ocr: ocrResult } : {}) });
      void recordRecent({
        toolSlug: 'word-to-pdf',
        toolName: 'Word to PDF',
        fileName,
        pageCount,
        sizeBytes: data.byteLength,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  if (output) {
    const notes = [
      'Text is an image; it is not selectable unless you used the OCR option.',
      'A table of contents, cross-references and fields show the value Word last cached.',
      'Floating text boxes and unusual wrapping can shift slightly; check the result before sending.',
    ];
    if (output.ocr) {
      notes.unshift(
        `Searchable text was added to ${output.ocr.ocrPages.length} page${output.ocr.ocrPages.length === 1 ? '' : 's'} (${output.ocr.averageConfidence.toFixed(0)}% average confidence).`,
      );
    }
    return (
      <div className="space-y-4">
        <ResultPanel
          fileName={output.fileName}
          pageCount={output.pageCount}
          sizeBytes={output.data.byteLength}
          downloadLabel="Download .pdf"
          onDownload={() => downloadBytes(output.data, output.fileName, 'application/pdf')}
          onReset={reset}
          warnings={notes}
          footerNote={
            output.ocr
              ? `${output.ocr.wordCount.toLocaleString()} words recognized. OCR is probabilistic; proofread names, numbers and signatures.`
              : 'Rendered and assembled on this device. The .docx was never uploaded.'
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FileDropzone
        files={file ? [file] : []}
        onFiles={(next) => void handleFiles(next)}
        multiple={false}
        disabled={running}
        hint="one .docx → one PDF"
        note="Rendered in this tab; never uploaded"
        accept={DOCX_ACCEPT}
        accepts={isDocxFile}
        kind="Word document"
      />

      {file && !running && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{shortName(file.name)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Up to {WORD_TO_PDF_LIMITS.maxPages} pages and {Math.round(WORD_TO_PDF_LIMITS.maxFileBytes / 1024 / 1024)} MB.
                {previewPages > 0 ? ` ${previewPages} page${previewPages === 1 ? '' : 's'} measured.` : ''}
              </p>
            </div>
            <Button size="lg" disabled={running} onClick={() => void run()}>
              <FileText className="mr-2 h-4 w-4" />
              Convert to PDF
            </Button>
          </div>

          <label className="mt-4 flex items-start gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3 text-sm">
            <Checkbox
              checked={ocr}
              onCheckedChange={(value) => setOcr(value === true)}
              aria-label="Add a searchable text layer with OCR"
            />
            <span>
              <span className="flex items-center gap-1.5 font-medium">
                <ScanText className="h-3.5 w-3.5" /> Add a searchable text layer (OCR)
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Off by default. Recognition is English-only, probabilistic, and the first run downloads
                about 15 MB. Without it the PDF is an image of each page.
              </span>
            </span>
          </label>
        </div>
      )}

      {running && <JobProgressPanel progress={progress} onCancel={cancel} />}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          What this keeps, and what it changes
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Page breaks are matched with bundled Carlito and Caladea metrics, not by opening Word.</li>
          <li>Text is captured at 2× and is not selectable unless you enable OCR.</li>
          <li>Fields, cross-references and a table of contents use the value Word last calculated.</li>
          <li>Floating text boxes, SmartArt and unusual wrapping may shift. Check before you send.</li>
        </ul>
      </div>

      {/* The live layout is what gets captured; it is also the honest preview. */}
      <div
        ref={previewRef}
        data-testid="docx-preview"
        aria-label="Rendered Word document preview"
        className="max-h-80 overflow-auto rounded-xl border border-border bg-white p-2 text-black"
        hidden={!file}
      />

      {running && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Keep this tab open. Cancel stops the run and keeps your file on this device.
        </p>
      )}
    </div>
  );
}

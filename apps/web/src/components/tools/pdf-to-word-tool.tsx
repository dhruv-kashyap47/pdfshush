/**
 * PDF to Word.
 *
 * Text and structure come from the existing reading-order model; the .docx is
 * assembled in this tab with the `docx` package. It is explicitly not a
 * pixel-identical conversion: floats linearize, fonts map to Word's standard
 * faces, and a scan needs OCR first. The page says that before the button.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileText, Loader2, ScanText } from 'lucide-react';
import { toast } from 'sonner';
import type { JobInputFile, JobProgress } from '@pdfshush/pdf-core';
import { FileDropzone } from '@/components/tools/file-dropzone';
import { JobProgressPanel } from '@/components/tools/job-progress';
import { ResultPanel } from '@/components/tools/result-panel';
import { Button } from '@/components/ui/button';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import { downloadBytes } from '@/lib/download';
import { largestBytes, readAsInputFilesOrToast, shortName } from '@/lib/files';
import { recordRecent } from '@/tools/recent';

interface Output {
  data: Uint8Array;
  fileName: string;
  pageCount: number;
  warnings: string[];
  scannedPages: number[];
  characterCount: number;
}

export function PdfToWordTool() {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [output, setOutput] = useState<Output | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setFile(null);
    setBusy(false);
    setProgress(null);
    setOutput(null);
  }, []);

  const handleFiles = (incoming: File[]) => {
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
    setFile(candidate);
    setOutput(null);
    setProgress(null);
  };

  const run = async () => {
    if (!file || busy) return;
    const input = await readAsInputFilesOrToast([file]);
    if (!input) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setProgress({ phase: 'Reading paragraphs and structure', ratio: 0.03 });

    try {
      const { convertPdfToWord } = await import('@/lib/convert/pdf-to-word');
      const result = await convertPdfToWord(input[0] as JobInputFile, {
        signal: controller.signal,
        onProgress: setProgress,
        includeImages: true,
      });
      setOutput({
        data: result.data,
        fileName: result.fileName,
        pageCount: result.pageCount,
        warnings: result.warnings,
        scannedPages: result.plan.scannedPages,
        characterCount: result.plan.characterCount,
      });
      void recordRecent({
        toolSlug: 'pdf-to-word',
        toolName: 'PDF to Word',
        fileName: result.fileName,
        pageCount: result.pageCount,
        sizeBytes: result.data.byteLength,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  if (output) {
    const scanned = output.scannedPages.length > 0;
    return (
      <div className="space-y-4">
        <ResultPanel
          fileName={output.fileName}
          pageCount={output.pageCount}
          sizeBytes={output.data.byteLength}
          downloadLabel="Download .docx"
          onDownload={() =>
            downloadBytes(
              output.data,
              output.fileName,
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            )
          }
          onReset={reset}
          warnings={output.warnings}
          footerNote={
            scanned
              ? 'Open the .docx and check scanned pages. For a real text layer, run OCR on the PDF first and convert that result.'
              : `${output.characterCount.toLocaleString()} characters, headings and basic styles. Column layout and floating images are not reproduced.`
          }
        >
          {scanned && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              <p className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
                <ScanText className="h-4 w-4" /> This PDF is (partly) a scan
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {output.scannedPages.length === output.pageCount
                  ? 'No page has a real text layer, so the .docx is mostly empty.'
                  : `Page${output.scannedPages.length === 1 ? '' : 's'} ${output.scannedPages.join(', ')} have little or no text.`}{' '}
                OCR adds a selectable layer; convert the OCR result instead of the scan.
              </p>
              <Button variant="outline" size="sm" className="mt-2" asChild>
                <a href="/tools/ocr-pdf">Open OCR</a>
              </Button>
            </div>
          )}
        </ResultPanel>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <FileDropzone
        files={file ? [file] : []}
        onFiles={handleFiles}
        multiple={false}
        disabled={busy}
        hint="one PDF → one .docx"
        note="Parsed and assembled in this tab; never uploaded"
      />

      {file && !busy && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{shortName(file.name)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Text, headings, lists, basic bold/italic and inline images.
              </p>
            </div>
            <Button size="lg" onClick={() => void run()}>
              <FileText className="mr-2 h-4 w-4" />
              Convert to Word
            </Button>
          </div>
        </div>
      )}

      {busy && <JobProgressPanel progress={progress} onCancel={() => abortRef.current?.abort()} />}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          What you get, and what you do not
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Headings, lists, bold/italic and paragraph reading order, not a pixel copy.</li>
          <li>Columns may linearize, and floating images move inline near the following text.</li>
          <li>Fonts map to Calibri, Times New Roman or Courier New; exact spacing is not preserved.</li>
          <li>Tables are kept as text lines unless the layout engine identifies the table structure.</li>
          <li>A scanned PDF has no text to convert. Run OCR first, then convert the OCR output.</li>
        </ul>
      </div>

      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Keep this tab open. Cancel stops the worker and keeps your file on this device.
        </p>
      )}
    </div>
  );
}

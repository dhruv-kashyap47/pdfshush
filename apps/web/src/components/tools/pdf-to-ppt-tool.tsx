/**
 * PDF to PowerPoint.
 *
 * The image-per-slide mode is the honest one: a PDF page reconstructed as
 * editable shapes is a different document, and a JPEG labelled "editable" is a
 * lie. The page says "one image per slide" before the button.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Presentation } from 'lucide-react';
import { toast } from 'sonner';
import type { JobProgress } from '@pdfshush/pdf-core';
import { FileDropzone } from '@/components/tools/file-dropzone';
import { JobProgressPanel } from '@/components/tools/job-progress';
import { ResultPanel } from '@/components/tools/result-panel';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import { downloadBytes } from '@/lib/download';
import { largestBytes, readAsInputFilesOrToast, shortName } from '@/lib/files';
import { recordRecent } from '@/tools/recent';

interface Output {
  data: Uint8Array;
  fileName: string;
  slideCount: number;
  warnings: string[];
  slideSize: { width: number; height: number };
}

export function PdfToPptTool() {
  const [file, setFile] = useState<File | null>(null);
  const [matchPage, setMatchPage] = useState(false);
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
    setProgress({ phase: 'Rendering pages for slides', ratio: 0.03 });

    try {
      const { convertPdfToPpt } = await import('@/lib/convert/pdf-to-ppt');
      const result = await convertPdfToPpt(input[0]!, {
        signal: controller.signal,
        onProgress: setProgress,
        slideSize: matchPage ? 'match-first-page' : 'wide',
      });
      setOutput({
        data: result.data,
        fileName: result.fileName,
        slideCount: result.slideCount,
        warnings: result.warnings,
        slideSize: result.slideSize,
      });
      void recordRecent({
        toolSlug: 'pdf-to-ppt',
        toolName: 'PDF to PowerPoint',
        fileName: result.fileName,
        pageCount: result.slideCount,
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
    return (
      <div className="space-y-4">
        <ResultPanel
          fileName={output.fileName}
          pageCount={output.slideCount}
          sizeBytes={output.data.byteLength}
          downloadLabel="Download .pptx"
          onDownload={() =>
            downloadBytes(
              output.data,
              output.fileName,
              'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            )
          }
          onReset={reset}
          warnings={output.warnings}
          footerNote={`Slide size ${output.slideSize.width.toFixed(2)} × ${output.slideSize.height.toFixed(2)} in. One picture per page; the text is not editable.`}
        />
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
        hint="one PDF → one slide deck"
        note="Rendered in this tab; never uploaded"
      />

      {file && !busy && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{shortName(file.name)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                One slide per page, as a high-resolution picture.
              </p>
            </div>
            <Button size="lg" onClick={() => void run()}>
              <Presentation className="mr-2 h-4 w-4" />
              Convert to PowerPoint
            </Button>
          </div>

          <label className="mt-4 flex items-start gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3 text-sm">
            <Checkbox
              checked={matchPage}
              onCheckedChange={(value) => setMatchPage(value === true)}
              aria-label="Match the first page's shape instead of 16:9"
            />
            <span>
              <span className="font-medium">Match the first page instead of 16:9</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                Useful for a portrait report. The deck takes the first page's shape; later pages of a
                different shape are letterboxed.
              </span>
            </span>
          </label>
        </div>
      )}

      {busy && <JobProgressPanel progress={progress} onCancel={() => abortRef.current?.abort()} />}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          One image per slide, not editable
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Each PDF page becomes a sharp JPEG on its own slide. Clicking the picture does not edit text.</li>
          <li>Text, tables and charts are not reconstructed as PowerPoint objects.</li>
          <li>Links, animations and speaker notes from the PDF are not carried over.</li>
          <li>Need a picture per page instead? Use PDF to JPG; need editable text? Use PDF to Word.</li>
        </ul>
      </div>

      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Keep this tab open. Cancel stops the render and keeps your file on this device.
        </p>
      )}
    </div>
  );
}

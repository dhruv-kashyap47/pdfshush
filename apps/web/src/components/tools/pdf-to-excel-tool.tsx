/**
 * PDF to Excel.
 *
 * Detection runs in the worker; this page shows the detected grid before the
 * download so a wrong number cannot ship silently. Confidence is structural
 * evidence (ruling lines, row/column agreement), not a guarantee that every
 * cell is right, and the copy says exactly that.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, FileSpreadsheet, Loader2, Table2 } from 'lucide-react';
import { toast } from 'sonner';
import type { JobProgress } from '@pdfshush/pdf-core';
import { FileDropzone } from '@/components/tools/file-dropzone';
import { JobProgressPanel } from '@/components/tools/job-progress';
import { ResultPanel } from '@/components/tools/result-panel';
import { Button } from '@/components/ui/button';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import type { DetectedTable } from '@/lib/convert/pdf-to-excel-plan';
import { downloadBytes } from '@/lib/download';
import { largestBytes, readAsInputFilesOrToast, shortName } from '@/lib/files';
import { recordRecent } from '@/tools/recent';

interface Output {
  data: Uint8Array | null;
  fileName: string;
  pageCount: number;
  tables: DetectedTable[];
  confidence: number;
  confidenceLabel: { label: string; tone: 'high' | 'medium' | 'low' };
  warnings: string[];
}

const TONE_CLASSES: Record<Output['confidenceLabel']['tone'], string> = {
  high: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200',
  medium: 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200',
  low: 'border-rose-500/40 bg-rose-500/10 text-rose-900 dark:text-rose-200',
};

function PreviewTable({ table }: { table: DetectedTable }) {
  const rows = table.rows.slice(0, 9);
  const columns = Math.min(8, table.columnCount);
  return (
    <div className="overflow-auto rounded-lg border border-border bg-background">
      <table className="w-full border-collapse text-left text-xs">
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex} className={rowIndex === 0 ? 'bg-muted/50 font-medium' : ''}>
              {row.slice(0, columns).map((cell, columnIndex) => (
                <td key={columnIndex} className="max-w-[14rem] truncate border-b border-border/60 px-2 py-1.5">
                  {cell.text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {(table.rows.length > rows.length || table.columnCount > columns) && (
        <p className="border-t border-border/60 px-2 py-1 text-[11px] text-muted-foreground">
          Preview truncated to {rows.length} rows × {columns} columns. The .xlsx contains all{' '}
          {table.rows.length} rows × {table.columnCount} columns.
        </p>
      )}
    </div>
  );
}

export function PdfToExcelTool() {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<JobProgress | null>(null);
  const [output, setOutput] = useState<Output | null>(null);
  const [activeTable, setActiveTable] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setFile(null);
    setBusy(false);
    setProgress(null);
    setOutput(null);
    setActiveTable(0);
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
    setActiveTable(0);
  };

  const run = async () => {
    if (!file || busy) return;
    const input = await readAsInputFilesOrToast([file]);
    if (!input) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setProgress({ phase: 'Finding tables', ratio: 0.03 });

    try {
      const { convertPdfToExcel } = await import('@/lib/convert/pdf-to-excel');
      const result = await convertPdfToExcel(input[0]!, {
        signal: controller.signal,
        onProgress: setProgress,
      });
      setOutput({
        data: result.data,
        fileName: result.fileName,
        pageCount: result.pageCount,
        tables: result.tables,
        confidence: result.confidence,
        confidenceLabel: result.confidenceLabel,
        warnings: result.warnings,
      });
      setActiveTable(0);
      if (result.data) {
        void recordRecent({
          toolSlug: 'pdf-to-excel',
          toolName: 'PDF to Excel',
          fileName: result.fileName,
          pageCount: result.pageCount,
          sizeBytes: result.data.byteLength,
        });
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  if (output && !output.data) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-border bg-card p-5">
          <p className="flex items-center gap-2 font-semibold">
            <Table2 className="h-5 w-5 text-muted-foreground" />
            No table detected
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            Nothing in this PDF looked like a grid with reliable rows and columns, so no spreadsheet
            was produced. That is deliberate: dumping every text line into cells would put wrong
            numbers in the file.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="outline" onClick={reset}>
              Try another PDF
            </Button>
            <Button asChild>
              <a href="/tools/pdf-to-text">Use PDF to Text instead</a>
            </Button>
          </div>
        </div>
        {output.warnings.length > 0 && (
          <ul className="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
            {output.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (output && output.data) {
    const table = output.tables[activeTable] ?? output.tables[0]!;
    return (
      <div className="space-y-4">
        <div className={`rounded-xl border p-4 ${TONE_CLASSES[output.confidenceLabel.tone]}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <Table2 className="h-4 w-4" />
              {output.tables.length} table{output.tables.length === 1 ? '' : 's'} ·{' '}
              {output.confidenceLabel.label} ({Math.round(output.confidence * 100)}%)
            </p>
            <p className="text-xs">
              Confidence describes the grid, not the numbers. Check the preview.
            </p>
          </div>

          {output.tables.length > 1 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {output.tables.map((entry, index) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setActiveTable(index)}
                  className={`rounded-full border px-2.5 py-1 text-xs font-medium ${
                    index === activeTable
                      ? 'border-current bg-background/60'
                      : 'border-transparent bg-background/30 hover:bg-background/50'
                  }`}
                >
                  Page {entry.pageIndex + 1} table {index + 1}
                </button>
              ))}
            </div>
          )}

          <div className="mt-3">
            <PreviewTable table={table} />
          </div>
        </div>

        <ResultPanel
          fileName={output.fileName}
          pageCount={output.pageCount}
          sizeBytes={output.data.byteLength}
          downloadLabel="Download .xlsx"
          onDownload={() =>
            downloadBytes(
              output.data!,
              output.fileName,
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            )
          }
          onReset={reset}
          warnings={output.warnings}
          footerNote="Numbers are written only when the whole cell parses safely. Currency, dates, leading-zero IDs and ambiguous values stay as text. Formulas are never written."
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
        hint="one PDF → one .xlsx"
        note="Detected and written in this tab; never uploaded"
      />

      {file && !busy && (
        <div className="rounded-xl border border-border bg-card p-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{shortName(file.name)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                One sheet per detected table, with the rows and columns reviewed before download.
              </p>
            </div>
            <Button size="lg" onClick={() => void run()}>
              <FileSpreadsheet className="mr-2 h-4 w-4" />
              Extract tables
            </Button>
          </div>
        </div>
      )}

      {busy && <JobProgressPanel progress={progress} onCancel={() => abortRef.current?.abort()} />}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4 text-amber-600" />
          Numbers are checked before they become numbers
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Tables come from ruling lines and text geometry, not from guessing at whitespace.</li>
          <li>Currency, dates, leading-zero IDs and anything ambiguous stay as text.</li>
          <li>Percentages become real numbers (4.2% → 0.042) with a percent format.</li>
          <li>You see a preview and a confidence score before the download button.</li>
          <li>A scan has no text layer; run OCR first if the table is an image.</li>
        </ul>
      </div>

      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Keep this tab open. Cancel stops the scan and keeps your file on this device.
        </p>
      )}
    </div>
  );
}

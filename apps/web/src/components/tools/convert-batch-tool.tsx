/**
 * Batch convert.
 *
 * A queue over the live client-side conversions. Concurrency is bounded, every
 * file has its own status and retry, and only successful outputs enter the ZIP.
 * A failure is shown rather than silently dropped, which matters when the batch
 * is the only record of what was processed.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Package, RotateCcw, X, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { JobProgress } from '@pdfshush/pdf-core';
import { FileDropzone } from '@/components/tools/file-dropzone';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import {
  BATCH_LIMITS,
  BATCH_TARGETS,
  acceptsForTarget,
  batchFileIssue,
  batchOutputName,
  runWithConcurrency,
  targetFor,
  type BatchTarget,
  type BatchTargetId,
} from '@/lib/convert/batch-plan';
import { downloadBytes } from '@/lib/download';
import { formatBytes, formatPercent } from '@/lib/format';
import { shortName, totalBytes } from '@/lib/files';
import { recordRecent } from '@/tools/recent';

type Status = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

interface QueueItem {
  id: string;
  file: File;
  status: Status;
  progress: JobProgress | null;
  output?: { data: Uint8Array; fileName: string; mime: string; size: number };
  error?: string;
}

const STATUS_CLASSES: Record<Status, string> = {
  queued: 'bg-muted text-muted-foreground',
  running: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  done: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  error: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
  cancelled: 'bg-muted text-muted-foreground',
};

function statusLabel(item: QueueItem): string {
  switch (item.status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return item.progress?.phase ?? 'Working';
    case 'done':
      return 'Done';
    case 'error':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}

export function ConvertBatchTool() {
  const [targetId, setTargetId] = useState<BatchTargetId>('pdf-to-word');
  const [items, setItems] = useState<QueueItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [zipping, setZipping] = useState(false);
  const controllers = useRef(new Map<string, AbortController>());
  const names = useRef(new Set<string>());
  const cancelledAll = useRef(false);
  const docxHost = useRef<HTMLDivElement>(null);
  const [showDocxPreview, setShowDocxPreview] = useState(false);
  const target = targetFor(targetId);

  useEffect(() => {
    return () => {
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
    };
  }, []);

  const clearQueue = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    names.current.clear();
    cancelledAll.current = true;
    setItems([]);
    setBusy(false);
    setShowDocxPreview(false);
  }, []);

  const changeTarget = (next: BatchTargetId) => {
    if (next === targetId) return;
    clearQueue();
    setTargetId(next);
  };

  const handleFiles = (incoming: File[]) => {
    if (incoming.length === 0) {
      clearQueue();
      return;
    }
    const accepted: QueueItem[] = [];
    for (const file of incoming) {
      if (items.length + accepted.length >= BATCH_LIMITS.maxFiles) {
        toast.error(`A batch holds up to ${BATCH_LIMITS.maxFiles} files. Convert the rest in a second batch.`);
        break;
      }
      const issue = batchFileIssue(file, target);
      if (issue) {
        toast.error(issue);
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        file,
        status: 'queued',
        progress: null,
      });
    }
    if (accepted.length === 0) return;
    const verdict = checkClientCapacity({
      fileCount: items.length + accepted.length,
      totalBytes: totalBytes([...items.map((item) => item.file), ...accepted.map((item) => item.file)]),
      largestFileBytes: Math.max(...accepted.map((item) => item.file.size)),
    });
    if (!verdict.ok) {
      toast.error(verdict.message);
      return;
    }
    announceCapacityWarning(verdict);
    setItems((prev) => [...prev, ...accepted]);
  };

  const setItem = (id: string, patch: Partial<QueueItem>) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  };

  const runItem = async (item: QueueItem, targetForItem: BatchTarget) => {
    if (cancelledAll.current) {
      setItem(item.id, { status: 'cancelled', progress: null });
      return;
    }
    const controller = new AbortController();
    controllers.current.set(item.id, controller);
    setItem(item.id, { status: 'running', progress: null, error: undefined, output: undefined });

    try {
      const { convertBatchFile } = await import('@/lib/convert/batch');
      const result = await convertBatchFile(item.file, targetForItem, {
        signal: controller.signal,
        onProgress: (progress) => setItem(item.id, { progress }),
        ...(targetForItem.id === 'word-to-pdf' && docxHost.current
          ? { docxContainer: docxHost.current }
          : {}),
      });
      const fileName = batchOutputName(item.file.name, targetForItem, names.current);
      setItem(item.id, {
        status: 'done',
        progress: null,
        output: { ...result, fileName, size: result.data.byteLength },
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        setItem(item.id, { status: 'cancelled', progress: null });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setItem(item.id, { status: 'error', progress: null, error: message });
    } finally {
      controllers.current.delete(item.id);
    }
  };

  const runAll = async () => {
    if (busy) return;
    const pending = items.filter((item) => item.status === 'queued' || item.status === 'error');
    if (pending.length === 0) return;
    cancelledAll.current = false;
    setBusy(true);
    if (target.id === 'word-to-pdf') setShowDocxPreview(true);
    // Yield two frames so the preview host is mounted and laid out before the
    // first capture; a single frame can run before React commits the ref.
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
    );

    try {
      await runWithConcurrency(pending, target.concurrency, async (item) => {
        await runItem(item, target);
      });
    } finally {
      setBusy(false);
    }
  };

  const retry = async (item: QueueItem) => {
    cancelledAll.current = false;
    if (target.id === 'word-to-pdf') setShowDocxPreview(true);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined))),
    );
    await runItem(item, target);
  };

  const cancelAll = () => {
    cancelledAll.current = true;
    for (const controller of controllers.current.values()) controller.abort();
    controllers.current.clear();
    setItems((prev) =>
      prev.map((item) =>
        item.status === 'running' || item.status === 'queued'
          ? { ...item, status: 'cancelled', progress: null }
          : item,
      ),
    );
    setBusy(false);
  };

  const downloadZip = async () => {
    const done = items.filter((item) => item.status === 'done' && item.output);
    if (done.length === 0) return;
    setZipping(true);
    try {
      const { zipBatchOutputs } = await import('@/lib/convert/batch');
      const data = await zipBatchOutputs(
        done.map((item) => ({ fileName: item.output!.fileName, data: item.output!.data })),
      );
      downloadBytes(data, `batch-${target.id}.zip`, 'application/zip');
      void recordRecent({
        toolSlug: 'convert-batch',
        toolName: 'Batch convert',
        fileName: `batch-${target.id}.zip`,
        sizeBytes: data.byteLength,
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setZipping(false);
    }
  };

  const doneCount = items.filter((item) => item.status === 'done').length;
  const pendingCount = items.filter((item) => item.status === 'queued' || item.status === 'error').length;

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {BATCH_TARGETS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            onClick={() => changeTarget(entry.id)}
            disabled={busy}
            className={`rounded-xl border p-3 text-left transition-colors ${
              entry.id === targetId
                ? 'border-primary bg-primary/5'
                : 'border-border bg-card hover:border-primary/40'
            }`}
          >
            <span className="text-sm font-semibold">{entry.label}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{entry.description}</span>
          </button>
        ))}
      </div>

      <FileDropzone
        files={items.map((item) => item.file)}
        onFiles={handleFiles}
        multiple
        disabled={busy}
        hint={`up to ${BATCH_LIMITS.maxFiles} files · one output each`}
        note="Runs in this tab; never uploaded"
        accept={target.accept}
        accepts={(file) => acceptsForTarget(file, target)}
        kind={target.input === 'docx' ? 'Word document' : 'PDF'}
      />

      {target.id === 'word-to-pdf' && showDocxPreview && (
        <div
          ref={docxHost}
          data-testid="batch-docx-preview"
          aria-label="Rendered Word document preview"
          className="max-h-64 overflow-auto rounded-xl border border-border bg-white p-2 text-black"
        />
      )}

      {items.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-border">
          <div className="flex flex-col gap-2 border-b border-border bg-muted/30 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm font-medium">
              {items.length} file{items.length === 1 ? '' : 's'} · {doneCount} done
              {pendingCount > 0 ? ` · ${pendingCount} pending` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy || pendingCount === 0} onClick={() => void runAll()}>
                {busy ? (
                  <>
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> Converting…
                  </>
                ) : (
                  <>
                    <Package className="mr-1.5 h-3.5 w-3.5" /> Convert {pendingCount}
                  </>
                )}
              </Button>
              {busy && (
                <Button size="sm" variant="outline" onClick={cancelAll}>
                  <XCircle className="mr-1.5 h-3.5 w-3.5" /> Cancel
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={doneCount === 0 || busy || zipping}
                onClick={() => void downloadZip()}
              >
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {zipping ? 'Packing…' : `Download .zip (${doneCount})`}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={clearQueue}>
                Clear
              </Button>
            </div>
          </div>

          <ul className="divide-y divide-border">
            {items.map((item) => (
              <li key={item.id} className="px-4 py-3" data-testid={`batch-row-${item.status}`}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{shortName(item.file.name)}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {formatBytes(item.file.size)}
                      {item.output ? ` → ${item.output.fileName} · ${formatBytes(item.output.size)}` : ''}
                    </p>
                    {item.error && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{item.error}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_CLASSES[item.status]}`}
                    >
                      {statusLabel(item)}
                      {item.status === 'running' && item.progress?.ratio !== undefined
                        ? ` ${formatPercent(item.progress.ratio)}`
                        : ''}
                    </span>
                    {item.status === 'error' && (
                      <Button size="sm" variant="outline" onClick={() => void retry(item)}>
                        <RotateCcw className="mr-1 h-3 w-3" /> Retry
                      </Button>
                    )}
                    {(item.status === 'error' || item.status === 'cancelled') && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        aria-label={`Remove ${item.file.name}`}
                        onClick={() => setItems((prev) => prev.filter((entry) => entry.id !== item.id))}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>
                {item.status === 'running' && (
                  <Progress
                    value={item.progress?.ratio !== undefined ? item.progress.ratio * 100 : null}
                    className="mt-2 h-1.5"
                  />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
        <p className="font-medium">How the queue behaves</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>Two PDF conversions run at once; Word → PDF renders one file at a time.</li>
          <li>A failed file is listed with its reason and a Retry button. Successful files stay in the ZIP.</li>
          <li>Each file still has its single-tool limits; a 25 MB .docx or 100 MB PDF is the per-file ceiling.</li>
          <li>PDF → Excel reports a file with no detected table instead of inventing cells.</li>
          <li>Up to {BATCH_LIMITS.maxFiles} files per batch, because the results become one ZIP.</li>
        </ul>
      </div>
    </div>
  );
}

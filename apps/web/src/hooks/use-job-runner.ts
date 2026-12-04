import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isAbortError,
  type JobInputFile,
  type JobProgress,
} from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import { describeJobError, type JobErrorInfo } from '@/lib/job-errors';

export type JobState<T> =
  | { status: 'idle' }
  | { status: 'running'; progress: JobProgress | null }
  | { status: 'done'; result: T }
  | ({ status: 'error' } & JobErrorInfo);

export type RunOutcome<T> =
  | { ok: true; result: T }
  | { ok: false; aborted: true }
  | ({ ok: false; aborted: false } & JobErrorInfo);

/**
 * Runs one job slug with lifecycle state, progress, cancellation and safe
 * unmount handling. Aborts in-flight work when the component unmounts so a
 * closed tab never leaves an orphaned worker chewing on a file.
 */
export function useJobRunner<T>(slug: string) {
  const [state, setState] = useState<JobState<T>>({ status: 'idle' });
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  /**
   * Id of the newest run. A superseded run still settles (as aborted), and its
   * handler used to write `{status:'idle'}` over the state of the run that
   * replaced it -- so starting a second job made the first one's cancellation
   * hide the second job's progress panel while it was still running.
   */
  const runIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  /** State writes are only valid while this run is still the current one. */
  const isCurrent = (runId: number) => mountedRef.current && runId === runIdRef.current;

  const run = useCallback(
    async (
      files: JobInputFile[],
      options?: Record<string, unknown>,
      runOptions?: { timeoutMs?: number },
    ): Promise<RunOutcome<T>> => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      const runId = (runIdRef.current += 1);
      setState({ status: 'running', progress: null });

      try {
        const result = await jobPool.run<T>(slug, files, options, {
          signal: controller.signal,
          onProgress: (progress) => {
            if (isCurrent(runId)) setState({ status: 'running', progress });
          },
          ...(runOptions?.timeoutMs !== undefined ? { timeoutMs: runOptions.timeoutMs } : {}),
        });
        if (isCurrent(runId)) setState({ status: 'done', result });
        return { ok: true, result };
      } catch (error) {
        const aborted = isAbortError(error);
        // One classification for the whole app: every call site renders
        // `outcome.message`, so curated copy reaches all of them without
        // touching ~45 components. `code`, `action` and `retryable` ride along
        // for surfaces that want to offer a retry or a details view.
        const info = describeJobError(error, { slug });
        if (!aborted) {
          // Callers show one short toast, which is right for a user and useless
          // for a bug. The stack rides along on the error (the worker preserves it
          // across the thread hop), so log it once here rather than at every
          // call site. Only the error object and its stable code are logged --
          // no file bytes, page contents or local paths.
          console.error(`[job:${slug}] ${info.code} failed:`, error);
        }
        if (isCurrent(runId)) {
          setState(aborted ? { status: 'idle' } : { status: 'error', ...info });
        }
        return aborted
          ? { ok: false, aborted: true }
          : { ok: false, aborted: false, ...info };
      }
    },
    [slug],
  );

  const cancel = useCallback(() => {
    // A cancel is a user action on the *current* run, so it retires that run's
    // id: its eventual abort handler must not write state either. The idle write
    // happens here, because the retired run's handler is deliberately ignored --
    // otherwise every Cancel left the progress panel and disabled form stuck.
    runIdRef.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    if (mountedRef.current) setState({ status: 'idle' });
  }, []);

  const reset = useCallback(() => {
    runIdRef.current += 1;
    controllerRef.current?.abort();
    // Cancel already guards its state write; reset must too, or a late reset
    // from an unmounted tool page writes into a dead component.
    if (mountedRef.current) setState({ status: 'idle' });
  }, []);

  return { state, run, cancel, reset };
}

/**
 * HTML to PDF.
 *
 * The one tool on this deployment that uploads the document: the HTML is sent
 * to Cloudflare Browser Run because a print engine needs a real browser. There
 * is deliberately no URL mode. The page states the upload before the button and
 * never repeats the local-only claim.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Code2, FileCode, Loader2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { JobProgressPanel } from '@/components/tools/job-progress';
import { ResultPanel } from '@/components/tools/result-panel';
import { Button } from '@/components/ui/button';
import { announceCapacityWarning, checkClientCapacity } from '@/lib/client-capacity';
import { downloadBytes } from '@/lib/download';
import { formatBytes } from '@/lib/format';
import { shortName } from '@/lib/files';
import {
  HTML_ACCEPT,
  HTML_TO_PDF_LIMITS,
  htmlByteLength,
  htmlFileIssue,
  mapHtmlToPdfError,
  pdfFileNameFor,
  readHtmlFile,
  titleFromHtml,
  type HtmlToPdfError,
} from '@/lib/html-to-pdf';
import { recordRecent } from '@/tools/recent';

type Mode = 'paste' | 'upload';

interface Output {
  data: ArrayBuffer;
  fileName: string;
}

const PRINT_FALLBACK = 'Use your browser’s Print → Save as PDF for an unlimited local copy.';

function retryLabel(seconds: number | undefined): string {
  if (!seconds || seconds < 1) return 'after 00:00 UTC';
  if (seconds < 90) return `in ${seconds} seconds`;
  if (seconds < 5400) return `in ${Math.ceil(seconds / 60)} minutes`;
  return 'after 00:00 UTC';
}

export function HtmlToPdfTool() {
  const [mode, setMode] = useState<Mode>('paste');
  const [html, setHtml] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HtmlToPdfError | null>(null);
  const [output, setOutput] = useState<Output | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setHtml('');
    setFile(null);
    setBusy(false);
    setError(null);
    setOutput(null);
  }, []);

  const chooseFile = async (incoming: File | undefined) => {
    if (!incoming) return;
    const issue = htmlFileIssue({ name: incoming.name, size: incoming.size });
    if (issue) {
      toast.error(issue);
      return;
    }
    const verdict = checkClientCapacity({
      fileCount: 1,
      totalBytes: incoming.size,
      largestFileBytes: incoming.size,
    });
    if (!verdict.ok) {
      toast.error(verdict.message);
      return;
    }
    announceCapacityWarning(verdict);
    setFile(incoming);
    setError(null);
    setOutput(null);
  };

  const run = async () => {
    // Set the lock before the first await: a fast double-click in upload mode
    // must not fire two POSTs at a quota-limited endpoint.
    if (busy) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setError(null);
    setOutput(null);

    try {
      let source = html;
      if (mode === 'upload') {
        if (!file) {
          setError({
            kind: 'empty',
            title: 'Choose an HTML file',
            message: 'Pick an .html or .htm file, or switch to paste mode.',
            quota: false,
          });
          return;
        }
        // A file read can fail (unreadable/detached file). It belongs inside
        // the same error boundary as the request, not before it.
        source = await readHtmlFile(file);
      }
      if (source.trim().length === 0) {
        setError({
          kind: 'empty',
          title: 'Nothing to render',
          message: 'Paste some HTML or choose an .html file with visible content.',
          quota: false,
        });
        return;
      }
      const bytes = htmlByteLength(source);
      if (bytes > HTML_TO_PDF_LIMITS.maxHtmlBytes) {
        setError({
          kind: 'too_large',
          title: 'This HTML is too large',
          message: `That is ${formatBytes(bytes)}; the limit is ${formatBytes(HTML_TO_PDF_LIMITS.maxHtmlBytes)}. Remove large inline images or split the document.`,
          quota: false,
        });
        return;
      }

      const response = await fetch('/api/html-to-pdf', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ html: source }),
        signal: controller.signal,
      });

      if (!response.ok) {
        let body: { code?: string; error?: string } | undefined;
        try {
          body = (await response.json()) as { code?: string; error?: string };
        } catch {
          body = undefined;
        }
        setError(mapHtmlToPdfError(response.status, body, response.headers.get('retry-after')));
        return;
      }

      const type = response.headers.get('content-type') ?? '';
      const data = await response.arrayBuffer();
      const magic = new TextDecoder('latin1').decode(new Uint8Array(data.slice(0, 5)));
      if (!type.includes('application/pdf') || magic !== '%PDF-') {
        setError(mapHtmlToPdfError(0, undefined));
        return;
      }

      const title = titleFromHtml(source, mode === 'upload' && file ? file.name : 'document');
      const fileName = pdfFileNameFor(title);
      setOutput({ data, fileName });
      void recordRecent({
        toolSlug: 'html-to-pdf',
        toolName: 'HTML to PDF',
        fileName,
        sizeBytes: data.byteLength,
      });
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      setError(mapHtmlToPdfError(0, undefined));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  if (output) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm">
          <p className="flex items-center gap-1.5 font-medium">
            <Upload className="h-4 w-4 text-sky-600" />
            The HTML was uploaded for this conversion
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Cloudflare Browser Run rendered it and returned the PDF. pdfshush does not store the
            HTML or the result. Remote images, stylesheets, fonts and scripts were blocked, and external links were removed.
          </p>
        </div>
        <ResultPanel
          fileName={output.fileName}
          sizeBytes={output.data.byteLength}
          downloadLabel="Download .pdf"
          onDownload={() => downloadBytes(output.data, output.fileName, 'application/pdf')}
          onReset={reset}
          local={false}
          footerNote="Rendered on Cloudflare Browser Run, not in this tab. Check long documents: the 60-second render limit can cut a very long page."
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <Upload className="h-4 w-4 text-sky-600" />
          This tool uploads the HTML
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The HTML you paste or upload is sent to Cloudflare Browser Run, which renders the PDF and
          returns it. That is the one case on this site where a document leaves the tab. There is no
          URL mode, so the renderer cannot be pointed at an arbitrary host. Inline CSS and{' '}
          <code>data:</code> images work; remote images, stylesheets, fonts and scripts are blocked.
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="HTML input mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'paste'}
          onClick={() => {
            setMode('paste');
            setError(null);
          }}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium ${
            mode === 'paste'
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          }`}
        >
          <Code2 className="h-3.5 w-3.5" />
          Paste HTML
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'upload'}
          onClick={() => {
            setMode('upload');
            setError(null);
          }}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium ${
            mode === 'upload'
              ? 'border-primary bg-primary/10 text-primary'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          }`}
        >
          <FileCode className="h-3.5 w-3.5" />
          Upload .html
        </button>
      </div>

      {mode === 'paste' ? (
        <div className="rounded-xl border border-border bg-card p-4">
          <label htmlFor="html-source" className="text-sm font-medium">
            HTML source
          </label>
          <textarea
            id="html-source"
            value={html}
            onChange={(event) => setHtml(event.target.value)}
            disabled={busy}
            rows={12}
            spellCheck={false}
            placeholder={'<!doctype html>\n<html>\n  <body>\n    <h1>Invoice</h1>\n    <p>Hello.</p>\n  </body>\n</html>'}
            className="mt-2 w-full resize-y rounded-lg border border-border bg-background p-3 font-mono text-xs leading-relaxed outline-none focus:border-primary"
          />
          <p className="mt-1 text-right text-xs text-muted-foreground">
            {formatBytes(htmlByteLength(html))} of {formatBytes(HTML_TO_PDF_LIMITS.maxHtmlBytes)}
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-card p-4">
          <input
            ref={inputRef}
            type="file"
            accept={HTML_ACCEPT}
            className="hidden"
            aria-label="Choose an HTML file"
            onChange={(event) => {
              void chooseFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {file ? shortName(file.name) : 'Choose an .html or .htm file'}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {file
                  ? `${formatBytes(file.size)} · read in this tab, then uploaded for rendering`
                  : `Up to ${formatBytes(HTML_TO_PDF_LIMITS.maxHtmlBytes)}. No URL mode.`}
              </p>
            </div>
            <Button variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
              <Upload className="mr-1.5 h-3.5 w-3.5" />
              {file ? 'Change file' : 'Choose file'}
            </Button>
          </div>
        </div>
      )}

      {!busy && (
        <Button size="lg" onClick={() => void run()} data-testid="html-to-pdf-run">
          <FileCode className="mr-2 h-4 w-4" />
          Render PDF
        </Button>
      )}

      {busy && (
        <JobProgressPanel
          progress={{
            phase: 'Rendering on Cloudflare Browser Run',
            message: 'This usually takes a few seconds; the hard timeout is 60 seconds.',
          }}
          onCancel={() => abortRef.current?.abort()}
        />
      )}

      {error && (
        <div
          role="alert"
          className={`rounded-xl border p-4 text-sm ${
            error.quota
              ? 'border-amber-500/40 bg-amber-500/10'
              : 'border-rose-500/40 bg-rose-500/10'
          }`}
        >
          <p className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4" />
            {error.title}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{error.message}</p>
          {error.quota && (
            <p className="mt-2 text-xs font-medium">
              The free budget returns {retryLabel(error.retryAfterSeconds)}.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setError(null)}
              data-testid="html-to-pdf-retry"
            >
              Try again
            </Button>
            <Button variant="ghost" size="sm" onClick={reset}>
              Start over
            </Button>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{PRINT_FALLBACK}</p>
        </div>
      )}

      <div className="rounded-xl border border-border bg-muted/20 p-4 text-sm">
        <p className="font-medium">Limits, before you start</p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>512 KB of HTML per conversion, 60-second render timeout, one request per 10 seconds.</li>
          <li>
            A shared daily budget of 60 renders (about 10 free Browser Run minutes). When it is
            gone, the page says so and points to Print → Save as PDF.
          </li>
          <li>Paper is A4 with 12 mm margins unless the CSS sets an @page size.</li>
          <li>Remote assets and external links are blocked, so a page that depends on a CDN stylesheet renders unstyled.</li>
        </ul>
      </div>

      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Cancel aborts the request; the server stops waiting for the render.
        </p>
      )}
    </div>
  );
}

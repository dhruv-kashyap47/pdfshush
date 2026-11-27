/**
 * The signer's page preview.
 *
 * Fetches the PDF through the signing token and renders it locally with the
 * existing thumbnail job. The document never has to be displayed by a third
 * party; only the bytes travel from R2 to this tab.
 */

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import type { ThumbnailsOutput } from '@pdfshush/pdf-core';
import { jobPool } from '@/lib/job-pool';
import { describeSignError, fetchSignerPdf, type SignField } from '@/lib/sign-workflow';

interface PageImage {
  url: string;
  width: number;
  height: number;
}

export default function SignPdfPane({
  token,
  fields,
  signed,
}: {
  token: string;
  fields: SignField[];
  signed: boolean;
}) {
  const [pages, setPages] = useState<PageImage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const urls = useRef<Set<string>>(new Set());

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    (async () => {
      try {
        const pdf = await fetchSignerPdf(token, controller.signal);
        const rendered = await jobPool.run<ThumbnailsOutput>(
          'thumbnails',
          [{ name: 'document.pdf', type: 'application/pdf', data: new Uint8Array(pdf) }],
          { targetWidthPx: 900 },
          { signal: controller.signal, timeoutMs: 2 * 60_000 },
        );
        if (cancelled) return;
        const thumbnails = rendered.documents[0]?.thumbnails ?? [];
        const next = thumbnails.map((thumb) => {
          const url = URL.createObjectURL(new Blob([thumb.data], { type: thumb.mimeType }));
          urls.current.add(url);
          return { url, width: thumb.width, height: thumb.height };
        });
        setPages(next);
      } catch (caught) {
        if (caught instanceof DOMException && caught.name === 'AbortError') return;
        if (!cancelled) setError(describeSignError(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current.clear();
    };
  }, [token]);

  if (loading) {
    return (
      <div className="mt-4 flex items-center justify-center rounded-xl border border-border py-16 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Rendering the pages…
      </div>
    );
  }

  if (error) {
    return (
      <div className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-4 w-4" /> The document could not be shown
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{error}</p>
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {pages.map((page, pageIndex) => (
        <div key={page.url} className="relative mx-auto max-w-3xl">
          <p className="mb-1 text-xs text-muted-foreground">Page {pageIndex + 1}</p>
          <div className="relative overflow-hidden rounded-lg border border-border bg-white shadow-sm">
            <img src={page.url} alt={`Page ${pageIndex + 1}`} className="h-auto w-full" />
            {fields
              .filter((field) => field.pageIndex === pageIndex)
              .map((field) => (
                <div
                  key={field.id}
                  className={`absolute rounded border-2 px-1 text-[10px] font-medium ${
                    signed
                      ? 'border-emerald-600 bg-emerald-500/20 text-emerald-800'
                      : 'border-primary bg-primary/15 text-primary'
                  }`}
                  style={{
                    left: `${field.x * 100}%`,
                    top: `${field.y * 100}%`,
                    width: `${field.width * 100}%`,
                    height: `${field.height * 100}%`,
                  }}
                >
                  {signed ? 'Signed' : 'Sign here'}
                </div>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

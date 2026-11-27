/**
 * Sign & route (sender).
 *
 * The browser owns the workspace through a random token in localStorage. The
 * PDF and signatures are stored in R2; state and the audit trail in D1. Fields
 * are placed by clicking a page thumbnail. When every signer has signed, the
 * sender's dashboard seals the PDF in the PDF worker and uploads it back.
 *
 * This is not a certificate-authority signature. The audit page and the stored
 * hashes make the flow checkable; the page says exactly that.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, FileSignature, Loader2, Plus, Send, ShieldAlert, ShieldCheck, ShieldX, Stamp, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import type { JobProgress, SealSignaturesOutput, ThumbnailsOutput } from '@pdfshush/pdf-core';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { useJobRunner } from '@/hooks/use-job-runner';
import { checkClientCapacity } from '@/lib/client-capacity';
import { downloadBytes } from '@/lib/download';
import { formatBytes } from '@/lib/format';
import { largestBytes, readAsInputFilesOrToast, shortName } from '@/lib/files';
import {
  SIGN_LIMITS,
  clampFieldRect,
  createSignDocument,
  describeAuditChain,
  describeSignError,
  fetchSealedPdf,
  fetchSignatureBundle,
  fetchVerifiedOriginal,
  formatDateTime,
  formatDocumentStatus,
  formatSignerStatus,
  getOwnerToken,
  getSignDocument,
  listSignDocuments,
  sha256Hex,
  signFileIssue,
  uploadSealedPdf,
  voidSignDocument,
  type CreateSignDocumentResult,
  type SignDocumentDetail,
  type SignDocumentSummary,
} from '@/lib/sign-workflow';
import { jobPool } from '@/lib/job-pool';

interface SignerDraft {
  id: string;
  name: string;
  email: string;
}

interface FieldDraft {
  id: string;
  signerId: string;
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Thumb {
  url: string;
  width: number;
  height: number;
}

const FIELD_WIDTH = 0.3;
const FIELD_HEIGHT = 0.08;

export function SignWorkflowTool() {
  const [ownerToken] = useState(() => getOwnerToken());
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [pageCount, setPageCount] = useState(0);
  const [thumbs, setThumbs] = useState<Thumb[]>([]);
  const [signers, setSigners] = useState<SignerDraft[]>([
    { id: crypto.randomUUID(), name: '', email: '' },
  ]);
  const [fields, setFields] = useState<FieldDraft[]>([]);
  const [selectedSigner, setSelectedSigner] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<CreateSignDocumentResult | null>(null);
  const [docs, setDocs] = useState<SignDocumentSummary[]>([]);
  const [detail, setDetail] = useState<SignDocumentDetail | null>(null);
  const [dashboardBusy, setDashboardBusy] = useState(false);
  const [sealing, setSealing] = useState<{ phase: string; ratio?: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const thumbsHost = useRef<Set<string>>(new Set());
  const sendAbort = useRef<AbortController | null>(null);
  const sealAbort = useRef<AbortController | null>(null);
  const thumbnailRunner = useJobRunner<ThumbnailsOutput>('thumbnails');
  const busy = sending || thumbnailRunner.state.status === 'running';

  const releaseThumbs = useCallback(() => {
    for (const url of thumbsHost.current) URL.revokeObjectURL(url);
    thumbsHost.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      releaseThumbs();
      sendAbort.current?.abort();
      sealAbort.current?.abort();
    };
  }, [releaseThumbs]);

  const refreshDocs = useCallback(async () => {
    try {
      const result = await listSignDocuments(ownerToken);
      setDocs(result.documents);
      setError(null);
    } catch (caught) {
      setError(describeSignError(caught));
    }
  }, [ownerToken]);

  useEffect(() => {
    void refreshDocs();
  }, [refreshDocs]);

  const openDetail = async (id: string) => {
    setDashboardBusy(true);
    try {
      setDetail(await getSignDocument(id, ownerToken));
      setError(null);
    } catch (caught) {
      setError(describeSignError(caught));
    } finally {
      setDashboardBusy(false);
    }
  };

  const resetEditor = () => {
    releaseThumbs();
    setFile(null);
    setTitle('');
    setPageCount(0);
    setThumbs([]);
    setFields([]);
    setSigners([{ id: crypto.randomUUID(), name: '', email: '' }]);
    setSelectedSigner(null);
    setPlacing(false);
    setCreated(null);
  };

  const handleFile = async (incoming: File | undefined) => {
    if (!incoming) return;
    const issue = signFileIssue({ name: incoming.name, size: incoming.size });
    if (issue) {
      toast.error(issue);
      return;
    }
    const verdict = checkClientCapacity({
      fileCount: 1,
      totalBytes: incoming.size,
      largestFileBytes: largestBytes([incoming]),
    });
    if (!verdict.ok) {
      toast.error(verdict.message);
      return;
    }
    const input = await readAsInputFilesOrToast([incoming]);
    if (!input) return;
    releaseThumbs();
    setCreated(null);
    setFile(incoming);
    setTitle(incoming.name.replace(/\.pdf$/i, ''));
    setFields([]);
    setPageCount(0);
    setThumbs([]);
    const outcome = await thumbnailRunner.run(input, { targetWidthPx: 260 });
    if (!outcome.ok) {
      if (!outcome.aborted) toast.error(outcome.message);
      return;
    }
    const doc = outcome.result.documents[0];
    if (!doc) return;
    if (doc.pageCount > SIGN_LIMITS.maxPages) {
      toast.error(`This PDF has ${doc.pageCount} pages; Sign & route handles ${SIGN_LIMITS.maxPages}.`);
      setFile(null);
      return;
    }
    const next = doc.thumbnails.map((thumb) => {
      const url = URL.createObjectURL(new Blob([thumb.data], { type: thumb.mimeType }));
      thumbsHost.current.add(url);
      return { url, width: thumb.width, height: thumb.height };
    });
    setPageCount(doc.pageCount);
    setThumbs(next);
    setSelectedSigner((current) => current ?? signers[0]?.id ?? null);
  };

  const changeField = (id: string, patch: Partial<FieldDraft>) => {
    setFields((prev) => prev.map((field) => (field.id === id ? { ...field, ...patch } : field)));
  };

  const addSigner = () => {
    if (signers.length >= SIGN_LIMITS.maxSigners) {
      toast.error(`A document can have at most ${SIGN_LIMITS.maxSigners} signers.`);
      return;
    }
    const signer = { id: crypto.randomUUID(), name: '', email: '' };
    setSigners((prev) => [...prev, signer]);
  };

  const removeSigner = (id: string) => {
    setSigners((prev) => prev.filter((signer) => signer.id !== id));
    setFields((prev) => prev.filter((field) => field.signerId !== id));
    if (selectedSigner === id) setSelectedSigner(null);
  };

  const placeField = (pageIndex: number, event: React.MouseEvent<HTMLButtonElement>) => {
    if (!placing || !selectedSigner) return;
    if (fields.length >= SIGN_LIMITS.maxFields) {
      toast.error(`A document can have at most ${SIGN_LIMITS.maxFields} fields.`);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const px = (event.clientX - rect.left) / Math.max(1, rect.width);
    const py = (event.clientY - rect.top) / Math.max(1, rect.height);
    const box = clampFieldRect(px - FIELD_WIDTH / 2, py - FIELD_HEIGHT / 2, FIELD_WIDTH, FIELD_HEIGHT);
    setFields((prev) => [
      ...prev,
      { id: crypto.randomUUID(), signerId: selectedSigner, pageIndex, ...box },
    ]);
    setPlacing(false);
  };

  const autoPlace = () => {
    const missing = signers.filter(
      (signer) => !fields.some((field) => field.signerId === signer.id),
    );
    if (missing.length === 0) {
      toast.info('Every signer already has a field.');
      return;
    }
    const additions: FieldDraft[] = [];
    signers.forEach((signer, index) => {
      if (!missing.some((entry) => entry.id === signer.id)) return;
      const pageIndex = pageCount > 0 ? index % pageCount : 0;
      const box = clampFieldRect(0.62, 0.82 - index * 0.06, 0.28, 0.07);
      additions.push({
        id: crypto.randomUUID(),
        signerId: signer.id,
        pageIndex,
        ...box,
      });
    });
    setFields((prev) => [...prev, ...additions]);
  };

  const send = async () => {
    if (!file || busy) return;
    if (signers.some((signer) => signer.name.trim().length === 0)) {
      toast.error('Give every signer a name.');
      return;
    }
    if (signers.some((signer) => !fields.some((field) => field.signerId === signer.id))) {
      toast.error('Place at least one signature field for every signer.');
      return;
    }
    if (fields.length > SIGN_LIMITS.maxFields) {
      toast.error(`A document can have at most ${SIGN_LIMITS.maxFields} fields.`);
      return;
    }
    const controller = new AbortController();
    sendAbort.current = controller;
    setSending(true);
    setError(null);
    try {
      const documentHash = await sha256Hex(await file.arrayBuffer());
      const result = await createSignDocument({
        file,
        title: title.trim() || file.name.replace(/\.pdf$/i, ''),
        ownerToken,
        pageCount,
        documentHash,
        signers: signers.map((signer) => ({
          name: signer.name.trim(),
          ...(signer.email.trim() ? { email: signer.email.trim() } : {}),
        })),
        fields: fields.map((field) => ({
          signerIndex: signers.findIndex((signer) => signer.id === field.signerId),
          pageIndex: field.pageIndex,
          x: field.x,
          y: field.y,
          width: field.width,
          height: field.height,
        })),
        signal: controller.signal,
      });
      setCreated(result);
      setFile(null);
      releaseThumbs();
      setThumbs([]);
      setFields([]);
      setPageCount(0);
      await refreshDocs();
      toast.success('Signing links created.');
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      setError(describeSignError(caught));
    } finally {
      if (!controller.signal.aborted) setSending(false);
    }
  };

  const copyLink = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copied.');
    } catch {
      toast.error('The clipboard is blocked. Select the link and copy it manually.');
    }
  };

  const voidDocument = async (doc: SignDocumentDetail) => {
    if (!window.confirm('Void this document? Every signing link stops working.')) return;
    setDashboardBusy(true);
    try {
      await voidSignDocument(doc.document.id, ownerToken, 'Voided by sender');
      await refreshDocs();
      await openDetail(doc.document.id);
      toast.success('Document voided.');
    } catch (caught) {
      setError(describeSignError(caught));
    } finally {
      setDashboardBusy(false);
    }
  };

  const finalize = async (doc: SignDocumentDetail) => {
    if (sealing) return;
    sealAbort.current = new AbortController();
    setSealing({ phase: 'Loading the signatures' });
    try {
      const bundle = await fetchSignatureBundle(doc.document.id, ownerToken);
      if (bundle.signatures.length === 0) throw new Error('No signatures were stored.');
      setSealing({ phase: 'Downloading the original PDF', ratio: 0.1 });
      const original = await fetchVerifiedOriginal(
        doc.document.id,
        ownerToken,
        bundle.document.documentHash,
        sealAbort.current.signal,
      );

      const signatureIndex = new Map(
        bundle.signatures.map((signature, index) => [signature.signerId, index + 1]),
      );
      const files = [
        { name: bundle.document.fileName, type: 'application/pdf', data: new Uint8Array(original) },
        ...bundle.signatures.map((signature) => ({
          name: `${signature.name}.png`,
          type: 'image/png',
          data: Uint8Array.from(atob(signature.pngBase64), (character) => character.charCodeAt(0)),
        })),
      ];
      const placements = bundle.fields
        .map((field) => {
          const fileIndex = signatureIndex.get(field.signerId);
          if (!fileIndex) return undefined;
          return {
            fileIndex,
            pageIndex: field.pageIndex,
            x: field.x,
            y: field.y,
            width: field.width,
            height: field.height,
          };
        })
        .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

      const signedEvent = (signerId: string) =>
        [...bundle.events].reverse().find((event) => event.kind === 'signed' && event.signer_id === signerId);

      const audit = {
        title: bundle.document.title,
        documentId: bundle.document.id,
        originalHash: bundle.document.documentHash,
        sealedAt: Date.now(),
        expiresAt: bundle.document.expiresAt,
        signers: bundle.signers.map((signer) => ({
          name: signer.name,
          ...(signer.email ? { email: signer.email } : {}),
          ...(signer.signedAt ? { signedAt: signer.signedAt } : {}),
          ...(signedEvent(signer.id)?.ip_hash ? { ipHash: signedEvent(signer.id)!.ip_hash! } : {}),
        })),
        events: bundle.events.map((event) => ({
          kind: event.kind,
          at: event.at,
          ...(event.ip_hash ? { ipHash: event.ip_hash } : {}),
          ...(event.detail ? { detail: event.detail } : {}),
        })),
      };

      setSealing({ phase: 'Sealing in this tab', ratio: 0.3 });
      const sealed = await jobPool.run<SealSignaturesOutput>('seal-signatures', files, {
        signatures: placements,
        audit,
      }, {
        timeoutMs: 2 * 60_000,
        signal: sealAbort.current.signal,
        onProgress: (progress: JobProgress) =>
          setSealing({
            phase: progress.phase,
            ...(progress.ratio !== undefined ? { ratio: 0.3 + progress.ratio * 0.6 } : {}),
          }),
      });

      setSealing({ phase: 'Uploading the sealed PDF', ratio: 0.95 });
      const hash = await sha256Hex(sealed.data);
      await uploadSealedPdf(doc.document.id, ownerToken, new Uint8Array(sealed.data), hash);
      await refreshDocs();
      await openDetail(doc.document.id);
      toast.success('Sealed PDF stored. Download it from the dashboard.');
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      setError(describeSignError(caught));
    } finally {
      setSealing(null);
      sealAbort.current = null;
    }
  };

  const downloadSealed = async (id: string, name: string) => {
    try {
      const bytes = await fetchSealedPdf(id, ownerToken);
      downloadBytes(bytes, `${name.replace(/[^\w.-]+/g, '-') || 'signed'}-sealed.pdf`, 'application/pdf');
    } catch (caught) {
      setError(describeSignError(caught));
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm">
        <p className="flex items-center gap-1.5 font-medium">
          <ShieldCheck className="h-4 w-4 text-sky-600" />
          This tool stores the document and signatures
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          The PDF goes to Cloudflare R2; signing state and the audit trail go to D1. Documents are
          deleted 30 days after sending, or sooner if you void them. Links expire after 14 days.
          This browser holds the workspace key; clearing site data loses the dashboard, but signer
          links keep working. This is not a certificate-authority signature.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm">
          <p className="font-semibold">Sign &amp; route could not finish</p>
          <p className="mt-1 text-xs text-muted-foreground">{error}</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={() => setError(null)}>
            Dismiss
          </Button>
        </div>
      )}

      {created && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
          <p className="font-semibold">Signing links created</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {created.emailConfigured
              ? 'Invites are queued for email. The links are also here, in case email fails.'
              : 'Email is not configured on this deployment. Copy each link and send it yourself.'}
          </p>
          <ul className="mt-3 space-y-2">
            {created.signers.map((signer) => (
              <li key={signer.id} className="rounded-lg border border-border bg-background p-2.5">
                <p className="text-sm font-medium">
                  {signer.name}
                  {signer.email ? ` · ${signer.email}` : ''}
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{signer.link}</code>
                  <Button size="sm" variant="outline" onClick={() => void copyLink(signer.link)}>
                    <Copy className="mr-1 h-3 w-3" /> Copy
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">
            Links expire {formatDateTime(created.expiresAt)}. The document is deleted{' '}
            {formatDateTime(created.retentionUntil)}.
          </p>
        </div>
      )}

      {/* ------------------------------------------------------------- editor */}
      <section className="rounded-xl border border-border bg-card p-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <FileSignature className="h-5 w-5 text-primary" />
          Prepare a document
        </h2>

        {!file ? (
          <label className="mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border bg-muted/30 px-6 py-10 text-center hover:border-primary/60">
            <input
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              data-testid="sign-file"
              onChange={(event) => void handleFile(event.target.files?.[0])}
            />
            <FileSignature className="h-6 w-6 text-primary" />
            <span className="text-sm font-semibold">Choose a PDF to send</span>
            <span className="text-xs text-muted-foreground">
              Up to 20 MB and 80 pages. The PDF is uploaded to R2 for the signers.
            </span>
          </label>
        ) : (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{shortName(file.name)}</p>
              <p className="text-xs text-muted-foreground">
                {formatBytes(file.size)} · {pageCount} page{pageCount === 1 ? '' : 's'}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={resetEditor}>
              <X className="mr-1 h-3.5 w-3.5" /> Remove
            </Button>
          </div>
        )}

        {file && (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                <span className="font-medium">Document title</span>
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  maxLength={200}
                  className="mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary"
                />
              </label>
              <div className="text-sm">
                <span className="font-medium">Fields</span>
                <div className="mt-1 flex gap-2">
                  <Button variant="outline" size="sm" onClick={autoPlace}>
                    <Stamp className="mr-1 h-3.5 w-3.5" /> Auto-place
                  </Button>
                  <span className="self-center text-xs text-muted-foreground">
                    {fields.length} / {SIGN_LIMITS.maxFields}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Signers</p>
                <Button variant="outline" size="sm" onClick={addSigner} data-testid="sign-add-signer">
                  <Plus className="mr-1 h-3.5 w-3.5" /> Add signer
                </Button>
              </div>
              <ul className="mt-2 space-y-2">
                {signers.map((signer, index) => (
                  <li key={signer.id} className="flex flex-col gap-2 rounded-lg border border-border p-2.5 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <input
                        value={signer.name}
                        onChange={(event) =>
                          setSigners((prev) =>
                            prev.map((entry) =>
                              entry.id === signer.id ? { ...entry, name: event.target.value } : entry,
                            ),
                          )
                        }
                        placeholder={`Signer ${index + 1} name`}
                        maxLength={100}
                        aria-label={`Signer ${index + 1} name`}
                        className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <input
                        value={signer.email}
                        onChange={(event) =>
                          setSigners((prev) =>
                            prev.map((entry) =>
                              entry.id === signer.id ? { ...entry, email: event.target.value } : entry,
                            ),
                          )
                        }
                        placeholder="Email (optional)"
                        type="email"
                        maxLength={200}
                        aria-label={`Signer ${index + 1} email`}
                        className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary"
                      />
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button
                        size="sm"
                        variant={selectedSigner === signer.id ? 'default' : 'outline'}
                        onClick={() => {
                          setSelectedSigner(signer.id);
                          setPlacing(true);
                        }}
                      >
                        Place field
                      </Button>
                      {signers.length > 1 && (
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={`Remove ${signer.name || `signer ${index + 1}`}`}
                          onClick={() => removeSigner(signer.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {placing && selectedSigner && (
                <p className="mt-2 rounded-lg border border-primary/40 bg-primary/5 px-2.5 py-1.5 text-xs">
                  Click a page below to place the field for{' '}
                  <strong>{signers.find((signer) => signer.id === selectedSigner)?.name || 'this signer'}</strong>.
                </p>
              )}
            </div>

            {thumbs.length > 0 && (
              <div className="mt-4 grid max-h-96 grid-cols-2 gap-3 overflow-auto sm:grid-cols-3 lg:grid-cols-4">
                {thumbs.map((thumb, pageIndex) => (
                  <div key={thumb.url} className="relative">
                    <button
                      type="button"
                      onClick={(event) => placeField(pageIndex, event)}
                      className={`block w-full overflow-hidden rounded-lg border bg-white ${
                        placing ? 'cursor-crosshair border-primary' : 'border-border'
                      }`}
                      aria-label={`Page ${pageIndex + 1}`}
                    >
                      <img src={thumb.url} alt={`Page ${pageIndex + 1}`} className="h-auto w-full" />
                    </button>
                    {fields
                      .filter((field) => field.pageIndex === pageIndex)
                      .map((field) => {
                        const signer = signers.find((entry) => entry.id === field.signerId);
                        return (
                          <div
                            key={field.id}
                            className="absolute rounded border-2 border-primary bg-primary/15 px-1 text-[10px] font-medium text-primary"
                            style={{
                              left: `${field.x * 100}%`,
                              top: `${field.y * 100}%`,
                              width: `${field.width * 100}%`,
                              height: `${field.height * 100}%`,
                            }}
                          >
                            <span className="line-clamp-1">{signer?.name || 'Signer'}</span>
                            <div className="absolute -right-1 -top-1 flex gap-0.5">
                              <button
                                type="button"
                                aria-label="Remove field"
                                className="rounded-full bg-background p-0.5 shadow"
                                onClick={() => setFields((prev) => prev.filter((entry) => entry.id !== field.id))}
                              >
                                <X className="h-2.5 w-2.5" />
                              </button>
                            </div>
                            <select
                              aria-label="Move field to page"
                              value={field.pageIndex}
                              onChange={(event) => changeField(field.id, { pageIndex: Number(event.target.value) })}
                              className="absolute inset-x-0 bottom-0 h-3 w-full opacity-0"
                            >
                              {thumbs.map((_, index) => (
                                <option key={index} value={index}>
                                  Page {index + 1}
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                  </div>
                ))}
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button size="lg" disabled={busy} onClick={() => void send()} data-testid="sign-send">
                {sending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Sending…
                  </>
                ) : (
                  <>
                    <Send className="mr-2 h-4 w-4" /> Create signing links
                  </>
                )}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={resetEditor}>
                Start over
              </Button>
              {sending && (
                <Button variant="outline" size="sm" onClick={() => sendAbort.current?.abort()}>
                  Cancel
                </Button>
              )}
            </div>
            {thumbnailRunner.state.status === 'running' && (
              <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Rendering page previews in this tab…
              </p>
            )}
          </>
        )}
      </section>

      {/* ----------------------------------------------------------- dashboard */}
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Your documents</h2>
          <Button variant="outline" size="sm" disabled={dashboardBusy} onClick={() => void refreshDocs()}>
            {dashboardBusy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
            Refresh
          </Button>
        </div>
        {docs.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Nothing sent from this browser yet. Create a document above; the workspace key is stored
            only here.
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {docs.map((doc) => (
              <li key={doc.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <button type="button" className="min-w-0 text-left" onClick={() => void openDetail(doc.id)}>
                  <p className="truncate text-sm font-medium">{doc.title}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {formatDocumentStatus(doc.status)} · {doc.signedCount}/{doc.signerCount} signed ·{' '}
                    expires {formatDateTime(doc.expiresAt)}
                  </p>
                </button>
                <div className="flex shrink-0 gap-2">
                  {doc.status === 'sealed' && (
                    <Button size="sm" variant="outline" onClick={() => void downloadSealed(doc.id, doc.title)}>
                      <Download className="mr-1 h-3.5 w-3.5" /> Sealed PDF
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => void openDetail(doc.id)}>
                    Open
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {detail && (
        <section className="rounded-xl border border-border bg-card p-4" data-testid="sign-detail">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">{detail.document.title}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {formatDocumentStatus(detail.document.status)} · {detail.signers.length} signer
                {detail.signers.length === 1 ? '' : 's'} · expires {formatDateTime(detail.document.expiresAt)}
              </p>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setDetail(null)}>
              <X className="mr-1 h-3.5 w-3.5" /> Close
            </Button>
          </div>

          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div>
              <p className="text-sm font-medium">Signers</p>
              <ul className="mt-1.5 space-y-1.5">
                {detail.signers.map((signer) => (
                  <li key={signer.id} className="rounded-lg border border-border px-2.5 py-1.5 text-sm">
                    <span className="font-medium">{signer.name}</span>
                    {signer.email ? <span className="text-muted-foreground"> · {signer.email}</span> : null}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {formatSignerStatus(signer.status)}
                      {signer.signedAt ? ` ${formatDateTime(signer.signedAt)}` : ''}
                    </span>
                  </li>
                ))}
              </ul>

              {detail.pendingLinks.length > 0 && (
                <div className="mt-3">
                  <p className="text-sm font-medium">Links not emailed</p>
                  <p className="text-xs text-muted-foreground">
                    {detail.emailConfigured
                      ? 'The queue has not delivered these yet. Copy one if you need it now.'
                      : 'Email is not configured. Copy each link and send it yourself.'}
                  </p>
                  <ul className="mt-1.5 space-y-1.5">
                    {detail.pendingLinks.map((entry) => (
                      <li key={entry.outboxId} className="flex items-center gap-2">
                        <span className="w-24 shrink-0 truncate text-xs">{entry.name}</span>
                        <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">
                          {entry.link}
                        </code>
                        {entry.link && (
                          <Button size="sm" variant="outline" onClick={() => void copyLink(entry.link!)}>
                            <Copy className="h-3 w-3" />
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div>
              <p className="text-sm font-medium">Audit trail</p>
              <ul className="mt-1.5 max-h-48 space-y-1 overflow-auto rounded-lg border border-border p-2 text-xs">
                {detail.events.map((event) => (
                  <li key={event.id} className="text-muted-foreground">
                    <span className="font-medium text-foreground">{event.kind}</span> ·{' '}
                    {formatDateTime(event.at)}
                    {event.ip_hash ? ` · IP ${event.ip_hash.slice(0, 12)}…` : ''}
                  </li>
                ))}
              </ul>
              {detail.auditChain
                ? (() => {
                    const copy = describeAuditChain(detail.auditChain);
                    const Icon =
                      copy.tone === 'ok' ? ShieldCheck : copy.tone === 'error' ? ShieldX : ShieldAlert;
                    const tone =
                      copy.tone === 'ok'
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : copy.tone === 'error'
                          ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-400'
                          : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400';
                    return (
                      <div
                        className={`mt-2 rounded-lg border p-2.5 ${tone}`}
                        role={copy.tone === 'error' ? 'alert' : 'status'}
                        data-testid="sign-audit-chain"
                      >
                        <p className="flex items-center gap-1.5 text-xs font-medium">
                          <Icon className="h-3.5 w-3.5" /> {copy.label}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">{copy.body}</p>
                      </div>
                    );
                  })()
                : null}
              <p className="mt-2 text-xs text-muted-foreground">
                Document SHA-256: <code>{detail.document.documentHash.slice(0, 20)}…</code>
                {detail.document.sealedHash ? (
                  <>
                    <br />
                    Sealed SHA-256: <code>{detail.document.sealedHash.slice(0, 20)}…</code>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          {sealing && (
            <div className="mt-4 rounded-lg border border-border bg-muted/20 p-3">
              <p className="flex items-center gap-1.5 text-sm font-medium">
                <Loader2 className="h-4 w-4 animate-spin" /> {sealing.phase}
              </p>
              <Progress className="mt-2" value={sealing.ratio !== undefined ? sealing.ratio * 100 : null} />
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => sealAbort.current?.abort()}
              >
                Cancel
              </Button>
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            {detail.document.status === 'signed' && !sealing && (
              <Button onClick={() => void finalize(detail)} data-testid="sign-finalize">
                <Stamp className="mr-1.5 h-4 w-4" /> Seal the signed PDF
              </Button>
            )}
            {detail.document.status === 'sealed' && (
              <Button onClick={() => void downloadSealed(detail.document.id, detail.document.title)}>
                <Download className="mr-1.5 h-4 w-4" /> Download sealed PDF
              </Button>
            )}
            {(detail.document.status === 'sent' || detail.document.status === 'declined') && (
              <Button variant="outline" onClick={() => void voidDocument(detail)}>
                Void this document
              </Button>
            )}
            <Button variant="ghost" onClick={() => void openDetail(detail.document.id)}>
              Refresh status
            </Button>
          </div>
          {detail.document.status === 'signed' && (
            <p className="mt-2 text-xs text-muted-foreground">
              Sealing runs in this tab with the PDF worker; the sealed file is then uploaded back to
              R2. If you close this tab before sealing, the document stays all-signed and you can
              seal it later from this dashboard.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

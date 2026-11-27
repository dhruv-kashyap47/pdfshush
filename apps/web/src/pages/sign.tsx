/**
 * Signer page (/sign/:token).
 *
 * The link is the credential, so this page has no account step. It fetches the
 * PDF through the token, renders page previews locally, and sends only the
 * signature PNG back. After signing it says whether the document is complete and
 * offers the sealed copy once the sender has sealed it.
 */

import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Download, FileSignature, Loader2, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { SignaturePadDialog } from '@/components/signature/signature-pad-dialog';
import { downloadBytes } from '@/lib/download';
import { usePageHead } from '@/seo/head';
import {
  declineAsSigner,
  describeSignError,
  fetchSignerSealed,
  formatDateTime,
  getSignerSession,
  signAsSigner,
  type SignerSession,
} from '@/lib/sign-workflow';

const PdfPane = lazy(() => import('@/pages/sign-pdf-pane'));

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  }
  return btoa(binary);
}

export function SignPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [session, setSession] = useState<SignerSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [padOpen, setPadOpen] = useState(false);
  const [signature, setSignature] = useState<Blob | null>(null);
  const [signatureUrl, setSignatureUrl] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [signed, setSigned] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [checkingSealed, setCheckingSealed] = useState(false);
  const signatureUrlRef = useRef<string | null>(null);

  usePageHead({
    title: 'Review and sign · PDFShush',
    description: 'Review a document and add your signature. The link is unique and expires.',
    route: `/sign/${token}`,
    indexable: false,
  });

  useEffect(() => {
    return () => {
      if (signatureUrlRef.current) URL.revokeObjectURL(signatureUrlRef.current);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    getSignerSession(token, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setSession(result);
        setSigned(result.signer.status === 'signed');
        setDeclined(result.signer.status === 'declined');
        setError(null);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        setError(describeSignError(caught));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [token]);

  const useSignature = (capture: { png: Blob }) => {
    if (signatureUrlRef.current) URL.revokeObjectURL(signatureUrlRef.current);
    const url = URL.createObjectURL(capture.png);
    signatureUrlRef.current = url;
    setSignature(capture.png);
    setSignatureUrl(url);
    setPadOpen(false);
    toast.success('Signature ready. Review it, then press Sign.');
  };

  const sign = async () => {
    if (!signature || !session || signing) return;
    setSigning(true);
    try {
      const base64 = await blobToBase64(signature);
      const result = await signAsSigner(token, base64);
      setSigned(true);
      setSession((current) =>
        current
          ? {
              ...current,
              signer: { ...current.signer, status: 'signed', signedAt: Date.now() },
              document: { ...current.document, status: result.allSigned ? 'signed' : current.document.status },
              canSign: false,
            }
          : current,
      );
      toast.success(result.allSigned ? 'Signed. Every signer has finished.' : 'Signed.');
    } catch (caught) {
      setError(describeSignError(caught));
    } finally {
      setSigning(false);
    }
  };

  const decline = async () => {
    setDeclining(true);
    try {
      await declineAsSigner(token, reason.trim());
      setDeclined(true);
      setDeclineOpen(false);
    } catch (caught) {
      setError(describeSignError(caught));
    } finally {
      setDeclining(false);
    }
  };

  const checkSealed = async () => {
    setCheckingSealed(true);
    try {
      const current = await getSignerSession(token);
      setSession(current);
      if (!current.sealed) {
        toast.info('The sender has not sealed the final PDF yet. Try again later.');
        return;
      }
      const bytes = await fetchSignerSealed(token);
      downloadBytes(bytes, `${current.document.title.replace(/[^\w.-]+/g, '-') || 'signed'}-sealed.pdf`, 'application/pdf');
    } catch (caught) {
      setError(describeSignError(caught));
    } finally {
      setCheckingSealed(false);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex max-w-2xl items-center justify-center px-4 py-24 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Opening the signing page…
      </div>
    );
  }

  if (error && !session) {
    return (
      <div className="mx-auto max-w-xl px-4 py-20">
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-6 text-center">
          <AlertTriangle className="mx-auto h-8 w-8 text-rose-500" />
          <h1 className="mt-3 text-xl font-semibold">This link cannot be used</h1>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          <Button asChild className="mt-5">
            <Link to="/">Go to PDFShush</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (!session) return null;

  const closed = declined || session.signer.status === 'declined';
  const complete = signed;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <div className="rounded-xl border border-border bg-card p-5">
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5" /> Secure signing link
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{session.document.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          For {session.signer.name} · {session.document.pageCount} page
          {session.document.pageCount === 1 ? '' : 's'} · expires {formatDateTime(session.document.expiresAt)}
        </p>

        {closed ? (
          <div className="mt-4 rounded-lg border border-border bg-muted/20 p-4 text-sm">
            <p className="font-medium">This signing request is closed.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {declined || session.signer.status === 'declined'
                ? 'You declined this request. The sender can void it or send a new one.'
                : 'The sender voided this request.'}
            </p>
          </div>
        ) : complete ? (
          <div className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-4">
            <p className="flex items-center gap-1.5 font-medium text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4" /> Your signature is recorded
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {session.document.status === 'signed' || session.document.status === 'sealed'
                ? 'Every signer has finished. The sender can now seal the final PDF.'
                : 'Waiting for the other signers. You can close this page.'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={checkingSealed} onClick={() => void checkSealed()}>
                {checkingSealed ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />}
                Check for the sealed copy
              </Button>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 p-4">
            <p className="text-sm font-medium">Sign here</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Your signature image and a hashed IP address are recorded in the audit trail. This is a
              record of the signing action, not a certificate-authority signature.
            </p>
            {session.fields.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                {session.fields.length} signature field
                {session.fields.length === 1 ? '' : 's'} on page
                {session.fields.length === 1 ? ' ' : 's '}
                {Array.from(new Set(session.fields.map((field) => field.pageIndex + 1))).join(', ')}.
              </p>
            )}
          </div>
        )}
      </div>

      {session.document.pageCount > 0 && (
        <Suspense
          fallback={
            <div className="mt-4 flex items-center justify-center rounded-xl border border-border py-16 text-sm text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Rendering the pages…
            </div>
          }
        >
          <PdfPane token={token} fields={session.fields} signed={complete} />
        </Suspense>
      )}

      {!closed && !complete && (
        <div className="mt-4 rounded-xl border border-border bg-card p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-sm font-medium">Your signature</p>
              {signatureUrl ? (
                <img src={signatureUrl} alt="Your signature" className="mt-1 max-h-20 rounded border border-border bg-white p-1" />
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">Draw or type a signature to continue.</p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setPadOpen(true)}>
                <FileSignature className="mr-1.5 h-4 w-4" />
                {signature ? 'Redo signature' : 'Add signature'}
              </Button>
              <Button disabled={!signature || signing} onClick={() => void sign()}>
                {signing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                Sign document
              </Button>
            </div>
          </div>
          <div className="mt-4 border-t border-border pt-3">
            {!declineOpen ? (
              <button
                type="button"
                className="text-xs text-muted-foreground underline underline-offset-2"
                onClick={() => setDeclineOpen(true)}
              >
                I cannot sign this document
              </button>
            ) : (
              <div className="space-y-2">
                <label className="block text-xs font-medium" htmlFor="decline-reason">
                  Reason (optional)
                </label>
                <textarea
                  id="decline-reason"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={2}
                  maxLength={500}
                  className="w-full rounded-lg border border-border bg-background p-2 text-sm outline-none focus:border-primary"
                />
                <div className="flex gap-2">
                  <Button size="sm" variant="destructive" disabled={declining} onClick={() => void decline()}>
                    Decline to sign
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDeclineOpen(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm">
          {error}
        </div>
      )}

      <p className="mt-6 text-center text-xs text-muted-foreground">
        This page was created by the sender through PDFShush. The document is stored only for the
        signing window and then deleted. <Link className="underline underline-offset-2" to="/privacy">Privacy</Link>
      </p>

      <SignaturePadDialog
        open={padOpen}
        onOpenChange={setPadOpen}
        mode="insert"
        onUse={useSignature}
        privacyNote="This signature is sent to the sender’s document and stored until the retention window deletes it. It is not kept by PDFShush after that."
      />
    </div>
  );
}

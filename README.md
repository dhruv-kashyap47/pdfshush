# pdfshush

**Free PDF tools that never upload your files.**

[pdfshush.com](https://pdfshush.com) · [Merge PDF](https://pdfshush.com/tools/merge-pdf) ·
[Compress PDF](https://pdfshush.com/tools/compress-pdf) ·
[Redact PDF](https://pdfshush.com/tools/redact-pdf) ·
[Sign a PDF](https://pdfshush.com/tools/fill-sign) ·
[OCR a scan](https://pdfshush.com/tools/ocr-pdf)

pdfshush is a free PDF toolkit that runs in your browser. Merge, split, sign,
redact, OCR, compress: pick a tool, drop a file, download the result. Most tools
keep the document on your device. HTML to PDF and Sign & route use a server and
say so before you start.

No account. No upload. No waiting for a server.

## Tools

**Merge & organize:** Merge PDF, Organize pages, Alternate & mix, Combine files,
Delete pages, Extract pages, Rotate, N-up, Crop, Batch run.

**Split:** Split by pages, Split in half, Split by size, Split by text, Split by
bookmarks.

**Edit & sign:** Edit PDF, Fill & sign, Signature, Create forms, Create
bookmarks, Page numbers, Header & footer, Watermark, Stamp, Bates numbering,
Edit metadata, Rename, Image editor.

**Convert & clean:** PDF to JPG, PDF to text, Extract images, JPG to PDF,
Compress, Grayscale, Dark mode, Resize, Flip, Deskew, OCR, Repair, Flatten,
Remove annotations.

**Protect:** Redact PDF (with a verifier), Protect with a password, Unlock.

**AI:** Summarize, Chat with a PDF, Edit with AI and Smart redaction. Bring your
own provider key, or use a small managed trial.

## Private by default

| Your files stay here | Your keys stay here | Your work still works |
| --- | --- | --- |
| Every tool runs inside your browser tab. There is no upload endpoint, no file server, and no copy of your document on our side. | AI tools use your own provider key by default. It is stored in your browser and sent straight to the provider you chose. The optional managed trial sends only the text you choose through the Worker. | Install pdfshush as an app and keep using tools offline. Once a tool is open, the network is optional. |

Redaction is the one you can check: pages are rebuilt without the hidden text or
images, then reopened and verified before the download appears. The
[verifier](https://pdfshush.com/verify) lets you inspect the result yourself.

## Run it yourself

pdfshush is open source. The frontend runs on its own: no Docker, no database,
no API keys. The optional Cloudflare Worker adds Google sign-in, D1 sync and the
managed AI trial; every PDF tool works without it.

```bash
pnpm install
pnpm dev            # http://localhost:5173, all tools, no Worker needed
pnpm dev:edge       # optional Worker on http://localhost:8787
```

Production build and deploy:

```bash
pnpm build
npx wrangler deploy
```

Requires Node 20.19+ and pnpm 12. The deployment is one Cloudflare Worker
serving the SPA from Static Assets and `/api` from `apps/edge`. The old
Express/BullMQ/Redis/Mongo server tier is archived in `archive/` and is not
built or deployed.

## License

[AGPL-3.0-or-later](./LICENSE). The UI foundation is the MIT-licensed
[shadcn dashboard & landing template](https://github.com/shadcnstore/shadcn-dashboard-landing-template);
its notice is in [`licenses/`](./licenses/). The PDF engine builds on
[pdf-lib](https://github.com/cantoo-pdf-lib/pdf-lib),
[pdf.js](https://mozilla.github.io/pdf.js/),
[PDFium](https://github.com/embedpdf/embed-pdf-viewer),
[Tesseract.js](https://github.com/naptha/tesseract.js) and
[fflate](https://github.com/101arrowz/fflate). The vendored-code ledger, font
provenance and dependency notices are in
[`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md) and [`NOTICE`](./NOTICE).

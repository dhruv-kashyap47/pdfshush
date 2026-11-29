---
title: "OCR Without Uploading: Make a PDF Searchable"
description: "Most OCR tools upload your scan to a server. See how in-browser OCR works instead, what it costs in speed and accuracy, and when it is the safer choice."
slug: "offline-ocr-pdf"
category: "Privacy & safety"
publishedAt: "2026-11-29"
updatedAt: "2026-11-29"
relatedTools:
  - ocr-pdf
  - pdf-to-text
relatedGuides:
  - ocr-scanned-pdf
  - is-it-safe-to-upload-a-pdf
faq:
  - "Is it safe to OCR a PDF online? :: It depends on whether the page uploads the file. A tool that recognises text in your own browser never sends the document anywhere; a tool that posts it to a server does, and you are trusting that server's retention policy."
  - "Can OCR really run offline? :: Yes. The language model is a file the browser caches, and recognition is computation on your own CPU. After the first download, no network is needed to make a scan searchable."
  - "Why do some OCR sites upload the file? :: Recognition is CPU-heavy, and a server can run a much larger model. Uploading is cheaper for the site and often slower and less private for you."
  - "Is in-browser OCR as accurate as a cloud service? :: For clean printed text, modern models are close. For handwriting, unusual scripts or badly degraded scans, a large cloud model can still win, and that trade-off is worth knowing before you choose."
  - "What does the OCR model download contain? :: A generic language model, not your document. It is the same file for every visitor and contains no data about your scan."
draft: false
---

You have a scan that needs a text layer, and every tool you find asks you to upload it first. For a bank statement, a medical letter or a signed contract, that upload is the part worth thinking about. It is also, for most documents, avoidable: recognition can run inside the browser tab you already have open.

## What "uploading" actually means for OCR

An OCR tool needs the page image to run a recogniser over it. There are only two places that work can happen. Either the image goes to a server, which runs a model and sends text back, or it stays on your machine and your own CPU does the work.

When a site uploads, the file leaves your device and lands on someone else's disk. What happens next is a policy question, not a technical one. A good service deletes it within minutes; a vague one keeps it "to improve the service"; a careless one stores it in a bucket that outlives the company. You cannot verify any of those claims from the outside, which is why the honest answer to "is it safe to upload a PDF for OCR" is "it depends on the operator, and you cannot check".

Local recognition removes that question. The document is read by code running in the tab, using a model file the browser downloaded once. Nothing about the page is transmitted, because there is nothing to transmit.

## How in-browser OCR works

The recogniser is C/++ compiled to WebAssembly, the same technology that lets a browser run a spreadsheet or a video editor without a plugin. The language model is a separate data file, a few megabytes, containing the statistics the recogniser uses to prefer one letter over another.

The sequence for one page looks like this:

1. The PDF is parsed locally and the page is rendered to a bitmap at a chosen resolution.
2. The bitmap is normalised: converted to grayscale, evened out where lighting is uneven, straightened if it is tilted.
3. The recogniser walks the page, finds lines of text, and matches shapes against the language model.
4. Each recognised word is placed as invisible text over the original page at the position it was found.
5. The document is saved in memory and offered as a download.

Every step is local. The only network request is the model download, and it is the same request for every visitor: a generic language file, with no information about your scan in it.

## The costs are real, and they are not privacy

Local recognition is not free. It is slower than a server farm, because a laptop has one CPU and the data centre has hundreds. It uses memory while a page is being processed. And the model is smaller than the largest ones a cloud provider can afford to run, which matters on hard inputs.

The practical differences:

- **Speed.** A clean page takes a couple of seconds on a modern laptop, and noticeably longer on an old phone. A hundred-page document is a coffee break, not an instant result.
- **Hardware.** Recognition competes with everything else in the tab. A low-power device with a throttled battery will be slow.
- **Small models.** Handwriting, unusual script and heavily degraded scans are where a large cloud model still has an edge. Printed text at a sane resolution is not.
- **Size.** The model is several megabytes, downloaded once per language. It is a real download on a metered connection, and it is cached afterwards.

None of these are accuracy problems you can wish away. They are the price of not handing over the document.

## What you gain beyond privacy

The privacy argument is the headline, but the smaller file is often the more noticeable win. A tool that uploads usually rebuilds each page as a fresh JPEG to keep its own storage cheap, which recompresses your scan and can make the result larger than the original. Recognising in place, then copying the original page and adding an invisible layer, leaves the image stream untouched.

That has a second effect people care about more than they expect: the page still looks exactly like the document they signed, not like a slightly smeared copy of it. An OCR result that visibly degrades a contract is a hard sell, even if the text underneath is perfect.

Offline is the other practical gain. Once the model is cached, a scan can be processed with the network switched off. For anyone working in a secure environment, on a flight, or on a connection that drops every few minutes, that is the difference between a tool that works and one that does not.

## How to check a tool really stays local

Marketing copy is easy; behaviour is checkable.

- Open the browser's developer tools, switch to the Network panel, and clear it.
- Start a recognition run on a file you do not mind exposing.
- Watch the requests. A local tool loads a model file once, from its own domain, and then goes quiet. An uploading tool sends a POST with the document in the body.

If you see your PDF in a request body, it left your machine. If you see only a model download, the document stayed.

## When a server is still the right choice

There are honest cases for uploading. A thousand-page archive, a language the browser build does not ship, or a handwriting-heavy notebook may genuinely be better served by a larger model on someone else's hardware. The point is not that local is always better; it is that you should know which one you are choosing and why.

For the ordinary case, a printed document, a contract, a statement or a form, at a reasonable resolution, local recognition is accurate enough that the trade is easy. The document stays where it was, and the text layer is there when you need it. [OCR PDF](/tools/ocr-pdf) works this way in the browser, and the [guide to what OCR does to a scanned PDF](/guides/ocr-scanned-pdf) covers what the text layer can and cannot fix.

## What the text layer does and does not fix

A searchable scan is not a reconstructed document, and it helps to be precise about the difference. The invisible layer makes the words findable, copyable and readable by assistive software. It does not turn the page into flowing text.

- **Search** works, including across a folder of files if your reader supports it.
- **Copy and paste** works, word by word, in the positions they were recognised.
- **Screen readers** can reach the text, though a scanned page still has no headings, lists or reading order that a tagged PDF would provide.
- **Reflow, editing and layout changes** do not work. The page is still an image.
- **Tables** lose their row and column relationships even when every cell is read correctly.
- **Handwriting and stamps** are guesses, not transcriptions.

If the goal is a document you can edit, run OCR first and then export the text, or use a converter that rebuilds the layout and accept that it will need tidying. If the goal is finding and quoting, which is the common case, the layer is the whole job.

## Languages, scripts and their limits

The recogniser is only as good as the language model behind it, because the model supplies the statistics about which letter sequences are plausible. English text read with a model that lacks accented characters will lose the accents; Cyrillic read with a Latin model becomes noise.

Twelve languages are supported here: English, German, French, Spanish, Italian, Portuguese and Dutch in Latin script, Polish, Turkish and Czech in Latin Extended, and Russian and Ukrainian in Cyrillic. The choice matters for more than spelling. Accented Latin letters such as ł, ş and č simply do not exist in the basic Latin range, and a text layer that cannot encode them will either drop them or rewrite them into the nearest unaccented letter, which quietly breaks search for the real word.

Two things the browser build does not do, and says so rather than guessing: right-to-left scripts such as Arabic and Hebrew, and CJK scripts. Both need different models, different line-breaking rules and a different text-layer encoding. A tool that claims otherwise on a scan it cannot read is worse than one that declines.

## Choosing a scan that will read well

You cannot fix a bad input with a better engine. The useful controls, in order of impact:

1. **Resolution.** Around 300 dpi is the usual starting point for body text, and small print or footnotes benefit from more. There is no gain in upsampling a 150 dpi scan afterwards: the detail was never captured.
2. **Contrast.** Dark, even ink on a light background. A grey photocopy of a photocopy has already lost the thin strokes the recogniser needs.
3. **Even lighting.** A phone photo with a bright pool in the middle and dark corners is the classic failure. Flattening the background before recognition is what rescues most of these, which is one reason the tool does it automatically.
4. **Straightness.** A tilt of a degree or two is enough to confuse line detection, so skew is measured and corrected before the text is read.
5. **Compression.** Heavy JPEG artifacts around sharp text look like smudges and can close the gap in an `a`. A clean grayscale scan usually beats a heavily compressed colour photo.


Before running a whole document, process a single page and check the words you care about: names, account numbers, dates, amounts. Recognition is probabilistic, and no tool, local or cloud, is a proofread transcript. A page that reads cleanly is a good sign; a page full of garbage usually means the scan is too small or too blurred, which is a fixable input problem rather than a reason to upload the file.

If the result looks right, run the rest of the document and keep the original untouched. That way the searchable copy is the convenience, and the file you signed is still the file you have.

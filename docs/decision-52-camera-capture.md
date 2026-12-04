# Decision 52 — Multi-page document capture with the device camera

> **Decision 53 (approved afterwards) changed WHERE this feature is offered:** the camera action was removed from the desktop upload page; the capture dialog is now opened by the institutional capture station (`/capture-station`, `docs/decision-53-capture-stations.md`) and the PDF is submitted from there. The capture components, image processing and PDF generation described below are unchanged. Wherever this document says \"upload page\" read \"capture station\" (§1, §4); the owner's physical LAPTOP camera acceptance (permission, capture, automatic detection on the tested sample, three-page PDF, offline) was reported after this document was written; on a physical PHONE the owner then confirmed (manual, not automated; `docs/decision-53-capture-stations.md` §12) the camera, multi-page capture, PDF creation and upload (UAT-04 to UAT-07); the stored two-page PDF was verified programmatically to hold 2 physical pages with decodable, non-blank images. Automatic detection on a phone, every manual editing operation, difficult lighting, handwriting readability, offline use of the phone and "no gallery write" are still not individually confirmed (the short final retest is `docs/decision-53-capture-stations.md` §13).

**Status:** implemented on branch `feature/document-camera-capture`. The automated tests and the browser checks (with Chrome's **simulated** camera) pass. **Physical-device acceptance: laptop camera accepted; phone partly accepted (see the note above and §9).** Nothing is committed until the project owner approves after manual acceptance testing.

**Decision (approved by the project owner):** on the Upload Document page, the user can capture a multi-page document directly with the device camera. The pages are corrected on the device, turned into one PDF in the browser, and handed to the existing upload workflow as an ordinary PDF file. Physical scanner integration (TWAIN/WIA/SANE, network scanners) is **out of scope**.

## 1. What the user sees

1. The Upload Document page has a new action, **«التقاط صورة»** ("Capture with camera"), next to the unchanged «تصفح الملفات» button and the unchanged drag-and-drop zone. Once a document is selected, the compact replace strip offers it too.
2. A full-screen dialog opens with the live camera:
   * the rear camera is preferred on phones and tablets, and any camera works on laptops and desktops (built-in, USB, virtual);
   * a camera list and a "switch camera" button appear when there is more than one camera;
   * a torch (light) button appears only when the selected camera reports torch support;
   * a best-effort outline shows the detected page while aiming.
3. **Capture** opens the page editor, and the camera is switched off while the user edits:
   * **Document edges** tab: the photo with four draggable corners. The corners start at the detected page, or at a default frame with a notice when detection failed. The tab also offers "detect edges", "whole image" and "reset corners". Corners can be moved by mouse, touch or pen, or with the keyboard: arrow keys, plus Shift for bigger steps.
   * **Corrected page** tab: the perspective-corrected preview, with rotate left and right, a straighten slider (±10°), "straighten automatically" (text-line skew estimate), "improve lighting automatically", and brightness and contrast sliders.
   * **Restore original** (the whole frame, no edits), **Retake**, and **Accept page**.
4. After a page is accepted, the camera is ready for the next one, and the dialog header shows the page count. **Show pages** opens the review:
   * a large preview of the selected page and numbered thumbnails;
   * move earlier and move later, using buttons or by dragging thumbnails;
   * edit, retake (the page is replaced in place) and delete (asks for confirmation);
   * add page, and **Create document (N pages)**.
5. The PDF is generated in the browser, with a progress indicator. The dialog closes, and the upload page shows the PDF like any picked file: name `scan-YYYY-MM-DD-HHmm.pdf`, size, page count, preview, and page selection. An information notice says the PDF has **not been uploaded**. The upload happens only when the user clicks the existing **«بدء المعالجة»** button, through the existing code path.

Losing work is guarded three ways. Closing the dialog (× or Escape), in-app navigation (for example the browser's Back button), and closing or reloading the tab all ask before captured pages are discarded.

## 2. Architecture

| Layer | Files | Notes |
|---|---|---|
| Pure logic (no DOM, Node-testable) | `src/capture/geometry.js`, `src/capture/imageOps.js`, `src/capture/detectDocument.js`, `src/capture/session.js`, `src/capture/pdf.js`, `src/capture/camera.js` | corners and homography, perspective warp, rotation, straightening, levels, brightness and contrast, skew estimate, boundary detection, the session operations, the PDF builder and size ladder, the camera controller |
| Browser glue | `src/capture/pipeline.js`, `src/capture/useCamera.js` | Canvas, `createImageBitmap` and `toBlob`; the React wrapper that destroys the camera controller on unmount |
| Interface | `src/components/capture/CameraCaptureDialog.jsx`, `CameraView.jsx`, `PageEditor.jsx`, `CornerEditor.jsx`, `ReviewView.jsx`; `src/styles/capture.css` | the dialog is lazily loaded (its own chunk) only when the user opens it |
| Integration | `src/pages/UploadDocumentPage.jsx`, `src/components/upload/DocumentDropZone.jsx` | `handleCaptureComplete(file)` calls the **existing** `handleFilesSelected([file])`; nothing else changes |

**Architectural decisions**

* **No OpenCV.** Boundary detection and perspective correction are written in plain JavaScript:
  * detection reduces the frame and separates light from dark with Otsu's threshold, then takes the largest region, its convex hull and the hull's extreme points;
  * correction is an exact 4-point homography with bilinear sampling.
  * OpenCV.js would add about 8–10 MB, a WebAssembly module (which needs `'wasm-unsafe-eval'`, a loosening of the evaluated CSP) and a much larger attack surface. Detection is explicitly best-effort, and manual corners are always available.
* **Gentle enhancement only.** Levels, brightness and contrast are applied to the colour image. There is no binarisation and no sharpening: thresholding destroys thin Arabic strokes, dots, diacritics and handwriting pressure, which the later OCR depends on.
* **pdf-lib** (pure JavaScript, MIT) builds the PDF. It is loaded with a dynamic `import()` only when a PDF is generated. Each page has exactly its image's proportions: the long side is A4's long side (841.89 pt), with no margins and no stretching.
* **JPEG pages are embedded as they are.** Pages are not re-encoded a second time unless the size limit requires it. Only when the PDF exceeds the Admin's maximum file size are pages re-encoded down a ladder:
  * quality 0.8;
  * scale 0.8 at quality 0.7;
  * scale 0.65 at quality 0.6.

  The ladder stops at the lowest level that still keeps text readable. If even that is too large, the dialog says so with both sizes and the pages stay in the session (delete or retake pages, then try again). Pages are never dropped silently.
* **The camera runs only in the camera view.** Every track is stopped:
  * when the editor or review opens;
  * when the dialog closes, the component unmounts, or the user navigates away;
  * when a stream arrives after the user already left (for example while the permission prompt was still open).
* **Memory.** Each page keeps:
  * the captured frame (JPEG, up to 3200 px on the long side);
  * the corrected page (JPEG, up to 2600 px, about 220 dpi on A4);
  * a 240 px thumbnail.

  All of them are Blobs in component state only. Every object URL is registered and revoked on delete, replace and close. One session is capped at 60 pages (`MAX_SESSION_PAGES`). This is a memory guard only, unrelated to the Admin's page limit.

## 3. Limits keep their original meaning (decisions 36 and 48)

* **Maximum file size (36):** the dialog checks the generated PDF against it before handing it over, and the upload page validates it again with the existing `validateDocumentFile`. The server checks it a third time, as for any upload.
* **Maximum selected pages (48):** NOT applied to the number of captured pages. A capture of any length becomes a PDF with all its pages. The existing page selection on the upload page then limits the pages **selected for processing**, exactly as for a picked PDF.

## 4. Upload workflow

No backend, database or API contract change was needed. The generated file is a `File` of type `application/pdf`. It is registered by the existing `workflow.registerDocument(createProcessingRequest(...))` only from the existing «بدء المعالجة» handler: same multipart request, same selected-pages field, same document lifecycle. Tests and the browser check assert that capturing and generating send **no** request (`POST /documents` count unchanged), and that «بدء المعالجة» then sends exactly one.

For the Backend and AI teams: captured PDFs are **image-only** (no text layer), like a scanned PDF. They are typically 0.3–1.5 MB per page.

## 5. Offline, privacy and security

* Every runtime dependency is bundled: pdf-lib is in `node_modules` and in the build; there is no CDN, remote model or external service. The browser check runs the whole capture with every non-local request failed as "Internet disconnected": **0 attempts**.
* No image is written to `localStorage`, `sessionStorage`, IndexedDB or the Cache API, and nothing is logged. Source-scan tests enforce both.
* Authentication and authorisation are unchanged. The dialog lives inside the authenticated upload route.
* **CSP:** the feature runs under the strict policy evaluated in `scripts/browser-checks/csp.check.mjs` with **no** new directive. Its thumbnails and previews use `blob:` images, which `img-src blob:` already allows, and a live MediaStream is not governed by `media-src`.
  * **Resolved by the Decision 53 batch:** the PDF preview used `<object data="blob:…">`, which `object-src 'none'` blocks. `PdfViewer.jsx` now draws the PDF with the bundled PDF.js on a canvas (`docs/decision-53-capture-stations.md` §7); the policy was not changed and the browser checks report zero violations.

## 6. HTTPS deployment requirements (LAN)

Browsers expose the camera **only in a secure context**:

* `https://` with a certificate the browser trusts, or
* `http://localhost` / `http://127.0.0.1` on the same machine (development, or a kiosk running the server locally).

Opened as `http://192.168.x.x` or `http://aidp.local` from another device, the browser hides `navigator.mediaDevices` entirely. The dialog then explains the HTTPS requirement and offers «تصفح الملفات» instead. Nothing is bypassed or weakened. For the final offline LAN deployment:

1. **Serve the application over HTTPS** from the reverse proxy that already serves the frontend and `/api` (one origin, Q-A6).
2. **Use a certificate the client devices trust.** In an offline LAN there is no public CA, so:
   * create an **internal CA** (for example with the institution's PKI, AD CS, or `mkcert`/`step-ca` on an administrator machine);
   * issue a server certificate whose **Subject Alternative Name** contains the exact host name and/or IP address users open;
   * **install the CA certificate as trusted** on every client: Windows (Group Policy → Trusted Root Certification Authorities), Android (Settings → Security → Install certificate → CA certificate) and iOS/iPadOS (install the profile, then Settings → General → About → Certificate Trust Settings → enable full trust).

   A self-signed certificate that users click through ("Proceed anyway") is not reliable: some browsers keep camera access disabled or ask again on every visit. Users must not be trained to accept certificate warnings.
3. **Permissions-Policy:** if the proxy sends a `Permissions-Policy` header, it must allow the camera for the application's own origin: `Permissions-Policy: camera=(self)`. `camera=()` would disable the feature. No header means the browser default, which allows it.
4. **Iframes:** if the application is ever embedded in another page, the iframe needs `allow="camera"`. It is not embedded today, and `frame-ancestors 'none'` is in the evaluated CSP.
5. **Certificate lifetime:** internal certificates expire. Plan the renewal; an expired certificate makes the context insecure again and the camera disappears.

## 7. Dependencies

| Package | Version | Licence | Why |
|---|---|---|---|
| `pdf-lib` | 1.17.1 (pinned exactly) | MIT | client-side PDF creation (JPEG/PNG embedding, page sizes); pure JavaScript, no WebAssembly, no `eval`, works offline; brings `pako`, `tslib`, `@pdf-lib/standard-fonts`, `@pdf-lib/upng` (MIT/0BSD) |

Bundle: the dialog chunk is about 41 kB and the pdf-lib chunk about 420 kB. Both are loaded only when the user opens the camera or generates a PDF. The main application chunk grew from 484.4 kB to 496.4 kB, still under the 500 kB warning that L-8 keeps; most of the growth is the Arabic and English interface text. See §10.

## 8. Automated verification (what it proves and what it does not)

* `tests/cameraCapture.test.js` (63 tests): geometry, perspective correction (an exact "restore original"), rotation, straightening, skew estimation, enhancement, detection and its failure (the manual fallback), the camera controller with **simulated** `MediaDevices` (initialisation, rear preference, every error, switching, torch, disconnection, late streams, release of every track), the session operations, and the PDF. The PDF tests cover order, count, proportions, the size ladder, the refusal, PDF.js compatibility, and the original semantics of the limits. Source scans cover no upload, no storage, no logging and no external URL.
* `tests/cameraCaptureUi.test.js` (35 tests): rendered HTML of the upload action, the camera view in every state and error, the page editor, the review, Arabic and English, and the RTL and responsive rules.
* `scripts/browser-checks/camera-capture.check.mjs` (43 checks): a real Chrome with a **simulated** camera on the production build, under the strict CSP, with the Internet blocked. It covers the full flow end to end, the camera release points, the error screens, the insecure-context explanation, and that nothing is uploaded before «بدء المعالجة».

**None of this is a test with a physical camera.** Chrome's fake device and replaced `getUserMedia` answers exercise the code paths, not real hardware, real lighting, real autofocus, or real phone browsers.

## 9. Manual acceptance checklist (to be performed by the project owner on real devices)

Use the HTTPS deployment (§6) or `localhost`. Record the device, OS, browser and version for each row.

| # | Device / browser | Steps | Expected |
|---|---|---|---|
| 1 | Windows laptop, built-in camera, Chrome and Edge | Upload → «التقاط صورة» → allow the camera | Live preview; the camera light turns on |
| 2 | Same | Capture a printed Arabic A4 page on a dark table | The outline is found; the corrected page is upright, without background, readable (dots, diacritics) |
| 3 | Same | Capture a page on a white table | Detection may fail → the "adjust manually" notice; dragging the corners works; the result is correct |
| 4 | External USB camera plugged into a laptop | Choose it in the camera list; switch back and forth | Each switch shows the chosen camera; pages already captured stay |
| 5 | USB camera | Unplug it during the preview | The "disconnected" message; pages are kept; plugging it back in and clicking retry works |
| 6 | Android phone, Chrome | Open the HTTPS address | The rear camera opens by default; the torch button appears and works (if the phone has one) |
| 7 | iPhone/iPad, Safari | Same | Rear camera; capture works (Safari has no torch API: no torch button is expected) |
| 8 | Any | Capture 5 pages; reorder, delete one, retake one, edit one (rotate, straighten, brightness) | Thumbnails and the final PDF follow the final order; the retaken page replaced the right one |
| 9 | Any | Handwritten Arabic page; "improve lighting automatically" on and off | Handwriting stays legible, with no broken strokes |
| 10 | Any | Create the document | The upload page shows the PDF, the correct page count and the page selection; **no upload** until «بدء المعالجة» (check the server log or the network panel) |
| 11 | Any | «بدء المعالجة» | Registered and queued like a picked PDF; the document opens normally afterwards |
| 12 | Admin sets a small maximum file size (for example 1 MB) | Capture several pages, then create | Either compressed to fit, or the "too large" message with both sizes, with the pages still there |
| 13 | Admin sets maximum selected pages = 3 | Capture 6 pages, create | The PDF has 6 pages; the upload page objects only when more than 3 are SELECTED |
| 14 | Any | Deny the camera permission at the prompt | The permission message; after allowing it in site settings, retry works |
| 15 | Any | Another application (Teams/Zoom) holds the camera (Windows) | The "in use" message; after closing it, retry works |
| 16 | A LAN client over plain `http://<server-ip>` | Open «التقاط صورة» | The HTTPS explanation; no camera prompt |
| 17 | Any | With pages captured: Escape, ×, browser Back, closing the tab | A confirmation each time; cancelling keeps everything |
| 18 | Any | Close the dialog | The camera light turns off immediately |
| 19 | Network cable unplugged (Internet), LAN up | Full capture → create → «بدء المعالجة» | Works completely |
| 20 | Phone in portrait and landscape; desktop window at 1280 px and narrow | Use every view | Usable layout, RTL correct, no sideways scrolling |
| 21 | Keyboard only (desktop) | Tab through the dialog; move corners with the arrows | Every control is reachable, and the focus is visible |

## 10. Known limitations and risks

* **Detection is best-effort.** It fails on low contrast (white page on a white desk), strong shadows, cluttered backgrounds, or a page partly outside the frame. Manual corners are the designed fallback. Folded or curved pages (book spines) are corrected only as a flat quadrilateral; there is no dewarping.
* **Skew estimation** is for text lines. It returns 0 on photos, forms with little text, or text rotated by about 90°: use the quarter-turn buttons.
* **Image quality depends on the camera.** Laptop webcams (often 720p, fixed focus) give much less detail than phone cameras. The capture uses the stream's resolution (ideal 2560×1440), not the phone's full still-photo resolution: `ImageCapture.takePhoto` is not used because support is uneven.
* **Torch:** only where the browser exposes it (Chrome and Edge on Android). Desktop browsers and iOS Safari: no torch button.
* **Heavy processing runs on the main thread**, in steps with progress and repaint. On low-end phones, accepting a page takes about 1–3 s. Moving the pixel work to a Web Worker is a possible later improvement.
* **Memory:** about 1–3 MB per page in Blobs. At the 60-page ceiling, low-memory phones may struggle. Long documents are better split.
* **Bundle headroom:** the main chunk is 496.4 kB, close to the 500 kB limit that `tests/remediation.test.js` enforces. The next feature that adds interface text will cross it. The structural fix (a route-level split, or an i18n chunk) needs an owner decision, because `tests/viteCache.test.js` pins the chunk configuration.
* **Traceability matrix:** `tests/traceability.test.js` requires exactly 51 numbered decisions. Decision 52 is therefore recorded in an addendum (`docs/requirements-traceability.md`); renumbering the matrix and its test is left to the owner.
* **Pre-existing:** the upload PDF preview `<object>` under `object-src 'none'` (§5).

## Batch 1 note — page checks (added after Decision 53; no change to this decision's rules)

When the capture station supplies `assist`, each saved (already corrected) page is also sent **temporarily to the institutional local server** for a document check and a quality assessment before it joins the pages (`docs/capture-assist-integration-contract.md`). This changes one sentence of the privacy text of this decision: images no longer stay on the phone *only*; they are sent to the **institutional** server for the check and must not be stored there, and the dialog says so in Arabic. The document itself is still sent only by the explicit submission. Without `assist` the dialog behaves exactly as described above. This is a frontend proposal pending the Backend (Q-A15); **the project owner has since APPROVED the changed privacy wording** (captured pages may be sent to the local institutional server for validation and quality assessment; temporary assessment images must not be permanently stored or logged; the existing cleanup and ownership rules are preserved).

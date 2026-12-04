# Batch 1 — capture assistance: image preprocessing, document validation, quality assessment, offline capture policy

Written for: **the project owner** (graduation documentation) and the **Backend and AI teammates** (the contract is `docs/capture-assist-integration-contract.md`).

Status: **implemented in the frontend and verified against simulated server outcomes only.** This batch extends Decisions 52 and 53 without changing them and has **no decision number** (none was approved; none is invented). Nothing here is production-ready, and no part of it has been confirmed by the Backend or AI developer.

## 1. What was implemented (frontend)

| Area | What the employee gets | Where |
|---|---|---|
| **Preprocessing** | Unchanged from Decision 52, kept and now covered by non-destructiveness tests: crop by four corners with perspective correction, quarter-turn rotation, fine straightening (manual or from a skew estimate), automatic levels, brightness, contrast, live preview, "restore the original", page reordering. The captured frame is never modified; every edit renders a new image. Enhancement is gentle (grey levels kept, no binarisation) so handwriting, stamps and tables survive. **Advanced AI preprocessing is not implemented or faked.** | `src/capture/`, `src/components/capture/PageEditor.jsx` |
| **Document validation** | After saving a page it is checked: *confirmed document* continues; *confirmed non-document* is rejected with a clear Arabic message (recapture or edit the crop; it cannot be kept); *uncertain* waits for the employee (confirm, check again, recapture, edit); *unavailable / timeout / malformed answer* is "could not be checked" (retry, recapture, edit) and **never** a rejection. | `src/station/analyzePage.js`, `src/domain/captureAssist/captureAssist.js`, `src/components/capture/PageCheck.jsx` |
| **Quality and readability** | *acceptable* adds the page automatically; *low quality* lists the problems (blur, poor lighting, glare, wrong orientation, incomplete capture, low resolution), recommends recapture and allows keeping; *difficult to read* is a valid document that is never rejected, is flagged on the review and the station, and continues to the **existing** manual review and correction workflow (no new lifecycle state); an *assessment failure* lets the employee continue, retry or recapture. | same |
| **Offline capture policy** | The station asks the server `GET /capture-station/policy`. Capture, camera activation, page checks and submission need a fresh explicit `permitted`; *Internet available*, *server unreachable*, *unknown* and *device revoked* are blocked with their own Arabic text. A change during a session releases the camera and blocks the next capture/check/submission **without discarding any page** (review, reorder, delete and PDF generation stay possible; a revoked device ends the station as in Decision 53). | `src/station/policyMonitor.js`, `src/components/capture/PolicyNotice.jsx`, `src/station/StationApp.jsx`, `src/station/StationWorkspace.jsx` |
| **Hand-off to the existing upload** | Page order, PDF generation, the explicit "Submit for processing", ownership by the authenticated employee, idempotency and clean-up are unchanged. The submission may carry an **advisory** summary of the page checks (`captureAssessment`). | `src/station/StationApp.jsx`, `src/services/httpCaptureStationService.js` |

The workflow in the dialog: capture → edit/preprocess → save → **policy → validate → assess quality** → accepted automatically, or the employee decides → review/order → generate PDF → station preview → policy → submit.

## 2. What is simulated, and what is real

| Piece | Today | Production |
|---|---|---|
| Classification and quality answers | **Scripted** queues (`POST /__contract/capture-assist`; `aidp.dev.mockCaptureAssist` in the development mock). Deterministic, blind to the pixels, always `evaluatedBy: "simulation"`; the screen labels them as simulation | The local AI service (single primary model) through the Backend |
| The capture policy decision | Scripted | The **Backend**, from the institutional network setup |
| Enforcement of "no capture while the Internet is available" | **None.** A browser cannot tell LAN from Internet; `navigator.onLine` is not used; no external host is ever contacted. The contract server refuses operations while its scripted policy says so, which proves the frontend reacts, not that anything is enforced | Isolated LAN without Internet routing, managed devices (no VPN/cellular bypass), Backend authorization on every operation |
| Image handling by the server | The contract server reads and discards the page image | The Backend must not store or log it |

## 3. Privacy and clean-up

Each corrected page is sent **to the institutional server only**, for the check; the Arabic notice says so (this changes the wording of Decision 52's privacy line; **approved by the project owner** — see §7). Images remain in memory only (no storage, no log); an abandoned check preview is revoked at once, a kept one is reused, everything is revoked when the dialog closes, an in-flight check is aborted on close. The document is cleared after the server's acknowledgement, a revoked device, sign-out or another employee's sign-in, as before.

## 4. Known limitations

1. No real AI, no real policy source: every result is scripted; thresholds, latency, Arabic handwriting behaviour and accuracy are untested.
2. The policy is checked by polling (every 20 s) and at each operation; a prohibition that starts between two checks is caught by the next operation or by the server's own refusal. It cannot be made instantaneous from a browser.
3. A page that cannot be checked may be kept **unchecked** only after an explicit Arabic confirmation (approved fallback, §7); it is flagged for human review and is never shown or sent as validated.
4. Pages being edited after a policy block can be re-saved only once the policy allows the check again; the existing page is untouched meanwhile.
5. One check call per page and per question (two calls); a combined call may be cheaper (Q-H9).
6. Browser tests use Chrome's simulated camera; boundary detection quality on a real phone is as before (Decision 52).
7. `evaluatedBy` for the policy (`server | simulation`) and every number (20 s, 8 s, 20 s polling, 5–120 s validity, 20 MB) are proposals.

## 5. Deferred

* **Physical-phone testing** (camera, HTTPS/IP connectivity, the laptop IP change 10.0.1.61 → 10.0.1.56, Caddy and certificates): explicitly postponed by the project owner; nothing about it was touched in this batch.
* Out of scope and **not started**: system logo replacement, SQL export, guest account, unified document review editor redesign.

## 6. Remaining responsibilities

* **Backend:** the three operations and the optional field; the policy decision and its enforcement on every capture operation; forwarding page images to the AI without storing them; limits, audit, timeouts (Q-A14, Q-A15, Q-A16).
* **AI:** one local model answering validation and quality (`nonDocument` only when confident; `difficultToRead` is never a rejection), within the time limit (Q-H9).
* **Institution:** the network and device measures that make the policy true.

## 7. Approved follow-up decisions (project owner, after the Batch 1 report)

No decision numbers were assigned; these extend Batch 1 and change none of Decisions 52 and 53.

1. **Validation fallback.** If validation is unavailable, times out or answers outside the contract, the employee may explicitly confirm — after a clear Arabic warning — and keep the unchecked page. It is flagged `unchecked` and **requires human review**, in the review view, on the station and in the advisory `captureAssessment` (`uncheckedPageCount`, per page `validation: "unchecked"`); it is **never represented as validated**. A **confirmed non-document stays blocked**. The fallback **never bypasses** the capture policy (the policy is asked again before the page is added, and the server still refuses the submission while capture is prohibited), the device authorization, the sign-in or any permission. No new lifecycle state.
2. **Audit of policy refusals.** Every capture-policy refusal is recorded in the existing `authentication` category as `capturePolicyRefused`, naming the **employee**, the **device**, the **timestamp** and the **reason** (and the operation refused). Never image contents, extracted text, credentials or sensitive document data. The Admin's per-category audit switch and the retention period apply as to every entry. A repeated refusal of the 20 s poll is recorded once until a `permitted` answer (proposal).
3. **Scope of the policy.** Only **institutional mobile capture stations**. Ordinary desktop uploads are not subject to it (tested). The requirement that the final production system operates locally without Internet dependencies is unchanged.
4. **Privacy.** The updated wording is approved: captured pages may be sent to the local institutional server for validation and quality assessment; temporary assessment images must not be permanently stored or logged; the existing cleanup and ownership requirements are preserved.

Still simulated and still proposals (Q-A14..Q-A17, Q-H9): the Backend and AI teammates have confirmed none of this.

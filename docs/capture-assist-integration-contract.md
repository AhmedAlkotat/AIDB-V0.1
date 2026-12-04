# Capture assistance — integration contract (Batch 1) — PROPOSAL

Written for: **the Backend developer, the AI developer and the institution's network administrator**. Nothing here has been implemented or approved by them. Every endpoint,
field and number is a **frontend proposal** that they may change; the frontend adapters are isolated in `src/services/httpCaptureStationService.js` and the rules in
`src/domain/captureAssist/captureAssist.js`. The machine-readable form is `docs/api/openapi.draft.yaml` (tag `capture-station`, three new operations); the open questions are
**Q-A14, Q-A15, Q-A16 and Q-H9** in `docs/api/questions.md`; the new error codes are in `docs/api/error-codes.md`. This batch has **no decision number** of its own: it extends the
approved Decisions 52 and 53 and changes none of their rules.

`scripts/contract-server/server.mjs` and `src/dev/mockCaptureStationService.js` **simulate** these operations with scripted, deterministic answers. They never look at the pixels, they
label every answer `evaluatedBy: "simulation"`, and they are **not** a classifier, **not** a network policy and **not** evidence of how the real services behave.

## 1. The workflow and who decides what

```
sign in (device + employee) ─► policy permitted? ─► camera ─► capture ─► preprocessing (local) ─► validate ─► assess quality ─► accept / recapture / retry / keep
                                                                                                        │
                       confirm and order the accepted pages (local) ─► generate the PDF (local) ─► policy permitted? ─► submit (existing upload workflow)
```

| Step | Where it runs | Decided by |
|---|---|---|
| Device and employee authorization | Backend (Decision 53, unchanged) | Backend |
| **Capture policy** (Internet available → prohibited) | `GET /capture-station/policy`, enforced again on every capture operation | **Backend, from the institutional network setup** |
| Capture, rotation, corners/crop, straightening, brightness, contrast, auto-levels, preview, reset, page order, PDF | the phone's browser (Decision 52, unchanged, no new dependency) | the employee |
| **Is it a document?** | `POST /capture-station/pages/validate` | **the local AI service** |
| **Is it readable? what is wrong?** | `POST /capture-station/pages/assess-quality` | **the local AI service** |
| Accept / recapture / retry / keep | the capture dialog | **the employee**, within the actions the outcome allows |
| Submission, ownership, FIFO queue, cleanup | existing `POST /capture-station/documents` (Decision 53, unchanged) | Backend |

Preprocessing happens **before** validation: the image sent for a check is the corrected page (cropped, rotated, straightened, enhanced as the employee chose). The original frame stays
in the phone's memory, untouched, so every edit can be undone ("restore the original"). Advanced AI preprocessing (for example dewarping a curved page, shadow removal, super-resolution) is
**not** implemented and **not** faked: if the AI team wants it, it is a new operation to add to this contract.

## 2. Responsibilities

| Party | Responsible for |
|---|---|
| **Frontend** (done, simulated end to end) | The capture dialog, local preprocessing, the policy monitor (asks, remembers, never treats unknown as permission), the check view and its Arabic/English texts, retry and recapture, keeping every page in memory whatever happens, the advisory summary, tests |
| **Backend** (not started) | Operations in §3 behind the existing device cookie + capture session; **deciding the policy** (§6); refusing every capture operation while the policy is not `permitted`; forwarding the image to the AI service **without storing or logging it**; timeouts, size and rate limits (Q-A15); accepting `captureAssessment` (Q-A16); audit (§7) |
| **AI** (not started) | One local model that answers validation and quality (Q-H9) within the time limit; `nonDocument` only when confident; `uncertain` otherwise; `difficultToRead` for valid but hard-to-read content; the issue list; a stable `modelVersion` |
| **Institution / network administrator** | The network that makes the policy true: capture phones on a LAN **without Internet routing**, or a gateway/DNS arrangement the Backend can detect; managed devices (no VPN or mobile data bypass); HTTPS with a trusted certificate (existing prerequisite) |

## 3. Operations (all under `/api/v1/capture-station`, all need the device cookie and a capture session — PROPOSED)

### 3.1 `GET /policy` — may this device capture now?

```json example:policy-permitted
{ "status": "permitted", "evaluatedBy": "server", "validForSeconds": 30 }
```

```json example:policy-internet
{ "status": "internetAvailable", "evaluatedBy": "server", "validForSeconds": 30 }
```

| `status` | Meaning | Frontend |
|---|---|---|
| `permitted` | The server confirms: authorized device, institutional LAN, no Internet access | capture allowed for `validForSeconds` (clamped to 5–120 s, default 30), then asked again |
| `internetAvailable` | Internet access is available: prohibited | camera released, capture and submission blocked, pages kept |
| `unknown` | The server cannot determine it | blocked **exactly like a prohibition** (never a permission) |
| `deviceRevoked` | Authorization revoked | the station ends (Decision 53): session and held document cleared |

Client-derived (never sent by the server): `serverUnavailable` (no answer / timeout) → blocked. A malformed answer, a missing field or an unknown status is `unknown`. Failure statuses: `401 deviceNotEnrolled | unauthenticated`,
`403 deviceRevoked`, `503 capturePolicyUnknown`.

### 3.2 `POST /pages/validate` — is this page a document?

Request: `multipart/form-data` with `image` (the corrected page, JPEG, normally ≤ 2600 px on the long side, ≤ 20 MB) and `pageNumber` (integer ≥ 1, informational). **The image must not be stored or logged.**

```json example:validation-document
{ "outcome": "document", "confidence": 0.97, "evaluatedBy": "ai", "modelVersion": "aidp-local-1.0" }
```

```json example:validation-nondocument
{ "outcome": "nonDocument", "confidence": 0.99, "evaluatedBy": "ai", "modelVersion": "aidp-local-1.0" }
```

```json example:validation-uncertain
{ "outcome": "uncertain", "confidence": 0.5, "evaluatedBy": "simulation", "modelVersion": "simulation-v0 (scripted, not an AI model)" }
```

| `outcome` | Frontend behaviour |
|---|---|
| `document` | continue to the quality assessment |
| `nonDocument` | **the only rejection**: the page is not added; Arabic message; actions: **recapture** or **edit** (the crop may be wrong). It cannot be kept |
| `uncertain` | **not a rejection**: the employee may confirm "this is a document page" (recorded as `confirmedByEmployee`), check again, recapture or edit |
| *failure* (`503 assistUnavailable`, timeout, network, a malformed or unknown answer) | **not a rejection**: "could not be checked"; actions retry / recapture / edit; the page is kept in memory |

### 3.3 `POST /pages/assess-quality` — is it readable, and what is wrong?

Same request. Only called for a page that is a confirmed document (or an uncertain one the employee confirmed).

```json example:quality-acceptable
{ "outcome": "acceptable", "issues": [], "evaluatedBy": "ai", "modelVersion": "aidp-local-1.0" }
```

```json example:quality-low
{ "outcome": "lowQuality", "issues": ["blur", "glare"], "evaluatedBy": "ai", "modelVersion": "aidp-local-1.0" }
```

```json example:quality-difficult
{ "outcome": "difficultToRead", "issues": [], "evaluatedBy": "ai", "modelVersion": "aidp-local-1.0" }
```

| `outcome` | Meaning | Frontend behaviour |
|---|---|---|
| `acceptable` | readable | the page is added automatically |
| `lowQuality` | a **technical capture problem**, listed in `issues` (`blur`, `poorLighting`, `glare`, `wrongOrientation`, `incompleteCapture`, `lowResolution`) | recommends **recapture**; **keep** is allowed (the document is valid); edit |
| `difficultToRead` | a **valid** document whose content is hard to read (handwriting, faded text) | **never rejected**: the employee continues; the page is flagged and the document follows the approved **manual review and correction workflow** after processing |
| *failure* | the document is already confirmed | "could not be assessed": continue without assessment (recorded `unavailable`), retry or recapture |

Unknown issue names are ignored by the frontend (a newer service may report more).

### 3.4 `POST /documents` — unchanged, one optional field

The existing multipart request of Decision 53 may carry **`captureAssessment`**: JSON text of an **advisory** summary. It is not a document state (**no new lifecycle state**), the Backend must not trust it for authorization or
validation, and may store it with the document or ignore it. It exists so the AI queue and the reviewer *can* know a page was flagged `difficultToRead` **or was added unchecked** (see §8: the approved fallback).

```json example:assessment-summary
{
  "pageCount": 2,
  "manualProcessingAdvised": true,
  "evaluatedBy": "ai",
  "pages": [
    { "page": 1, "validation": "document", "confirmedByEmployee": false, "quality": "acceptable", "issues": [] },
    { "page": 2, "validation": "uncertain", "confirmedByEmployee": true, "quality": "difficultToRead", "issues": [] }
  ]
}
```

A page the employee **knowingly kept without a validation** (the service was unavailable, timed out or answered something outside the contract) appears as `"validation": "unchecked"`,
with `"confirmedUnchecked": true`, no evaluator and an unavailable quality; `uncheckedPageCount` counts them and `manualProcessingAdvised` is then `true` (**human review required**).
`unchecked` is a value the **client concludes**: the AI service never sends it, and a validation answer `unchecked` is refused as malformed. The Backend must not read it as "validated".

```json example:assessment-summary-unchecked
{
  "pageCount": 2,
  "manualProcessingAdvised": true,
  "uncheckedPageCount": 1,
  "evaluatedBy": "ai",
  "pages": [
    { "page": 1, "validation": "document", "confirmedByEmployee": false, "confirmedUnchecked": false, "quality": "acceptable", "issues": [] },
    { "page": 2, "validation": "unchecked", "confirmedByEmployee": false, "confirmedUnchecked": true, "quality": "unavailable", "issues": [] }
  ]
}
```

## 4. Authorization (every operation of §3)

1. The device cookie names an **active** device (else `401 deviceNotEnrolled` / `403 deviceRevoked`).
2. A valid **capture** access token of an **active employee** (else `401 unauthenticated`). Devices are approved for the institution; any active employee may sign in; the optional device assignment never restricts anything (Decision 53).
3. The capture policy is `permitted` (else `403 capturePolicyDenied` or `503 capturePolicyUnknown`).
4. Document ownership follows the authenticated employee (Decision 53, unchanged): the check operations create nothing and have no owner.

A desktop token is refused by these operations and a capture token by every other operation, as before.

## 5. Error codes and the frontend's messages

The frontend shows its own text and **never** the server's `message`. Codes are in `docs/api/error-codes.md`.

| Code | Status | Arabic message (shown) | Frontend behaviour |
|---|---|---|---|
| `capturePolicyDenied` | 403 | الالتقاط والإرسال ممنوعان لأن الإنترنت متاح على هذه الشبكة… مستندك محفوظ على الجهاز | blocked; everything kept |
| `capturePolicyUnknown` | 503 | تعذّر التأكد من سياسة الالتقاط، ولا يُعد ذلك إذنًا… | blocked like a prohibition |
| `assistUnavailable` | 503 | خدمة فحص الصور غير متاحة حاليًا. أعد المحاولة أو أعد الالتقاط. | "could not be checked": retry / recapture |
| `network` (client: no answer or timeout) | — | تعذّر الوصول إلى خادم المؤسسة أو انتهت مهلة الطلب. | policy → `serverUnavailable` (blocked); checks → retry / recapture |
| `deviceRevoked`, `deviceNotEnrolled` | 403 / 401 | (Decision 53 texts) | the station ends; the held document is cleared |
| `unauthenticated` | 401 | (existing text) | back to sign-in; the held document stays for the same employee |

The texts of the outcomes (non-document, uncertain, low quality, difficult to read, the six issues, the policy states) are in `src/i18n/translations.js` under `capture.check.*` and `capture.policy.*`, in Arabic and English.

## 6. Offline capture policy — what is simulated and what must be real

**Business rule (approved):** capture is prohibited while Internet connectivity is available; capture is permitted when the device is authorized and connected to the institutional LAN without Internet access.

**Technical limit:** a browser cannot reliably distinguish Internet access from LAN-only access. `navigator.onLine` only reports that *some* network exists; probing a public host would itself break the rule and is forbidden. **The frontend therefore does not and cannot enforce this policy.** It
asks the server, displays the answer, refuses to treat anything other than a fresh `permitted` as permission, and checks at five points: before the camera starts, at every capture, before every page check, while a session is open (every 20 s and on every capture-related operation) and before submission.
A change during a session releases the camera and blocks the next capture, check and submission **without discarding any page**; local review, reordering, deletion and PDF generation stay possible; the pages leave the phone only when the policy is `permitted` again.

| Part | Today | Production |
|---|---|---|
| The decision | Scripted answers (`/__contract/capture-assist` → `policy`, or `aidp.dev.mockCaptureAssist` in the development mock), labelled `simulation` | **Backend** decides from what it can observe about the network of the request (client address range, a signal from the institutional gateway, a managed-device attestation: Q-A14) |
| Enforcement of the rule | None: a prohibited answer only changes the screen (and the contract server refuses the next operation) | **Network configuration** (the capture VLAN/SSID without Internet routing, DNS and firewall rules), **managed devices** (MDM, no VPN or cellular fallback, no other network profiles), and **Backend authorization on every operation** |
| Bypass | Anyone can edit the page, call the API directly or use another browser | Only the server-side and network measures above stop that; **a frontend check never will** |

This batch did not touch operating-system networking, firewall, certificates or the Caddy configuration.

## 7. Timeouts, retries, privacy

* Page checks: **20 s** per call; policy: **8 s**. **No automatic retry**: the employee retries explicitly (the calls are idempotent). A timeout is a failure, never a rejection.
* The policy is asked after sign-in and every **20 s** while the station is ready and visible; an answer is relied on for at most `validForSeconds` (5–120 s).
* **Privacy:** each corrected page is sent to the **institutional** server for the check only (the Arabic notice says so); nothing is sent to any other host; the server must neither store nor log it; the phone keeps the pages in memory only and revokes every object URL when a page is replaced or deleted and when the dialog closes (Decision 52, unchanged and extended to the check preview). Cleanup after submission is unchanged: the document is cleared when the server acknowledges it.
* **Audit (approved by the project owner; the record shape is a PROPOSAL for the Backend):** every capture-policy **refusal** is recorded in the existing `authentication` category as the action
  **`capturePolicyRefused`**: the authenticated employee (actor), the device (id and label), the time and the **reason** (`internetAvailable`, `unknown`, `deviceRevoked`) and the operation refused
  (`policyCheck`, `validatePage`, `assessPageQuality`, `submitDocument`). **Never** image bytes, extracted text, credentials, tokens, file names or document data. The existing audit switches (per category) and the retention
  period apply to it like to every entry. A refusal the poll would repeat every 20 s is recorded once per employee + device + reason until a `permitted` answer clears it (a proposal to avoid flooding the log). The client-concluded
  `serverUnavailable` cannot be audited by the server (nothing arrived); it is visible only on the phone.

```json example:audit-capture-policy-refused
{
  "at": "2026-12-03T08:15:42.118Z",
  "category": "authentication",
  "action": "capturePolicyRefused",
  "actorId": "usr-employee-1",
  "deviceId": "dev-1",
  "subject": "هاتف الاستقبال",
  "reason": "internetAvailable",
  "operation": "validatePage",
  "outcome": "failure"
}
```

* **Scope (approved):** the special policy applies **only to institutional mobile capture stations**. Ordinary desktop document uploads are never refused or audited under it. The overall requirement that the final production
  system runs locally without Internet dependencies is unchanged.

## 8. Manual-processing fallback

A valid document is never refused for being hard to read. `difficultToRead`, `lowQuality` (when kept), an unassessable page and an employee-confirmed `uncertain` page all continue; the station shows a note, and the optional `captureAssessment` tells the queue and the reviewer which pages were flagged. After processing, the existing review editor (manual editing and correction) is the fallback; **no new document state exists**.

**Validation fallback (approved by the project owner):** if validation is **unavailable, times out or returns an invalid response**, the employee may explicitly choose "continue with this page unchecked". The first click only opens a clear Arabic warning
(the page was not verified as a document, it will not count as checked or confirmed, it is added on the employee's responsibility and requires human review after processing); a second, explicit confirmation adds it. The page is then
**flagged `unchecked` and requiring human review** in the review, on the station and in `captureAssessment`, and is **never represented as validated**. Limits that stay absolute: a **confirmed non-document** can never be kept this way; the fallback
**never bypasses the capture policy** (it asks the policy again before adding the page, and the submission is still refused by the server while capture is prohibited), nor the device authorization, the sign-in or any permission.

## 9. Questions for the project owner (not decided here)

The four questions of Batch 1 were **decided by the project owner**: (1) unchecked pages may be kept after an explicit confirmation and are flagged for human review (§8); (2) policy refusals are audited (§7); (3) the policy applies to institutional mobile capture stations only,
not to desktop uploads (§7); (4) the updated privacy wording is approved (§7). What remains for the **Backend and AI teammates** to confirm: Q-A14 (how the policy is determined), Q-A15 (the two page-check operations), Q-A16 (the advisory field, now including `uncheckedPageCount`
and `unchecked`), Q-A17 (the audit record, below) and Q-H9 (the AI contract). No decision number was assigned to these owner decisions.

## 10. Tests that need real parties (not done)

| ID | Test |
|---|---|
| T-17 | The real policy source: a phone on the Internet-routed Wi-Fi is refused, on the isolated LAN is permitted, and switching networks mid-session blocks the next capture without losing pages |
| T-18 | The real AI model: thresholds for `nonDocument` / `uncertain`, Arabic handwriting and faded text classified `difficultToRead`, stamps, tables and signatures not destroyed by preprocessing, latency within 20 s |
| T-19 | A physical phone camera end to end (**deferred by the project owner**, together with the HTTPS/IP connectivity problem) |

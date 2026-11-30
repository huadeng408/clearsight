# ClearSight — Hybrid AI Dark-Pattern & Fine-Print Cliff X-Ray

**Live Web Application:** https://clearsight-hybrid-ai.web.app  
**Zero-Setup Judge Test Kit:** https://clearsight-hybrid-ai.web.app/judge-kit/  
**Chrome MV3 Extension Release:** [Download `clearsight-mv3-extension.zip` (v1.0.2)](https://github.com/huadeng408/clearsight/releases/latest)  
**Built for:** Google Firebase `#BuildHybridAI` Hackathon (`@firebase/ai` Hybrid Inference SDK + Cloud Gemini Python Sandbox)

---

## Why ClearSight Must Be Hybrid AI

Deceptive subscription checkouts attack consumers on **two fronts simultaneously**:

1. **Front-End Psychological Traps (Private On-Device First via `@firebase/ai` Hybrid SDK)**: Predatory checkouts hide free exits at `28%` opacity, disguise opt-in add-ons behind triple-negative checkboxes (*"Do not uncheck if you prefer not to opt out…"*), or use **equal-size confirmshaming buttons** (*"Protect My Trip (+$38)"* vs *"No, I’ll risk $5,000 medical bills"*) where pure CSS/contrast heuristics are completely blind. Because checkout forms contain live email addresses, credit cards, and passport details, ClearSight runs **Stage 1 (`On-Device UI Shield`)** via **Firebase AI Logic (`InferenceMode.PREFER_ON_DEVICE` / `InferenceMode.ONLY_ON_DEVICE`)** with a static and runtime **Zero-Value-Read DOM Invariant** (`0` `.value` reads on `<input>`, `<textarea>`, `<select>`, or `contenteditable` fields), running locally on Chrome Built-in Gemini Nano when available and seamlessly falling back to sanitized-label cloud inference when local hardware weights are unavailable.
2. **Back-End Contractual Arithmetic Traps (Cloud Long-Context + Deterministic Python `Decimal`)**: Linked 19–24 page *Master Subscription Agreements* bury prior-notice cutoffs (`§9.2`: 10-day written notice inside a "14-Day Trial") and early-termination clawbacks (`§14.3`: 50% of remaining annual balance). ClearSight pairs only the **zero-PII public offer vector** with locally PII-scrubbed contract text and invokes **Stage 2 (`Cloud Contract Actuary`)** via **Firebase AI Logic (`InferenceMode.ONLY_IN_CLOUD` Gemini 3.5 Flash-Lite + `codeExecution` Python `decimal.Decimal`)**, enforcing an `OUTCOME_OK` + `Decimal(...)` verification gate to plot the **90° Trial Ambush Cliff** (`$0.99` advertised claim → **`$405.92` locked on Day 5**, a `410×` jump, climbing to `$900.75/yr`).

![ClearSight Hybrid Architecture](docs/clearsight_architecture.png)

---

## Live Product Surfaces

### 1. Standalone Web X-Ray Studio (`1240px` Dual-Stage Showdown)
Compare the raw deceptive funnel (`Before`) against the Hybrid X-Ray (`After`), inspect real-world dark-pattern specimens, or paste any live checkout URL, fine-print clause, or `/FlateDecode` contract `.pdf` into the smart Omni-Bar (decompressed locally via `fflate` and protected by a Fail-Closed Luhn/email/SSN/phone PII Airlock with zero binary `inlineData` egress).

![Annual Trial Cliff X-Ray](docs/screenshots/clearsight_live_1_annual_cliff.png)

![Confirmshaming Equal-Button Proof](docs/screenshots/clearsight_live_3_confirmshaming.png)

### 2. True Chrome MV3 Extension (`dist-ext/`)
Operates directly on live external websites with **zero page gray-wash**:
- **Surgical Top-Layer Callouts (`popover="manual"`)**: Anchors non-occluding crimson cliff warnings above bundled contract locks and restores suppressed `$0` exits in `#0D7A5F` forest-jade, cleaning up 100% of DOM attributes on Side Panel close (`port.onDisconnect`).
- **`408px` Minimalist 3-Block Side Panel**: Presents the Truth-Gap collision, compact 90° cliff chart, two concise findings, and a single `Take $0 Safe Exit` action (`<= 42` words, zero `< 13.5px` micro-text, zero fake fallback numbers on non-checkout tabs, and zero remote-hosted scripts).

---

## Key Engineering & Security Guarantees

- **Fail-Closed `/FlateDecode` PDF, HTML & External URL PII Airlock (`src/core/piiAirlockGuard.ts` & `src/extension/background.ts`)**: Shares a single unified Fail-Closed airlock across Web and MV3—rejecting missing/binary `Content-Type` headers and NUL-byte streams, decoding UTF-8/UTF-16LE/UTF-16BE BOM and `charset` streams safely, decompressing zlib/deflate & ASCII85 PDF streams locally via `fflate`, reconstructing kerning-split `TJ`/`Td` arrays, redacting emails, Luhn payment cards, SSNs, GB IDs, phones, and keys on-device, and forbidding all binary `inlineData` or unverified `urlContext` egress.
- **Official `@firebase/ai@3.1.0` Hybrid Inference & App Check (`src/core/hybridAiClient.ts`)**: Reuses cached `GenerativeModel` instances across `initializeDeviceModel()` warmup and `InferenceMode.PREFER_ON_DEVICE` / `ONLY_ON_DEVICE` calls (preserving `downloadPromise` deduplication and `oldSession` VRAM residency), pairs CoT-first JSON Schema (`ifChosenConsequence` → `ifSkippedConsequence` → `category`) with Python `Decimal` AST/lexical verification, and isolates Web `ReCaptchaEnterpriseProvider` from MV3 `CustomProvider` App Check (`0` remote script URLs).
- **Poisoning-Resistant Two-Tier Firestore Cache (`firestore.rules` & `src/core/firestoreActuaryRepo.ts`)**: Combines an Admin-curated read-only public registry (`public_terms_audits/{compositeHash}`, `allow write: if false`) with strict UID-isolated per-user vaults (`users/{uid}/terms_audits/{compositeHash}`, `request.auth.uid == uid`), preventing anonymous First-Write Cache Poisoning.

---

## Quick Start & Verification

Requires **Node.js `>=18.20.0`** (verified on Node 18/20/22 LTS and Node 24 via `tsx`).

```bash
# 1. Install locked dependencies
npm ci

# 2. Optional for self-hosted cloud Gemini calls (`scripts/lint-guard.mjs` forbids committing `AIza` keys;
#    clean clones build offline with `webApp/extApp = null` unless `.env.local` is populated, while the live
#    site and GitHub Release `clearsight-mv3-extension.zip` ship pre-bound to the production Firebase project):
cp .env.example .env.local

# 3. Run secret/hygiene guard, strict TypeScript check, 41 unit tests, Web build & MV3 Extension package
npm run ci
```

### Load Chrome MV3 Extension Locally
1. Download `clearsight-mv3-extension.zip` from [Releases](https://github.com/huadeng408/clearsight/releases/latest) (or run `npm run ci` to build `dist-ext/`).
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → select `dist-ext/`.
3. Visit any subscription offer page — or open the hosted **[Zero-Setup Judge Kit](https://clearsight-hybrid-ai.web.app/judge-kit/)** (`teampulse_checkout.html`, `skyjet_checkout.html`, `checkout.html`) — and press `Alt+Shift+S` (or click the ClearSight toolbar icon) to open the Hybrid X-Ray Side Panel.

## Demo Video Music Attribution

```text
"Limit 70" Kevin MacLeod (incompetech.com)
Licensed under Creative Commons: By Attribution 4.0 License
http://creativecommons.org/licenses/by/4.0/
```

## License

Licensed under the [Apache License 2.0](LICENSE).

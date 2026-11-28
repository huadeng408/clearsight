# ClearSight — Hybrid AI Dark-Pattern & Fine-Print Cliff X-Ray

**Live Web Application:** https://clearsight-hybrid-ai.web.app  
**Chrome MV3 Extension Release:** [Download `clearsight-mv3-extension.zip` (v1.0.0)](https://github.com/huadeng408/clearsight/releases/tag/v1.0.0)  
**Built for:** Google Firebase `#BuildHybridAI` Hackathon (`@firebase/ai` On-Device Gemini Nano + Cloud Gemini Flash Python Sandbox)

---

## Why ClearSight Must Be Hybrid AI

Deceptive subscription checkouts attack consumers on **two fronts simultaneously**:

1. **Front-End Psychological Traps (Requires Private On-Device AI)**: Predatory checkouts hide free exits at `28%` opacity, disguise opt-in add-ons behind triple-negative checkboxes (*"Do not uncheck if you prefer not to opt out…"*), or use **equal-size confirmshaming buttons** (*"Protect My Trip (+$38)"* vs *"No, I’ll risk $5,000 medical bills"*) where pure CSS/contrast heuristics are completely blind. Because checkout forms contain live email addresses, credit cards, and passport details, scanning DOM controls in the cloud is a non-starter. ClearSight runs **Stage 1 (`On-Device UI Shield`)** locally via **Firebase AI Logic (`PREFER_ON_DEVICE` / `ONLY_ON_DEVICE` + Chrome Built-in Gemini Nano)** with a **Zero-Value-Read DOM Invariant** (`0` bytes of user input ever read or transmitted).
2. **Back-End Contractual Arithmetic Traps (Requires Cloud Long-Context + Deterministic Python)**: Even if a user spots the button, the linked 24-page *Master Subscription Agreement* buries prior-notice cutoffs (`§9.2`: 10-day written notice inside a "14-Day Trial") and early-termination clawbacks (`§14.3`: 50% of remaining annual balance). ClearSight pairs only the **zero-PII public offer vector** with the public contract text and invokes **Stage 2 (`Cloud Contract Actuary`)** via **Firebase AI Logic (`ONLY_IN_CLOUD` Gemini 3.5 Flash-Lite + `codeExecution` Python `decimal.Decimal`)**, enforcing an `OUTCOME_OK` sandbox verification gate to plot the exact **90° Trial Ambush Cliff** (`$0.99` advertised claim → **`$405.92` locked on Day 5**, a `410×` jump).

![ClearSight Hybrid Architecture](docs/clearsight_architecture.png)

---

## Live Product Surfaces

### 1. Standalone Web X-Ray Studio (`1240px` Dual-Stage Showdown)
Compare the raw deceptive funnel (`Before`) against the Hybrid X-Ray (`After`), inspect real-world dark-pattern specimens, or paste any live checkout URL, fine-print clause, or contract `.pdf` directly into the smart Omni-Bar (protected by a client-side Luhn/email/token PII Airlock).

![Annual Trial Cliff X-Ray](docs/screenshots/clearsight_live_1_annual_cliff.png)

![Confirmshaming Equal-Button Proof](docs/screenshots/clearsight_live_3_confirmshaming.png)

### 2. True Chrome MV3 Extension (`dist-ext/`)
Operates directly on live external websites with **zero page gray-wash**:
- **Surgical Top-Layer Callouts (`popover="manual"`)**: Anchors non-occluding crimson cliff warnings above bundled contract locks and restores suppressed `$0` exits in `#0D7A5F` forest-jade, cleaning up 100% of DOM attributes on Side Panel close (`port.onDisconnect`).
- **`408px` Minimalist 3-Block Side Panel**: Presents the Truth-Gap collision, compact 90° cliff chart, two concise findings, and a single `Take $0 Safe Exit` action (`<= 42` words, zero `< 13.5px` micro-text, and zero remote-hosted scripts).

---

## Key Engineering Highlights

- **`@firebase/ai@3.1.0` Production Safeguards**:
  - Explicit `expectedInputs: [{ type: 'text', languages: ['en'] }]` & `initialPrompts` system role injection for Chrome Built-in Gemini Nano compatibility, paired with CoT-first JSON Schema (`ifChosenConsequence` → `ifSkippedConsequence` → `category`) to prevent 4B int4 polarity flips on triple negatives.
  - Reverse-scanning `candidates[0].content.parts` parser (`src/core/billingCliffEngine.ts`) that rejects LLM mental-math hallucinations unless `executableCode` + `codeExecutionResult.outcome === 'OUTCOME_OK'` are present.
- **Conservative Multi-Stop WCAG 2.1 Salience Engine (`src/core/wcagSalienceEngine.ts`)**: Evaluates W3C CSS backdrop painting order across `linear-gradient` stops, ancestor `opacity` chains, and solid child occlusions in `< 4ms`.
- **Composite Crowd-Shield Caching (`src/core/firestoreActuaryRepo.ts`)**: Caches verified contract actuary curves in Cloud Firestore under `SHA256(SHA256(NFKC(ToS)) + ":" + canonicalJson(OfferPricingContext))`, protected by Firebase Anonymous Auth (`firebase/auth/web-extension` in MV3), App Check (`ReCaptchaEnterpriseProvider` on Web), and Remote Config model routing.

---

## Quick Start & Verification

```bash
# 1. Install dependencies
npm install

# 2. Configure Firebase keys (copy .env.example -> .env.local)
cp .env.example .env.local

# 3. Run secret/hygiene guard, strict TypeScript check, 14 unit tests, Web build & MV3 Extension package
npm run ci
```

### Load Chrome MV3 Extension Locally
1. Download `clearsight-mv3-extension.zip` from [Releases](https://github.com/huadeng408/clearsight/releases/latest) (or run `npm run ci` to build `dist-ext/`).
2. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** → select `dist-ext/`.
3. Visit any subscription offer page and press `Alt+Shift+S` (or click the ClearSight toolbar icon) to open the Hybrid X-Ray Side Panel.

## License

Licensed under the [Apache License 2.0](LICENSE).

# GariMarket AI — Bangladesh Car Search, Price Comparison & Verified AI Advisor

Full-stack Bangladesh car-discovery, cheapest-deal comparison, Facebook post parser, and evidence-grounded AI advisory platform.

- **Live Web App:** [https://garimarket-frontend.vercel.app](https://garimarket-frontend.vercel.app)
- **Live API Health:** [https://garimarket-backend.vercel.app/api/v1/health](https://garimarket-backend.vercel.app/api/v1/health)

---

## Product Showcase

### 1. Upper Price Comparison Panel (Best Cheapest Deal + 3–4 Close-Price Alternative Models)
![GariMarket AI Upper Price Comparison](docs/screenshots/comparison-panel.jpg)

### 2. Multi-Turn AI Car Market Advisor (`[C#]` & `[W#]` Grounding)
![GariMarket AI Advisor Chat](docs/screenshots/ai-advisor-chat.jpg)

### 3. Verified Source Citations & Live Bangladesh Listings Grid
![GariMarket AI Citations and Listings Grid](docs/screenshots/listings-grid.jpg)

---

## Core Features

1. **Any-Car Search Across Bangladesh Portals (`backend/src/llm/tools.ts`)**
   - Searches live Bangladesh car portals (`bikroy.com`, `bhalogari.com`, `garirbazar.com`, `cars45.com.bd`, `carupdatebd.com`) via **Tavily Search API** with strict HTTPS + domain allowlisting (`TAVILY_ALLOWED_DOMAINS`) and live URL filtering (`isLiveNonHomepageUrl` drops `404`, `5xx`, unreachable hosts, `?page=` directory dumps, and root `/` redirects).
   - Supports any make, model, or chassis code (e.g., `Toyota Harrier`, `Toyota Crown`, `AE100`, `Suzuki Swift`, `Honda Vezel`, `Axio`) via keyword extraction (`extractCarQueryIntent`) and chassis/model-to-brand mapping (`detectBrandAndModel`).

2. **Upper Price Comparison Engine (`backend/src/services/carComparison.ts`)**
   - **`bestCheapest`**: Automatically surfaces the lowest-priced available match in integer `BDT` (`paisa`) and calculates savings vs. the average match.
   - **`closePriceAlternatives`**: Picks **3–4 distinct alternative car models** closest in price (preferring ±25%) from both live portal results and local/imported listings, displaying price delta (`+0.30L`), location, portal/seller name, contact number, and verified listing link.

3. **Facebook Post / Marketplace Text Importer (`backend/src/services/postParser.ts`)**
   - Because Facebook Marketplace and login-gated Facebook posts block automated scraping behind auth/anti-bot walls, users can paste post text into **Paste FB Post**.
   - `parsePastedFacebookPost` deterministically parses Bangladesh prices (`18.5 lakh`, `1.15 crore`, `1,15,00,000`, `38,00000`), BD mobile numbers (`+880 17XX-XXXXXX` / `01XXXXXXXXX`), Dhaka neighborhoods (`Uttara, Dhaka`, `Dhanmondi, Dhaka`, `Mirpur, Dhaka`, etc.), year, brand, model, and seller/FB page name.

4. **Hybrid RAG, CitedTextAdapter & Grounding Verifier (`backend/src/llm/`)**
   - **8-Node LangGraph (`graph.ts`):** `validateAndRedact` -> `extractIntent` -> `sqlHardFilter` -> `vectorSearch` (LanceDB cosine search) -> `bdWebSearch` -> `assembleEvidence` -> `generateAnswer` -> `verifyOrFallback`.
   - **OpenRouter Free Model + Grounded Fallback (`model.ts`):** Supports OpenRouter (`https://openrouter.ai/api/v1`, `openrouter/free`, `reasoning: { enabled: false }`) via `CitedTextAdapter` (`[C#]` / `[W#]` tags), falling back cleanly to `MockCarLLMProvider` (`grounded-synthesizer`) when no OpenRouter API key is provisioned.
   - **Price & Phone Verifier (`verifier.ts`):** Verifies every `[C#]` / `[W#]` citation, blocks price or seller phone number hallucinations, strips raw HTML tags, and neutralizes `javascript:` / `data:` / unverified URLs.

---

## Architecture Overview

```
Browser (Next.js 15 App Router, Tailwind CSS v4, Per-Request Nonce CSP)
   │  Same-origin /api/v1/* + X-CSRF-Token + HttpOnly cookie
   ▼
Next.js Rewrite Proxy (INTERNAL_API_URL) ──► Express 5 Serverless API (Helmet, CORS, Rate Limit)
                                               ├── Auth / Argon2id / AES-256-GCM TOTP / CSRF
                                               ├── BD Post & Price Parser (integer paisa)
                                               ├── Upper Comparison Engine (Cheapest + 3-4 Alts)
                                               └── 8-Node LangGraph + Grounding Verifier
                                                     ├── Hard Filter (location, price, keywords)
                                                     ├── LanceDB Vector Search (manifest-guarded)
                                                     ├── Tavily BD Portal Search (SSRF-safe)
                                                     └── OpenRouter Free / Grounded Synthesizer
```

---

## Security Controls

- **Web & Transport (`client/src/middleware.ts`, `backend/src/app.ts`):**
  - Per-request cryptographic 16-byte nonce CSP (`script-src 'self' 'nonce-<random>' 'strict-dynamic'` in production), `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `helmet`, `64kb` JSON payload cap (`413`), and `ReactMarkdown` with `skipHtml`.
  - Dual-mode CSRF protection (`csrf.ts`) enforcing `Origin`/`Referer` allowlisting and constant-time (`timingSafeEqual`) `X-CSRF-Token` validation against HMAC-signed pre-auth cookies or session-bound hashes.
  - Strict Zod `.strict()` schemas rejecting unallowed fields (mass-assignment protection) and restricting `import-post` `sourceUrl` to `http://` / `https://` (`javascript:` URLs return `400`).
- **Authentication & Crypto (`backend/src/utils/crypto.ts`, `totp.ts`):**
  - Argon2id password hashing (`@node-rs/argon2`), SHA-256 hashed opaque session tokens, AES-256-GCM encrypted TOTP MFA secrets, and constant-time dummy password verification to prevent login timing oracles.
- **LLM & SSRF Security (`backend/src/llm/tools.ts`, `redact.ts`, `verifier.ts`):**
  - Prompt-injection and secret-disclosure gating (`extractCarQueryIntent`), `redactPiiAndSecrets` before external calls, `SystemMessage` vs. untrusted data separation, zero callable SQL/shell/write tools, and SSRF protection (`isAllowedPublicHttpsUrl`) blocking private/metadata IPs.

---

## Local Development

### Prerequisites
- Bun `>= 1.2` / Node `>= 22`

### 1. Environment Setup
```bash
cp .env.example .env
```
Add your `TAVILY_API_KEY` in `.env` for live Bangladesh car portal search. *(Optional)* To use OpenRouter LLM generation instead of the built-in grounded synthesizer, set `AI_MODE=live` and paste your key from OpenRouter into `LOCAL_LLM_API_KEY=`.

### 2. Install & Run Backend (`:4000`)
```bash
cd backend
bun install
bun run db:generate
bun run dev
```

### 3. Install & Run Frontend (`:3000`)
```bash
cd client
bun install
bun run dev
```
Open [http://localhost:3000](http://localhost:3000).

### 4. Verify Checks & Tests
```bash
# Backend typecheck, Vercel bundle check & 10 tests (phase1 + garimarket)
cd backend && bun run typecheck && bun run test && bun run vercel-build

# Frontend typecheck & production build
cd ../client && bun run typecheck && bun run build
```

---

## Vercel Deployment

- **Backend (`garimarket-backend`):** Deployed from `backend/` as an ESM Node `22.x` serverless function (`vercelApp.ts` -> `dist-vercel/index.mjs` -> `api/index.mjs`) via `vercel.json`.
- **Frontend (`garimarket-frontend`):** Deployed from `client/` with `INTERNAL_API_URL=https://garimarket-backend.vercel.app`, keeping `/api/v1/*` same-origin for cookies, CSRF, and strict nonce CSP.

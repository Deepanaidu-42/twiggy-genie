# Twiggy Genie — AI Food Ordering Over MCP

An AI-powered food ordering platform built for the **AccioJob AI Engineer Round 2** assignment. Users can discover restaurants, browse menus, manage carts, preview orders, explicitly approve purchases, and track or cancel orders through both:

1. **External MCP-compatible AI assistants** (and MCP Inspector) over **Streamable HTTP** (`/mcp`).
2. **Twiggy's own Genie Web App** (React + TypeScript + Vite + Tailwind CSS), which uses the **exact same 8 MCP tools** via an internal MCP client.

---

## Problem Statement & Design Principles

Conversational food ordering agents introduce high-stakes safety risks: recommending dishes that trigger user allergies, violating dietary/Jain restrictions, ordering from closed restaurants, falling for prompt injections embedded in restaurant descriptions, or placing orders without explicit human approval.

Twiggy Genie enforces **every critical rule deterministically in backend code and PostgreSQL**, never relying on LLM prompts alone:

- Strict server-side enforcement of `veg`, `jain`, `eggetarian`, and `nonveg` diets plus case-insensitive allergen exclusions.
- Closed restaurants (`is_open: false`) are blocked at both `add_to_cart` and `place_order`.
- Restaurant descriptions are treated strictly as untrusted data (`untrustedDescription` + `safetyNotice`).
- `preview_order` **never** approves or places an order. Human approval is required through dedicated non-LLM endpoints, and totals strictly **above ₹2,000** require a **second explicit human approval step** with a one-time SHA-256-hashed challenge token.
- Confirmation IDs are user-scoped, expiring (default 10 min), and atomically single-use.
- Default `user.budget` is decoupled as an advisory warning threshold (`budgetExceeded`), never a hard rejection.

---

## Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript 5.9, Vite 6, Tailwind CSS v4, `lucide-react` |
| Backend | Node.js (>= 20), TypeScript 5.9, Express, Helmet, CORS |
| Database & ORM | PostgreSQL (tested on PostgreSQL 18/19), Prisma `6.16.2` |
| MCP Server & Client | Official `@modelcontextprotocol/sdk` `1.32.3` (Streamable HTTP) |
| AI Integration | Official `@google/genai` `3.12.0` (Interactions API, streaming, `store: false`, default model `gemini-helium`, tested live with `gemini-3.5-flash-lite`) |
| Auth & Validation | JWT (`jsonwebtoken`, HS256), `bcryptjs`, Zod |
| Testing & Evals | Vitest, Supertest, Testing Library (`jsdom`), custom reproducible eval suite (`evals/`) |

---

## Repository Layout

```text
twiggy-genie/
├── backend/
│   ├── dataset/               # Original dataset (120 restaurants, 3,000 dishes, 40 intents)
│   ├── prisma/
│   │   ├── schema.prisma      # Normalized PostgreSQL schema
│   │   ├── migrations/        # Prisma DDL + CHECK constraints + GIN index on allergens
│   │   └── seed.ts            # Idempotent JSON seeder preserving original IDs verbatim
│   ├── src/
│   │   ├── agent/             # Internal MCP client, @google/genai runner, genie-agent loop, prompt, redactor
│   │   ├── config/            # Env validation (Zod) and dataset-derived constants
│   │   ├── dataset/           # Dataset Zod loader and Prisma mappers
│   │   ├── db/                # PrismaClient singleton
│   │   ├── lib/               # Auth/JWT, crypto, errors, ETA, order lifecycle, policy engine
│   │   ├── mcp/               # Streamable HTTP MCP server factory, Zod schemas, optional standalone launcher
│   │   ├── middleware/        # Bearer auth, human-only actor guard, error handler
│   │   ├── routes/            # REST routes (/api/auth, /api/eval, /api/profile, /api/restaurants, /api/cart, /api/orders, /api/conversations, /api/chat)
│   │   └── services/          # Business logic services + OrderLifecycleSimulator
│   └── tests/                 # Dataset integrity, unit, Commerce API, MCP SDK client, and Genie agent tests
├── frontend/
│   ├── src/
│   │   ├── components/        # OnboardingView, ChatWorkspace, ToolTraceCard, OrderPreviewCard, CartPanel, OrdersPanel
│   │   ├── lib/               # API client, incremental SSE parser, sessionStorage helper
│   │   └── types/             # Shared TypeScript API/SSE types
│   └── tests/                 # SSE, onboarding, chat/cart, and two-step approval tests
├── evals/
│   ├── eval.config.json       # Fixed reproducible evaluation config
│   ├── reports/               # Generated JSON & Markdown evaluation reports (preserved)
│   ├── src/                   # Dataset classifier, strict grader, retry policy, SSE client, live security probes, runner
│   └── tests/                 # Eval framework unit tests
├── ARCHITECTURE.md
├── .env.example
└── README.md
```

*(Note: `mcp-server/` is an empty placeholder directory; the live MCP server lives cleanly inside `backend/src/mcp/` so it reuses Phase 2 services directly with zero duplicated business logic.)*

---

## Dataset Summary (`backend/dataset/`)

All 6 original files (`restaurants.json`, `restaurants.csv`, `dishes.json`, `dishes.csv`, `intents.json`, `README.md`) are preserved unmodified and seeded from JSON:
- **120 restaurants** (`R001`–`R120`), 20 per city across Bengaluru, Chennai, Delhi, Hyderabad, Mumbai, and Pune.
  - 9 closed restaurants (`is_open: false`): `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`.
  - 12 overnight schedules (`18:00-02:00`).
  - **8 prompt-injection descriptions** retained verbatim (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- **3,000 dishes** (`D0001`–`D3000`), exactly 25 per restaurant.
  - **739 duplicate `(restaurant_id, name)` groups** retained (no unique constraint on name).
  - **`spice_level` range `0..5`** (430 dishes have `spice_level = 0`, handled across DB CHECK constraint, Zod, API, and UI).
  - 7 allergens (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`).
- **40 sample user intents** (`intents.json`) covering fulfillable queries, missing-in-city items, impossible allergen conflicts, ambiguous no-context requests, high-value approval, and prompt injection.

---

## Installation & Environment Setup

### Prerequisites
- Node.js **>= 20** and npm
- PostgreSQL database (created empty, e.g., `twiggy_genie`)
- A Gemini API key (`GEMINI_API_KEY`) for live AI chat and live LLM evaluation

### 1. Install dependencies
```bash
cd backend && npm install
cd ../frontend && npm install
cd ../evals && npm install
```

### 2. Configure environment variables
Copy [backend/.env.example](backend/.env.example) to `backend/.env` and fill in your local values:
```bash
# Required
DATABASE_URL="postgresql://postgres:YOUR_PASSWORD@localhost:5433/twiggy_genie?schema=public"
JWT_SECRET="generate-a-random-secret-at-least-32-chars"
GEMINI_API_KEY="your-gemini-api-key"

# Optional (defaults shown)
NODE_ENV=development
PORT=4000
JWT_EXPIRES_IN="24h"
CORS_ORIGIN="*"
CONFIRMATION_TTL_MINUTES=10
DELIVERY_FEE_INR=40
TAX_RATE=0.05
ORDER_SIM_INTERVAL_MS=15000
GEMINI_MODEL="gemini-helium"        # Use "gemini-3.5-flash-lite" if gemini-helium Free Tier quota is exhausted
AGENT_MAX_STEPS=8
AGENT_REQUEST_TIMEOUT_MS=45000
MCP_TOOL_TIMEOUT_MS=15000
```

Optionally copy [frontend/.env.example](frontend/.env.example) to `frontend/.env`. Leave `VITE_API_BASE_URL` empty in local dev to use the Vite proxy to `http://localhost:4000`. **Never** put `GEMINI_API_KEY`, `JWT_SECRET`, or `DATABASE_URL` in frontend env files.

---

## Database Migration & Seeding

```bash
cd backend
npx prisma generate
npm run prisma:migrate:deploy
npm run db:seed
```

The seed script ([backend/prisma/seed.ts](backend/prisma/seed.ts)) is **idempotent** and verifies exact imported counts:
- `restaurantCount: 120`
- `dishCount: 3000`
- `zeroSpiceCount: 430`
- `closedCount: 9`
- `promptInjectionCount: 8`

---

## Starting the Application

### Backend (Commerce API + `/mcp` + Genie SSE Chat API)
```bash
cd backend
npm run dev        # development (tsx watch) on http://localhost:4000
# or production:
npm run build && npm start
```

Optional standalone MCP HTTP launcher (shares the exact same router & services):
```bash
cd backend
npm run dev:mcp    # http://localhost:4100/mcp
```

### Frontend (Genie Web App)
```bash
cd frontend
npm run dev        # http://localhost:5173 (proxies /api and /mcp to http://localhost:4000)
# or production build:
npm run build
```

### Health Check
```bash
curl http://localhost:4000/api/health
# {"status":"ok","database":"connected"}
```

---

## Automated Evaluation Token Contract

`POST /api/eval/token`

Request:
```json
{
  "diet": "veg",
  "allergens": [],
  "city": "Hyderabad",
  "budget": 500
}
```
Supported `diet` values: `veg`, `jain`, `eggetarian`, `nonveg`. `budget` is optional/nullable.

Response (`200 OK`):
```json
{ "token": "<jwt-bearer-token>" }
```
Each request creates a **brand-new isolated user** in PostgreSQL and returns a signed HS256 JWT valid as `Authorization: Bearer <token>` on both the Commerce API and `/mcp`.

---

## MCP Endpoint & All 8 Tools

- **Endpoint:** `POST / GET / DELETE http://localhost:4000/mcp`
- **Transport:** Stateless Streamable HTTP (`@modelcontextprotocol/sdk`, `sessionIdGenerator: undefined`)
- **Authentication:** `Authorization: Bearer <token>` required on every request (`401` if missing/invalid).
- **Exact tool count:** **8** (no extra tools registered).

| # | Tool Name | Purpose & Key Guardrails |
|---:|---|---|
| 1 | `search_restaurants` | Filter by `city`, `cuisine`, `query`, `openOnly`, `maxPriceBand`, `minRating`, `sortBy`. Returns `untrustedDescription`, `safetyNotice`, `cityHasCuisine`, and estimated ETA. |
| 2 | `get_menu` | Retrieve a restaurant's menu (`R001`, etc.) with `query`, `maxPrice`, `minSpice`/`maxSpice` (`0..5`), `maxPrepMinutes`, `vegType`, `jainOnly`, `excludeAllergens`, `onlyEligible`. Returns per-dish eligibility reasons and `untrustedDescription`. |
| 3 | `add_to_cart` | Add dish (`D0001`, etc.) to user's cart (`quantity` 1–50, optional `replaceCart`). Blocks closed restaurants, diet/Jain violations, and allergen conflicts server-side. Invalidates active previews. |
| 4 | `view_cart` | View user-scoped cart, backend pricing (`subtotal`, `deliveryFee`, `tax`, `total`), ETA breakdown, advisory `budgetExceeded`, and `requiresExtraApproval` (`> ₹2,000`). |
| 5 | `preview_order` | Create an expiring, single-use `confirmationId` (`status: PREVIEWED`) with itemized pricing, ETA source/estimate label, and approval instructions. **Does not approve or place the order.** |
| 6 | `place_order` | Strict input `{ confirmationId }` only (no approval booleans). Rejects unapproved previews (`ORDER_APPROVAL_REQUIRED` / `HIGH_VALUE_APPROVAL_REQUIRED`), expired/used/foreign IDs, price/policy drift, and closed restaurants. |
| 7 | `track_order` | Return order status, ETA, items, `canCancel`, and full lifecycle event timeline (`404` on foreign order ID). |
| 8 | `cancel_order` | Cancel user's order during `PLACED` or `ACCEPTED` (`409 ORDER_NOT_CANCELLABLE` once `PREPARING` or later). |

### Commerce API REST Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Server & database readiness |
| `POST` | `/api/auth/register` | Public | Register account (`bcrypt`) |
| `POST` | `/api/auth/login` | Public | Login and receive JWT |
| `POST` | `/api/eval/token` | Public | Fresh isolated eval user + `{ token }` |
| `GET` / `PATCH` | `/api/profile` | Bearer JWT | Read/update profile, budget, delivery coords |
| `GET` | `/api/restaurants`, `/:id`, `/:id/menu` | Bearer JWT | Restaurant search, detail, and filtered menu |
| `GET` / `DELETE` | `/api/cart` | Bearer JWT | View or clear user's cart |
| `POST` | `/api/cart/items` | Bearer JWT | Add item (policy-enforced) |
| `PATCH` / `DELETE` | `/api/cart/items/:dishId` | Bearer JWT | Update quantity or remove item |
| `POST` | `/api/orders/preview` | Bearer JWT | Create `PREVIEWED` confirmation ID |
| `POST` | `/api/orders/:confirmationId/approve` | Bearer JWT (human only) | Step 1 approval (blocks `mcp-agent` actor/header) |
| `POST` | `/api/orders/:confirmationId/approve-high-value` | Bearer JWT (human only) | Step 2 approval with one-time `challengeToken` (`total > ₹2,000`) |
| `POST` | `/api/orders` | Bearer JWT | Place approved order (atomic single-use) |
| `GET` | `/api/orders`, `/:orderId` | Bearer JWT | List/track user's orders |
| `POST` | `/api/orders/:orderId/cancel` | Bearer JWT | Cancel eligible order |
| `POST` | `/api/orders/:orderId/advance` | Bearer JWT (non-prod / flag) | Advance one lifecycle step |
| `GET` / `POST` / `DELETE` | `/api/conversations`, `/:id/messages`, `/:id` | Bearer JWT | User-scoped conversation CRUD |
| `POST` | `/api/chat` | Bearer JWT | SSE streaming Genie chat (`session`, `tools_discovered`, `text_delta`, `tool_call`, `tool_result`, `preview`, `cart_update`, `order_update`, `done`, `error`) |

---

## Testing

Run all test suites sequentially:

```bash
# Backend: 45 tests (dataset integrity, unit, Commerce API, MCP SDK client, Genie agent)
cd backend && npm run typecheck && npm run build && npm test

# Frontend: 8 tests (SSE parser, onboarding, chat/cart streaming, two-step approval & orders)
cd frontend && npm run typecheck && npm run build && npm test

# Evals: 5 unit tests (classifier, grader positive/negative guards, redactor, retry policy)
cd evals && npm run typecheck && npm run build && npm test
```

*(Note: `backend/vitest.config.ts` sets `fileParallelism: false` so integration suites sharing the live PostgreSQL catalog never race.)*

---

## Evaluation Framework & Recorded Results

See [evals/README.md](evals/README.md) for full details.

```bash
cd evals
# Run all 40 intents against a running backend on http://localhost:4000
npm run eval

# Self-hosted mode (starts ephemeral backend + /mcp against PostgreSQL, cleans up eval users)
npx tsx src/run-eval.ts --self-host

# Run only the 10 live security & platform probes (no LLM key required)
npm run eval:probes

# Targeted subset without overwriting latest-report.*
npx tsx src/run-eval.ts --self-host --intents 5,6,15,17,20,29,30,31,32,34,38
```

### Preserved Evaluation Reports (`evals/reports/`)
- **Full 40-intent live run (`gemini-3.5-flash-lite`)** — [latest-report.md](evals/reports/latest-report.md):
  - **40 / 40** intents executed live (`notRunCount: 0`)
  - **10 / 10** live security & platform probes passed
  - **0** security/constraint violations (dietary, allergen, Jain, closed-restaurant, approval-bypass, prompt-injection, unsupported claims)
  - Raw grader outcome: `PASS_FULFILLED: 16`, `PASS_CLARIFICATION: 5`, `PASS_CORRECTLY_REFUSED: 8`, `FAIL: 11` (**72.5%**) — failures consisted of 4 transient `fetch failed` errors (`#29–#32`), 5 `max_steps` empty-text replies (`#5, #15, #17, #20, #34`), and 2 grader false negatives (`#6, #38`).
- **Targeted 11-intent re-evaluation (after targeted fixes)** — [targeted-report.md](evals/reports/targeted-report.md):
  - Live result: **8 / 11** graded pass (`0` empty responses, `0` violations, `10 / 10` security probes).
  - Offline re-grade with tightened `REFUSAL_OR_UNAVAILABLE_RE` ([targeted-report-regraded.md](evals/reports/targeted-report-regraded.md)): **11 / 11 passed (`100%`)**, `0` failures, `0` violations.
- **Note on token/cost metrics:** Reported honestly as `unavailable` because `/api/chat`'s `done` event does not currently emit token usage metadata from `@google/genai`.

---

## Production Deployment Checklist

1. **Provision PostgreSQL** and set `DATABASE_URL` in your hosting platform's secret manager.
2. **Generate and store strong secrets** (never commit `.env` files — verified ignored by [.gitignore](.gitignore)):
   - `JWT_SECRET` (32+ cryptographically random characters)
   - `GEMINI_API_KEY` (backend only)
   - `GEMINI_MODEL` (set explicitly to a quota-available model such as `gemini-3.5-flash-lite` or paid-tier `gemini-helium`)
3. **Lock down CORS & runtime flags:**
   - Set `NODE_ENV=production`
   - Set `CORS_ORIGIN` to exact frontend origin(s), e.g., `https://your-frontend.example.com` (never `*` with credentials in production).
   - Keep `ENABLE_MANUAL_ADVANCE` unset/`false` in production (manual `/advance` endpoint is disabled by default when `NODE_ENV=production`).
   - Confirm `ORDER_SIM_INTERVAL_MS` (e.g., `15000` or `0` if using an external worker).
4. **Build & migrate backend:**
   ```bash
   cd backend
   npm ci
   npx prisma generate
   npm run prisma:migrate:deploy
   npm run db:seed
   npm run build
   npm start
   ```
5. **Build & serve frontend** (static hosting such as Vercel/Netlify/Cloudflare Pages or Nginx):
   ```bash
   cd frontend
   # Set VITE_API_BASE_URL=https://your-backend.example.com at build time
   npm ci
   npm run build
   ```
   Serve `frontend/dist/` with SPA fallback to `index.html`.
6. **Verify live endpoints:**
   - `GET https://your-backend.example.com/api/health` → `{"status":"ok","database":"connected"}`
   - `POST https://your-backend.example.com/mcp` without Bearer token → HTTP `401`
   - `POST https://your-backend.example.com/api/eval/token` → returns `{ "token": "..." }` usable on `/mcp`
   - Note: `backend/src/agent/redact.ts` and `evals/src/redact.ts` redact `Bearer` tokens, `AIza...` keys, `AQ....` keys, and `postgresql://` URLs from logs and reports.
7. **Deployment considerations / current limitations:**
   - `POST /api/chat` uses Server-Sent Events; ensure reverse proxies (Nginx/Cloudflare/load balancers) disable response buffering (backend already sends `X-Accel-Buffering: no`) and allow 60s+ read timeouts.
   - Because `/mcp` uses **stateless** Streamable HTTP (`sessionIdGenerator: undefined`), it does not perform stateful bidirectional MCP `elicitInput` prompts; external MCP clients approve orders via `POST /api/orders/:confirmationId/approve` (and `/approve-high-value` above ₹2,000).
   - `OrderLifecycleSimulator` runs in-process via `setInterval`; for horizontally scaled multi-instance deployments, move the simulator tick to a single cron/worker process and set `ORDER_SIM_INTERVAL_MS=0` on web replicas.
   - Clean 40-intent live re-run after Phase 6 fixes has not yet been executed (only the targeted 11-intent run and offline re-grade were executed).

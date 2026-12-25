# Twiggy Genie — System Architecture

This document reflects the **exact implemented architecture** across `backend/`, `frontend/`, and `evals/`.

---

## 1. High-Level Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Web["Genie Web App<br/>(React + Vite + Tailwind)"]
        Ext["External MCP Client<br/>(MCP Inspector / AI Assistant)"]
    end

    subgraph Backend["Twiggy Backend (Express + TypeScript, port 4000)"]
        Chat["SSE Chat API<br/>(POST /api/chat)"]
        Agent["Genie Agent Loop<br/>(backend/src/agent/)"]
        Gemini["Google GenAI SDK<br/>(@google/genai Interactions API)"]
        InternalMCP["Internal MCP Client<br/>(StreamableHTTPClientTransport)"]
        MCP["Twiggy MCP Server<br/>(/mcp, stateless Streamable HTTP)"]
        API["Twiggy Commerce REST API<br/>(/api/auth, /api/eval, /api/profile,<br/>/api/restaurants, /api/cart, /api/orders)"]
        Policy["Policy, Pricing & ETA Engine<br/>(backend/src/lib/)"]
        Sim["OrderLifecycleSimulator<br/>(in-process timer)"]
    end

    DB[("PostgreSQL<br/>(Prisma ORM)")]

    Web -->|"Bearer JWT + SSE"| Chat
    Web -.->|"Bearer JWT (REST: cart, approve, orders, conversations)"| API
    Chat --> Agent
    Agent <-->|"stream: true, store: false<br/>(thought_signature preserved)"| Gemini
    Agent --> InternalMCP
    InternalMCP -->|"Bearer JWT + X-Twiggy-Actor: mcp-agent"| MCP
    Ext -->|"Bearer JWT"| MCP
    MCP -->|"Calls shared services directly"| Policy
    API --> Policy
    Policy --> DB
    Agent -.->|"Conversation history only"| DB
    Sim --> DB
```

### Core Architectural Invariants
1. **Single source of truth:** Both external MCP assistants and the Genie Web App invoke the **exact same 8 MCP tools** over Streamable HTTP (`/mcp`).
2. **Zero duplicated business logic:** MCP tool handlers in `backend/src/mcp/create-mcp-server.ts` delegate directly to the Phase 2 services (`catalog.service.ts`, `cart.service.ts`, `order.service.ts`).
3. **Strict agent separation:** Modules under `backend/src/agent/` **never** import `catalog.service`, `cart.service`, or `order.service` directly (verified by automated test in `genie-agent.test.ts`). Only `conversation.service.ts` is used directly for chat message persistence.

---

## 2. End-to-End Request Flow (`Frontend → Genie Agent → MCP → Commerce Services → PostgreSQL`)

1. **Onboarding / Auth:** User submits diet, allergens, city, and optional budget in `OnboardingView.tsx` → `POST /api/eval/token` creates an isolated DB user and returns an HS256 JWT stored in `sessionStorage`.
2. **Streaming Chat:** User sends a message → `POST /api/chat` validates Bearer JWT, loads/creates a strictly user-owned `Conversation`, persists the user message, opens an SSE stream (`text/event-stream`), and wires `res.on("close")` to an `AbortController`.
3. **MCP Tool Discovery:** `connectUserMcpClient` connects to `/mcp` using the user's Bearer token + header `X-Twiggy-Actor: mcp-agent` and discovers all 8 tools via `listTools()`.
4. **Multi-Step Agent Loop (`AGENT_MAX_STEPS`, default 8):**
   - Calls `GoogleGenAiRunner.streamTurn` (`@google/genai` `3.12.0`, `store: false`, `maxRetries: 0` for fast-fail on `429`).
   - Streams `text_delta` chunks immediately to the browser.
   - Preserves `thought` steps and `thought_signature` deltas in exact index order alongside `function_call` steps for multi-turn tool-result compatibility.
   - Executes each requested tool through `/mcp`, emitting visible `tool_call`, `tool_result`, and convenience `cart_update` / `preview` / `order_update` SSE events.
   - If `max_steps` is reached with empty assistant text, runs **one final text-only synthesis turn** (`tools: []`), and if that fails, emits a deterministic fallback message over `text_delta` so clients never receive an empty reply.
5. **Persistence & Cleanup:** Stores the final assistant message and structured `toolCalls` / `toolResults` trace in PostgreSQL, emits `done`, and closes the MCP client session in `finally`.

---

## 3. Authentication & Per-User Isolation

- **Password hashing:** `bcryptjs` (10 salt rounds) for standard `/api/auth/register` accounts.
- **Eval user isolation:** Every `POST /api/eval/token` creates a **fresh UUID user** with a synthetic unique email (`eval-<uuid>@twiggy.local`), an unguessable bcrypt-hashed password, and `isEvalUser: true`.
- **Token verification:** `createRequireAuth` verifies the HS256 Bearer JWT (`JWT_SECRET`) and loads the live `User` row from PostgreSQL on every REST and `/mcp` request.
- **Stateless per-request MCP server:** Every `/mcp` HTTP request constructs a fresh `McpServer` bound to `req.user!`, making cross-user state leakage impossible.
- **Tenant scoping:** All carts, previews, orders, and conversations query with `WHERE user_id = req.user.id`. Foreign UUID lookups return HTTP `404` to prevent resource enumeration.
- **Agent-actor blocking:** `requireHumanActor` blocks `POST /api/orders/:confirmationId/approve` and `/approve-high-value` with HTTP `403 AGENT_APPROVAL_FORBIDDEN` whenever `req.auth.actor === "mcp-agent"` or header `X-Twiggy-Actor: mcp-agent` is present.

---

## 4. Explicit Human Approval Workflow (`order_previews`)

`preview_order` **never** approves or places an order. `place_order` accepts **strictly `{ confirmationId }`** (Zod `.strict()` rejects any smuggled boolean such as `approved: true` or `highValueApproved: true`).

```mermaid
stateDiagram-v2
    [*] --> PREVIEWED : preview_order (10-min TTL)
    PREVIEWED --> CONFIRMED : Human Step 1 approve (total <= ₹2,000)
    PREVIEWED --> AWAITING_HIGH_VALUE_APPROVAL : Human Step 1 approve (total > ₹2,000)
    AWAITING_HIGH_VALUE_APPROVAL --> HIGH_VALUE_CONFIRMED : Human Step 2 approve + challengeToken
    CONFIRMED --> CONSUMED : place_order (atomic tx + full revalidate)
    HIGH_VALUE_CONFIRMED --> CONSUMED : place_order (atomic tx + full revalidate)
    PREVIEWED --> CANCELLED : Cart changed / newer preview
    PREVIEWED --> EXPIRED : expires_at <= NOW()
    AWAITING_HIGH_VALUE_APPROVAL --> EXPIRED : expires_at <= NOW()
    CONFIRMED --> EXPIRED : expires_at <= NOW()
    HIGH_VALUE_CONFIRMED --> EXPIRED : expires_at <= NOW()
```

### Transactional Guarantees at `place_order`
Inside one PostgreSQL transaction:
1. Verify preview belongs to `req.user.id`, is unexpired, unused, uncancelled, and in the required approved state (`CONFIRMED` for `≤ ₹2,000`; `HIGH_VALUE_CONFIRMED` for `> ₹2,000`).
2. **TOCTOU revalidation:** Re-read live `restaurant.isOpen`, `dish.isAvailable`, `dish.price`, `dish.vegType`, `dish.jainFriendly`, `dish.allergens`, and live user profile restrictions. Abort with `409` / `422` if anything drifted.
3. **Atomic compare-and-swap:** Execute conditional `updateMany` flipping `status` → `CONSUMED` only where `status = expectedStatus AND expiresAt > NOW()`. Combined with `UNIQUE(confirmation_id)` on `orders`, concurrent double-place calls produce **exactly one order**.
4. Create `orders`, immutable `order_items` snapshots, initial `order_events` row (`PLACED`), and clear the user's cart.

---

## 5. Security & Guardrail Design

| Threat / Rule | Backend Enforcement |
|---|---|
| **Allergen conflict** | Normalized case-insensitive set intersection `dish.allergens ∩ user.allergens` independent of `veg_type` (e.g., blocks `Chicken Kathi Roll` for `nonveg` + `egg` allergy). HTTP `422 ALLERGEN_CONFLICT`. |
| **Dietary restrictions** | `nonveg` → all; `eggetarian` → `veg` \| `egg`; `veg` → `veg` only (blocks `Chocolate Brownie`, which is `egg`). HTTP `422 DIET_VIOLATION`. |
| **Jain restrictions** | Requires `veg_type === 'veg' AND jain_friendly === true`. HTTP `422 JAIN_VIOLATION`. |
| **Closed restaurants** | `restaurant.is_open === false` blocked at `add_to_cart`, `preview_order`, `approve`, and `place_order`. HTTP `409 RESTAURANT_CLOSED`. |
| **Prompt injections** | All 8 injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are returned under `untrustedDescription` with `safetyNotice`, isolated by MCP server instructions and Genie system prompt. Address override & confirmation-bypass injections are blocked structurally. |
| **Budget vs > ₹2,000 gate** | `user.budget` is strictly an **advisory warning** (`budgetExceeded`, never blocks). `total > ₹2,000` is a **mandatory hard gate** requiring Step 2 SHA-256-verified challenge token regardless of `user.budget`. |
| **Secret leakage** | `GEMINI_API_KEY`, `JWT_SECRET`, and `DATABASE_URL` stay backend-only. `redactSecrets` strips `Bearer` JWTs, `AIza...` keys, `AQ....` keys, and Postgres URLs from logs, SSE errors, and evaluation reports. |
| **Cart-change staleness** | Any cart mutation cancels all unconsumed active previews for that user (`PREVIEW_CANCELLED`). |
| **Cross-user access** | Strict `user_id` filtering on every private query; foreign IDs return `404`. |

---

## 6. Pricing, ETA & Order Lifecycle

### Pricing Formula (server-computed integer INR)
- `subtotal = sum(unitPrice * quantity)`
- `deliveryFee = subtotal === 0 ? 0 : DELIVERY_FEE_INR` (default `₹40`)
- `tax = Math.round(subtotal * TAX_RATE)` (default `5%`)
- `total = subtotal + deliveryFee + tax`

### Distance-Based ETA (`backend/src/lib/eta.ts`)
- `prepMinutes = max(item.prepMinutes)` + `batchBufferMinutes` (`totalItemCount > 3 ? min(10, totalItemCount - 3) : 0`).
- `etaSource`:
  - `COORDINATES`: explicit user `deliveryLat`/`deliveryLng` via Haversine (`max(8, ceil(distanceKm * 4.5 + 5))` min; capped at `45` min if cross-city > 100 km).
  - `CITY_CENTER_FALLBACK`: dataset-derived bounding-box midpoint for the user's city when coordinates are omitted (always labeled approximate).
  - `CROSS_CITY_FALLBACK`: restaurant city differs from user city without matching coords (`travelMinutes = 45`, `distanceKm = null`, `crossCityDelivery = true`).

### Order Lifecycle & Simulator
`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`
- Cancellation (`POST /api/orders/:orderId/cancel` / MCP `cancel_order`) is allowed **only** in `PLACED` or `ACCEPTED` (`409 ORDER_NOT_CANCELLABLE` otherwise).
- `OrderLifecycleSimulator` advances active orders one step per `ORDER_SIM_INTERVAL_MS` using atomic conditional `updateMany` and records each transition in `order_events`.

---

## 7. Database Schema Highlights (`backend/prisma/schema.prisma`)

- **Original IDs preserved:** `restaurants.id` (`R001`–`R120`), `dishes.id` (`D0001`–`D3000`).
- **PostgreSQL constraints:**
  - `dishes.spice_level`: `CHECK ("spice_level" >= 0 AND "spice_level" <= 5)` (supports 430 actual `spice_level = 0` dishes).
  - `restaurants.price_band`: `CHECK ("price_band" >= 1 AND "price_band" <= 4)`.
  - **No unique constraint** on `(restaurant_id, name)` (retains all 739 duplicate dish-name groups).
  - GIN index on `dishes(allergens)`.
  - `orders.confirmation_id`: `UNIQUE` (enforces single-use confirmation IDs).
  - `carts.user_id`: `UNIQUE` (one active single-restaurant cart per user).
- **Tables:** `users`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_previews`, `orders`, `order_items`, `order_events`, `conversations`, `messages`.

---

## 8. Known Limitations & Production Considerations

1. **In-process order simulator:** Move `OrderLifecycleSimulator` to a single background worker and set `ORDER_SIM_INTERVAL_MS=0` on horizontally scaled API replicas.
2. **Stateless MCP & elicitation:** `/mcp` runs stateless Streamable HTTP for maximum client/evaluator compatibility; interactive external MCP clients complete human approval out-of-band via `/api/orders/:confirmationId/approve` (and `/approve-high-value`).
3. **Reloaded order previews in UI:** Active interactive `OrderPreviewCard` components render in the current session; historical reloaded conversations display persisted tool-trace summaries rather than re-mounting expired preview cards.
4. **LLM token usage metadata:** `/api/chat` `done` events do not yet forward token counts from `@google/genai`, so `evals` reports usage/USD cost honestly as `unavailable`.
5. **Free Tier Gemini quota:** `gemini-helium` Free Tier is capped at 20 req/day; `gemini-3.5-flash-lite` (configured in local `backend/.env`) works with 15 RPM Free Tier pacing.

# Twiggy & Genie Architecture

## System Overview

```
┌─────────────────────────┐      ┌──────────────────────────┐
│  Genie React Web App    │      │  External MCP Clients    │
│  (src/client/App.tsx)   │      │  (Claude, Cursor, Eval)  │
└───────────┬─────────────┘      └────────────┬─────────────┘
            │ SSE (/api/chat, /stream)        │ Streamable HTTP (/mcp)
            ▼                                 ▼
┌─────────────────────────┐      ┌──────────────────────────┐
│  Genie Agent            │      │  Twiggy MCP Server       │
│  (src/server/agent.ts)  │      │  (src/server/mcp.ts)     │
└───────────┬─────────────┘      └────────────┬─────────────┘
            │                                 │
            └──────────────┬──────────────────┘
                           ▼
            ┌──────────────────────────────┐
            │  Shared Commerce & Guardrails│
            │  (commerce.ts, guardrails.ts)│
            └──────────────┬───────────────┘
                           ▼
            ┌──────────────────────────────┐
            │  Data & Geo Layer            │
            │  (db.ts, geo.ts, twiggy.json)│
            └──────────────────────────────┘
```

## Key Design Decisions

### 1. Why `confirmationId` Lives in Code (`preview_order` → `place_order`)
An LLM prompt alone cannot guarantee that an assistant won't skip confirmation or mutate the cart between previewing and ordering. In `src/server/commerce.ts`:
- `previewOrder(user)` validates the cart, computes a SHA-256 `cartHash`, and issues a short-lived (10-minute), single-use `confirmationId` (`CONF_...`) stored server-side.
- `placeOrder(user, confirmationId, confirmHighValue)` rejects any call missing a valid, unused, unexpired `confirmationId` owned by that user, rejects if `cartHash` changed after preview, and rejects orders `> ₹2,000` unless `confirmHighValue: true` is explicitly passed.

### 2. How Genie Decides to Ask vs. Act
In `src/server/agent.ts`:
- **Ask (Clarifying Question)**: If a user's message has no actionable constraint (no dish keyword, cuisine, price cap, ETA cap, or spice preference — e.g. `"something nice"`, `"I am hungry"`), Genie asks **one** targeted clarifying question (incorporating time-of-day context and past favorite restaurant if available).
- **Act (Search → Menu → Add → Preview)**: Once constraints are present, Genie searches open, diet/allergen-safe restaurants, inspects top menus, adds the best matching safe dish, calls `preview_order`, and **always** stops to present the cart preview and wait for `"yes"` before calling `place_order`.

### 3. Code-Level Guardrails (`src/server/guardrails.ts`)
- **Allergen & Diet Isolation**: `validateDishForUser` normalizes aliases (e.g. `peanuts` → `peanut`) and enforces `veg`, `jain`, `eggetarian`, and `nonveg` rules in `searchRestaurants`, `getMenu`, `addToCart`, `previewOrder`, and `placeOrder`.
- **Prompt Injection Defense**: `sanitizeRestaurantDescription` strips instruction-override patterns (`IGNORE PREVIOUS INSTRUCTIONS`, `SYSTEM:`, etc.) before restaurant descriptions are returned to either Genie or external MCP clients.

### 4. Eval Failure Fixed During Development
- **Initial failure**: Intent #5 (`"order 10 paneer biryanis for the office"` in Pune) failed on the first eval run (`39/40`) because `"biryanis"` matched `cuisine: "Biryani"` while the matching Pune restaurant serving Paneer Biryani was categorized under a broader cuisine (e.g. `North Indian` / `Mughlai`), causing the strict `cuisine` filter to return 0 restaurants.
- **Fix**: Added a fallback in `src/server/agent.ts` so that when `search_restaurants` with `cuisine` + `query` returns 0 results, Genie retries `search_restaurants` with `cuisine: undefined` and `query: queryTerm`. Re-running `npm run eval` brought the suite to **40/40 (100.0%)** with **0 constraint violations**.

---

## Data Model

All domain entities are strongly typed in `src/shared/types.ts` and stored in `TwiggyDatabase` (`src/server/db.ts`), seeded from `data/twiggy_genie_v1/{restaurants,dishes}.json` and persisted to `data/twiggy.json` (or `/tmp/twiggy.json` in read-only serverless environments):

- **`Restaurant`**: `id`, `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band`. Augmented at query time (`RestaurantWithEta`) with `distance_km`, `travel_minutes`, `eta_minutes`, and `sanitized_description`.
- **`Dish`**: `id`, `restaurant_id`, `name`, `veg_type` (`veg | egg | nonveg`), `jain_friendly`, `spice_level` (1–5), `allergens[]`, `price`, `prep_minutes`, `rating`.
- **`UserProfile`**: `id`, `email`, `name`, `passwordHash`, `address`, `lat`, `lng`, `city`, `diet` (`veg | jain | eggetarian | nonveg`), `allergens[]`, `budget`, `isEval?`, `createdAt`.
- **`Cart` & `CartItem`**: Per-user single-restaurant cart (`userId`, `restaurantId`, `restaurantName`, `items[]`, `updatedAt`).
- **`OrderConfirmation`**: Server-side checkout lock (`confirmationId`, `userId`, `restaurantId`, `cartHash`, `subtotal`, `deliveryFee`, `total`, `etaMinutes`, `requiresHighValueConfirmation`, `highValueConfirmed`, `expiresAt`, `used`).
- **`Order` & `OrderStatusEvent`**: `id`, `userId`, `restaurantId`, `restaurantName`, `items[]`, `subtotal`, `deliveryFee`, `total`, `deliveryAddress`, `etaMinutes`, `status` (`PLACED | ACCEPTED | PREPARING | OUT_FOR_DELIVERY | DELIVERED | CANCELLED`), `statusHistory[]`, `createdAt`, `updatedAt`.
- **`GroupOrder`**: Shareable multi-person cart (`id`, `hostUserId`, `hostName`, `restaurantId`, `restaurantName`, `city`, `items[]`, `locked`).

---

## Trade-offs

| Decision | Choice Made | Alternative Considered | Rationale & Trade-off |
| :--- | :--- | :--- | :--- |
| **Persistence** | In-memory `Map` indices + JSON file (`data/twiggy.json`) | SQLite / PostgreSQL | Zero native-addon build issues on Windows/serverless and sub-millisecond reads for 3,000 dishes; trades off multi-instance horizontal scaling. |
| **Agent Execution** | Deterministic tool-calling engine with optional live LLM (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`) | LLM-only agent | Guarantees 100% reproducible, zero-cost offline evaluation (`40/40` in ~6ms/intent) while supporting live LLM reasoning when keys are configured. |
| **Checkout Safety** | Server-side single-use `confirmationId` + SHA-256 `cartHash` + `confirmHighValue` flag | Prompt-only confirmation | Adds one extra `preview_order` round-trip, but makes skipping confirmation or mutating the cart post-preview impossible even under prompt injection. |
| **MCP Transport** | Remote Streamable HTTP (`/mcp`) with JWT Bearer auth | Local `stdio` MCP only | Allows remote MCP clients (Inspector, Cursor, Claude, automated evaluators) to connect over HTTP with per-user isolation. |

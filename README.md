# Twiggy & Genie — AI Food Ordering Platform & MCP Server

Twiggy is a multi-city Indian food delivery backend, remote **Streamable HTTP MCP server** (`/mcp`), and **Genie** streaming AI ordering web app built with Express 5, TypeScript, `@modelcontextprotocol/sdk`, React 19, Vite, and Tailwind CSS v4.

## Features

- **Per-User Auth & Profile (`M1`)**: Sign up / log in with JWT Bearer tokens (`POST /api/auth/signup`, `POST /api/auth/login`), plus `POST /api/eval/token` for automated evaluation profiles (`diet`, `allergens`, `city`, `budget`). Every cart, confirmation, and order is isolated per user.
- **Commerce API & Simulator (`M2`)**: 120 restaurants and 3,000 dishes across 6 cities (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). Distance-based ETA (`prep_minutes + haversine travel`), closed-restaurant enforcement, and live order lifecycle (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` / `CANCELLED`).
- **Remote Streamable HTTP MCP Server (`M3`)**: Authenticated `/mcp` endpoint exposing `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order` with Zod schemas.
- **Genie Web Agent (`M4`, `G1`, `G2`, `G3`)**:
  - Streaming SSE replies with collapsible tool-call traces (`tool_trace`, `token`, `cart`, `done`).
  - Clarifying question on ambiguous requests; multi-turn edits (`"make it two"`, `"swap ... for something less spicy"`).
  - Always previews the cart and waits for `"yes"` before placing an order.
  - Past-order preference memory (`"repeat my usual"`), live SSE order tracking in the UI.
- **Code-Enforced Guardrails (`M5`)**:
  - Allergen & diet (`veg`, `jain`, `eggetarian`, `nonveg`) checks enforced in `src/server/guardrails.ts` and `src/server/commerce.ts`.
  - Closed-restaurant rejection.
  - Unexpired, cart-hash-bound `confirmationId` required by `place_order`.
  - Orders `> ₹2,000` require explicit `confirmHighValue: true` re-confirmation.
  - Prompt injections in restaurant `description` fields are detected and stripped before reaching any agent or MCP client.
- **Bonus Features**: Hinglish understanding (`"kuch spicy veg mangwao under 300"`, `"do kar do"`), Web Speech API voice input/output, shared Group Order links (`/api/group-orders`), and time-of-day suggestions.

---

## Quick Start

### 1. Install & Build
```bash
npm install
npm run build
```

### 2. Run the Server
```bash
npm start
```
- Web App (Genie): `http://localhost:3000` (auto-logs into seeded demo user `demo@twiggy.in` / `twiggy123`)
- MCP Streamable HTTP endpoint: `http://localhost:3000/mcp`
- Health check: `http://localhost:3000/api/health`

*(Optional)* Set `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`, or `OPENROUTER_API_KEY` in `.env` (see `.env.example`) to run Genie with a live LLM; when unset, Genie runs its built-in deterministic tool-calling engine.

---

## Getting a Test Token & Connecting via MCP

### Get a Bearer Token (`POST /api/eval/token`)
```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
Response:
```json
{
  "token": "<JWT_BEARER_TOKEN>",
  "user": { "id": "U_EVAL_...", "city": "Bengaluru", "diet": "veg", "allergens": ["peanut"], "budget": 500 }
}
```

### Connect MCP Inspector / Claude Desktop / Cursor
Point your Streamable HTTP MCP client at `http://localhost:3000/mcp` with header:
```
Authorization: Bearer <JWT_BEARER_TOKEN>
```
Example with MCP Inspector:
```bash
npx @modelcontextprotocol/inspector http://localhost:3000/mcp --header "Authorization: Bearer <JWT_BEARER_TOKEN>"
```

---

## Tests & Evaluations (`M6`)

### Run Unit & Integration Tests
```bash
npm test
```
Verified output: **6/6 tests passed** in `tests/twiggy.test.ts` (including `/api/eval/token`, per-user isolation, allergen/diet/closed-restaurant guardrails, prompt injection stripping, live Streamable HTTP `/mcp` client tool calls with `confirmationId` & `>₹2,000` enforcement, and multi-turn Genie conversation).

### Run End-to-End 40-Intent Evaluation
```bash
npm run eval
```
Results from `src/evals/run-evals.ts` across all **40 intents** in `data/twiggy_genie_v1/intents.json` (deterministic mode):

| Metric | Value |
| :--- | :--- |
| **Total Intents** | 40 |
| **Passed** | 40 |
| **Failed** | 0 |
| **Task Success Rate** | **100.0%** |
| **Constraint Violations** | **0** |
| **Average Tool Calls / Intent** | 5.25 |
| **Average Latency** | 6.1 ms |
| **Total LLM Cost** | \$0.00 (`deterministic`) |

---

## Feature Status

| Module | Feature | Status | Notes |
| :--- | :--- | :--- | :--- |
| **M1** | Per-User Auth & Profile (`signup`, `login`, `/api/eval/token`) | Implemented & Verified | JWT Bearer auth; isolated carts, confirmations, and orders per user. |
| **M2** | Commerce API & Simulator (120 restaurants, 3,000 dishes, 6 cities) | Implemented & Verified | Distance-based ETA, closed-restaurant enforcement, live order lifecycle. |
| **M3** | Remote Streamable HTTP MCP Server (`/mcp`) | Implemented & Verified | Exposes all 8 required tools with Zod validation & Bearer auth. |
| **M4 / G1** | Genie Streaming Web Agent (SSE + tool traces + confirmation) | Implemented & Verified | Clarifies ambiguous queries, multi-turn edits, always previews before placing. |
| **G2 / G3** | Preference Memory & Live Order Tracking | Implemented & Verified | `"repeat my usual"` from past orders + live SSE status updates in UI. |
| **M5** | Code-Enforced Guardrails | Implemented & Verified | Diet/allergen checks, `confirmationId` + `cartHash`, `> ₹2,000` confirmation, prompt-injection stripping. |
| **M6** | Automated Tests & 40-Intent Eval Suite | Implemented & Verified | `6/6` Vitest integration tests pass; `40/40` evals pass (`0` violations). |
| **Bonus** | Hinglish, Voice I/O, Group Orders, Time-of-Day Suggestions | Implemented | Group order share links (`/api/group-orders`), Web Speech API, Hinglish parsing. |

---

## AI Usage Log

- **Scaffolding & Boilerplate**: Used AI coding assistance to scaffold the Express 5 server, Vite + React 19 + Tailwind v4 frontend, TypeScript configs, and Zod tool schemas for `@modelcontextprotocol/sdk`.
- **Commerce & Guardrails**: Co-designed the SHA-256 `cartHash` + single-use `confirmationId` checkout flow, allergen alias normalization, and prompt-injection sanitizer in `src/server/guardrails.ts` and `src/server/commerce.ts`.
- **Debugging with Evals**: Used AI to diagnose why Intent #5 (`"order 10 paneer biryanis for the office"` in Pune) initially failed (`39/40`), then implemented the `cuisine` fallback retry in `src/server/agent.ts` to reach `40/40` (`100.0%`).
- **Verification & Docs**: Reviewed and ran `npm test` (`6/6`), `npm run eval` (`40/40`), and `npm run build` manually after every change, and authored `README.md` and `ARCHITECTURE.md` to document the final system.

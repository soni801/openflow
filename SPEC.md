# OpenFlow — Engineering Specification

## 1. Overview & Principles

**OpenFlow** is a self-hosted, containerized, multi-user personal budgeting platform built around Open Banking (Enable Banking), automated local-first categorization, income-based percentage budgeting, and first-class API/MCP access.

### Core Principles
- **American English everywhere:** All code, database schemas, API routes, MCP tools, UI copy, and documentation use American English.
- **Privacy & local-first:** Zero telemetry, no cloud LLM dependencies, AES-256-GCM encryption at rest for sensitive tokens, bank sessions and each user's Enable Banking private key.
- **API-first modular monolith:** The Web UI, REST API, MCP server, and any future Apple client share one Rust domain service layer.
- **Clean repository:** Minimal file footprint and high-signal behavioral tests only (no boilerplate or low-value unit tests).

---

## 2. Architecture & Tech Stack

```text
                 ┌────────────────────────────────────────────────┐
                 │             Clients (Shared API Layer)         │
                 │   Web / PWA   │  MCP / AI Agents  │ Apple App  │
                 └───────┬───────────────┬─────────────────┬──────┘
                         │ HTTPS/REST    │ Streamable HTTP │ HTTPS/REST
                         ▼               ▼                 ▼
┌────────────────────────────────────────────────────────────────────────┐
│                       OpenFlow Container (Rust / Axum)                 │
│  ┌──────────────┐  ┌─────────────────────────┐  ┌───────────────────┐  │
│  │ Static SPA   │  │ REST API (/api/v1/*)    │  │ MCP Server (/mcp) │  │
│  │ (React/Vite) │  │ + OpenAPI 3.1 (/docs)   │  │ Scoped PAT Auth   │  │
│  └──────────────┘  └────────────┬────────────┘  └─────────┬─────────┘  │
│                                 └────────────┬────────────┘            │
│                                              ▼                         │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │                      Domain Service Layer                        │  │
│  │  • Accounts & Sync Engine    • Categorization & Learning Engine  │  │
│  │  • Budget & Safe-to-Spend    • Recurring & Transfer Detection    │  │
│  └──────────────┬────────────────────────────────┬──────────────────┘  │
│                 ▼                                ▼                     │
│  ┌──────────────────────────────┐  ┌────────────────────────────────┐  │
│  │ Enable Banking Adapter       │  │ Background Sync Scheduler      │  │
│  │ (RS256 JWT, Normalizer,      │  │ (3x/day, rate-limit aware,     │  │
│  │  Pagination, Reconciliation) │  │  daily FX rate refresh)        │  │
│  └──────────────┬───────────────┘  └────────────────────────────────┘  │
└─────────────────┼────────────────────────────────┬─────────────────────┘
                  │ Outbound HTTPS                 │ SQL (sqlx)
                  ▼                                ▼
         Enable Banking API               PostgreSQL 17 Container
       (Norwegian Banks / BankID)        (Multi-user isolated data)
```

### Tech Stack

| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Rust** (`axum`, `sqlx`, `utoipa`, `rmcp`, `tokio`, `argon2`) | Strict compiler, compile-time checked SQL, low memory footprint, and direct `rmcp` Streamable HTTP integration as a Tower service on `/mcp` (plus optional `stdio` bridge). |
| **Database** | **PostgreSQL 17** (`postgres:17-alpine`) | True multi-user concurrency, native `UUID`, `TIMESTAMPTZ`, `JSONB`, integer minor units (`BIGINT`) for money, and basis points (`INTEGER`, `10000 = 100.00%`) for percentages. |
| **Frontend** | **React 19 + Vite + TypeScript** (`TanStack Router & Query`, `Tailwind CSS`, `shadcn/ui`, `Recharts`, `vite-plugin-pwa`) | Served directly as static assets from Axum, zero SSR overhead, PWA-ready on iOS/macOS, and typed client generation from OpenAPI 3.1 via `openapi-typescript`. |
| **Containerization** | **Docker Compose** (`openflow` + `postgres`) | Multi-stage Rust build (`cargo-chef`), signed release images on `ghcr.io/soni801/openflow`, non-root runtime user, healthchecks, and optional Caddy/Tailscale reverse-proxy profile. |
| **Future Apple App** | **Tauri 2** or **SwiftUI** (`swift-openapi-generator`) | Vite SPA + Rust logic map cleanly to Tauri 2; alternatively, `utoipa` OpenAPI 3.1 enables a thin native SwiftUI client for iOS Widgets and Apple Shortcuts. |

### Minimal Repository Layout

```text
openflow/
├── backend/              # Rust workspace (API, MCP, domain services, migrations)
├── frontend/             # React + Vite + TypeScript SPA
├── Dockerfile            # Multi-stage cargo-chef + frontend build
├── docker-compose.yml    # openflow + postgres:17-alpine
└── SPEC.md               # This specification
```

---

## 3. Core Domain Design

### Multi-User Isolation & Auth
- Independent user accounts on the same self-hosted instance. Every user-owned table carries `user_id` (`UUID` FK → `users.id`), enforced in all service queries.
- **Web UI Auth:** Argon2id password hashing + HTTP-only secure session cookies.
- **API & MCP Auth:** Hashed, scoped Personal Access Tokens (PATs) stored as SHA-256 hashes with prefix lookup. Every API/MCP mutation is recorded in `audit_logs`.

### Multi-Currency (NOK-First)
- Each user defines a `base_currency` (default `NOK`); each account stores its native ISO 4217 `currency`.
- Every transaction stores:
  - `amount_minor` + `currency`: Exact signed amount in the account's currency (e.g., øre/cents).
  - `original_amount_minor` + `original_currency` (optional): Original foreign currency amount when provided by the bank for foreign card purchases.
  - `base_amount_minor` + `fx_rate_used`: Converted value in the user's `base_currency` using locally cached daily FX rates (Norges Bank / ECB). When account currency equals `base_currency`, `base_amount_minor == amount_minor` and `fx_rate_used == 1.0`.

### Debit & Credit Card Expense Semantics
- Purchases on both **checking/debit accounts** and **credit cards** are recorded as `expense` transactions on the purchase/booking date and immediately impact budget and Safe-to-Spend.
- Transfers between a user's own accounts — including **monthly credit card bill payments** (`checking -> credit_card`) — are paired and classified as `transfer`, excluded from income and expense totals to prevent double-counting.

### Income-Based Percentage Budget (50/30/20) & Safe-to-Spend
- **Buckets:** Configurable `budget_buckets` whose `target_percentage_bps` sum to `10000` (100.00%). Default template: `Needs` (50%), `Wants` (30%), `Savings` (20%).
- **Cycles & Income Basis:** Configurable `cycle_start_day` (`1`–`28`, supporting payday-to-payday periods) and `income_basis` (`fixed` expected income, `actual` period income, or `rolling_avg` over N months).
- **Recurring Items:** `recurring_items` models expected bills, subscriptions, salary, and planned savings transfers so unpaid obligations in the active period are reserved.
- **Safe-to-Spend Formula (inspectable breakdown):**
  - `budget_safe_to_spend = discretionary_allocation - discretionary_spent (booked + pending) - uncovered_needs_overrun`
  - `liquidity_cap = liquid_checking_balance - unpaid_credit_card_balances - reserved_unpaid_recurring_bills - pending_outflows`
  - `safe_to_spend = min(budget_safe_to_spend, liquidity_cap)`
  - `daily_safe_to_spend = safe_to_spend / remaining_days_in_period`

### Automatic Categorization & Local Learning Engine
- **Priority Pipeline:**
  1. **Locked manual overrides** (`is_category_locked = true` — never overwritten).
  2. **Internal & credit card transfer pairing** (`transfer`).
  3. **Explicit & learned rules** (evaluated by priority: `counterparty_iban`, `merchant_normalized` exact/contains, `remittance_info` regex/substring, `mcc`, amount range, direction, `account_id`).
  4. **Local statistical/fuzzy matcher** over historical categorized transactions using normalized merchant similarity with confidence thresholds: `>= 0.85` auto-categorize, `0.50–0.84` flag for review, `< 0.50` uncategorized.
- **Norwegian Bank Text Normalization:** Strips noisy prefixes/tokens (`Varekjøp`, `Kortkjøp`, dates, masked card numbers, store branch IDs/cities, e.g., `REMA 1000 0412 OSLO` → `rema 1000`, `VIPPS *...` → extracted merchant).
- **Feedback Loop:** Changing a category manually locks the transaction, records `categorization_feedback`, extracts candidate rule features, offers one-click rule creation + backfill to matching unlocked transactions, and tracks rule `hit_count` vs. `override_count` to flag degraded rules.

---

## 4. Data Model (PostgreSQL)

Conventions: `UUID` primary keys, `TIMESTAMPTZ` timestamps, `BIGINT` minor currency units (`*_minor`), `INTEGER` basis points (`*_bps`), `JSONB` for structured metadata/raw payloads, encrypted ciphertext (`TEXT`/`BYTEA`) for bank session secrets, and `user_id` FK + composite indexes on all user-scoped tables.

| Domain | Table | Key Columns & Purpose |
| :--- | :--- | :--- |
| **Identity** | `users` | `id`, `email`, `password_hash`, `display_name`, `base_currency` (`NOK`), `created_at` |
| | `sessions` | `id`, `user_id`, `token_hash`, `expires_at`, `created_at` |
| | `api_tokens` | `id`, `user_id`, `name`, `token_prefix`, `token_hash`, `scopes` (`TEXT[]`), `expires_at`, `last_used_at`, `revoked_at` |
| | `audit_logs` | `id`, `user_id`, `actor_type` (`user`\|`api_token`\|`mcp`\|`system`), `actor_id`, `action`, `entity_type`, `entity_id`, `diff` (`JSONB`), `created_at` |
| **Banking** | `enable_banking_apps` | `user_id`, `app_id`, `private_key_encrypted`, `is_sandbox` |
| **Banking** | `bank_connections` | `id`, `user_id`, `provider` (`enable_banking`), `aspsp_name`, `aspsp_country`, `session_id_encrypted`, `status` (`active`\|`expiring_soon`\|`expired`\|`error`), `consent_valid_until`, `last_synced_at` |
| | `accounts` | `id`, `user_id`, `connection_id`, `external_uid`, `iban`, `bban`, `name`, `display_name`, `account_type` (`checking`\|`savings`\|`credit_card`), `currency`, `booked_balance_minor`, `available_balance_minor`, `include_in_budget`, `include_in_safe_to_spend`, `is_archived` |
| | `sync_runs` | `id`, `user_id`, `connection_id`, `trigger` (`scheduled`\|`manual`\|`api`), `started_at`, `finished_at`, `status`, `fetched_count`, `inserted_count`, `updated_count`, `error_code`, `error_message` |
| **Ledger & FX** | `transactions` | `id`, `user_id`, `account_id`, `external_transaction_id`, `entry_reference`, `fingerprint_hash`, `status` (`pending`\|`booked`), `booking_date`, `value_date`, `amount_minor`, `currency`, `original_amount_minor`, `original_currency`, `base_amount_minor`, `fx_rate_used`, `merchant_raw`, `merchant_normalized`, `counterparty_iban`, `remittance_info`, `mcc`, `raw_payload` (`JSONB`), `kind` (`expense`\|`income`\|`transfer`\|`ignored`), `transfer_pair_id`, `category_id`, `categorization_source` (`manual`\|`rule`\|`learned`\|`uncategorized`), `categorization_confidence`, `is_category_locked`, `notes` |
| | `exchange_rates` | `rate_date`, `base_currency`, `quote_currency`, `rate` (`NUMERIC(18,8)`), `source` (`PK (rate_date, base_currency, quote_currency)`) |
| **Budgeting** | `budget_buckets` | `id`, `user_id`, `name`, `slug`, `target_percentage_bps`, `color`, `sort_order` |
| | `categories` | `id`, `user_id`, `bucket_id` (nullable), `name`, `kind` (`expense`\|`income`\|`transfer`), `icon`, `color`, `is_system`, `is_archived` |
| | `budget_plans` | `id`, `user_id`, `name`, `is_active`, `cycle_start_day`, `income_basis` (`fixed`\|`actual`\|`rolling_avg`), `expected_monthly_income_minor`, `rolling_avg_months` |
| | `budget_periods` | `id`, `user_id`, `plan_id`, `period_start`, `period_end`, `income_override_minor`, `bucket_targets_snapshot` (`JSONB`) |
| | `recurring_items` | `id`, `user_id`, `name`, `kind` (`bill`\|`subscription`\|`income`\|`savings_transfer`), `expected_amount_minor`, `currency`, `frequency` (`monthly`\|`quarterly`\|`yearly`), `due_day`, `next_due_date`, `category_id`, `match_rule_id`, `is_active` |
| **Rules** | `categorization_rules` | `id`, `user_id`, `name`, `source` (`user`\|`learned`), `priority`, `is_active`, `conditions` (`JSONB`), `target_category_id`, `target_kind`, `confidence_score`, `hit_count`, `override_count`, `last_matched_at` |
| | `categorization_feedback` | `id`, `user_id`, `transaction_id`, `previous_category_id`, `new_category_id`, `extracted_features` (`JSONB`), `applied_to_similar_count`, `created_at` |

### Key Indexes & Constraints
- Unique partial index on `transactions`: `(account_id, entry_reference) WHERE entry_reference IS NOT NULL`. `external_transaction_id` is not unique, since the provider may change it between fetches.
- Composite query indexes: `(user_id, booking_date DESC)`, `(user_id, category_id, booking_date DESC)`, `(account_id, status)`.

---

## 5. REST API & MCP Contract

### REST API (`/api/v1/*`)
- **Spec & Docs:** Generated automatically from Rust types via `utoipa` (OpenAPI 3.1 JSON + interactive UI at `/api/docs`).
- **Conventions:** Cursor-based pagination on list endpoints, RFC 7807 Problem Details for errors (`application/problem+json`), and `Idempotency-Key` support on mutating endpoints.
- **Token Scopes:** `read:accounts`, `read:transactions`, `write:transactions`, `read:budget`, `write:budget`, `sync:trigger`.

### MCP Server (`/mcp`)
Mounted as a Streamable HTTP service via `rmcp` using the exact same PAT authentication, scope enforcement, and audit logging.

- **Read Tools:** `get_budget_overview`, `get_safe_to_spend`, `list_accounts`, `search_transactions`, `get_spending_breakdown`, `get_cashflow_trends`, `list_categories_and_rules`, `list_recurring_items`.
- **Write Tools (scope-gated + audit-logged):** `categorize_transaction`, `create_categorization_rule`, `update_budget_plan`, `trigger_bank_sync`.
- **Resources:** `openflow://budget/current`, `openflow://accounts`, `openflow://categories`.
- **Prompts:** `monthly_review`, `triage_uncategorized`, `subscription_audit`.

---

## 6. Enable Banking Integration & Edge Cases

1. **Environments:** Support both **Sandbox** (development/testing) and **Restricted Mode** (free personal production access to Norwegian banks) via the user's own Enable Banking application.
2. **JWT Authentication:** Sign short-lived RS256 JWTs (`iss`, `aud`, `iat`, `exp`, `kid` = application ID) using the RSA private key of the user's own application (`enable_banking_apps`), stored encrypted. There is no server-wide application, since a restricted one only gives access to the accounts linked to it.
3. **Consent Lifecycle (90–180 days):** Norwegian banks enforce BankID SCA expiration and may occasionally return `401 EXPIRED_SESSION` early. Track `consent_valid_until`, surface warnings 14 days prior, and match reconnected accounts by stable `iban`/`bban` rather than transient session account `uid`.
4. **PSD2 Rate Limits:** Background sync defaults to **3×/day** (leaving margin under the 4×/day PSU-absent cap), waits a full interval after a failed scheduled sync, applies exponential backoff on `429`, and passes PSU headers on user-triggered syncs.
5. **Deduplication & `PDNG` → `BOOK` Reconciliation:**
   - Fetch with a **7-day overlap window** before `last_synced_at`.
   - Deduplicate via `entry_reference` → deterministic `fingerprint_hash`; never via `external_transaction_id`, which may change between fetches.
   - Run an in-place reconciliation pass matching incoming `BOOK` transactions against existing `PDNG` rows (`±5` days, matching/similar merchant and amount) and upgrade the row in place so manual categories, locks, and notes are preserved.
6. **Pagination (`continuation_key`):** Iterate strictly until `continuation_key` is absent/null—even if an intermediate page returns an empty transaction array—bounded by a max-page safety guard.
7. **Bank Normalization:** Isolate bank quirks (`creditDebitIndicator` `CRDT`/`DBIT`, signed vs. unsigned amounts, credit card conventions, Norwegian remittance text) inside a dedicated normalizer while retaining `raw_payload`.
8. **Self-Hosted OAuth Callback:** Use configurable `PUBLIC_BASE_URL` (works with `localhost`, Tailscale HTTPS, or Caddy) plus a manual callback URL / authorization code paste fallback in the UI.

### SimpleFIN and Teller (US/Canada)

1. **Shared Sync Engine:** Both providers use the same storage, reconciliation and per-account sync times as Enable Banking. Their transaction IDs are unique within an account and are stored as `entry_reference`.
2. **Incomplete Responses:** Pending transactions are only removed when the provider returned the full period. SimpleFIN accounts keep their old sync time when the response contains errors.
3. **Credentials:** SimpleFIN access URLs and Teller tokens are encrypted at rest and are only sent to their own provider.

---

## 7. Phased Implementation Plan & Testing Strategy

### Implementation Phases

| Phase | Scope & Deliverables | Exit Criteria |
| :--- | :--- | :--- |
| **1. Foundation** | Rust + React workspace, PostgreSQL migrations, Argon2id/session auth, scoped PATs, `utoipa` OpenAPI skeleton, `Dockerfile` & `docker-compose.yml`. | `docker compose up` boots healthy `openflow` + `postgres` containers with `/api/v1/health` and `/api/docs`. |
| **2. Enable Banking** | RS256 JWT client, BankID redirect + manual fallback, `continuation_key` pagination, bank normalizer, idempotent sync, `PDNG` → `BOOK` reconciliation, 3×/day scheduler. | Sandbox and Restricted Mode accounts sync balances and transactions reliably with zero duplicates. |
| **3. Categorization** | Norwegian merchant normalizer, rule engine, transfer/credit-card pairing, local statistical matcher, manual override lock, rule suggestion & backfill UI. | Transactions auto-categorize cleanly; manual overrides lock and generate reusable rules. |
| **4. Budget & Safe-to-Spend** | 50/30/20 `budget_buckets`, configurable cycles/income basis, `recurring_items`, multi-currency FX conversion, Safe-to-Spend engine & responsive dashboard UI. | Dashboard shows accurate income, expenses, bucket progress, and inspectable Safe-to-Spend. |
| **5. API & MCP** | Complete `/api/v1/*` endpoints, `rmcp` Streamable HTTP `/mcp` server (tools, resources, prompts), PAT management UI, and `audit_logs` viewer. | External MCP client can query budget/Safe-to-Spend and categorize transactions with scoped PATs. |
| **6. Polish & Apple Path** | PWA offline read caching, CSV/JSON export, and optional Tauri 2 or SwiftUI client setup. | Production-ready daily driver on web/mobile with clean native Apple expansion path. |

### Testing Strategy
Keep tests focused strictly on high-value domain invariants and edge cases:
- Enable Banking payload normalization (anonymized Norwegian debit, credit card, Vipps, and foreign currency fixtures).
- `PDNG` → `BOOK` reconciliation preserving manual categories and locks.
- Internal transfer & credit card payoff pairing (no double-counting).
- Categorization rule precedence, Norwegian merchant normalization, and feedback learning.
- Safe-to-Spend formula, 50/30/20 math, and multi-currency minor-unit calculations.
- Multi-user isolation (`user_id` boundary checks across REST API and MCP).

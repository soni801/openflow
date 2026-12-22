<div align="center">
  <img src="frontend/public/icon.svg" alt="OpenFlow logo" width="72" height="72" />
  <h1>OpenFlow</h1>
  <p>
    Self-hosted, containerized, multi-user personal budgeting platform built around bank sync (<strong>Enable Banking</strong>, <strong>SimpleFIN</strong> and <strong>Teller</strong>), local-first automatic categorization, 50/30/20 + Safe-to-Spend budgeting, multi-currency FX conversion, and first-class REST API + MCP access.
  </p>

  <p>
    <img src="https://img.shields.io/badge/version-v0.4.3-10b981?style=flat-square" alt="Version v0.4.3" />
    <img src="https://img.shields.io/badge/backend-Rust%20%2F%20Axum-f97316?style=flat-square" alt="Backend Rust / Axum" />
    <img src="https://img.shields.io/badge/frontend-React%20%2F%20TypeScript-38bdf8?style=flat-square" alt="Frontend React / TypeScript" />
    <img src="https://img.shields.io/badge/database-PostgreSQL%2017-6366f1?style=flat-square" alt="PostgreSQL 17" />
    <img src="https://img.shields.io/badge/API-OpenAPI%203.1%20%26%20MCP-a855f7?style=flat-square" alt="OpenAPI 3.1 & MCP" />
  </p>

  <p>
    <a href="#key-features">Features</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#quick-start-local-via-docker-compose">Quick Start</a> ·
    <a href="#production-deployment-https--reverse-proxy">Deployment</a> ·
    <a href="#mcp-server-mcp">MCP Server</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshots/overview.png" alt="OpenFlow Overview Dashboard" width="100%" />
</p>

See [SPEC.md](SPEC.md) for the full architecture and domain specification.

## Key Features

- **Open Banking Sync:** Automatic and manual bank account & transaction sync via Enable Banking (Europe; Sandbox and Restricted/Personal Production), SimpleFIN (US/Canada) and Teller (US).
- **Local-First Categorization:** Deterministic rule engine, internal/credit-card transfer detection, and local statistical matching.
- **50/30/20 & Safe-to-Spend:** Percentage bucket budgeting, recurring bill tracking, and multi-currency FX conversion (Norges Bank / ECB).
- **REST API & MCP Server:** OpenAPI 3.1 REST API (`/api/v1/*`) and Streamable HTTP MCP server (`/mcp`) with scoped Personal Access Tokens (PATs) and idempotency support.
- **Offline-Capable PWA:** Installable web app with Workbox caching for read-only views.
- **Account Security:** Argon2id password hashing, TOTP two-factor authentication (2FA) with one-time recovery codes, active session management, CSRF origin protection, rate limiting, and audit logging.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/budget.png" alt="50/30/20 Budget & Safe-to-Spend" width="100%" />
      <br />
      <sub><strong>Budget &amp; Safe-to-Spend</strong> — Cycle caps, liquidity buffer, and 50/30/20 allocation arc</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/transactions.png" alt="Transactions & Quick Date Filters" width="100%" />
      <br />
      <sub><strong>Transactions</strong> — Quick date presets, inline category icons, and recurring badges</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/health.png" alt="Financial Health Score & Insights" width="100%" />
      <br />
      <sub><strong>Financial Health</strong> — Transparent 0–100 score across savings, runway, and budget discipline</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/rules.png" alt="Rules & Custom Categories" width="100%" />
      <br />
      <sub><strong>Categories &amp; Rules</strong> — Deterministic matching rules and customizable category icons</sub>
    </td>
  </tr>
</table>

---

## Quick Start (Local via Docker Compose)

OpenFlow is published as a prebuilt image on the GitHub Container Registry: [`ghcr.io/soni801/openflow`](https://github.com/soni801/openflow/pkgs/container/openflow) (`linux/amd64`). The bundled `docker-compose.yml` runs it together with PostgreSQL 17, so there is nothing to compile.

1. Download the Compose file and environment template into a new folder:

   ```bash
   mkdir openflow && cd openflow
   curl -fsSLO https://raw.githubusercontent.com/soni801/openflow/main/docker-compose.yml
   curl -fsSLO https://raw.githubusercontent.com/soni801/openflow/main/.env.example
   ```

2. Create your environment file and generate a 32-byte encryption key:

   ```bash
   cp .env.example .env
   openssl rand -hex 32
   ```

   Set `APP_ENCRYPTION_KEY` in `.env` to the generated 64-character hex string.

3. Pull and boot OpenFlow and PostgreSQL 17:

   ```bash
   docker compose up -d
   ```

4. Open the app and API docs:
   - Web UI / PWA: `http://localhost:8080`
   - OpenAPI 3.1 Swagger UI: `http://localhost:8080/api/docs`
   - OpenAPI 3.1 JSON: `http://localhost:8080/api/openapi.json`
   - Health check: `http://localhost:8080/api/v1/health`

---

## Production Deployment (HTTPS + Reverse Proxy)

OpenFlow is designed to run behind a TLS-terminating reverse proxy (such as **Pangolin**, **Caddy**, **Traefik**, or **Nginx**) on your own server or VPS.

### 1. Configure `.env` for Production

```bash
cp .env.example .env
openssl rand -hex 32   # Use output for APP_ENCRYPTION_KEY
openssl rand -hex 24   # Use output for POSTGRES_PASSWORD
```

Update `.env` with production values:

```env
POSTGRES_USER=openflow
POSTGRES_PASSWORD=YOUR_STRONG_POSTGRES_PASSWORD
POSTGRES_DB=openflow
DATABASE_URL=postgres://openflow:YOUR_STRONG_POSTGRES_PASSWORD@postgres:5432/openflow

APP_ENCRYPTION_KEY=YOUR_64_CHAR_HEX_KEY

PUBLIC_BASE_URL=https://budget.example.com
COOKIE_SECURE=true
TRUST_PROXY=true
ENABLE_API_DOCS=false
ALLOW_REGISTRATION=false

# Optional SMTP for email verification & password reset recovery
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USERNAME=openflow@example.com
SMTP_PASSWORD=YOUR_SMTP_PASSWORD
SMTP_FROM="OpenFlow <openflow@example.com>"
SMTP_TLS_MODE=starttls
REQUIRE_EMAIL_VERIFICATION=true
```

> [!CAUTION]
> **Back up `APP_ENCRYPTION_KEY` securely.** OpenFlow uses it (AES-256-GCM, bound to the owning user and purpose) to encrypt bank connection credentials, user TOTP secrets, and webhook signing secrets at rest. If you lose this key, encrypted bank connections, 2FA secrets, and webhooks cannot be recovered.

> [!NOTE]
> **Built-in startup safety checks:** When `COOKIE_SECURE=true` or `PUBLIC_BASE_URL` starts with `https://`, the server refuses to boot if `APP_ENCRYPTION_KEY` is still the example dev key (or a repeated byte), or if the database still uses the dev password. An `https://` `PUBLIC_BASE_URL` always enables `Secure` cookies and HSTS, even if `COOKIE_SECURE` is unset.

### 2. Place OpenFlow Behind a Reverse Proxy

Forward HTTPS traffic from your reverse proxy to `127.0.0.1:${OPENFLOW_PORT:-8080}` (or to the `openflow:8080` service on a shared Docker network).

- The app port is published on `127.0.0.1` only by default (`OPENFLOW_BIND`). Docker-published ports bypass host firewalls such as ufw, so only set `OPENFLOW_BIND=0.0.0.0` if you really need direct LAN access.
- Ensure your proxy preserves the `Host` header and forwards `X-Forwarded-For` / `X-Real-IP` (required when `TRUST_PROXY=true` for accurate rate limiting and session IP logging). OpenFlow uses the **rightmost** `X-Forwarded-For` entry, i.e. the address your proxy appended, so it expects exactly one proxy hop in front of it.
- If you use `/mcp` SSE streaming, disable response buffering on the proxy for `/mcp`.

Example **Caddy** (`Caddyfile`):

```caddyfile
budget.example.com {
    reverse_proxy 127.0.0.1:8080 {
        flush_interval -1
    }
}
```

### 3. Boot and Verify

```bash
docker compose up -d
curl -fsS https://budget.example.com/api/v1/health
```

Database migrations are bundled in the image and run automatically on container startup.

### 4. Create Your Account

1. Open `https://budget.example.com` and register the first account (the first registered user automatically becomes an **Admin**). This first sign-up is always allowed while no account exists, even with `ALLOW_REGISTRATION=false`, so register right after the first boot.
2. Immediately open the **Security** tab, enable **Two-Factor Authentication (2FA)**, and save your 8 one-time recovery codes in a password manager.
3. Keep `ALLOW_REGISTRATION=false` (the default). Only set it to `true` if you deliberately want open public sign-ups.

4. To onboard additional users (such as family members) while keeping `ALLOW_REGISTRATION=false`, invite them by email from **Security → User Invitations**. When SMTP is configured, OpenFlow emails them a one-time invitation link (`/?invite=...`); otherwise you can copy and share the generated link manually.

### 5. Review Legal Documents (`/privacy` & `/terms`)

> [!WARNING]
> **Built-in legal templates are tailored to Norway / EU-EEA only.**
> The default `/privacy` and `/terms` pages are written for private, non-commercial self-hosting under Norwegian law and EU/EEA GDPR (referencing Norwegian `ekomloven`, `vergemålsloven`, and `Datatilsynet`). If you deploy OpenFlow outside Norway or the EU/EEA, or for commercial use, you must review and replace them with your own legal documents.

You can override the built-in templates without rebuilding the Docker image in two ways (set either `*_FILE` or `*_URL`, not both):

- **Mount custom Markdown files** (`PRIVACY_POLICY_FILE` / `TERMS_FILE`, UTF-8, max 256 KiB):

  ```yaml
  volumes:
    - ./legal/privacy.md:/run/legal/privacy.md:ro
    - ./legal/terms.md:/run/legal/terms.md:ro
  ```

  ```env
  PRIVACY_POLICY_FILE=/run/legal/privacy.md
  TERMS_FILE=/run/legal/terms.md
  ```

- **Link external pages** (`PRIVACY_POLICY_URL` / `TERMS_URL`):

  ```env
  PRIVACY_POLICY_URL=https://example.com/privacy
  TERMS_URL=https://example.com/terms
  ```

  When `PRIVACY_POLICY_URL` or `TERMS_URL` is set, `/privacy` and `/terms` redirect there, UI links open the external URL directly, and invitation emails link to `PRIVACY_POLICY_URL`.

---

## Environment Variables Reference

| Variable | Default | Description |
| :--- | :--- | :--- |
| `OPENFLOW_BIND` | `127.0.0.1` | Host interface the app port is published on (`docker-compose.yml`). |
| `OPENFLOW_PORT` | `8080` | Host port mapped to the OpenFlow container (`docker-compose.yml`). |
| `POSTGRES_USER` | `openflow` | PostgreSQL username. |
| `POSTGRES_PASSWORD` | — | PostgreSQL password (must match `DATABASE_URL`). |
| `POSTGRES_DB` | `openflow` | PostgreSQL database name. |
| `DATABASE_URL` | — | PostgreSQL connection string (**required**). |
| `APP_ENCRYPTION_KEY` | — | 64-character hex (32-byte) AES-256-GCM key (**required**; compose refuses to start without it). |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | External URL used for OAuth callbacks, HSTS/HTTPS detection, and CSRF allowed origin. |
| `COOKIE_SECURE` | `false` | Marks session cookies `Secure` and enables HSTS. Automatically on when `PUBLIC_BASE_URL` starts with `https://`. |
| `ALLOW_REGISTRATION` | `false` | Set `true` to allow open public sign-ups. The very first (admin) account can always register while no account exists. |
| `TRUST_PROXY` | `false` | Set `true` behind a trusted reverse proxy so `X-Forwarded-For` / `X-Real-IP` are used for rate limiting and session IPs. |
| `ENABLE_API_DOCS` | `true` | Set `false` in production to disable `/api/docs` and `/api/openapi.json`. |
| `WEBHOOK_ALLOW_PRIVATE_IPS` | `false` | Set `true` to allow outbound webhooks to target private/LAN/loopback hosts (e.g., Home Assistant or n8n). |
| `CORS_ALLOWED_ORIGINS` | *(empty)* | Optional comma-separated extra origins (e.g., `tauri://localhost,http://tauri.localhost`). |
| `RUST_LOG` | `openflow=info,tower_http=info` | Tracing log filter. |
| `ENABLE_BANKING_APP_ID` | *(empty)* | Enable Banking application ID (optional at boot; required for bank sync). |
| `ENABLE_BANKING_PRIVATE_KEY_PATH` | *(empty)* | Path inside container to Enable Banking RSA private key (e.g., `/run/secrets/enable_banking.pem`). |
| `ENABLE_BANKING_API_URL` | `https://api.enablebanking.com` | Enable Banking API base URL. |
| `ENABLE_BANKING_SANDBOX` | `false` | Set `true` when using Enable Banking Sandbox ASPSPs. |
| `TELLER_APPLICATION_ID` | *(empty)* | Teller application ID (optional; enables Teller for US banks). |
| `TELLER_ENVIRONMENT` | `development` | `sandbox`, `development`, or `production`. |
| `TELLER_CERT_PATH` | *(empty)* | Path inside container to the Teller client certificate (required outside `sandbox`). |
| `TELLER_KEY_PATH` | *(empty)* | Path inside container to the Teller private key (required outside `sandbox`). |
| `SYNC_INTERVAL_HOURS` | `8` | Background bank sync interval in hours (minimum `1`; `< 6` may exceed PSD2 4x/day limits). |
| `ENABLE_BANKING_CONSENT_DAYS` | `90` | Bank consent validity window in days (`1`–`180`). |
| `SMTP_HOST` | *(empty)* | Optional SMTP server hostname to enable verification & password reset emails. |
| `SMTP_PORT` | `587` (`465` for `tls`) | SMTP server port. |
| `SMTP_USERNAME` | *(empty)* | Optional SMTP username (must be paired with `SMTP_PASSWORD`). |
| `SMTP_PASSWORD` | *(empty)* | Optional SMTP password. |
| `SMTP_FROM` | *(empty)* | Sender address (e.g. `OpenFlow <noreply@example.com>`). Required when `SMTP_HOST` is set. |
| `SMTP_TLS_MODE` | `starttls` | Transport security mode: `starttls`, `tls`, or `none`. |
| `REQUIRE_EMAIL_VERIFICATION` | `true` if SMTP set, else `false` | Require users to verify their email address before signing in. |
| `APP_ENV` | `development` | Set `production` to refuse startup if privacy configuration contains missing or placeholder values. |
| `PRIVACY_OPERATOR_NAME` | *(empty)* | Operator/controller name shown in `/privacy`, `/terms`, and invitation emails. |
| `PRIVACY_OPERATOR_ADDRESS` | *(empty)* | Optional postal address of the Data Controller (omitted when empty). |
| `PRIVACY_OPERATOR_ORG_NUMBER` | *(empty)* | Optional organization/registration number (omitted when empty). |
| `PRIVACY_CONTACT_EMAIL` | *(empty)* | Privacy contact email shown in `/privacy` and `/terms`. |
| `PRIVACY_OPERATOR_DETAILS_VISIBILITY` | `public` | `public` or `authenticated` (hides full operator name/address on public `/privacy` & `/terms`, showing them only when signed in and in invitations; requires `ALLOW_REGISTRATION=false`). |
| `AUDIT_LOG_RETENTION_DAYS` | `365` | Days before old audit & access logs are automatically pruned (`min 7`). |
| `PRIVACY_SHUTDOWN_NOTICE_DAYS` | `30` | Minimum advance notice days before shutting down the instance, stated in `/terms`. |
| `PRIVACY_POLICY_VERSION` | `1.0` | Optional Privacy Policy version label shown on `/privacy`. |
| `PRIVACY_POLICY_UPDATED_AT` | *(empty)* | Optional Privacy Policy effective/updated date shown on `/privacy` (e.g. `2026-12-10`). |
| `TERMS_VERSION` | `1.0` | Optional Terms of Service version label shown on `/terms`. |
| `TERMS_UPDATED_AT` | *(empty)* | Optional Terms of Service effective/updated date shown on `/terms` (e.g. `2026-12-10`). |
| `TERMS_TERMINATION_NOTICE_DAYS` | `14` | Minimum advance notice days before operator-initiated account termination (non-abuse), stated in `/terms`. |
| `PRIVACY_POLICY_FILE` | *(empty)* | Path inside container to a custom Privacy Policy Markdown file (max 256 KiB; mutually exclusive with `PRIVACY_POLICY_URL`). |
| `PRIVACY_POLICY_URL` | *(empty)* | External `http://` or `https://` Privacy Policy URL (redirects `/privacy`, updates UI & invitation email links; mutually exclusive with `PRIVACY_POLICY_FILE`). |
| `TERMS_FILE` | *(empty)* | Path inside container to a custom Terms of Service Markdown file (max 256 KiB; mutually exclusive with `TERMS_URL`). |
| `TERMS_URL` | *(empty)* | External `http://` or `https://` Terms of Service URL (redirects `/terms` and updates UI links; mutually exclusive with `TERMS_FILE`). |
| `PRIVACY_PROCESSORS_JSON` | *(empty)* | Optional JSON array of data processors/recipients (`name`, `role`, `purpose`, `country`, `transfer_safeguard`). |
| `PRIVACY_THIRD_COUNTRY_TRANSFERS` | *(empty)* | Concrete statement on whether personal data is transferred outside the EU/EEA and under what safeguard. |
| `ENABLE_BANKING_GDPR_ROLE` | `controller` | `controller` (Enable Banking FIN-FSA AISP license) or `processor` (only valid if you hold your own PSD2 AISP authorization from Finanstilsynet). |

---

## Account Security & Two-Factor Authentication (2FA)

Manage account security in the **Security** tab after signing in:

- **Two-Factor Authentication (TOTP):** Standard RFC 6238 HMAC-SHA1 (6 digits, 30s period) via QR code or manual Base32 secret, with replay protection (`totp_last_used_step`) and **8 single-use recovery codes** (`XXXX-XXXX`).
- **Email Verification & Password Reset (Optional SMTP):** When `SMTP_HOST` is configured, new registrations receive a 24-hour verification link (`/?verify_email=...`) and users can request a 30-minute password reset link (`/?reset_password=...`) from the Sign In screen. Resetting a password revokes all active sessions and personal access tokens while keeping any configured 2FA enabled.
- **Admin Role & User Invitations:** The first registered user is automatically granted `is_admin = true`. Admins can create, inspect, and revoke single-use, email-bound invitations (`Security → User Invitations`), allowing invited users to register via `/?invite=...` even when `ALLOW_REGISTRATION=false`. Invited accounts have their email automatically marked verified.
- **Password Management:** Argon2id password hashing (10–128 characters) with option to sign out all other active sessions on password change.
- **Active Sessions:** Inspect active browser/device sessions (`User-Agent`, IP address, created/last-seen/expiry timestamps) and revoke individual sessions, all other sessions, or all sessions.
- **Hardening Built In:** HTTP-only `SameSite=Lax` cookies, CSRF `Origin` / `Sec-Fetch-Site` validation on cookie-authenticated mutations (plus `Origin` DNS-rebinding protection on `/mcp`), sliding-window rate limiting on login, registration, and password re-checks, strict CSP/security headers, and `audit_logs` tracking.

### Emergency Self-Hosted 2FA Reset

If you lose both your authenticator device and all recovery codes on your self-hosted instance, you can disable 2FA for a user directly in PostgreSQL:

```bash
docker compose exec postgres psql -U "${POSTGRES_USER:-openflow}" -d "${POSTGRES_DB:-openflow}" -c \
  "UPDATE users SET totp_enabled = false, totp_secret_encrypted = NULL, totp_enabled_at = NULL, totp_last_used_step = NULL WHERE email = 'you@example.com';"
```

To promote or demote an admin directly in PostgreSQL:

```bash
docker compose exec postgres psql -U "${POSTGRES_USER:-openflow}" -d "${POSTGRES_DB:-openflow}" -c \
  "UPDATE users SET is_admin = true WHERE email = 'you@example.com';"
```

---

## Enable Banking Setup

OpenFlow supports both Enable Banking **Sandbox** and **Restricted Mode** (free personal production access to Norwegian and European banks).

1. Place your Enable Banking RSA private key at `./secrets/enable_banking.pem` next to `docker-compose.yml` and uncomment the read-only volume mount in `docker-compose.yml`:

   ```yaml
   volumes:
     - ./secrets/enable_banking.pem:/run/secrets/enable_banking.pem:ro
   ```

2. Configure `.env`:

   ```env
   ENABLE_BANKING_APP_ID=your-application-id
   ENABLE_BANKING_PRIVATE_KEY_PATH=/run/secrets/enable_banking.pem
   ENABLE_BANKING_SANDBOX=false
   PUBLIC_BASE_URL=https://your-openflow-host
   ```

3. Register `${PUBLIC_BASE_URL}/api/v1/bank-connections/callback` as a redirect URL in the Enable Banking dashboard. If you run without HTTPS/callback reachability, you can also paste the callback URL or authorization code manually in the **Banking** tab.

## US and Canadian Banks

**SimpleFIN** needs no server configuration. Create a setup token at [SimpleFIN Bridge](https://beta-bridge.simplefin.org/) and paste it in the **Banking** tab. Each setup token works once.

**Teller** needs an application from [teller.io](https://teller.io). Mount its certificate and private key read-only, as shown in `docker-compose.yml`, and configure `.env`:

```env
TELLER_APPLICATION_ID=your-application-id
TELLER_ENVIRONMENT=development
TELLER_CERT_PATH=/run/secrets/teller_certificate.pem
TELLER_KEY_PATH=/run/secrets/teller_private_key.pem
```

Disconnecting a SimpleFIN or Teller connection deletes the stored credentials in OpenFlow, but does not revoke access at the provider.

---

## MCP Server (`/mcp`)

OpenFlow exposes a Streamable HTTP MCP server at `/mcp`, authenticated with the same scoped Personal Access Tokens (PATs) as `/api/v1/*`:

1. Create a PAT in **API & MCP → Tokens & MCP** with the scopes you need (e.g., `read:budget`, `read:accounts`, `read:transactions`, and optionally `write:transactions`, `write:budget`, `sync:trigger`).
2. Point your MCP client to `http://localhost:8080/mcp` (or your HTTPS URL) with `Authorization: Bearer <your-pat>`.
3. All MCP mutations are recorded in `audit_logs` with `actor_type = 'mcp'`, and cross-origin browser requests to `/mcp` are blocked to prevent DNS-rebinding attacks.

---

## Exports & Offline PWA

- **CSV / JSON Exports:** Download filtered transactions (`/api/v1/export/transactions?format=csv|json`) or budget snapshots (`/api/v1/export/budget?format=json|csv`) from the **Transactions** and **Budget** tabs.
- **PWA Offline Mode:** OpenFlow ships a Web App Manifest (`/manifest.webmanifest`) and Workbox service worker (`/sw.js`) caching static assets and safe read-only `GET /api/v1/*` endpoints (`NetworkFirst`) so you can install it on macOS/iOS and inspect cached budgets/transactions offline. Auth, security, tokens, exports, and mutations are never cached.

---

## Upgrading, Backups & Restore

### Upgrading

Read the [release notes](https://github.com/soni801/openflow/releases) first, and apply any changes they list to your `docker-compose.yml` or `.env`. Then pull the newest image:

```bash
docker compose pull
docker compose up -d
```

New database migrations are applied automatically when the `openflow` container starts, so taking a database backup first is recommended (see [Backups](#backups)). To stay on a specific release, or to roll back, replace `latest` in `docker-compose.yml` with that release (for example `ghcr.io/soni801/openflow:0.4.1`), run `docker compose up -d`, and when rolling back restore a backup taken before the upgrade.

### Image Tags & Verification

Every [GitHub release](https://github.com/soni801/openflow/releases) publishes these tags:

| Tag | Follows |
| :--- | :--- |
| `0.4.1` | Exactly that release. |
| `0.4` | The newest patch release of the `0.4` line. |
| `latest` | The newest release (used by `docker-compose.yml`). |

Images are signed with [Sigstore cosign](https://docs.sigstore.dev/cosign/) (keyless, from the release workflow) and ship with SBOM and build provenance attestations. To verify an image before running it:

```bash
cosign verify ghcr.io/soni801/openflow:0.4.1 \
  --certificate-identity-regexp '^https://github\.com/soni801/openflow/\.github/workflows/docker-publish\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

### Backups

OpenFlow does not back up its database. All data lives in the `openflow_pgdata` Docker volume, so include it in your own backups (volume or host snapshots). To take a one-off dump manually, for example before an upgrade:

```bash
docker compose exec -T postgres pg_dump -U "${POSTGRES_USER:-openflow}" -d "${POSTGRES_DB:-openflow}" \
  --format=custom --no-owner --no-privileges > openflow.dump
```

Restore it with:

```bash
docker compose exec -T postgres pg_restore -U "${POSTGRES_USER:-openflow}" -d "${POSTGRES_DB:-openflow}" \
  --clean --if-exists --no-owner --no-privileges < openflow.dump
```

---

## Local Development

Clone the repository to work on the source:

```bash
git clone https://github.com/soni801/openflow.git
cd openflow
```

To try unreleased changes in the full container stack, build the image locally under the published name and start Compose as usual (`docker compose pull` switches back to the published image):

```bash
docker build -t ghcr.io/soni801/openflow:latest .
docker compose up -d
```

To iterate on the code, start PostgreSQL (for example via Docker Compose: `docker compose up -d postgres`), then run backend and frontend separately:

```bash
# Backend (http://localhost:8080)
cd backend
cargo test
cargo run
```

```bash
# Frontend dev server (http://localhost:5173, proxies /api to http://localhost:8080)
cd frontend
pnpm install
pnpm dev
pnpm build
```

---

## Apple Native Expansion Path

OpenFlow keeps one Rust domain and API layer (`utoipa` OpenAPI 3.1) so Apple clients require zero duplicated business logic:

### Option A: Tauri 2 Desktop / Mobile Wrapper

1. Enable Tauri origins in `.env` on your OpenFlow server:

   ```env
   CORS_ALLOWED_ORIGINS=tauri://localhost,http://tauri.localhost
   ```

2. Build the frontend pointing at your self-hosted instance:

   ```bash
   cd frontend
   VITE_API_BASE_URL=https://openflow.example.com pnpm build
   ```

3. Wrap `frontend/dist` in a Tauri 2 shell (`frontendDist: "../frontend/dist"`).

### Option B: Native SwiftUI + `swift-openapi-generator` (Widgets & Shortcuts)

1. Download the live OpenAPI 3.1 document from your running server:

   ```bash
   curl -fsS http://localhost:8080/api/openapi.json -o openapi.json
   ```

2. Add Apple's [`swift-openapi-generator`](https://github.com/apple/swift-openapi-generator) and `swift-openapi-urlsession` to an Xcode/SwiftPM target alongside `openapi.json` to generate a strongly typed Swift client.
3. Authenticate requests with a scoped PAT (`read:budget`, `read:accounts`) stored in the Apple Keychain to power **iOS Home Screen Safe-to-Spend Widgets** and **Apple Shortcuts** (`GET /api/v1/budget/overview`).

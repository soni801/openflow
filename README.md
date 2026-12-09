# OpenFlow

Self-hosted, containerized, multi-user personal budgeting platform built around Open Banking (**Enable Banking**), local-first automatic categorization, income-based percentage budgeting (50/30/20 + Safe-to-Spend), multi-currency FX conversion, and first-class REST API + MCP access.

See [SPEC.md](SPEC.md) for the full architecture and domain specification.

## Quick Start (Docker Compose)

1. Create your environment file and generate a 32-byte encryption key:

   ```bash
   cp .env.example .env
   openssl rand -hex 32
   ```

   Set `APP_ENCRYPTION_KEY` in `.env` to the generated 64-character hex string, and update `POSTGRES_PASSWORD` for production use.

2. Boot OpenFlow and PostgreSQL 17:

   ```bash
   docker compose up -d --build
   ```

3. Open the app and API docs:
   - Web UI / PWA: `http://localhost:8080`
   - OpenAPI 3.1 Swagger UI: `http://localhost:8080/api/docs`
   - OpenAPI 3.1 JSON: `http://localhost:8080/api/openapi.json`
   - Health check: `http://localhost:8080/api/v1/health`

## Enable Banking Setup

OpenFlow supports both Enable Banking **Sandbox** and **Restricted Mode** (free personal production access to Norwegian and European banks).

1. Place your Enable Banking RSA private key at `./secrets/enable_banking.pem` (gitignored) and uncomment the read-only volume mount in `docker-compose.yml`:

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

## MCP Server (`/mcp`)

OpenFlow exposes a Streamable HTTP MCP server at `/mcp`, authenticated with the same scoped Personal Access Tokens (PATs) as `/api/v1/*`:

1. Create a PAT in **API & MCP → Tokens & MCP** with the scopes you need (e.g., `read:budget`, `read:accounts`, `read:transactions`, and optionally `write:transactions`, `write:budget`, `sync:trigger`).
2. Point your MCP client to `http://localhost:8080/mcp` (or your HTTPS URL) with `Authorization: Bearer <your-pat>`.
3. All MCP mutations are recorded in `audit_logs` with `actor_type = 'mcp'`.

## Exports & Offline PWA

- **CSV / JSON Exports:** Download filtered transactions (`/api/v1/export/transactions?format=csv|json`) or budget snapshots (`/api/v1/export/budget?format=json|csv`) from the **Transactions** and **Budget** tabs.
- **PWA Offline Mode:** OpenFlow ships a Web App Manifest (`/manifest.webmanifest`) and Workbox service worker (`/sw.js`) caching static assets and safe read-only `GET /api/v1/*` endpoints (`NetworkFirst`) so you can install it on macOS/iOS and inspect cached budgets/transactions offline. Auth, tokens, exports, and mutations are never cached.

## Automated Backups & Restore

Run `./scripts/backup.sh` to create a compressed PostgreSQL custom-format dump in `./backups/` (gitignored, 30-day default retention):

```bash
./scripts/backup.sh
```

Example daily cron job (`03:15`):

```cron
15 3 * * * /path/to/openflow/scripts/backup.sh >> /var/log/openflow-backup.log 2>&1
```

Restore from a dump file:

```bash
docker compose exec -T postgres pg_restore \
  -U "${POSTGRES_USER:-openflow}" \
  -d "${POSTGRES_DB:-openflow}" \
  --clean --if-exists --no-owner --no-privileges < backups/openflow_openflow_YYYYMMDDTHHMMSSZ.dump
```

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

# OpenFlow Repository Guidelines

These project-specific instructions apply to all work in `/Users/samuel/GitHub/openflow`.

## Versioning & SemVer

OpenFlow follows **Semantic Versioning** (`0.x.y`):
- **Minor (`0.X.0`)**: New user-facing features, visual/UX overhauls, or new API capabilities.
- **Patch (`0.x.Y`)**: Bug fixes, small tweaks, or security patches.

Whenever the version changes, **all 7 locations** must stay synchronized:
1. `backend/Cargo.toml` (`version = "x.y.z"`)
2. `frontend/package.json` (`"version": "x.y.z"`)
3. `backend/src/routes/mod.rs` (`OpenApi` info `version = "x.y.z"`)
4. `frontend/src/components/DashboardShell.tsx` (fallback `appVersion` `'x.y.z'`)
5. `frontend/src/components/ChangelogModal.tsx` (fallback `'x.y.z'`)
6. `CHANGELOG.md` (new top release section)
7. `backend/src/routes/health.rs` (`parses_embedded_changelog` test asserting `releases[0].version == "x.y.z"`)

To release, push an annotated `vX.Y.Z` tag and publish a GitHub release for it. Publishing the release builds, signs and pushes `ghcr.io/soni801/openflow` as `X.Y.Z`, `X.Y` and `latest` (`.github/workflows/docker-publish.yml`).

## Changelog Format (`CHANGELOG.md`)

`CHANGELOG.md` is embedded directly into the backend binary and parsed for the in-app **What's New** modal (`ChangelogModal.tsx`). Keep it scannable, human-friendly, and airy:

- Use [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) headings: `## [x.y.z] - YYYY-MM-DD`, followed by `### Added`, `### Changed`, and/or `### Fixed`.
- Format **every bullet** as:
  `- **Short Scannable Title**: One concise, plain-language sentence.`
- Put the **top 4 user-facing highlights first** under the release (the in-app modal displays the first 4 items immediately and puts the rest behind *"Show all N changes"*).
- Write for end users, not code reviewers: avoid internal symbol names, file paths, or dense multi-clause walls of text.
- **Never** reference competitor or third-party product names as inspiration in `CHANGELOG.md`.

## UI & Architecture Conventions

- **Modals & Overlays**: Render all dialogs via the shared [`Modal`](frontend/src/components/Modal.tsx) component (portaled to `document.body` with enter/exit animations). Never render `position: fixed` modals inside `.animate-tab-enter` or scroll containers.
- **Expand/Collapse Sections**: Use [`Collapsible`](frontend/src/components/Collapsible.tsx) (grid-row height animation) for inline expanding panels and keep transient notices in floating toasts so tables/layouts do not jump.
- **Activity & Access vs. Admin Audit Log**:
  - `Settings → Activity & Access` (`AuditLogsPanel.tsx`) is for regular users — keep filters, summaries, and detail rows in plain human language with no raw snake_case action codes, UUIDs, or JSON dumps.
  - `Admin Console → System Audit Log` (`AdminTab.tsx`) is for administrators — keep full technical detail (redacting private financial `diff` payloads in SQL as implemented).
- **Privacy Policy**: Keep [`PrivacyPolicy.tsx`](frontend/src/components/PrivacyPolicy.tsx) accurate whenever data collection, external integrations, cookies, or retention policies change.

## Verification

Before committing any change:
- Backend: `cargo test --manifest-path backend/Cargo.toml` (0 warnings, all tests passing)
- Frontend: `pnpm --dir frontend run build` (`tsc -b && vite build`, 0 errors)

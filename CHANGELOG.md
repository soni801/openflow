# Changelog

All notable changes to OpenFlow are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.5.0] - 2026-12-23

### Added
- **US and Canadian Banks**: Connect banks through SimpleFIN with a setup token, or US banks through Teller if the server has it configured.
- **Choose Your Bank Provider**: The Banking tab now lets you pick between Enable Banking, SimpleFIN and Teller.

### Changed
- **Your Own Enable Banking Application**: Each user now adds their own application ID and private key in the Banking tab, so users no longer share the server's application.
- **Existing Banks Need the Application**: Enable Banking connections stop syncing until you add the application they were made with. Your accounts and transactions are kept.
- **Updated Privacy Policy and Terms**: They now cover all bank providers, transfers to the United States and the credentials you add.

### Removed
- **Server-Wide Enable Banking Settings**: `ENABLE_BANKING_APP_ID`, `ENABLE_BANKING_PRIVATE_KEY_PATH`, `ENABLE_BANKING_SANDBOX` and `ENABLE_BANKING_GDPR_ROLE` are no longer used and can be deleted.

## [0.4.3] - 2026-12-22

### Changed
- **More Reliable Bank Sync**: Accounts now sync independently, so one failing account no longer stops the others, and reopened accounts get up to 90 days of missing history.
- **Savings Transfers Are Reserved**: Planned savings transfers now count as reserved money in Safe-to-Spend, so the amount may be lower than before.
- **Password Changes Revoke API Tokens**: Changing your password now revokes all your API tokens, so connected tools need a new one.
- **Bank Access Ends When You Disconnect**: Disconnecting a bank or deleting your account now also asks the bank provider to close the consent.
- **Due Dates for Quarterly and Yearly Items**: These recurring items now need a next due date, so add one to existing items without it to have them reserved.
- **Confirmation Before Deleting**: Deleting a rule or category now asks you to confirm first.

### Fixed
- **Identical Purchases Are Kept**: Two equal purchases on the same day are no longer merged into one, and outdated pending transactions are removed.
- **Fewer False Transfers**: Payments are only paired as transfers when there is real evidence, so ordinary income and expenses stay in your budget.
- **Correct Currency Conversion**: Foreign transactions are no longer left at a 1:1 rate, and changing base currency converts everything together or not at all.
- **Accounts in Several Currencies**: Accounts that share an account number but use different currencies are now kept apart.
- **Clearer Bank Status**: A temporary bank error no longer asks you to sign in to the bank again, and a missing balance no longer shows as 0.
- **Better Bill Matching**: Another purchase in the same category no longer marks a bill as paid.
- **Fairer Averages**: Average income and financial health now only use completed budget cycles with transaction history.
- **Budget Edits Stay Put**: Unsaved bucket changes are no longer lost, and an income override can no longer be saved to the wrong cycle.
- **Rules Without a Category**: Rules left behind by a deleted category are now switched off instead of blocking other rules.
- **Categories Match the Transaction**: Expense categories can no longer be chosen for income, or income categories for expenses.
- **Thousands Separators**: Amounts typed with thousands separators are now read correctly.
- **Expired Sessions and Shared Workspaces**: An expired session now returns you to sign-in, and a shared workspace is no longer shown as your own while it loads.
- **Keyboard Use**: Dialogs keep keyboard focus, and transactions can be opened with Enter.
- **Exports Are Never Cut Off**: Exports above 50,000 rows now show an error instead of leaving rows out.
- **Safer Repeated API Requests**: Simultaneous API requests with the same idempotency key now run only once.
- **MCP on Public Addresses**: The MCP server now accepts requests to the public address of your instance.
- **Smaller Fixes**: Bank connection messages no longer repeat text from the link, the admin log shows more details, and sign-ins no longer slow down other requests.

## [0.4.2] - 2026-12-11

### Changed
- **Ready-Made Docker Image**: The default setup now runs the published OpenFlow image, so installing or upgrading no longer needs a build.
- **No Built-In Backup Tool**: The bundled database backup script has been removed; back up your data with your own tools instead.
- **Simpler Privacy Policy and Terms**: Statements about database backup retention have been removed, along with the setting that controlled them.

### Fixed
- **Capitalized Merchant Names**: Transactions now show merchant names with capital letters, such as "Rema 1000" instead of "rema 1000".

## [0.4.1] - 2026-12-10

### Fixed
- **Safer Defaults for New Installs**: Public sign-up is now off by default, while the very first admin account can still register on a fresh install.
- **Rate Limits Can No Longer Be Bypassed**: Login and sign-up limits now use the real visitor address behind a reverse proxy instead of a value the visitor can fake.
- **Stronger Webhook Protection**: Webhooks can no longer be tricked into reaching services on your private network, and delivery logs no longer reveal network details.
- **Stolen Access Is Cut Off**: Resetting your password now also revokes all API tokens, and turning on two-factor authentication signs out your other devices.
- **Secure Cookies on HTTPS**: Instances served over `https://` now always use secure session cookies and HSTS, even if the cookie setting was left off.
- **Limits on Password Re-Checks**: Repeated wrong passwords when changing security settings or deleting your account are now rate-limited.
- **Private Security History in Shared Workspaces**: People you share a workspace with now only see finance activity, not your sign-ins, password, or email changes.
- **Clearer, Safer Bank Connection Errors**: Bank connection errors now show fixed messages, so a crafted link can no longer make the app display misleading text.
- **Faster, Safer Categorization Rules**: Rule patterns are now cached and size-limited, so very large rules can no longer slow down the server.
- **Safer Docker Setup**: The app port is now only reachable from the host itself by default, and the stack refuses to start without its own passwords and encryption key.
- **Private Backups**: Database backups are now readable only by the user who created them.
- **Encrypted Secrets Locked to Their Owner**: Stored two-factor secrets, bank sessions, and webhook keys are now cryptographically tied to their account and purpose, so they cannot be moved to another account.
- **Email Security Update**: Updated the email library to fix several reported email injection issues.
- **Smaller Fixes**: Two-factor codes can no longer be reused when deleting an account, the public health check no longer reveals database errors, API responses are no longer cached by browsers, and the last administrator can no longer be removed by two admins at once.

## [0.4.0] - 2026-12-10

### Added
- **Admin Role Management**: Administrators can now promote other users to admin or remove admin access directly from the Admin Console, with safeguards preventing removal of the last admin.
- **Configurable Password Policy & Live Strength Meter**: Admins can set custom password requirements for the instance, and all password forms now give real-time requirement feedback as you type.
- **Email Address Changes & Verified Account Deletion**: Change your account email via a verification link, and confirm account deletion with a 6-digit email code when mail is configured.
- **Transaction Date Quick Filters**: Filter transactions in one click with *This month*, *Last 30 days*, *Last 90 days*, *This year*, and *All time* presets.
- **Custom Legal Document Support**: Self-hosters outside Norway/EU or running commercial instances can provide their own Markdown file or external URL for `/privacy` and `/terms`.

### Changed
- **Cleaner Budget Legend & Color Pickers**: Redesigned the budget arc legend so bucket names never clip, replaced native color inputs with clean swatch buttons, and hid exchange rate controls when all accounts share one currency.

### Fixed
- **Balance Chart Account Switcher**: Selecting an individual account in *Balance Over Time* now keeps all other accounts visible in the dropdown.
- **Bank Disconnect & Account Cleanup**: Disconnecting a bank while deleting imported transactions now also removes synced accounts, and deleting an account logs you out cleanly.
- **Progress Bars, Footer Icons & Browser Detection**: Fixed stretched rounded corners on budget progress bars, added the missing *Terms* footer icon, unified Overview header buttons, and added Ladybird browser detection in Active Sessions.

## [0.3.1] - 2026-12-09

### Added
- **Self-Service Account Deletion**: Delete your account and all associated financial data directly from *Settings → Profile* with password and 2FA verification.
- **Privacy Policy & Terms of Service**: Rewritten GDPR-compliant `/privacy` policy and `/terms` service agreement, explicit Art. 9 bank-link consent, and invitation privacy notices.
- **Plain-Language Activity & Access Log**: Redesigned *Settings → Activity & Access* with human-readable descriptions, friendly filters, relative timestamps, and clean detail rows.
- **Gradual Chart & Page-Load Animations**: Budget semi-donut arcs and health score rings sweep in smoothly on load, paired with staggered section entrances.

### Changed
- **Automatic Audit Log Retention**: Old activity and access logs are pruned automatically on a configurable schedule, and financial API responses are no longer cached on disk in browser storage.
- **Floating Rule Notifications**: Rule creation notices now appear as floating bottom-right toasts so creating or approving rules never shifts the transactions table.
- **Smooth Modal Exit & Collapsible Transitions**: Popups, rule proposal banners, and expandable panels now animate smoothly both when opening and closing.

### Fixed
- **Rounded Budget Arc Caps & Even Padding**: Switched the dual-arc budget chart to concentric rounded caps with inset endpoints so inner and outer arcs keep even spacing on all sides.

## [0.3.0] - 2026-12-09

### Added
- **Overview Budget Arc & Financial Health Snapshot**: Compact dual-arc budget breakdown and live financial health score right on the home dashboard.
- **Activity & Access Log**: Unified workspace audit trail tracking API, MCP, and shared workspace read activity.
- **Admin Audit Log**: System-wide audit log view in the Admin Console for monitoring security and administrative events.
- **Outbound Webhooks**: Configurable webhook endpoints with HMAC-SHA256 payload signing, delivery tracking, and SSRF protection.
- **Footer Quick Links**: Direct footer links to the GitHub repository, bug report template, and interactive API Docs.
- **Currency Switching Overhaul**: Automatic FX rate refresh and proportional budget income conversion when changing your base currency.

### Fixed
- **2-Rule Categorization Preservation**: Preserves both matching rules when categorizing transactions instead of dropping the second rule.
- **Viewport-Anchored Modals & Dropdown Portals**: Portaled modals and dropdown menus to `document.body` so overlays never clip inside scroll or transform containers.
- **Full-Width Responsive Balance Chart**: Balance history chart now stretches cleanly across the full container width on all screen sizes.
- **Pointer Cursors & Uniform Header Controls**: Added consistent pointer cursors on interactive controls and unified header button sizing.

## [0.2.0] - 2026-12-09

### Added
- **Economy-First Overview**: Redesigned home dashboard with Safe-to-Spend, liquid balance, cycle spending, budget bucket snapshot, upcoming recurring bills, and recent transactions.
- **Balance History Chart**: Interactive line and area chart showing total or per-account balance over time (`30D`, `90D`, `6M`, `1Y`).
- **Dual-Arc Budget Chart**: Dual-arc semi-donut chart displaying budgeted allocation alongside actual spending per bucket, plus donut/bar toggle for spending breakdown.
- **Financial Health View**: Transparent 0–100 financial health score covering savings rate, emergency runway, budget discipline, credit coverage, and fixed cost ratio.
- **Smart Recurring**: One-click *Make Recurring* from transaction details, automatic recurring pattern detection from transaction history, and two-way recurring badges.
- **Dedicated Settings & Profile Avatars**: New Settings page with display name, base currency management (with historical revaluation), profile picture upload/removal, security, API/MCP tokens, and changelog.
- **Separated Admin Console**: Dedicated Admin view for system health, user directory, and user invitations.
- **Category Editing & Icon Dropdowns**: Edit existing categories (including custom Lucide icons) and use searchable icon dropdowns across transactions, rules, and budgets.
- **Tenant Workspace Sharing**: Share your finances with other users with Read-only or Modify permissions and switch workspaces from the header.
- **Version & Changelog Viewer**: In-app changelog modal accessible from the user menu and footer.

### Fixed
- **Rule Proposal Queue**: Multiple unreviewed rule proposals are now queued instead of overwriting earlier proposals when categorizing several transactions in a row.

## [0.1.0] - 2026-12-08

### Added
- **Enable Banking Integration**: BankID redirect & manual completion, pagination, pending-to-booked reconciliation, and scheduled sync.
- **Categorization Engine**: Merchant normalization, custom rules with backfill, internal & credit-card transfer pairing, statistical matcher, and manual category locks.
- **50/30/20 Budget & Safe-to-Spend**: Configurable pay cycles, income basis, multi-currency FX conversion (Norges Bank / ECB), recurring bills, and inspectable Safe-to-Spend.
- **API & MCP Server**: Versioned `/api/v1/*` REST API with OpenAPI 3.1 docs, scoped Personal Access Tokens, and Streamable HTTP `/mcp` server.
- **Account Security & Recovery**: Argon2id passwords, TOTP 2FA with recovery codes, active session management, CSRF protection, optional SMTP email verification & password reset, and admin-managed user invitations.

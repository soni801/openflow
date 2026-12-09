import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  KeyRound,
  PieChart,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { ApiError, type AuthUserResponse, api } from '../lib/api';
import { formatDate, formatMinorAmount } from '../lib/format';

interface OverviewTabProps {
  user: AuthUserResponse;
  onNavigateToBudget: () => void;
  onNavigateToTokens: () => void;
}

interface RoadmapPhase {
  phase: number;
  title: string;
  status: 'completed' | 'active' | 'upcoming';
  summary: string;
  exitCriteria: string;
}

const ROADMAP_PHASES: RoadmapPhase[] = [
  {
    phase: 1,
    title: 'Foundation',
    status: 'completed',
    summary:
      'Rust + React workspace, PostgreSQL migrations, Argon2id session auth, scoped PATs, and OpenAPI 3.1 skeleton.',
    exitCriteria: 'Healthy API & database with /api/v1/health and /api/docs.',
  },
  {
    phase: 2,
    title: 'Enable Banking',
    status: 'completed',
    summary:
      'RS256 JWT client, BankID redirect + manual fallback, continuation_key pagination, PDNG → BOOK reconciliation, and 3x/day sync.',
    exitCriteria: 'Sandbox and Restricted Mode sync with zero duplicates.',
  },
  {
    phase: 3,
    title: 'Categorization',
    status: 'completed',
    summary:
      'Merchant text normalizer, rule engine, internal & credit-card transfer pairing, local statistical matcher, and manual locks.',
    exitCriteria: 'Auto-categorization with one-click rule creation & backfill.',
  },
  {
    phase: 4,
    title: 'Budget & Safe-to-Spend',
    status: 'completed',
    summary:
      '50/30/20 budget buckets, configurable pay cycles & income basis, recurring items, multi-currency FX conversion, and Safe-to-Spend.',
    exitCriteria: 'Inspectable Safe-to-Spend and live bucket progress.',
  },
  {
    phase: 5,
    title: 'API & MCP',
    status: 'completed',
    summary:
      'Complete /api/v1/* endpoints, rmcp Streamable HTTP /mcp server (tools, resources, prompts), and audit_logs viewer.',
    exitCriteria: 'External MCP agents query budget and categorize via PATs.',
  },
  {
    phase: 6,
    title: 'Polish & Apple Path',
    status: 'completed',
    summary:
      'PWA offline read caching, CSV/JSON export, automated database backup script, and optional Tauri 2 or SwiftUI client.',
    exitCriteria: 'Daily-driver web/mobile PWA with native Apple expansion.',
  },
];

function isStatusOk(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.toLowerCase();
  return (
    normalized === 'ok' ||
    normalized === 'healthy' ||
    normalized === 'connected' ||
    normalized === 'up'
  );
}

export function OverviewTab({
  user,
  onNavigateToBudget,
  onNavigateToTokens,
}: OverviewTabProps) {
  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth,
    refetchInterval: 15_000,
    retry: 1,
  });

  const budgetQuery = useQuery({
    queryKey: ['budget', 'overview', 'current'],
    queryFn: () => api.getBudgetOverview(),
    retry: 1,
  });

  const apiHealthy = isStatusOk(healthQuery.data?.status);
  const dbHealthy = isStatusOk(healthQuery.data?.database);
  const overallHealthy =
    !healthQuery.isError && healthQuery.isSuccess && apiHealthy && dbHealthy;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Welcome back, {user.display_name}
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Your OpenFlow instance status, active session details, and release
          roadmap.
        </p>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Live System Health Card */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-10 w-10 items-center justify-center rounded-lg border ${
                  healthQuery.isLoading
                    ? 'border-slate-700 bg-slate-800 text-slate-400'
                    : overallHealthy
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                      : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
                }`}
              >
                <Activity className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  System Health
                </h2>
                <p className="text-xs text-slate-400">
                  Polls <code className="text-slate-300">/api/v1/health</code>{' '}
                  every 15s
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void healthQuery.refetch()}
              disabled={healthQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${healthQuery.isFetching ? 'animate-spin' : ''}`}
              />
              <span>Refresh</span>
            </button>
          </div>

          {healthQuery.isError ? (
            <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-medium">Health check failed</p>
                <p className="mt-0.5 text-xs text-rose-300/90">
                  {healthQuery.error instanceof ApiError
                    ? healthQuery.error.detail
                    : healthQuery.error.message}
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>API Server</span>
                  <Server className="h-3.5 w-3.5 text-slate-500" />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      healthQuery.isLoading
                        ? 'bg-slate-500'
                        : apiHealthy
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                          : 'bg-amber-400'
                    }`}
                  />
                  <span className="font-mono text-sm font-medium capitalize text-slate-100">
                    {healthQuery.isLoading
                      ? 'Checking…'
                      : (healthQuery.data?.status ?? 'Unknown')}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>PostgreSQL</span>
                  <Database className="h-3.5 w-3.5 text-slate-500" />
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      healthQuery.isLoading
                        ? 'bg-slate-500'
                        : dbHealthy
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                          : 'bg-rose-400'
                    }`}
                  />
                  <span className="font-mono text-sm font-medium capitalize text-slate-100">
                    {healthQuery.isLoading
                      ? 'Checking…'
                      : (healthQuery.data?.database ?? 'Unknown')}
                  </span>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Version</span>
                  <CheckCircle2 className="h-3.5 w-3.5 text-slate-500" />
                </div>
                <div className="mt-2 font-mono text-sm font-medium tabular-nums text-slate-100">
                  {healthQuery.isLoading
                    ? '—'
                    : (healthQuery.data?.version ?? '—')}
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Account Summary Card */}
        <section className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
                <UserCheck className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Account Summary
                </h2>
                <p className="text-xs text-slate-400">{user.email}</p>
              </div>
            </div>

            <dl className="mt-5 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                <dt className="text-xs text-slate-400">Auth Method</dt>
                <dd className="mt-1.5 flex items-center gap-1.5 font-mono text-sm font-medium text-slate-100">
                  <Shield className="h-3.5 w-3.5 text-emerald-400" />
                  <span>{user.auth_method}</span>
                </dd>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
                <dt className="text-xs text-slate-400">Base Currency</dt>
                <dd className="mt-1.5 font-mono text-sm font-medium text-slate-100">
                  {user.base_currency}
                </dd>
              </div>
            </dl>

            <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3.5">
              <div className="text-xs text-slate-400">Active Session Scopes</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {user.scopes.length > 0 ? (
                  user.scopes.map((scope) => (
                    <span
                      key={scope}
                      className="rounded-md border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 font-mono text-xs text-slate-300"
                    >
                      {scope}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-400">
                    Full interactive web session
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-4">
            <span className="text-xs text-slate-400">
              Need programmatic or MCP access?
            </span>
            <button
              type="button"
              onClick={onNavigateToTokens}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Manage API Tokens</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </section>
      </div>

      {/* Budget & Safe-to-Spend Preview */}
      <section className="rounded-xl border border-slate-800 bg-gradient-to-r from-slate-900/90 via-slate-900/80 to-emerald-950/20 p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <PieChart className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-100">
                  Budget &amp; Safe-to-Spend
                </h2>
                {budgetQuery.data && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      budgetQuery.data.safe_to_spend.binding_constraint ===
                      'budget'
                        ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                        : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    <ShieldAlert className="h-3 w-3" />
                    {budgetQuery.data.safe_to_spend.binding_constraint ===
                    'budget'
                      ? 'Budget-capped'
                      : 'Liquidity-capped'}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                {budgetQuery.data
                  ? `${budgetQuery.data.plan.name} · ${formatDate(budgetQuery.data.period.period_start)} – ${formatDate(budgetQuery.data.period.period_end)}`
                  : 'Live cycle spending, 50/30/20 buckets, and liquidity buffer'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            {budgetQuery.isLoading ? (
              <span className="text-xs text-slate-400">
                Loading budget summary…
              </span>
            ) : budgetQuery.isError || !budgetQuery.data ? (
              <span className="text-xs text-slate-400">
                Budget preview unavailable
              </span>
            ) : (
              <>
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">
                    Safe-to-Spend
                  </div>
                  <div
                    className={`font-mono text-lg font-bold tabular-nums ${
                      budgetQuery.data.safe_to_spend.safe_to_spend_minor > 0
                        ? 'text-emerald-300'
                        : budgetQuery.data.safe_to_spend.safe_to_spend_minor ===
                            0
                          ? 'text-amber-300'
                          : 'text-rose-300'
                    }`}
                  >
                    {formatMinorAmount(
                      budgetQuery.data.safe_to_spend.safe_to_spend_minor,
                      budgetQuery.data.base_currency,
                    )}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">
                    Daily Pace
                  </div>
                  <div className="font-mono text-sm font-semibold tabular-nums text-slate-100">
                    {formatMinorAmount(
                      budgetQuery.data.safe_to_spend.daily_safe_to_spend_minor,
                      budgetQuery.data.base_currency,
                    )}{' '}
                    <span className="text-xs font-normal text-slate-400">
                      / day
                    </span>
                  </div>
                </div>
              </>
            )}

            <button
              type="button"
              onClick={onNavigateToBudget}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
            >
              <span>Open Budget</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Phase Roadmap Preview */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="mb-5 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Implementation Roadmap
            </h2>
            <p className="text-xs text-slate-400">
              OpenFlow phased delivery plan from foundation to MCP &amp; Apple
              expansion
            </p>
          </div>
          <span className="inline-flex w-fit items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            v1.0 Complete
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ROADMAP_PHASES.map((item) => {
            const isActive = item.status === 'active';
            const isCompleted = item.status === 'completed';
            return (
              <div
                key={item.phase}
                className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                  isActive
                    ? 'border-emerald-500/40 bg-emerald-950/20'
                    : isCompleted
                      ? 'border-sky-500/25 bg-slate-950/70'
                      : 'border-slate-800 bg-slate-950/50'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
                      Phase {item.phase}
                    </span>
                    {isActive ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Current
                      </span>
                    ) : isCompleted ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                        <CheckCircle2 className="h-3 w-3" />
                        Completed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-slate-400">
                        <Clock className="h-3 w-3" />
                        Planned
                      </span>
                    )}
                  </div>

                  <h3 className="mt-2 text-sm font-semibold text-slate-100">
                    {item.title}
                  </h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                    {item.summary}
                  </p>
                </div>

                <div className="mt-3 border-t border-slate-800/80 pt-2.5 text-[11px] text-slate-500">
                  <span className="font-medium text-slate-400">Exit: </span>
                  {item.exitCriteria}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

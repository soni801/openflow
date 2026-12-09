import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Database,
  ExternalLink,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  ShieldOff,
  Users,
  XCircle,
} from 'lucide-react';
import { type AdminUserSummary, api } from '../lib/api';
import { formatDate, getErrorMessage } from '../lib/format';
import { AdminInvitationsSection } from './AdminInvitationsSection';
import { UserAvatar } from './UserAvatar';

interface AdminTabProps {
  currentUserEmail: string;
}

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

function RegisteredUserRow({
  user,
  isCurrentUser,
}: {
  user: AdminUserSummary;
  isCurrentUser: boolean;
}) {
  return (
    <tr className="transition hover:bg-slate-900/60">
      <td className="px-4 py-3">
        <div className="flex items-center gap-3">
          <UserAvatar
            name={user.display_name || user.email}
            avatarUrl={user.avatar_url}
            size="sm"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate font-medium text-slate-100">
                {user.display_name}
              </span>
              {isCurrentUser && (
                <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                  You
                </span>
              )}
              {user.is_admin && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  Admin
                </span>
              )}
            </div>
            <div className="truncate text-xs text-slate-400">{user.email}</div>
          </div>
        </div>
      </td>

      <td className="whitespace-nowrap px-4 py-3">
        <span className="rounded border border-slate-700/80 bg-slate-800/80 px-2 py-0.5 font-mono text-xs font-medium text-slate-200">
          {user.base_currency}
        </span>
      </td>

      <td className="whitespace-nowrap px-4 py-3">
        {user.email_verified ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>Verified</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-300">
            <AlertCircle className="h-3.5 w-3.5" />
            <span>Unverified</span>
          </span>
        )}
      </td>

      <td className="whitespace-nowrap px-4 py-3">
        {user.totp_enabled ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Enabled</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/70 px-2.5 py-0.5 text-xs font-medium text-slate-400">
            <ShieldOff className="h-3.5 w-3.5" />
            <span>Disabled</span>
          </span>
        )}
      </td>

      <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-400">
        {formatDate(user.created_at)}
      </td>
    </tr>
  );
}

export function AdminTab({ currentUserEmail }: AdminTabProps) {
  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth,
    refetchInterval: 15_000,
    retry: 1,
  });

  const usersQuery = useQuery({
    queryKey: ['admin', 'users'],
    queryFn: api.listAdminUsers,
  });

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });

  const apiHealthy = isStatusOk(healthQuery.data?.status);
  const dbHealthy = isStatusOk(healthQuery.data?.database);
  const overallHealthy =
    !healthQuery.isError && healthQuery.isSuccess && apiHealthy && dbHealthy;

  const users = usersQuery.data ?? [];
  const emailEnabled = authConfigQuery.data?.email_enabled ?? false;
  const normalizedCurrentEmail = currentUserEmail.trim().toLowerCase();

  return (
    <div className="space-y-6">
      {/* Admin Console Header */}
      <header className="flex flex-col gap-4 rounded-xl border border-emerald-500/25 bg-slate-900/70 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Admin Console</span>
            </span>
            <span className="text-xs text-slate-500">
              Instance operations &amp; user access
            </span>
          </div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            System Administration
          </h1>
          <p className="text-sm text-slate-400">
            Separated from personal finance views. Monitor backend health,
            review registered accounts, and manage user invitations.
          </p>
        </div>

        <div className="shrink-0">
          <a
            href="/api/docs"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2 text-xs font-semibold text-emerald-300 transition hover:border-emerald-400/50 hover:bg-emerald-500/20 hover:text-emerald-200"
          >
            <span>OpenAPI Docs</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </header>

      {/* Live System Health Card */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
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
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200"
          >
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <div>
              <p className="font-medium">Health check failed</p>
              <p className="mt-0.5 text-xs text-rose-300/90">
                {getErrorMessage(healthQuery.error)}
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

      {/* Registered Users Directory Card */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-slate-100">
                  Registered Users
                </h2>
                {usersQuery.isSuccess && (
                  <span className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-300">
                    {users.length} {users.length === 1 ? 'user' : 'users'}
                  </span>
                )}
              </div>
              <p className="mt-1 text-sm text-slate-400">
                Directory of all accounts configured on this OpenFlow instance.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void usersQuery.refetch()}
            disabled={usersQuery.isFetching}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${usersQuery.isFetching ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
        </div>

        {usersQuery.isLoading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading registered users…</span>
          </div>
        ) : usersQuery.isError ? (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{getErrorMessage(usersQuery.error)}</span>
          </div>
        ) : users.length === 0 ? (
          <p className="text-sm text-slate-500">No registered users found.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-800/80 bg-slate-950/40">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-950/70 text-xs font-medium uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-3">
                    User
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Currency
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Email
                  </th>
                  <th scope="col" className="px-4 py-3">
                    2FA
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Joined
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {users.map((u) => (
                  <RegisteredUserRow
                    key={u.id}
                    user={u}
                    isCurrentUser={
                      u.email.trim().toLowerCase() === normalizedCurrentEmail
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* User Invitations Section */}
      <AdminInvitationsSection emailEnabled={emailEnabled} />
    </div>
  );
}

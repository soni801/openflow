import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  ShieldOff,
  Users,
  XCircle,
} from 'lucide-react';
import { type FormEvent, Fragment, useEffect, useState } from 'react';
import {
  type AdminAuditLogItem,
  type AdminUserSummary,
  type AuthUserResponse,
  api,
} from '../lib/api';
import { formatDate, getErrorMessage } from '../lib/format';
import { AdminInvitationsSection } from './AdminInvitationsSection';
import { Modal } from './Modal';
import { DEFAULT_PASSWORD_POLICY } from './PasswordRequirements';
import { SelectDropdown, type SelectOption } from './SelectDropdown';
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
  canDemote,
  onToggleRole,
}: {
  user: AdminUserSummary;
  isCurrentUser: boolean;
  canDemote: boolean;
  onToggleRole: (user: AdminUserSummary, nextIsAdmin: boolean) => void;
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

      <td className="whitespace-nowrap px-4 py-3 text-right">
        {user.is_admin ? (
          <button
            type="button"
            disabled={!canDemote}
            title={
              canDemote
                ? 'Remove administrator privileges'
                : 'Cannot remove the last remaining administrator'
            }
            onClick={() => onToggleRole(user, false)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <ShieldOff className="h-3 w-3" />
            <span>Remove Admin</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onToggleRole(user, true)}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <ShieldCheck className="h-3 w-3" />
            <span>Make Admin</span>
          </button>
        )}
      </td>
    </tr>
  );
}

const AUDIT_PAGE_LIMIT = 50;

const ADMIN_AUDIT_ACTOR_OPTIONS: SelectOption[] = [
  { value: '', label: 'All actors' },
  { value: 'user', label: 'user' },
  { value: 'api_token', label: 'api_token' },
  { value: 'mcp', label: 'mcp' },
  { value: 'system', label: 'system' },
];

const ADMIN_AUDIT_ENTITY_OPTIONS: SelectOption[] = [
  { value: '', label: 'All entities' },
  { value: 'user', label: 'user' },
  { value: 'session', label: 'session' },
  { value: 'invitation', label: 'invitation' },
  { value: 'workspace_share', label: 'workspace_share' },
  { value: 'api_token', label: 'api_token' },
  { value: 'access', label: 'access' },
  { value: 'webhook', label: 'webhook' },
  { value: 'bank_connection', label: 'bank_connection' },
  { value: 'transaction', label: 'transaction' },
  { value: 'budget_plan', label: 'budget_plan' },
  { value: 'category', label: 'category' },
  { value: 'categorization_rule', label: 'categorization_rule' },
];

function formatAuditTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function getActorBadgeClass(actorType: string): string {
  switch (actorType) {
    case 'mcp':
      return 'border-violet-500/30 bg-violet-500/15 text-violet-300';
    case 'api_token':
      return 'border-sky-500/30 bg-sky-500/15 text-sky-300';
    case 'user':
      return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300';
    case 'system':
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function shortenEntityId(entityId: string): string {
  if (entityId.length <= 12) return entityId;
  return `${entityId.slice(0, 8)}…`;
}

function hasDiffPayload(diff: unknown): boolean {
  return diff !== null && diff !== undefined;
}

function AdminAuditLogsSection() {
  const [actorType, setActorType] = useState('');
  const [entityType, setEntityType] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [extraItems, setExtraItems] = useState<AdminAuditLogItem[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null>(null);
  const [hasLoadedMore, setHasLoadedMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const auditQuery = useQuery({
    queryKey: ['admin', 'audit-logs', actorType, entityType],
    queryFn: () =>
      api.listAdminAuditLogs({
        actor_type: actorType || undefined,
        entity_type: entityType || undefined,
        limit: AUDIT_PAGE_LIMIT,
      }),
  });

  function resetPagination() {
    setExtraItems([]);
    setExtraCursor(null);
    setHasLoadedMore(false);
    setLoadMoreError(null);
    setExpandedIds({});
  }

  function handleActorChange(nextActor: string) {
    setActorType(nextActor);
    resetPagination();
  }

  function handleEntityChange(nextEntity: string) {
    setEntityType(nextEntity);
    resetPagination();
  }

  function handleRefresh() {
    resetPagination();
    void auditQuery.refetch();
  }

  function toggleDetails(id: string) {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }

  const baseItems = auditQuery.data?.items ?? [];
  const items =
    extraItems.length === 0
      ? baseItems
      : [
          ...baseItems,
          ...extraItems.filter(
            (extra) => !baseItems.some((base) => base.id === extra.id),
          ),
        ];

  const nextCursor = hasLoadedMore
    ? extraCursor
    : (auditQuery.data?.next_cursor ?? null);

  async function handleLoadMore() {
    if (!nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const response = await api.listAdminAuditLogs({
        actor_type: actorType || undefined,
        entity_type: entityType || undefined,
        cursor: nextCursor,
        limit: AUDIT_PAGE_LIMIT,
      });
      setExtraItems((prev) => {
        const seen = new Set(prev.map((item) => item.id));
        const appended = response.items.filter((item) => !seen.has(item.id));
        return [...prev, ...appended];
      });
      setExtraCursor(response.next_cursor);
      setHasLoadedMore(true);
    } catch (err) {
      setLoadMoreError(getErrorMessage(err));
    } finally {
      setIsLoadingMore(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <History className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-slate-100">
                System Audit Log
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>
                  Privacy-safe: financial amounts &amp; transaction details are
                  redacted
                </span>
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Instance-wide security and configuration events across all user
              accounts.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={auditQuery.isFetching}
          className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${auditQuery.isFetching ? 'animate-spin' : ''}`}
          />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="grid gap-3 sm:max-w-xl sm:grid-cols-2">
        <div>
          <label
            htmlFor="admin-audit-actor-filter"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
          >
            Actor
          </label>
          <SelectDropdown
            id="admin-audit-actor-filter"
            value={actorType}
            onChange={handleActorChange}
            options={ADMIN_AUDIT_ACTOR_OPTIONS}
            placeholder="All actors"
            ariaLabel="Filter system audit log by actor"
          />
        </div>

        <div>
          <label
            htmlFor="admin-audit-entity-filter"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
          >
            Entity
          </label>
          <SelectDropdown
            id="admin-audit-entity-filter"
            value={entityType}
            onChange={handleEntityChange}
            options={ADMIN_AUDIT_ENTITY_OPTIONS}
            placeholder="All entities"
            searchable
            searchPlaceholder="Search entities…"
            ariaLabel="Filter system audit log by entity"
          />
        </div>
      </div>

      {/* Audit log content */}
      {auditQuery.isLoading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading system audit logs…</span>
        </div>
      ) : auditQuery.isError ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{getErrorMessage(auditQuery.error)}</span>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-slate-800/80 bg-slate-950/40 px-4 py-8 text-center">
          <p className="text-sm font-medium text-slate-300">
            No audit log entries match the selected filters.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Mutations across accounts, tokens, webhooks, and settings appear
            here.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-800/80 bg-slate-950/40">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800/80 bg-slate-950/70 text-xs font-medium uppercase tracking-wider text-slate-400">
                  <th scope="col" className="px-4 py-3">
                    Timestamp
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Owner
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Actor
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Action &amp; Entity
                  </th>
                  <th scope="col" className="px-4 py-3 text-right">
                    Details
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {items.map((item) => {
                  const showDetailsToggle = hasDiffPayload(item.diff);
                  const isExpanded = Boolean(expandedIds[item.id]);

                  return (
                    <Fragment key={item.id}>
                      <tr className="transition hover:bg-slate-900/60">
                        <td className="whitespace-nowrap px-4 py-3 text-xs tabular-nums text-slate-400">
                          <time dateTime={item.created_at}>
                            {formatAuditTimestamp(item.created_at)}
                          </time>
                        </td>

                        <td className="px-4 py-3">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium text-slate-200">
                              {item.owner_display_name ||
                                item.owner_email ||
                                item.user_id}
                            </div>
                            {item.owner_display_name && item.owner_email && (
                              <div className="truncate text-xs text-slate-400">
                                {item.owner_email}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${getActorBadgeClass(
                                item.actor_type,
                              )}`}
                            >
                              {item.actor_type}
                            </span>
                            {item.actor_label && (
                              <span className="truncate text-xs text-slate-300">
                                {item.actor_label}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-100">
                              {item.action}
                            </span>
                            <span className="rounded border border-slate-800 bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                              {item.entity_type}
                            </span>
                            {item.entity_id && (
                              <code
                                title={item.entity_id}
                                className="font-mono text-[11px] text-slate-500"
                              >
                                {shortenEntityId(item.entity_id)}
                              </code>
                            )}
                          </div>
                        </td>

                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          {showDetailsToggle ? (
                            <button
                              type="button"
                              onClick={() => toggleDetails(item.id)}
                              aria-expanded={isExpanded}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <span>
                                {isExpanded ? 'Hide details' : 'Details'}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          ) : (
                            <span className="text-xs text-slate-600">—</span>
                          )}
                        </td>
                      </tr>

                      {isExpanded && showDetailsToggle && (
                        <tr className="bg-slate-950/60">
                          <td colSpan={5} className="px-4 py-3">
                            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/90 p-3 font-mono text-xs leading-relaxed text-slate-200">
                              {JSON.stringify(item.diff, null, 2)}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {loadMoreError && (
            <div className="border-t border-slate-800 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
              {loadMoreError}
            </div>
          )}

          {nextCursor && (
            <div className="flex justify-center border-t border-slate-800/80 bg-slate-950/40 px-4 py-3">
              <button
                type="button"
                onClick={() => void handleLoadMore()}
                disabled={isLoadingMore}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-60"
              >
                {isLoadingMore && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>{isLoadingMore ? 'Loading more…' : 'Load more'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function AdminPasswordPolicySection() {
  const queryClient = useQueryClient();
  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });

  const current =
    authConfigQuery.data?.password_policy ?? DEFAULT_PASSWORD_POLICY;
  const [minLength, setMinLength] = useState(current.min_length);
  const [requireUppercase, setRequireUppercase] = useState(
    current.require_uppercase,
  );
  const [requireLowercase, setRequireLowercase] = useState(
    current.require_lowercase,
  );
  const [requireDigit, setRequireDigit] = useState(current.require_digit);
  const [requireSpecial, setRequireSpecial] = useState(current.require_special);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setMinLength(current.min_length);
    setRequireUppercase(current.require_uppercase);
    setRequireLowercase(current.require_lowercase);
    setRequireDigit(current.require_digit);
    setRequireSpecial(current.require_special);
  }, [
    current.min_length,
    current.require_uppercase,
    current.require_lowercase,
    current.require_digit,
    current.require_special,
  ]);

  const updateMutation = useMutation({
    mutationFn: api.updatePasswordPolicy,
    onSuccess: (updated) => {
      setSaveError(null);
      setSaveMessage(
        `Password policy updated (minimum ${updated.min_length} characters).`,
      );
      void queryClient.invalidateQueries({ queryKey: ['auth', 'config'] });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit-logs'] });
    },
    onError: (err) => {
      setSaveMessage(null);
      setSaveError(getErrorMessage(err));
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaveError(null);
    setSaveMessage(null);
    const clamped = Math.min(64, Math.max(10, Math.round(minLength || 12)));
    setMinLength(clamped);
    updateMutation.mutate({
      min_length: clamped,
      require_uppercase: requireUppercase,
      require_lowercase: requireLowercase,
      require_digit: requireDigit,
      require_special: requireSpecial,
    });
  }

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
      <div className="mb-4 flex items-start gap-2.5">
        <KeyRound className="mt-0.5 h-5 w-5 text-emerald-400" />
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Password Policy
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Configure minimum password requirements for registrations,
            invitations, password resets, and password changes.
          </p>
        </div>
      </div>

      {saveError && (
        <div
          role="alert"
          className="mb-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{saveError}</span>
        </div>
      )}

      {saveMessage && (
        <div className="mb-4 flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
          <span>{saveMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="max-w-xs">
          <label
            htmlFor="admin-password-min-length"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
          >
            Minimum Length (10–64)
          </label>
          <input
            id="admin-password-min-length"
            type="number"
            min={10}
            max={64}
            value={minLength}
            onChange={(e) => setMinLength(Number(e.target.value))}
            disabled={updateMutation.isPending}
            className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/40 px-3.5 py-2.5 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={requireUppercase}
              onChange={(e) => setRequireUppercase(e.target.checked)}
              disabled={updateMutation.isPending}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
            />
            <span>Require uppercase letter (A–Z)</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/40 px-3.5 py-2.5 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={requireLowercase}
              onChange={(e) => setRequireLowercase(e.target.checked)}
              disabled={updateMutation.isPending}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
            />
            <span>Require lowercase letter (a–z)</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/40 px-3.5 py-2.5 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={requireDigit}
              onChange={(e) => setRequireDigit(e.target.checked)}
              disabled={updateMutation.isPending}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
            />
            <span>Require number (0–9)</span>
          </label>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/40 px-3.5 py-2.5 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={requireSpecial}
              onChange={(e) => setRequireSpecial(e.target.checked)}
              disabled={updateMutation.isPending}
              className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
            />
            <span>Require special character (!@#$…)</span>
          </label>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={updateMutation.isPending}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
          >
            {updateMutation.isPending && (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            )}
            <span>Save Password Policy</span>
          </button>
        </div>
      </form>
    </section>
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

  const queryClient = useQueryClient();
  const users = usersQuery.data ?? [];
  const adminCount = users.filter((u) => u.is_admin).length;
  const emailEnabled = authConfigQuery.data?.email_enabled ?? false;
  const normalizedCurrentEmail = currentUserEmail.trim().toLowerCase();
  const [roleTarget, setRoleTarget] = useState<{
    user: AdminUserSummary;
    nextIsAdmin: boolean;
  } | null>(null);
  const [roleBanner, setRoleBanner] = useState<{
    variant: 'success' | 'error';
    message: string;
  } | null>(null);

  const roleMutation = useMutation({
    mutationFn: ({ id, is_admin }: { id: string; is_admin: boolean }) =>
      api.updateUserRole(id, is_admin),
    onSuccess: (updated) => {
      const isSelfDemote =
        !updated.is_admin &&
        updated.email.trim().toLowerCase() === normalizedCurrentEmail;
      setRoleTarget(null);
      if (isSelfDemote) {
        queryClient.removeQueries({ queryKey: ['admin'] });
        queryClient.setQueryData<AuthUserResponse | null>(
          ['auth', 'me'],
          (prev) => (prev ? { ...prev, is_admin: false } : prev),
        );
        void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
        return;
      }
      setRoleBanner({
        variant: 'success',
        message: updated.is_admin
          ? `${updated.display_name || updated.email} is now an administrator.`
          : `Removed administrator privileges from ${updated.display_name || updated.email}.`,
      });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'users'] });
      void queryClient.invalidateQueries({ queryKey: ['admin', 'audit-logs'] });
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (err) => {
      setRoleBanner({
        variant: 'error',
        message: getErrorMessage(err),
      });
    },
  });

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

        {roleBanner && (
          <div
            role={roleBanner.variant === 'error' ? 'alert' : 'status'}
            className={`mb-4 flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm ${
              roleBanner.variant === 'error'
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
            }`}
          >
            {roleBanner.variant === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            )}
            <span>{roleBanner.message}</span>
          </div>
        )}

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
                  <th scope="col" className="px-4 py-3 text-right">
                    Actions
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
                    canDemote={!u.is_admin || adminCount > 1}
                    onToggleRole={(targetUser, nextIsAdmin) => {
                      setRoleBanner(null);
                      roleMutation.reset();
                      setRoleTarget({ user: targetUser, nextIsAdmin });
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Password Policy Section */}
      <AdminPasswordPolicySection />

      {/* System Audit Log Section */}
      <AdminAuditLogsSection />

      {/* User Invitations Section */}
      <AdminInvitationsSection emailEnabled={emailEnabled} />

      <Modal
        open={Boolean(roleTarget)}
        onClose={() => {
          if (!roleMutation.isPending) setRoleTarget(null);
        }}
        closeDisabled={roleMutation.isPending}
        labelledBy="admin-role-modal-title"
        alignBottomOnMobile={false}
        panelClassName="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
      >
        {roleTarget && (
          <div className="space-y-4">
            <div>
              <h2
                id="admin-role-modal-title"
                className="text-base font-semibold text-slate-50"
              >
                {roleTarget.nextIsAdmin
                  ? 'Grant Administrator Privileges'
                  : 'Remove Administrator Privileges'}
              </h2>
              <p className="mt-1.5 text-sm text-slate-300">
                {roleTarget.nextIsAdmin ? (
                  <>
                    Promote{' '}
                    <strong className="text-slate-100">
                      {roleTarget.user.display_name || roleTarget.user.email}
                    </strong>{' '}
                    ({roleTarget.user.email}) to administrator? They will gain
                    access to the Admin Console, user directory, invitations,
                    password policy, and system audit logs.
                  </>
                ) : (
                  <>
                    Remove administrator privileges from{' '}
                    <strong className="text-slate-100">
                      {roleTarget.user.display_name || roleTarget.user.email}
                    </strong>{' '}
                    ({roleTarget.user.email})?
                    {roleTarget.user.email.trim().toLowerCase() ===
                      normalizedCurrentEmail && (
                      <span className="mt-2 block text-xs text-amber-300">
                        You are removing your own admin role. You will
                        immediately lose access to the Admin Console.
                      </span>
                    )}
                  </>
                )}
              </p>
            </div>

            {roleMutation.isError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{getErrorMessage(roleMutation.error)}</span>
              </div>
            )}

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={roleMutation.isPending}
                onClick={() => setRoleTarget(null)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={roleMutation.isPending}
                onClick={() =>
                  roleMutation.mutate({
                    id: roleTarget.user.id,
                    is_admin: roleTarget.nextIsAdmin,
                  })
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                  roleTarget.nextIsAdmin
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                }`}
              >
                {roleMutation.isPending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>
                  {roleTarget.nextIsAdmin ? 'Make Admin' : 'Remove Admin'}
                </span>
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

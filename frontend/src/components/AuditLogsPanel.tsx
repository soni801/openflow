import { useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { useState } from 'react';
import { type AuditLogItem, api } from '../lib/api';
import { getErrorMessage } from '../lib/format';

const ACTOR_TYPE_OPTIONS = [
  { value: '', label: 'All actors' },
  { value: 'user', label: 'user' },
  { value: 'api_token', label: 'api_token' },
  { value: 'mcp', label: 'mcp' },
  { value: 'system', label: 'system' },
] as const;

const ENTITY_TYPE_OPTIONS = [
  { value: '', label: 'All entities' },
  { value: 'transaction', label: 'transaction' },
  { value: 'categorization_rule', label: 'categorization_rule' },
  { value: 'budget_plan', label: 'budget_plan' },
  { value: 'budget_buckets', label: 'budget_buckets' },
  { value: 'budget_period', label: 'budget_period' },
  { value: 'recurring_item', label: 'recurring_item' },
  { value: 'category', label: 'category' },
  { value: 'account', label: 'account' },
  { value: 'bank_connection', label: 'bank_connection' },
  { value: 'api_token', label: 'api_token' },
] as const;

const PAGE_LIMIT = 50;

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

export function AuditLogsPanel() {
  const [actorType, setActorType] = useState('');
  const [entityType, setEntityType] = useState('');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const [extraItems, setExtraItems] = useState<AuditLogItem[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null>(null);
  const [hasLoadedMore, setHasLoadedMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  const auditQuery = useQuery({
    queryKey: ['audit-logs', actorType, entityType],
    queryFn: () =>
      api.listAuditLogs({
        actor_type: actorType || undefined,
        entity_type: entityType || undefined,
        limit: PAGE_LIMIT,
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
      const response = await api.listAuditLogs({
        actor_type: actorType || undefined,
        entity_type: entityType || undefined,
        cursor: nextCursor,
        limit: PAGE_LIMIT,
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

  function toggleDiff(id: string) {
    setExpandedIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  }

  return (
    <div className="space-y-4">
      {/* Filter bar */}
      <section className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="grid flex-1 gap-3 sm:max-w-xl sm:grid-cols-2">
          <div>
            <label
              htmlFor="audit-actor-filter"
              className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
            >
              Actor Type
            </label>
            <select
              id="audit-actor-filter"
              value={actorType}
              onChange={(e) => handleActorChange(e.target.value)}
              className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {ACTOR_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="audit-entity-filter"
              className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
            >
              Entity Type
            </label>
            <select
              id="audit-entity-filter"
              value={entityType}
              onChange={(e) => handleEntityChange(e.target.value)}
              className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {ENTITY_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={auditQuery.isFetching}
          className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${auditQuery.isFetching ? 'animate-spin' : ''}`}
          />
          <span>Refresh</span>
        </button>
      </section>

      {/* Audit log entries */}
      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        {auditQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2.5 py-16 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading audit logs…</span>
          </div>
        ) : auditQuery.isError ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <ShieldAlert className="h-8 w-8 text-rose-400" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              Unable to load audit logs
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {getErrorMessage(auditQuery.error)}
            </p>
            <button
              type="button"
              onClick={handleRefresh}
              className="mt-4 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Retry
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-slate-950 text-slate-500">
              <History className="h-5 w-5" />
            </div>
            <h2 className="mt-4 text-sm font-semibold text-slate-200">
              No audit log entries found
            </h2>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              Mutations made via the web UI, REST API tokens, or MCP server will
              appear here with actor attribution and diffs.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {items.map((item) => {
              const isExpanded = Boolean(expandedIds[item.id]);
              const showDiffToggle = hasDiffPayload(item.diff);

              return (
                <li
                  key={item.id}
                  className="p-4 transition hover:bg-slate-900 sm:px-6"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${getActorBadgeClass(
                            item.actor_type,
                          )}`}
                        >
                          {item.actor_type}
                        </span>
                        {item.actor_label && (
                          <span className="text-xs font-medium text-slate-200">
                            {item.actor_label}
                          </span>
                        )}
                        <span className="font-mono text-xs font-semibold text-slate-100">
                          {item.action}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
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
                        </span>
                        <span>·</span>
                        <time
                          dateTime={item.created_at}
                          className="tabular-nums text-slate-400"
                        >
                          {formatAuditTimestamp(item.created_at)}
                        </time>
                      </div>
                    </div>

                    {showDiffToggle && (
                      <button
                        type="button"
                        onClick={() => toggleDiff(item.id)}
                        className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <span>{isExpanded ? 'Hide diff' : 'Show diff'}</span>
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  {isExpanded && showDiffToggle && (
                    <pre className="mt-3 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/90 p-3 font-mono text-xs leading-relaxed text-slate-200">
                      {JSON.stringify(item.diff, null, 2)}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}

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
              {isLoadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{isLoadingMore ? 'Loading more…' : 'Load more'}</span>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}

import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bot,
  Calendar,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  FolderKanban,
  History,
  KeyRound,
  Landmark,
  Layers,
  Link2,
  Loader2,
  Monitor,
  PieChart,
  RefreshCw,
  Repeat,
  ShieldAlert,
  SlidersHorizontal,
  Tag,
  User,
  Users,
  Webhook,
} from 'lucide-react';
import { useState } from 'react';
import { type AuditLogItem, api } from '../lib/api';
import { getErrorMessage } from '../lib/format';
import { SelectDropdown, type SelectOption } from './SelectDropdown';

export interface AuditLogsPanelProps {
  currentUserId?: string;
}

const ACTOR_TYPE_OPTIONS: SelectOption[] = [
  {
    value: '',
    label: 'All actors',
    icon: <Users className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'user',
    label: 'User',
    icon: <User className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'api_token',
    label: 'API Token',
    icon: <KeyRound className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'mcp',
    label: 'MCP',
    icon: <Bot className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    value: 'system',
    label: 'System',
    icon: <Cpu className="h-3.5 w-3.5 text-slate-400" />,
  },
];

const ENTITY_TYPE_OPTIONS: SelectOption[] = [
  {
    value: '',
    label: 'All entities',
    icon: <Layers className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'access',
    label: 'Access',
    icon: <Eye className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'workspace_share',
    label: 'Workspace Share',
    icon: <Users className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'transaction',
    label: 'Transaction',
    icon: <ArrowLeftRight className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'categorization_rule',
    label: 'Categorization Rule',
    icon: <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    value: 'budget_plan',
    label: 'Budget Plan',
    icon: <PieChart className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'budget_buckets',
    label: 'Budget Buckets',
    icon: <FolderKanban className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'budget_period',
    label: 'Budget Period',
    icon: <Calendar className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'recurring_item',
    label: 'Recurring Item',
    icon: <Repeat className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    value: 'category',
    label: 'Category',
    icon: <Tag className="h-3.5 w-3.5 text-amber-400" />,
  },
  {
    value: 'account',
    label: 'Account',
    icon: <Landmark className="h-3.5 w-3.5 text-slate-300" />,
  },
  {
    value: 'bank_connection',
    label: 'Bank Connection',
    icon: <Link2 className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'api_token',
    label: 'API Token',
    icon: <KeyRound className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'webhook',
    label: 'Webhook',
    icon: <Webhook className="h-3.5 w-3.5 text-violet-400" />,
  },
  {
    value: 'user',
    label: 'User',
    icon: <User className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'session',
    label: 'Session',
    icon: <Monitor className="h-3.5 w-3.5 text-slate-300" />,
  },
];

const ACTION_LABEL_OVERRIDES: Record<string, string> = {
  'api.read': 'API Read',
  'mcp.tool_called': 'MCP Tool',
  'mcp.resource_read': 'MCP Resource',
  'workspace.viewed': 'Workspace Viewed',
  'transaction.updated': 'Transaction Updated',
};

const ACTION_UPPERCASE_WORDS = new Set([
  'api',
  'mcp',
  'fx',
  '2fa',
  'totp',
  'csv',
  'id',
]);

function formatActionLabel(action: string): string {
  const override = ACTION_LABEL_OVERRIDES[action];
  if (override) return override;

  return action
    .split(/[._]+/)
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();
      if (ACTION_UPPERCASE_WORDS.has(lower)) {
        return lower.toUpperCase();
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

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

export function AuditLogsPanel({ currentUserId }: AuditLogsPanelProps) {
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
            <SelectDropdown
              id="audit-actor-filter"
              ariaLabel="Filter by actor type"
              value={actorType}
              onChange={handleActorChange}
              options={ACTOR_TYPE_OPTIONS}
            />
          </div>

          <div>
            <label
              htmlFor="audit-entity-filter"
              className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
            >
              Entity Type
            </label>
            <SelectDropdown
              id="audit-entity-filter"
              ariaLabel="Filter by entity type"
              value={entityType}
              onChange={handleEntityChange}
              options={ENTITY_TYPE_OPTIONS}
              searchable
              searchPlaceholder="Search entities…"
            />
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
              Activity via the web UI, REST API tokens, MCP server, or shared
              access will appear here with actor attribution and details.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {items.map((item) => {
              const isExpanded = Boolean(expandedIds[item.id]);
              const showDiffToggle = hasDiffPayload(item.diff);
              const isSharedUser =
                item.actor_type === 'user' &&
                Boolean(item.actor_id) &&
                Boolean(currentUserId) &&
                item.actor_id !== currentUserId;

              return (
                <li
                  key={item.id}
                  className="p-4 transition hover:bg-slate-900 sm:px-6"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            isSharedUser
                              ? 'border-sky-500/30 bg-sky-500/15 text-sky-300'
                              : `font-mono ${getActorBadgeClass(item.actor_type)}`
                          }`}
                        >
                          {isSharedUser ? 'Shared User' : item.actor_type}
                        </span>
                        {item.actor_label && (
                          <span className="text-xs font-medium text-slate-200">
                            {item.actor_label}
                          </span>
                        )}
                        <span className="text-xs font-semibold text-slate-100">
                          {formatActionLabel(item.action)}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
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
                        <span>{isExpanded ? 'Hide details' : 'Show details'}</span>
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

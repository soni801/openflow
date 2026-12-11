import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import {
  type CreateWebhookResponse,
  type WebhookDeliveryItem,
  type WebhookItem,
  api,
} from '../lib/api';
import { formatDateTime, getErrorMessage } from '../lib/format';

const DEFAULT_SUPPORTED_EVENTS = [
  'sync.completed',
  'sync.failed',
  'transaction.uncategorized',
  'budget.threshold_exceeded',
  'rule.created',
  'recurring.detected',
] as const;

const EVENT_DESCRIPTIONS: Record<string, string> = {
  'sync.completed':
    'Fired when a bank account sync finishes and balances/transactions are updated.',
  'sync.failed':
    'Fired when a bank account sync encounters an error or needs reconnection.',
  'transaction.uncategorized':
    'Fired when newly synced transactions arrive without a matching category.',
  'budget.threshold_exceeded':
    'Fired when spending in a budget bucket crosses its configured threshold.',
  'rule.created':
    'Fired when a new automatic categorization rule is created.',
  'recurring.detected':
    'Fired when a new recurring charge or subscription pattern is detected.',
};

const INPUT_CLASS =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60';

function getEventDescription(event: string): string {
  return (
    EVENT_DESCRIPTIONS[event] ??
    `Receive POST notifications whenever ${event} occurs.`
  );
}

function StatusCodeBadge({ statusCode }: { statusCode: number | null }) {
  if (statusCode === null) {
    return (
      <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
        No HTTP response
      </span>
    );
  }
  const isOk = statusCode >= 200 && statusCode < 300;
  return (
    <span
      className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
        isOk
          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
          : 'border-rose-500/30 bg-rose-500/15 text-rose-300'
      }`}
    >
      HTTP {statusCode}
    </span>
  );
}

/**
 * Expandable delivery attempt history for a single webhook endpoint.
 */
function WebhookDeliveriesSection({ webhookId }: { webhookId: string }) {
  const deliveriesQuery = useQuery({
    queryKey: ['webhook-deliveries', webhookId],
    queryFn: () => api.listWebhookDeliveries(webhookId),
  });

  const deliveries = deliveriesQuery.data ?? [];

  return (
    <div className="animate-expand-in mt-4 border-t border-slate-800/80 pt-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Recent Deliveries
          </h4>
          {deliveriesQuery.data && (
            <span className="rounded-full border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-[11px] text-slate-400">
              {deliveries.length}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void deliveriesQuery.refetch()}
          disabled={deliveriesQuery.isFetching}
          className="inline-flex items-center gap-1 rounded-md border border-slate-700/80 bg-slate-800/60 px-2.5 py-1 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3 w-3 ${deliveriesQuery.isFetching ? 'animate-spin' : ''}`}
          />
          <span>Refresh</span>
        </button>
      </div>

      {deliveriesQuery.isLoading ? (
        <div className="space-y-2">
          <div className="skeleton-shimmer h-10 rounded-lg border border-slate-800/80 bg-slate-950/60" />
          <div className="skeleton-shimmer h-10 rounded-lg border border-slate-800/80 bg-slate-950/60" />
        </div>
      ) : deliveriesQuery.isError ? (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
          <span>{getErrorMessage(deliveriesQuery.error)}</span>
        </div>
      ) : deliveries.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-5 text-center text-xs text-slate-400">
          No delivery attempts recorded yet. Send a test notification to verify your endpoint.
        </div>
      ) : (
        <ul className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800 bg-slate-950/60">
          {deliveries.map((delivery) => (
            <li
              key={delivery.id}
              className="flex flex-col gap-1.5 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    delivery.success
                      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                      : 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {delivery.success ? (
                    <CheckCircle2 className="h-3 w-3" />
                  ) : (
                    <AlertCircle className="h-3 w-3" />
                  )}
                  <span>{delivery.success ? 'Success' : 'Failed'}</span>
                </span>

                <code className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                  {delivery.event}
                </code>

                <StatusCodeBadge statusCode={delivery.status_code} />

                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                  {delivery.duration_ms} ms
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                {delivery.error_message && (
                  <span
                    className="max-w-xs truncate text-rose-300/90"
                    title={delivery.error_message}
                  >
                    {delivery.error_message}
                  </span>
                )}
                <time dateTime={delivery.created_at} className="tabular-nums">
                  {formatDateTime(delivery.created_at)}
                </time>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Settings panel for creating, testing, pausing/resuming, inspecting deliveries,
 * and deleting outbound HMAC-SHA256 webhooks.
 */
export function WebhooksPanel() {
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>([
    'sync.completed',
    'sync.failed',
  ]);
  const [formError, setFormError] = useState<string | null>(null);

  const [newlyCreated, setNewlyCreated] =
    useState<CreateWebhookResponse | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [expandedDeliveries, setExpandedDeliveries] = useState<
    Record<string, boolean>
  >({});
  const [testResults, setTestResults] = useState<
    Record<string, { delivery?: WebhookDeliveryItem; error?: string }>
  >({});

  const webhooksQuery = useQuery({
    queryKey: ['webhooks'],
    queryFn: api.listWebhooks,
  });

  const createMutation = useMutation({
    mutationFn: api.createWebhook,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['webhooks'] });
      setNewlyCreated(created);
      setCopiedSecret(false);
      setFormError(null);
      setName('');
      setUrl('');
      setSelectedEvents(['sync.completed', 'sync.failed']);
    },
    onError: (error) => {
      setFormError(getErrorMessage(error));
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.updateWebhook(id, { is_active: isActive }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['webhooks'] });
    },
    onError: (error) => {
      setActionError(getErrorMessage(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: api.deleteWebhook,
    onSuccess: (_data, deletedId) => {
      setActionError(null);
      setConfirmDeleteId(null);
      setExpandedDeliveries((prev) => {
        const next = { ...prev };
        delete next[deletedId];
        return next;
      });
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[deletedId];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ['webhooks'] });
    },
    onError: (error) => {
      setActionError(getErrorMessage(error));
    },
  });

  const testMutation = useMutation({
    mutationFn: api.testWebhook,
    onSuccess: (delivery, webhookId) => {
      setActionError(null);
      setTestResults((prev) => ({
        ...prev,
        [webhookId]: { delivery },
      }));
      void queryClient.invalidateQueries({ queryKey: ['webhooks'] });
      void queryClient.invalidateQueries({
        queryKey: ['webhook-deliveries', webhookId],
      });
    },
    onError: (error, webhookId) => {
      setTestResults((prev) => ({
        ...prev,
        [webhookId]: { error: getErrorMessage(error) },
      }));
    },
  });

  function toggleEvent(eventName: string) {
    setSelectedEvents((prev) =>
      prev.includes(eventName)
        ? prev.filter((item) => item !== eventName)
        : [...prev, eventName],
    );
  }

  function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const trimmedName = name.trim();
    const trimmedUrl = url.trim();

    if (!trimmedName) {
      setFormError('Webhook name is required.');
      return;
    }

    if (!trimmedUrl) {
      setFormError('Endpoint URL is required.');
      return;
    }

    if (selectedEvents.length === 0) {
      setFormError('Select at least one event to subscribe to.');
      return;
    }

    createMutation.mutate({
      name: trimmedName,
      url: trimmedUrl,
      events: selectedEvents,
    });
  }

  async function copySigningSecret(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedSecret(true);
      window.setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      setCopiedSecret(false);
    }
  }

  function toggleDeliveriesPanel(webhookId: string) {
    setExpandedDeliveries((prev) => ({
      ...prev,
      [webhookId]: !prev[webhookId],
    }));
  }

  const supportedEvents =
    webhooksQuery.data?.supported_events?.length
      ? webhooksQuery.data.supported_events
      : [...DEFAULT_SUPPORTED_EVENTS];
  const webhooks: WebhookItem[] = webhooksQuery.data?.webhooks ?? [];
  const allowPrivateIps = webhooksQuery.data?.allow_private_ips;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Outbound Webhooks
        </h1>
        <p className="mt-1 text-sm leading-relaxed text-slate-400">
          Receive real-time signed HTTP POST notifications when events occur in
          your workspace. Payloads are signed with HMAC-SHA256 using{' '}
          <code className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-xs text-slate-200">
            X-OpenFlow-Signature-256
          </code>{' '}
          and{' '}
          <code className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-xs text-slate-200">
            X-OpenFlow-Timestamp
          </code>
          .
        </p>
      </div>

      {/* SSRF Protection Callout */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                SSRF Target Protection
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Private, LAN, and loopback IP addresses are blocked by default
                to prevent Server-Side Request Forgery unless{' '}
                <code className="rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
                  WEBHOOK_ALLOW_PRIVATE_IPS=true
                </code>{' '}
                is configured on the server.
              </p>
            </div>
          </div>

          <div className="shrink-0">
            {webhooksQuery.isLoading ? (
              <div className="skeleton-shimmer h-6 w-40 rounded-full bg-slate-800" />
            ) : allowPrivateIps === true ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 px-3 py-1 text-xs font-medium text-amber-200">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                Private IPs allowed
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Private IPs blocked
              </span>
            )}
          </div>
        </div>
      </section>

      {/* One-time Signing Secret Banner */}
      {newlyCreated && (
        <section
          role="region"
          aria-label="New webhook signing secret"
          className="animate-expand-in rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-5 sm:p-6"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                <KeyRound className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-emerald-200">
                  Webhook created: {newlyCreated.webhook.name}
                </h2>
                <p className="mt-0.5 text-xs text-emerald-300/85">
                  Copy your HMAC signing secret now. For security, it is only
                  displayed once and will not be shown again.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setNewlyCreated(null)}
              aria-label="Dismiss signing secret banner"
              className="rounded-md p-1 text-emerald-300/70 transition hover:bg-emerald-500/15 hover:text-emerald-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3.5 flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="block flex-1 overflow-x-auto rounded-lg border border-emerald-500/30 bg-slate-950/90 px-3.5 py-2.5 font-mono text-xs text-emerald-200 select-all">
              {newlyCreated.signing_secret}
            </code>
            <button
              type="button"
              onClick={() => void copySigningSecret(newlyCreated.signing_secret)}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3.5 py-2.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
            >
              {copiedSecret ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Secret</span>
                </>
              )}
            </button>
          </div>
        </section>
      )}

      {/* Create Webhook Form */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-slate-100">
            Add Webhook Endpoint
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Configure a destination URL and select the workspace events to
            deliver.
          </p>
        </div>

        <form onSubmit={handleCreateSubmit} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="webhook-name"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Name
              </label>
              <input
                id="webhook-name"
                type="text"
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. n8n Finance Automation"
                disabled={createMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor="webhook-url"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Endpoint URL
              </label>
              <input
                id="webhook-url"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/webhooks/openflow"
                disabled={createMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <div className="space-y-2.5 border-t border-slate-800/80 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Subscribed Events
              </span>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedEvents([...supportedEvents])}
                  disabled={createMutation.isPending}
                  className="text-emerald-400 transition hover:text-emerald-300 disabled:opacity-50"
                >
                  Select all
                </button>
                <span className="text-slate-700">·</span>
                <button
                  type="button"
                  onClick={() => setSelectedEvents([])}
                  disabled={createMutation.isPending}
                  className="text-slate-400 transition hover:text-slate-200 disabled:opacity-50"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="grid gap-2.5 sm:grid-cols-2">
              {supportedEvents.map((eventName) => {
                const checked = selectedEvents.includes(eventName);
                return (
                  <label
                    key={eventName}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition ${
                      checked
                        ? 'border-emerald-500/40 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={createMutation.isPending}
                      onChange={() => toggleEvent(eventName)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500 focus:ring-offset-0"
                    />
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-semibold text-slate-100">
                        {eventName}
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-slate-400">
                        {getEventDescription(eventName)}
                      </p>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex justify-end border-t border-slate-800/80 pt-4">
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {createMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Creating…</span>
                </>
              ) : (
                <>
                  <Plus className="h-4 w-4" />
                  <span>Create Webhook</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{actionError}</span>
        </div>
      )}

      {/* Configured Webhooks List */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Configured Webhooks
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Manage active endpoints, test delivery, and inspect recent
              attempts.
            </p>
          </div>
          {webhooksQuery.data && (
            <span className="rounded-full border border-slate-700/80 bg-slate-950/60 px-2.5 py-0.5 font-mono text-xs text-slate-300">
              {webhooks.length}
            </span>
          )}
        </div>

        {webhooksQuery.isLoading ? (
          <div className="space-y-3">
            <div className="skeleton-shimmer h-28 rounded-xl border border-slate-800/80 bg-slate-950/60" />
            <div className="skeleton-shimmer h-28 rounded-xl border border-slate-800/80 bg-slate-950/60" />
          </div>
        ) : webhooksQuery.isError ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <ShieldAlert className="h-8 w-8 text-rose-400" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              Unable to load webhooks
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {getErrorMessage(webhooksQuery.error)}
            </p>
            <button
              type="button"
              onClick={() => void webhooksQuery.refetch()}
              className="mt-4 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              Retry
            </button>
          </div>
        ) : webhooks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-6 py-12 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-800 bg-slate-950 text-slate-500">
              <Webhook className="h-5 w-5" />
            </div>
            <h3 className="mt-3.5 text-sm font-semibold text-slate-200">
              No webhooks configured yet
            </h3>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              Add an endpoint above to start receiving signed event payloads
              from OpenFlow.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {webhooks.map((webhook) => {
              const isToggling =
                toggleActiveMutation.isPending &&
                toggleActiveMutation.variables?.id === webhook.id;
              const isTesting =
                testMutation.isPending && testMutation.variables === webhook.id;
              const isDeleting =
                deleteMutation.isPending &&
                deleteMutation.variables === webhook.id;
              const isConfirmingDelete = confirmDeleteId === webhook.id;
              const isExpanded = Boolean(expandedDeliveries[webhook.id]);
              const inlineTest = testResults[webhook.id];

              return (
                <article
                  key={webhook.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 sm:p-5"
                >
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 flex-1 space-y-2.5">
                      {/* Name & active/paused badge */}
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-100">
                          {webhook.name}
                        </h3>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                            webhook.is_active
                              ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                          }`}
                        >
                          {webhook.is_active ? 'Active' : 'Paused'}
                        </span>
                      </div>

                      {/* Endpoint URL */}
                      <div className="break-all font-mono text-xs text-slate-300">
                        {webhook.url}
                      </div>

                      {/* Subscribed event pills */}
                      <div className="flex flex-wrap gap-1.5">
                        {webhook.events.map((ev) => (
                          <span
                            key={ev}
                            className="rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                          >
                            {ev}
                          </span>
                        ))}
                      </div>

                      {/* Last delivery status */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                        {webhook.last_triggered_at ? (
                          <>
                            <span className="inline-flex items-center gap-1.5">
                              <Clock className="h-3.5 w-3.5 text-slate-500" />
                              <span>
                                Last triggered{' '}
                                <time
                                  dateTime={webhook.last_triggered_at}
                                  className="tabular-nums text-slate-300"
                                >
                                  {formatDateTime(webhook.last_triggered_at)}
                                </time>
                              </span>
                            </span>
                            <StatusCodeBadge
                              statusCode={webhook.last_status_code}
                            />
                            {webhook.last_error && (
                              <span
                                className="max-w-md truncate text-rose-300"
                                title={webhook.last_error}
                              >
                                {webhook.last_error}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-slate-500">
                            <Clock className="h-3.5 w-3.5" />
                            <span>Never triggered yet</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
                      <button
                        type="button"
                        disabled={isToggling || isDeleting}
                        onClick={() => {
                          setActionError(null);
                          toggleActiveMutation.mutate({
                            id: webhook.id,
                            isActive: !webhook.is_active,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {isToggling ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : webhook.is_active ? (
                          <Pause className="h-3.5 w-3.5 text-amber-300" />
                        ) : (
                          <Play className="h-3.5 w-3.5 text-emerald-400" />
                        )}
                        <span>{webhook.is_active ? 'Pause' : 'Resume'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isTesting || isDeleting}
                        onClick={() => {
                          setActionError(null);
                          testMutation.mutate(webhook.id);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {isTesting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        <span>Send Test</span>
                      </button>

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => toggleDeliveriesPanel(webhook.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
                      >
                        <span>Deliveries</span>
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {isConfirmingDelete ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => deleteMutation.mutate(webhook.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 disabled:opacity-60"
                          >
                            {isDeleting && (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            )}
                            <span>Confirm Delete</span>
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={isDeleting}
                          aria-label={`Delete webhook ${webhook.name}`}
                          onClick={() => setConfirmDeleteId(webhook.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Inline Test Result */}
                  {inlineTest && (
                    <div
                      role={
                        inlineTest.error || !inlineTest.delivery?.success
                          ? 'alert'
                          : 'status'
                      }
                      className={`animate-expand-in mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                        inlineTest.delivery?.success
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        {inlineTest.delivery?.success ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                        ) : (
                          <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                        )}
                        {inlineTest.error ? (
                          <span>Test failed: {inlineTest.error}</span>
                        ) : inlineTest.delivery ? (
                          <>
                            <span className="font-medium">
                              Test{' '}
                              {inlineTest.delivery.success
                                ? 'delivered'
                                : 'failed'}
                            </span>
                            <StatusCodeBadge
                              statusCode={inlineTest.delivery.status_code}
                            />
                            <span className="font-mono text-[11px] tabular-nums opacity-85">
                              {inlineTest.delivery.duration_ms} ms
                            </span>
                            {inlineTest.delivery.error_message && (
                              <span className="text-rose-200/90">
                                · {inlineTest.delivery.error_message}
                              </span>
                            )}
                          </>
                        ) : null}
                      </div>

                      <button
                        type="button"
                        aria-label="Dismiss test result"
                        onClick={() =>
                          setTestResults((prev) => {
                            const next = { ...prev };
                            delete next[webhook.id];
                            return next;
                          })
                        }
                        className="rounded p-0.5 opacity-70 transition hover:opacity-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {/* Expandable Deliveries */}
                  {isExpanded && (
                    <WebhookDeliveriesSection webhookId={webhook.id} />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

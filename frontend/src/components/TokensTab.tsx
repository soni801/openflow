import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Bot,
  Check,
  Copy,
  History,
  KeyRound,
  Loader2,
  Plus,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type ApiTokenSummary,
  type CreateApiTokenResponse,
  type TokenScope,
  VALID_TOKEN_SCOPES,
  api,
} from '../lib/api';
import { formatDate, getErrorMessage } from '../lib/format';
import { AuditLogsPanel } from './AuditLogsPanel';

type TokensSubTab = 'tokens' | 'audit';

const MCP_RESOURCES = [
  'openflow://budget/current',
  'openflow://accounts',
  'openflow://categories',
] as const;

const MCP_PROMPTS = [
  'monthly_review',
  'triage_uncategorized',
  'subscription_audit',
] as const;

const SCOPE_DESCRIPTIONS: Record<TokenScope, string> = {
  'read:accounts': 'Read connected bank accounts and balances',
  'read:transactions': 'Search and view transaction history',
  'write:transactions': 'Categorize transactions and edit notes',
  'read:budget': 'Read budget plans, buckets, and Safe-to-Spend',
  'write:budget': 'Modify budget plans, buckets, and rules',
  'sync:trigger': 'Trigger manual bank account syncs',
};

const EXPIRATION_PRESETS = [
  { value: 'never', label: 'No expiration' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '180', label: '180 days' },
  { value: '365', label: '365 days' },
  { value: 'custom', label: 'Custom days…' },
] as const;

type ExpirationPreset = (typeof EXPIRATION_PRESETS)[number]['value'];

function getTokenStatus(token: ApiTokenSummary): {
  label: string;
  className: string;
  isRevoked: boolean;
} {
  if (token.revoked_at) {
    return {
      label: 'Revoked',
      className:
        'border-rose-500/30 bg-rose-500/10 text-rose-300',
      isRevoked: true,
    };
  }
  if (token.expires_at && new Date(token.expires_at).getTime() <= Date.now()) {
    return {
      label: 'Expired',
      className:
        'border-amber-500/30 bg-amber-500/10 text-amber-300',
      isRevoked: false,
    };
  }
  return {
    label: 'Active',
    className:
      'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
    isRevoked: false,
  };
}

export function TokensTab() {
  const queryClient = useQueryClient();

  const [subTab, setSubTab] = useState<TokensSubTab>('tokens');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [tokenName, setTokenName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<TokenScope[]>([
    'read:accounts',
    'read:transactions',
    'read:budget',
  ]);
  const [expirationPreset, setExpirationPreset] =
    useState<ExpirationPreset>('90');
  const [customDays, setCustomDays] = useState('60');
  const [formError, setFormError] = useState<string | null>(null);

  const [newlyCreated, setNewlyCreated] =
    useState<CreateApiTokenResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  const tokensQuery = useQuery({
    queryKey: ['tokens'],
    queryFn: api.listTokens,
  });

  const createMutation = useMutation({
    mutationFn: api.createToken,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      setNewlyCreated(created);
      setCopied(false);
      setIsCreateOpen(false);
      resetForm();
    },
  });

  const revokeMutation = useMutation({
    mutationFn: api.revokeToken,
    onSuccess: () => {
      setConfirmRevokeId(null);
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  useEffect(() => {
    if (!isCreateOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !createMutation.isPending) {
        setIsCreateOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCreateOpen, createMutation.isPending]);

  function resetForm() {
    setTokenName('');
    setSelectedScopes(['read:accounts', 'read:transactions', 'read:budget']);
    setExpirationPreset('90');
    setCustomDays('60');
    setFormError(null);
    createMutation.reset();
  }

  function openCreateModal() {
    resetForm();
    setIsCreateOpen(true);
  }

  function toggleScope(scope: TokenScope) {
    setSelectedScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    const trimmedName = tokenName.trim();
    if (!trimmedName) {
      setFormError('Please provide a descriptive token name.');
      return;
    }

    if (selectedScopes.length === 0) {
      setFormError('Select at least one permission scope.');
      return;
    }

    let expiresInDays: number | null = null;
    if (expirationPreset === 'custom') {
      const parsed = Number.parseInt(customDays, 10);
      if (!Number.isFinite(parsed) || parsed < 1) {
        setFormError('Custom expiration must be at least 1 day.');
        return;
      }
      expiresInDays = parsed;
    } else if (expirationPreset !== 'never') {
      expiresInDays = Number.parseInt(expirationPreset, 10);
    }

    createMutation.mutate({
      name: trimmedName,
      scopes: selectedScopes,
      expires_in_days: expiresInDays,
    });
  }

  async function copyText(
    value: string,
    onCopiedChange: (value: boolean) => void,
  ) {
    try {
      await navigator.clipboard.writeText(value);
      onCopiedChange(true);
      window.setTimeout(() => onCopiedChange(false), 2500);
    } catch {
      onCopiedChange(false);
    }
  }

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const mcpEndpoint = `${origin}/mcp`;
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        openflow: {
          type: 'http',
          url: mcpEndpoint,
          headers: {
            Authorization: 'Bearer <YOUR_OPENFLOW_PAT>',
          },
        },
      },
    },
    null,
    2,
  );

  const tokens = tokensQuery.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            API &amp; MCP
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Scoped Personal Access Tokens (PATs), Streamable HTTP{' '}
            <code className="text-slate-300">/mcp</code> server setup, and
            mutation audit logs.
          </p>
        </div>

        {subTab === 'tokens' && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex w-fit items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40"
          >
            <Plus className="h-4 w-4" />
            <span>Create Token</span>
          </button>
        )}
      </div>

      {/* Sub-tabs */}
      <div
        role="tablist"
        aria-label="API and MCP sections"
        className="inline-flex rounded-xl border border-slate-800 bg-slate-900/70 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'tokens'}
          onClick={() => setSubTab('tokens')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
            subTab === 'tokens'
              ? 'bg-slate-800 text-slate-50 shadow-xs'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
          <span>Tokens &amp; MCP</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'audit'}
          onClick={() => setSubTab('audit')}
          className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
            subTab === 'audit'
              ? 'bg-slate-800 text-slate-50 shadow-xs'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <History className="h-3.5 w-3.5" />
          <span>Audit Log</span>
        </button>
      </div>

      {subTab === 'audit' ? (
        <AuditLogsPanel />
      ) : (
        <>
          {/* One-time plaintext token banner */}
          {newlyCreated && (
            <div
              role="region"
              aria-label="New API token"
              className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4 sm:p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                    <KeyRound className="h-4 w-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-semibold text-emerald-200">
                      Token created: {newlyCreated.token.name}
                    </h2>
                    <p className="mt-0.5 text-xs text-emerald-300/80">
                      Copy this token now. For security, OpenFlow only hashes
                      and stores it once — you will not be able to see the full
                      token again.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setNewlyCreated(null)}
                  aria-label="Dismiss new token banner"
                  className="rounded-md p-1 text-emerald-300/70 transition hover:bg-emerald-500/15 hover:text-emerald-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-3.5 flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="block flex-1 overflow-x-auto rounded-lg border border-emerald-500/30 bg-slate-950/90 px-3.5 py-2.5 font-mono text-xs text-emerald-200 select-all">
                  {newlyCreated.plaintext_token}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(newlyCreated.plaintext_token, setCopied)
                  }
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3.5 py-2.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-300" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Token</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Revoke mutation error banner */}
          {revokeMutation.isError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(revokeMutation.error)}</span>
            </div>
          )}

          {/* Tokens List */}
          <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
            {tokensQuery.isLoading ? (
              <div className="flex items-center justify-center gap-2.5 py-16 text-sm text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                <span>Loading API tokens…</span>
              </div>
            ) : tokensQuery.isError ? (
              <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                <ShieldAlert className="h-8 w-8 text-rose-400" />
                <p className="mt-3 text-sm font-medium text-slate-200">
                  Unable to load API tokens
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  {getErrorMessage(tokensQuery.error)}
                </p>
                <button
                  type="button"
                  onClick={() => void tokensQuery.refetch()}
                  className="mt-4 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  Retry
                </button>
              </div>
            ) : tokens.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-slate-800 bg-slate-950 text-slate-500">
                  <KeyRound className="h-5 w-5" />
                </div>
                <h2 className="mt-4 text-sm font-semibold text-slate-200">
                  No API tokens yet
                </h2>
                <p className="mt-1 max-w-sm text-xs text-slate-400">
                  Create a scoped Personal Access Token to connect AI agents via
                  MCP or automate requests against the REST API.
                </p>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="mt-5 inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Create your first token</span>
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-slate-800/80">
                {tokens.map((token) => {
                  const status = getTokenStatus(token);
                  const isConfirming = confirmRevokeId === token.id;
                  const isRevokingThis =
                    revokeMutation.isPending &&
                    revokeMutation.variables === token.id;

                  return (
                    <li
                      key={token.id}
                      className="flex flex-col gap-4 p-4 transition hover:bg-slate-900 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-5"
                    >
                      <div className="min-w-0 flex-1 space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span
                            className={`text-sm font-semibold ${
                              status.isRevoked
                                ? 'text-slate-400 line-through'
                                : 'text-slate-100'
                            }`}
                          >
                            {token.name}
                          </span>
                          <code className="rounded border border-slate-700/80 bg-slate-950 px-2 py-0.5 font-mono text-xs text-slate-300">
                            {token.token_prefix}…
                          </code>
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${status.className}`}
                          >
                            {status.label}
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {token.scopes.map((scope) => (
                            <span
                              key={scope}
                              className="rounded-md border border-slate-800 bg-slate-950/80 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                            >
                              {scope}
                            </span>
                          ))}
                        </div>

                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                          <span>Created {formatDate(token.created_at)}</span>
                          <span>
                            Last used:{' '}
                            {token.last_used_at
                              ? formatDate(token.last_used_at)
                              : 'Never'}
                          </span>
                          {token.expires_at && (
                            <span>Expires {formatDate(token.expires_at)}</span>
                          )}
                          {token.revoked_at && (
                            <span className="text-rose-300/80">
                              Revoked {formatDate(token.revoked_at)}
                            </span>
                          )}
                        </div>
                      </div>

                      {!status.isRevoked && (
                        <div className="flex shrink-0 items-center gap-2">
                          {isConfirming ? (
                            <>
                              <button
                                type="button"
                                disabled={isRevokingThis}
                                onClick={() => revokeMutation.mutate(token.id)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/30 disabled:opacity-60"
                              >
                                {isRevokingThis && (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                )}
                                <span>Confirm Revoke</span>
                              </button>
                              <button
                                type="button"
                                disabled={isRevokingThis}
                                onClick={() => setConfirmRevokeId(null)}
                                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-700"
                              >
                                Cancel
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(token.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              <span>Revoke</span>
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* MCP Server Setup Card */}
          <section className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-violet-500/30 bg-violet-500/10 text-violet-300">
                  <Bot className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold text-slate-100">
                      MCP Server Setup (<code className="font-mono text-sm text-violet-300">/mcp</code>)
                    </h2>
                    <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-300">
                      Streamable HTTP
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    Connect MCP-compatible AI assistants using a Personal Access
                    Token above. All MCP mutations are audit-logged under{' '}
                    <code className="text-violet-300">actor_type = mcp</code>.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSubTab('audit')}
                className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
              >
                <History className="h-3.5 w-3.5 text-violet-300" />
                <span>View Audit Log</span>
              </button>
            </div>

            {/* Streamable HTTP Endpoint URL */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium uppercase tracking-wider text-slate-400">
                Streamable HTTP Endpoint
              </div>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="block flex-1 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/80 px-3.5 py-2.5 font-mono text-xs text-slate-200 select-all">
                  {mcpEndpoint}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(mcpEndpoint, setCopiedEndpoint)
                  }
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  {copiedEndpoint ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy URL</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Client JSON configuration snippet */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-slate-400">
                  <Terminal className="h-3.5 w-3.5 text-slate-500" />
                  <span>Client Configuration</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(mcpConfigSnippet, setCopiedConfig)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  {copiedConfig ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copied JSON</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy JSON</span>
                    </>
                  )}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/90 p-4 font-mono text-xs leading-relaxed text-emerald-200/90">
                {mcpConfigSnippet}
              </pre>
            </div>

            {/* Capabilities summary */}
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-100">
                    12 Tools
                  </span>
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-300">
                    Read &amp; Write
                  </span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  Query accounts, search/categorize transactions, manage rules,
                  inspect budget &amp; Safe-to-Spend, manage recurring items,
                  and trigger bank syncs.
                </p>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-100">
                    3 Resources
                  </span>
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300">
                    Live Context
                  </span>
                </div>
                <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-300">
                  {MCP_RESOURCES.map((uri) => (
                    <li key={uri} className="truncate">
                      {uri}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-100">
                    3 Prompts
                  </span>
                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-violet-300">
                    Workflows
                  </span>
                </div>
                <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-300">
                  {MCP_PROMPTS.map((prompt) => (
                    <li key={prompt}>{prompt}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>
        </>
      )}

      {/* Create Token Modal */}
      {isCreateOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => {
            if (!createMutation.isPending) setIsCreateOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-token-title"
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="create-token-title"
                  className="text-lg font-semibold text-slate-50"
                >
                  Create API Token
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Grant least-privilege scopes for external scripts or MCP
                  clients.
                </p>
              </div>
              <button
                type="button"
                disabled={createMutation.isPending}
                onClick={() => setIsCreateOpen(false)}
                aria-label="Close modal"
                className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {(formError || createMutation.error) && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>
                  {formError ?? getErrorMessage(createMutation.error)}
                </span>
              </div>
            )}

            <form onSubmit={handleCreateSubmit} className="mt-5 space-y-5">
              <div>
                <label
                  htmlFor="token-name"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Token Name
                </label>
                <input
                  id="token-name"
                  type="text"
                  required
                  value={tokenName}
                  onChange={(e) => setTokenName(e.target.value)}
                  placeholder="Claude Desktop MCP"
                  disabled={createMutation.isPending}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>

              <div>
                <label
                  htmlFor="token-expiration"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Expiration
                </label>
                <div className="flex flex-col gap-2.5 sm:flex-row">
                  <select
                    id="token-expiration"
                    value={expirationPreset}
                    onChange={(e) =>
                      setExpirationPreset(e.target.value as ExpirationPreset)
                    }
                    disabled={createMutation.isPending}
                    className="flex-1 rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  >
                    {EXPIRATION_PRESETS.map((preset) => (
                      <option key={preset.value} value={preset.value}>
                        {preset.label}
                      </option>
                    ))}
                  </select>

                  {expirationPreset === 'custom' && (
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        max={3650}
                        aria-label="Expiration in days"
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                        disabled={createMutation.isPending}
                        className="w-28 rounded-lg border border-slate-700/80 bg-slate-950/70 px-3 py-2.5 text-sm text-slate-100 tabular-nums focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                      />
                      <span className="text-xs text-slate-400">days</span>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
                    Scopes
                  </span>
                  <div className="flex gap-3 text-xs">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedScopes([...VALID_TOKEN_SCOPES])
                      }
                      className="text-emerald-400 hover:text-emerald-300"
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedScopes([])}
                      className="text-slate-400 hover:text-slate-200"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  {VALID_TOKEN_SCOPES.map((scope) => {
                    const checked = selectedScopes.includes(scope);
                    return (
                      <label
                        key={scope}
                        className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 transition ${
                          checked
                            ? 'border-emerald-500/40 bg-emerald-500/10'
                            : 'border-slate-800 bg-slate-950/50 hover:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(scope)}
                          disabled={createMutation.isPending}
                          className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-900 accent-emerald-500"
                        />
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-medium text-slate-100">
                            {scope}
                          </div>
                          <div className="mt-0.5 text-[11px] leading-snug text-slate-400">
                            {SCOPE_DESCRIPTIONS[scope]}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-slate-800 pt-4">
                <button
                  type="button"
                  disabled={createMutation.isPending}
                  onClick={() => setIsCreateOpen(false)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createMutation.isPending}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {createMutation.isPending && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>Generate Token</span>
                </button>
              </div>
            </form>
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}

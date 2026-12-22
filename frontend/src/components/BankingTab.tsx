import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  CreditCard,
  Eye,
  History,
  Landmark,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import {
  type AspspInfo,
  type BankAccount,
  type BankConnection,
  type SyncRunSummary,
  api,
} from '../lib/api';
import {
  formatDate,
  formatDateTime,
  formatMinorAmount,
  getErrorMessage,
  maskAccountIdentifier,
} from '../lib/format';
import { BalanceHistoryChart } from './BalanceHistoryChart';
import { Modal } from './Modal';

export interface BankingBanner {
  type: 'success' | 'error';
  message: string;
}

interface BankingTabProps {
  initialBanner?: BankingBanner | null;
  onDismissInitialBanner?: () => void;
  canWrite?: boolean;
  isOwner?: boolean;
}

const COUNTRIES = [
  { code: 'NO', label: 'Norway (NO)' },
  { code: 'SE', label: 'Sweden (SE)' },
  { code: 'DK', label: 'Denmark (DK)' },
  { code: 'FI', label: 'Finland (FI)' },
  { code: 'XX', label: 'Sandbox (XX)' },
] as const;

type BankProviderChoice = 'simplefin' | 'teller' | 'enable_banking';
const PROVIDER_STORAGE_KEY = 'openflow.bankProvider';

interface TellerEnrollment {
  accessToken: string;
  user?: { id?: string };
  enrollment?: { id?: string; institution?: { name?: string } };
}

interface TellerConnectInstance {
  open: () => void;
  destroy?: () => void;
}

declare global {
  interface Window {
    TellerConnect?: {
      setup: (config: {
        applicationId: string;
        environment?: string;
        products: string[];
        enrollmentId?: string;
        onSuccess: (enrollment: TellerEnrollment) => void;
        onExit?: () => void;
        onInit?: () => void;
      }) => TellerConnectInstance;
    };
  }
}

let tellerScriptPromise: Promise<void> | null = null;

function loadTellerConnect(): Promise<void> {
  if (window.TellerConnect) return Promise.resolve();
  if (!tellerScriptPromise) {
    tellerScriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.teller.io/connect/connect.js';
      script.onload = () => resolve();
      script.onerror = () => {
        tellerScriptPromise = null;
        reject(new Error('Could not load Teller Connect. Check your connection.'));
      };
      document.head.appendChild(script);
    });
  }
  return tellerScriptPromise;
}

function readStoredProvider(): BankProviderChoice | null {
  try {
    const v = window.localStorage.getItem(PROVIDER_STORAGE_KEY);
    if (v === 'simplefin' || v === 'teller' || v === 'enable_banking') return v;
  } catch {
    // storage unavailable
  }
  return null;
}

const ACCOUNT_TYPES = [
  { value: 'checking', label: 'Checking' },
  { value: 'savings', label: 'Savings' },
  { value: 'credit_card', label: 'Credit Card' },
] as const;

function getConnectionStatusBadge(conn: BankConnection): {
  label: string;
  className: string;
} {
  switch (conn.status) {
    case 'active':
      return {
        label: 'Active',
        className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
      };
    case 'expiring_soon':
      return {
        label:
          conn.days_until_expiry !== null
            ? `Expiring soon (${conn.days_until_expiry}d left)`
            : 'Expiring soon',
        className: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
      };
    case 'expired':
      return {
        label: 'Expired',
        className: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      };
    case 'error':
      return {
        label: 'Error',
        className: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
      };
    default:
      return {
        label: conn.status.replace(/_/g, ' '),
        className: 'border-slate-700 bg-slate-800 text-slate-300',
      };
  }
}

function getSyncRunStatusBadge(status: string): string {
  switch (status.toLowerCase()) {
    case 'succeeded':
    case 'completed':
    case 'success':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'running':
    case 'in_progress':
    case 'pending':
      return 'border-sky-500/30 bg-sky-500/10 text-sky-300';
    case 'failed':
    case 'error':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function getAccountTypeLabel(accountType: string): string {
  switch (accountType) {
    case 'checking':
      return 'Checking';
    case 'savings':
      return 'Savings';
    case 'credit_card':
      return 'Credit Card';
    default:
      return accountType.replace(/_/g, ' ');
  }
}

function getAccountTypeBadgeClass(accountType: string): string {
  switch (accountType) {
    case 'checking':
      return 'border-sky-500/30 bg-sky-500/10 text-sky-300';
    case 'savings':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'credit_card':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function SyncRunsPanel({ connectionId }: { connectionId: string }) {
  const runsQuery = useQuery({
    queryKey: ['sync-runs', connectionId],
    queryFn: () => api.listSyncRuns(connectionId),
  });

  if (runsQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 border-t border-slate-800/80 pt-3 text-xs text-slate-400">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
        <span>Loading sync history…</span>
      </div>
    );
  }

  if (runsQuery.isError) {
    return (
      <div className="border-t border-slate-800/80 pt-3 text-xs text-rose-300">
        Failed to load sync history: {getErrorMessage(runsQuery.error)}
      </div>
    );
  }

  const runs = runsQuery.data ?? [];
  if (runs.length === 0) {
    return (
      <div className="border-t border-slate-800/80 pt-3 text-xs text-slate-400">
        No sync runs recorded yet.
      </div>
    );
  }

  return (
    <div className="space-y-2 border-t border-slate-800/80 pt-3">
      <div className="text-xs font-medium text-slate-400">
        Recent Sync Runs
      </div>
      <div className="space-y-1.5">
        {runs.map((run: SyncRunSummary) => (
          <div
            key={run.id}
            className="flex flex-col gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded border px-1.5 py-0.5 font-medium capitalize ${getSyncRunStatusBadge(run.status)}`}
              >
                {run.status}
              </span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                {run.trigger}
              </span>
              <span className="text-slate-400">
                {formatDateTime(run.started_at)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-slate-300">
              <span>Fetched: {run.fetched_count}</span>
              <span className="text-emerald-300">
                Inserted: {run.inserted_count}
              </span>
              <span className="text-sky-300">Updated: {run.updated_count}</span>
            </div>

            {(run.error_code || run.error_message) && (
              <div className="w-full text-[11px] text-rose-300 sm:mt-0.5">
                {run.error_code ? `[${run.error_code}] ` : ''}
                {run.error_message}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

interface AccountRowProps {
  account: BankAccount;
  canWrite?: boolean;
  onUpdated: (message: string) => void;
}

function AccountRow({ account, canWrite = true, onUpdated }: AccountRowProps) {
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [displayName, setDisplayName] = useState(account.display_name ?? '');
  const [accountType, setAccountType] = useState(account.account_type);
  const [includeInBudget, setIncludeInBudget] = useState(
    account.include_in_budget,
  );
  const [includeInSafeToSpend, setIncludeInSafeToSpend] = useState(
    account.include_in_safe_to_spend,
  );

  const updateMutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.updateAccount>[1]) =>
      api.updateAccount(account.id, payload),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      setIsEditing(false);
      onUpdated(`Updated "${updated.display_name || updated.name}".`);
    },
  });

  function startEditing() {
    if (!canWrite) return;
    setDisplayName(account.display_name ?? '');
    setAccountType(account.account_type);
    setIncludeInBudget(account.include_in_budget);
    setIncludeInSafeToSpend(account.include_in_safe_to_spend);
    updateMutation.reset();
    setIsEditing(true);
  }

  function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canWrite) return;
    const trimmed = displayName.trim();
    updateMutation.mutate({
      display_name: trimmed ? trimmed : null,
      account_type: accountType,
      include_in_budget: includeInBudget,
      include_in_safe_to_spend: includeInSafeToSpend,
    });
  }

  const label = account.display_name || account.name;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 transition hover:border-slate-700/80">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-slate-100">
              {label}
            </h3>
            <span
              className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${getAccountTypeBadgeClass(account.account_type)}`}
            >
              {getAccountTypeLabel(account.account_type)}
            </span>
            {!account.connection_id && (
              <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                Manual / Disconnected
              </span>
            )}
            {account.is_archived && (
              <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-400">
                Archived
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
            {account.display_name && account.display_name !== account.name && (
              <span>Original: {account.name}</span>
            )}
            <span className="font-mono text-slate-300">
              {maskAccountIdentifier(account.iban, account.bban)}
            </span>
            <span>Updated {formatDate(account.updated_at)}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span
              className={`rounded border px-2 py-0.5 text-[11px] ${
                account.include_in_budget
                  ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-800 bg-slate-900 text-slate-500'
              }`}
            >
              {account.include_in_budget ? 'In Budget' : 'Excluded from Budget'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 text-[11px] ${
                account.include_in_safe_to_spend
                  ? 'border-sky-500/25 bg-sky-500/10 text-sky-300'
                  : 'border-slate-800 bg-slate-900 text-slate-500'
              }`}
            >
              {account.include_in_safe_to_spend
                ? 'In Safe-to-Spend'
                : 'Excluded from Safe-to-Spend'}
            </span>
          </div>
        </div>

        <div className="flex items-start justify-between gap-4 sm:justify-end">
          <div className="text-left sm:text-right">
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-100">
              {formatMinorAmount(account.booked_balance_minor, account.currency)}
            </div>
            <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-400">
              Available:{' '}
              {formatMinorAmount(
                account.available_balance_minor,
                account.currency,
              )}
            </div>
          </div>

          {canWrite && !isEditing && (
            <button
              type="button"
              onClick={startEditing}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>Edit</span>
            </button>
          )}
        </div>
      </div>

      {canWrite && isEditing && (
        <form
          onSubmit={handleSave}
          className="mt-4 space-y-3 border-t border-slate-800 pt-4"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor={`acct-name-${account.id}`}
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Display Name
              </label>
              <input
                id={`acct-name-${account.id}`}
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={account.name}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor={`acct-type-${account.id}`}
                className="mb-1 block text-xs font-medium text-slate-300"
              >
                Account Type
              </label>
              <select
                id={`acct-type-${account.id}`}
                value={accountType}
                onChange={(e) => setAccountType(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {ACCOUNT_TYPES.map((typeOption) => (
                  <option key={typeOption.value} value={typeOption.value}>
                    {typeOption.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={includeInBudget}
                onChange={(e) => setIncludeInBudget(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
              />
              <span>Include in Budget</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={includeInSafeToSpend}
                onChange={(e) => setIncludeInSafeToSpend(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
              />
              <span>Include in Safe-to-Spend</span>
            </label>
          </div>

          {updateMutation.isError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{getErrorMessage(updateMutation.error)}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsEditing(false)}
              disabled={updateMutation.isPending}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {updateMutation.isPending && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>Save Changes</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function BankingTab({
  initialBanner = null,
  onDismissInitialBanner,
  canWrite = true,
  isOwner = true,
}: BankingTabProps) {
  const queryClient = useQueryClient();

  const [actionBanner, setActionBanner] = useState<BankingBanner | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [country, setCountry] = useState<string>('NO');
  const [aspspSearch, setAspspSearch] = useState('');
  const [selectedAspsp, setSelectedAspsp] = useState<AspspInfo | null>(null);
  const [art9ConsentChecked, setArt9ConsentChecked] = useState(false);

  const [showManualFallback, setShowManualFallback] = useState(false);
  const [callbackUrlOrCode, setCallbackUrlOrCode] = useState('');
  const [callbackState, setCallbackState] = useState('');

  const [expandedRunsIds, setExpandedRunsIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [syncingConnectionId, setSyncingConnectionId] = useState<string | null>(
    null,
  );
  const [reconnectingId, setReconnectingId] = useState<string | null>(null);
  const [includeArchived, setIncludeArchived] = useState(false);

  const [sfToken, setSfToken] = useState('');
  const [sfConsentChecked, setSfConsentChecked] = useState(false);
  const [sfReconnect, setSfReconnect] = useState<BankConnection | null>(null);

  const simplefinMutation = useMutation({
    mutationFn: api.connectSimplefin,
    onSuccess: (conn) => {
      void queryClient.invalidateQueries({ queryKey: ['bank-connections'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      setSfToken('');
      setSfReconnect(null);
      setActionBanner({
        type: conn.last_error_code ? 'error' : 'success',
        message: conn.last_error_code
          ? `Connected ${conn.aspsp_name}, but the first sync reported: ${conn.last_error_message ?? conn.last_error_code}`
          : `Connected ${conn.aspsp_name} — ${conn.accounts_count} ${conn.accounts_count === 1 ? 'account' : 'accounts'} imported.`,
      });
    },
  });

  const [chosenProvider, setChosenProvider] =
    useState<BankProviderChoice | null>(readStoredProvider);
  function setBankProvider(next: BankProviderChoice) {
    setChosenProvider(next);
    try {
      window.localStorage.setItem(PROVIDER_STORAGE_KEY, next);
    } catch {
      // storage unavailable
    }
  }

  const [tellerConsentChecked, setTellerConsentChecked] = useState(false);
  const [tellerOpening, setTellerOpening] = useState(false);
  const [tellerError, setTellerError] = useState<string | null>(null);

  const tellerMutation = useMutation({
    mutationFn: api.connectTeller,
    onSuccess: (conn) => {
      void queryClient.invalidateQueries({ queryKey: ['bank-connections'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      setActionBanner({
        type: conn.last_error_code ? 'error' : 'success',
        message: conn.last_error_code
          ? `Connected ${conn.aspsp_name}, but the first sync reported: ${conn.last_error_message ?? conn.last_error_code}`
          : `Connected ${conn.aspsp_name} via Teller — ${conn.accounts_count} ${conn.accounts_count === 1 ? 'account' : 'accounts'} imported.`,
      });
    },
    onError: (err) => {
      setActionBanner({
        type: 'error',
        message: `Teller connection failed: ${getErrorMessage(err)}`,
      });
    },
  });

  async function openTellerConnect(reconnect?: BankConnection) {
    const status = statusQuery.data;
    if (!isOwner || !status?.teller_configured || !status.teller_application_id)
      return;
    setTellerError(null);
    setActionBanner(null);
    setTellerOpening(true);
    try {
      await loadTellerConnect();
      const teller = window.TellerConnect;
      if (!teller) throw new Error('Teller Connect did not load.');
      const instance = teller.setup({
        applicationId: status.teller_application_id,
        environment: status.teller_environment ?? 'development',
        products: ['transactions', 'balance'],
        ...(reconnect?.provider_ref
          ? { enrollmentId: reconnect.provider_ref }
          : {}),
        onSuccess: (enrollment) => {
          setTellerOpening(false);
          tellerMutation.mutate({
            access_token: enrollment.accessToken,
            enrollment_id: enrollment.enrollment?.id ?? null,
            reconnect_connection_id: reconnect?.id ?? null,
          });
        },
        onExit: () => setTellerOpening(false),
      });
      instance.open();
    } catch (err) {
      setTellerOpening(false);
      setTellerError(getErrorMessage(err));
    }
  }

  function handleSimplefinSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isOwner) return;
    const token = sfToken.trim();
    if (!token || !sfConsentChecked) return;
    setActionBanner(null);
    simplefinMutation.mutate({
      setup_token: token,
      reconnect_connection_id: sfReconnect?.id ?? null,
    });
  }

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });
  const externalPrivacyUrl =
    authConfigQuery.data?.privacy_policy_url?.trim() || null;

  const statusQuery = useQuery({
    queryKey: ['bank-status'],
    queryFn: api.getBankStatus,
  });

  const isConfigured = statusQuery.data?.configured === true;
  const bankProvider: BankProviderChoice =
    chosenProvider ??
    (statusQuery.data?.configured === false ? 'simplefin' : 'enable_banking');

  const aspspsQuery = useQuery({
    queryKey: ['aspsps', country],
    queryFn: () => api.listAspsps(country),
    enabled: isOwner && isConfigured && bankProvider === 'enable_banking',
  });

  const connectionsQuery = useQuery({
    queryKey: ['bank-connections'],
    queryFn: api.listBankConnections,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts', includeArchived],
    queryFn: () => api.listAccounts(includeArchived),
  });

  const authorizeMutation = useMutation({
    mutationFn: api.authorizeBankConnection,
    onSuccess: (resp) => {
      window.location.href = resp.redirect_url;
    },
    onError: (err) => {
      setReconnectingId(null);
      setActionBanner({
        type: 'error',
        message: getErrorMessage(err),
      });
    },
  });

  const completeMutation = useMutation({
    mutationFn: api.completeBankConnection,
    onSuccess: (conn) => {
      void queryClient.invalidateQueries({ queryKey: ['bank-connections'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      setCallbackUrlOrCode('');
      setCallbackState('');
      setShowManualFallback(false);
      setActionBanner({
        type: 'success',
        message: `Connected ${conn.aspsp_name} (${conn.aspsp_country}) successfully.`,
      });
    },
  });

  const syncMutation = useMutation({
    mutationFn: api.triggerBankSync,
    onSuccess: (run, connectionId) => {
      setSyncingConnectionId(null);
      void queryClient.invalidateQueries({ queryKey: ['bank-connections'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({
        queryKey: ['sync-runs', connectionId],
      });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      setActionBanner({
        type: 'success',
        message: `Sync finished (${run.status}): fetched ${run.fetched_count}, inserted ${run.inserted_count}, updated ${run.updated_count}.`,
      });
    },
    onError: (err) => {
      setSyncingConnectionId(null);
      setActionBanner({
        type: 'error',
        message: `Sync failed: ${getErrorMessage(err)}`,
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({
      id,
      deleteTransactions,
    }: {
      id: string;
      deleteTransactions: boolean;
    }) => api.deleteBankConnection(id, deleteTransactions),
    onSuccess: (_data, variables) => {
      setConfirmDeleteId(null);
      void queryClient.invalidateQueries({ queryKey: ['bank-connections'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['budget'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      setActionBanner({
        type: 'success',
        message: variables.deleteTransactions
          ? 'Bank connection, synced accounts, and imported transactions removed.'
          : 'Bank connection removed. Accounts and existing transactions were kept as manual records.',
      });
    },
    onError: (err) => {
      setActionBanner({
        type: 'error',
        message: `Failed to delete connection: ${getErrorMessage(err)}`,
      });
    },
  });

  const filteredAspsps = useMemo(() => {
    const items = aspspsQuery.data ?? [];
    const needle = aspspSearch.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        (item.bic?.toLowerCase().includes(needle) ?? false),
    );
  }, [aspspsQuery.data, aspspSearch]);

  async function handleCopyCallbackUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 2000);
    } catch {
      setCopiedCallback(false);
    }
  }

  function handleCountryChange(nextCountry: string) {
    setCountry(nextCountry);
    setSelectedAspsp(null);
    setAspspSearch('');
  }

  function handleConnectBank() {
    if (!isOwner || !selectedAspsp) return;
    setActionBanner(null);
    setReconnectingId(null);
    authorizeMutation.mutate({
      aspsp_name: selectedAspsp.name,
      aspsp_country: selectedAspsp.country || country,
    });
  }

  function handleReconnect(conn: BankConnection) {
    if (!isOwner) return;
    setActionBanner(null);
    if (conn.provider === 'teller') {
      setBankProvider('teller');
      void openTellerConnect(conn);
      return;
    }
    if (conn.provider === 'simplefin') {
      setBankProvider('simplefin');
      setSfReconnect(conn);
      simplefinMutation.reset();
      document
        .getElementById('simplefin-connect')
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    setReconnectingId(conn.id);
    authorizeMutation.mutate({
      aspsp_name: conn.aspsp_name,
      aspsp_country: conn.aspsp_country,
      reconnect_connection_id: conn.id,
    });
  }

  function handleCompleteSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isOwner) return;
    const trimmed = callbackUrlOrCode.trim();
    if (!trimmed) return;
    completeMutation.mutate({
      callback_url_or_code: trimmed,
      state: callbackState.trim() || null,
    });
  }

  function toggleSyncRuns(connectionId: string) {
    setExpandedRunsIds((prev) => {
      const next = new Set(prev);
      if (next.has(connectionId)) {
        next.delete(connectionId);
      } else {
        next.add(connectionId);
      }
      return next;
    });
  }

  const activeBanner = actionBanner ?? initialBanner;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Banking &amp; Accounts
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Connect US/Canadian banks via SimpleFIN or European banks via Enable
          Banking, manage sync schedules, and configure account budgeting
          rules.
        </p>
      </div>

      {!canWrite && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200"
        >
          <Eye className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            Read-only workspace: bank syncs, connections, and account settings
            cannot be modified.
          </span>
        </div>
      )}

      {/* Dismissible Callback / Action Banner */}
      {activeBanner && (
        <div
          role="status"
          className={`flex items-start justify-between gap-3 rounded-xl border p-4 text-sm ${
            activeBanner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {activeBanner.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            )}
            <span>{activeBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              if (actionBanner) {
                setActionBanner(null);
              } else {
                onDismissInitialBanner?.();
              }
            }}
            aria-label="Dismiss notification"
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Provider picker */}
      {isOwner && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <h2 className="text-base font-semibold text-slate-100">
            Choose a Bank Data Provider
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Existing connections keep syncing whichever provider you pick here.
          </p>
          <div
            role="radiogroup"
            aria-label="Bank data provider"
            className="mt-3 grid gap-2 sm:grid-cols-3"
          >
            {(
              [
                {
                  id: 'simplefin',
                  title: 'SimpleFIN',
                  region: 'US & Canada',
                  note: 'Paid (~$15/yr) · paste a setup token',
                  ready: true,
                },
                {
                  id: 'teller',
                  title: 'Teller',
                  region: 'United States',
                  note: 'Free dev plan (100 logins) · bank login popup',
                  ready: statusQuery.data?.teller_configured === true,
                },
                {
                  id: 'enable_banking',
                  title: 'Enable Banking',
                  region: 'Europe (EU/EEA)',
                  note: 'Free restricted mode · bank redirect',
                  ready: isConfigured,
                },
              ] as const
            ).map((opt) => {
              const selected = bankProvider === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setBankProvider(opt.id)}
                  className={`rounded-lg border p-3 text-left transition ${
                    selected
                      ? 'border-emerald-500/60 bg-emerald-500/10'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-100">
                      {opt.title}
                    </span>
                    {selected && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    )}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-300">
                    {opt.region}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {opt.note}
                  </div>
                  {!opt.ready && (
                    <div className="mt-1.5 inline-block rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                      Needs server setup
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Teller (US) */}
      {isOwner && bankProvider === 'teller' && (
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-violet-500/30 bg-violet-500/10 text-violet-400">
              <Landmark className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-100">
                  Connect US Banks (Teller)
                </h2>
                {statusQuery.data?.teller_configured && (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${
                      statusQuery.data.teller_environment === 'sandbox'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    {statusQuery.data.teller_environment}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Log in to your bank in Teller&apos;s secure popup. Each bank
                login is one connection; repeat for every bank.
              </p>
            </div>
          </div>

          {!statusQuery.data?.teller_configured ? (
            <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs leading-relaxed text-slate-300">
              <div className="flex items-center gap-2 font-semibold text-amber-300">
                <AlertTriangle className="h-4 w-4" />
                Teller is not configured on this server
              </div>
              <p>
                Create an application at teller.io, download its certificate
                and private key, then set these environment variables and
                restart:
              </p>
              <div className="flex flex-wrap gap-2">
                {[
                  'TELLER_APPLICATION_ID',
                  'TELLER_ENVIRONMENT',
                  'TELLER_CERT_PATH',
                  'TELLER_KEY_PATH',
                ].map((v) => (
                  <code
                    key={v}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-amber-300"
                  >
                    {v}
                  </code>
                ))}
              </div>
            </div>
          ) : (
            <>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
                <input
                  type="checkbox"
                  checked={tellerConsentChecked}
                  onChange={(e) => setTellerConsentChecked(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-violet-500"
                />
                <span>
                  I understand imported transactions may reveal sensitive
                  personal information (e.g. healthcare, union or donation
                  payments) and I consent to this instance storing and
                  processing them. I can withdraw by disconnecting and
                  deleting imported transactions.
                </span>
              </label>

              {tellerError && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <span>{tellerError}</span>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void openTellerConnect()}
                  disabled={
                    !tellerConsentChecked ||
                    tellerOpening ||
                    tellerMutation.isPending
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-500 px-4 py-2 text-sm font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {tellerOpening || tellerMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                  <span>
                    {tellerMutation.isPending
                      ? 'Importing accounts…'
                      : 'Connect with Teller'}
                  </span>
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* SimpleFIN (US / Canada) */}
      {isOwner && bankProvider === 'simplefin' && (
        <section
          id="simplefin-connect"
          className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
              <Landmark className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                {sfReconnect
                  ? `Reconnect ${sfReconnect.aspsp_name}`
                  : 'Connect US / Canadian Banks (SimpleFIN)'}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Link your banks at{' '}
                <a
                  href="https://beta-bridge.simplefin.org/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-300 underline decoration-sky-500/40 underline-offset-2 hover:text-sky-200"
                >
                  SimpleFIN Bridge
                </a>
                , then create a <strong className="text-slate-200">Setup Token</strong>{' '}
                there and paste it below. One token covers every bank linked to
                your SimpleFIN account; new accounts appear on the next sync.
                Tokens work once — create a new one if a connect attempt fails.
              </p>
            </div>
          </div>

          <form onSubmit={handleSimplefinSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="simplefin-token"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                SimpleFIN Setup Token
              </label>
              <textarea
                id="simplefin-token"
                rows={3}
                value={sfToken}
                onChange={(e) => setSfToken(e.target.value)}
                placeholder="aHR0cHM6Ly9iZXRhLWJyaWRnZS5zaW1wbGVmaW4ub3JnL3NpbXBsZWZpbi9jbGFpbS8uLi4="
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-600 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
              <input
                type="checkbox"
                checked={sfConsentChecked}
                onChange={(e) => setSfConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-sky-500"
              />
              <span>
                I understand imported transactions may reveal sensitive personal
                information (e.g. healthcare, union or donation payments) and I
                consent to this instance storing and processing them. I can
                withdraw by disconnecting and deleting imported transactions.
              </span>
            </label>

            {simplefinMutation.isError && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>{getErrorMessage(simplefinMutation.error)}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              {sfReconnect && (
                <button
                  type="button"
                  onClick={() => setSfReconnect(null)}
                  disabled={simplefinMutation.isPending}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
                >
                  Cancel Reconnect
                </button>
              )}
              <button
                type="submit"
                disabled={
                  simplefinMutation.isPending ||
                  !sfToken.trim() ||
                  !sfConsentChecked
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {simplefinMutation.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : sfReconnect ? (
                  <RotateCcw className="h-4 w-4" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                <span>
                  {simplefinMutation.isPending
                    ? 'Connecting & syncing…'
                    : sfReconnect
                      ? 'Reconnect'
                      : 'Connect SimpleFIN'}
                </span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Enable Banking Status Banner */}
      {isOwner && bankProvider === 'enable_banking' && (
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        {statusQuery.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Checking Enable Banking configuration…</span>
          </div>
        ) : statusQuery.isError ? (
          <div className="flex items-start gap-2.5 text-sm text-rose-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>
              Unable to load Enable Banking status:{' '}
              {getErrorMessage(statusQuery.error)}
            </span>
          </div>
        ) : statusQuery.data && !statusQuery.data.configured ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Enable Banking Not Configured
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  Set the following environment variables on the backend server
                  and restart to enable Open Banking authorization and sync:
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  <code className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-amber-300">
                    ENABLE_BANKING_APP_ID
                  </code>
                  <code className="rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-amber-300">
                    ENABLE_BANKING_PRIVATE_KEY_PATH
                  </code>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5">
              <div className="text-xs font-medium text-slate-400">
                Redirect / Callback URL (register this in Enable Banking Control
                Panel)
              </div>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded border border-slate-800 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-200">
                  {statusQuery.data.callback_url}
                </code>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyCallbackUrl(statusQuery.data.callback_url)
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-700"
                >
                  {copiedCallback ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        ) : statusQuery.data ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <Landmark className="h-5 w-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold text-slate-100">
                    Enable Banking Connected
                  </h2>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                      statusQuery.data.sandbox
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    {statusQuery.data.sandbox ? 'Sandbox Mode' : 'Production'}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Auto-sync every {statusQuery.data.sync_interval_hours}h ·
                  Consent window {statusQuery.data.consent_valid_days} days
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="hidden truncate rounded border border-slate-800 bg-slate-950/80 px-2.5 py-1 font-mono text-[11px] text-slate-400 md:inline-block md:max-w-xs">
                {statusQuery.data.callback_url}
              </span>
              <button
                type="button"
                onClick={() =>
                  void handleCopyCallbackUrl(statusQuery.data.callback_url)
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
              >
                {copiedCallback ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Copied URL</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Callback URL</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : null}
      </section>
      )}

      {/* Connect Bank Section (owner only, when configured) */}
      {isOwner && isConfigured && bankProvider === 'enable_banking' && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Connect a Bank
              </h2>
              <p className="text-xs text-slate-400">
                Select your country and bank (ASPSP) to authorize read-only
                account and transaction access.
              </p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="bank-country"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Country
              </label>
              <select
                id="bank-country"
                value={country}
                onChange={(e) => handleCountryChange(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {COUNTRIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label
                htmlFor="aspsp-search"
                className="mb-1.5 block text-xs font-medium text-slate-300"
              >
                Search Bank (ASPSP)
              </label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  id="aspsp-search"
                  type="text"
                  value={aspspSearch}
                  onChange={(e) => setAspspSearch(e.target.value)}
                  placeholder="Filter by bank name or BIC (e.g. DNB, Nordea, SpareBank)…"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* ASPSP Selector List */}
          <div className="rounded-lg border border-slate-800 bg-slate-950/70">
            {aspspsQuery.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
                <span>Loading banks for {country}…</span>
              </div>
            ) : aspspsQuery.isError ? (
              <div className="flex items-start gap-2 p-4 text-xs text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>
                  Failed to load banks: {getErrorMessage(aspspsQuery.error)}
                </span>
              </div>
            ) : filteredAspsps.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                No matching banks found for {country}.
              </div>
            ) : (
              <div className="max-h-64 divide-y divide-slate-800/70 overflow-y-auto">
                {filteredAspsps.map((aspsp) => {
                  const isSelected =
                    selectedAspsp?.name === aspsp.name &&
                    selectedAspsp?.country === aspsp.country;
                  return (
                    <button
                      key={`${aspsp.country}-${aspsp.name}-${aspsp.bic ?? ''}`}
                      type="button"
                      onClick={() => setSelectedAspsp(aspsp)}
                      className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition ${
                        isSelected
                          ? 'bg-emerald-500/15 text-slate-50'
                          : 'hover:bg-slate-900/90 text-slate-200'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {aspsp.logo ? (
                          <img
                            src={aspsp.logo}
                            alt=""
                            className="h-7 w-7 shrink-0 rounded bg-white/90 object-contain p-0.5"
                          />
                        ) : (
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-slate-700 bg-slate-900 text-slate-400">
                            <Building2 className="h-3.5 w-3.5" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {aspsp.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            <span>{aspsp.country}</span>
                            {aspsp.bic && (
                              <span className="font-mono">{aspsp.bic}</span>
                            )}
                            {aspsp.psu_types.length > 0 && (
                              <span>{aspsp.psu_types.join(', ')}</span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {aspsp.maximum_consent_validity !== null && (
                          <span className="hidden rounded border border-slate-800 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-400 sm:inline">
                            {aspsp.maximum_consent_validity}d max
                          </span>
                        )}
                        {isSelected && (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-3 border-t border-slate-800/80 pt-3">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
              <input
                type="checkbox"
                checked={art9ConsentChecked}
                onChange={(e) => setArt9ConsentChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-500"
              />
              <span>
                I understand that imported bank transactions may reveal special
                categories of personal data (such as healthcare expenses, union
                dues, or religious/charitable donations) and I give my{' '}
                <strong className="font-semibold text-slate-100">
                  explicit consent
                </strong>{' '}
                (GDPR Art. 9(2)(a)) for this instance to store and process them.
                Before bank login, you will also review Enable Banking&apos;s
                terms and{' '}
                <a
                  href="https://auth.enablebanking.com/privacy"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                >
                  privacy notice
                </a>
                . You can withdraw this consent at any time by disconnecting the
                bank and choosing whether to delete imported transactions. See
                our{' '}
                <a
                  href={externalPrivacyUrl ?? '/privacy'}
                  {...(externalPrivacyUrl
                    ? { target: '_blank', rel: 'noopener noreferrer' }
                    : {})}
                  className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                >
                  Privacy Policy
                </a>
                .
              </span>
            </label>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-xs text-slate-400">
                {selectedAspsp ? (
                  <span>
                    Selected:{' '}
                    <strong className="text-slate-200">
                      {selectedAspsp.name}
                    </strong>{' '}
                    ({selectedAspsp.country})
                  </span>
                ) : (
                  <span>Select a bank above to start authorization.</span>
                )}
              </div>

              <button
                type="button"
                onClick={handleConnectBank}
                disabled={
                  !selectedAspsp ||
                  !art9ConsentChecked ||
                  (authorizeMutation.isPending && reconnectingId === null)
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {authorizeMutation.isPending && reconnectingId === null ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                <span>Connect Bank</span>
              </button>
            </div>
          </div>

          {/* Collapsible Manual Callback URL / Code Fallback */}
          <div className="border-t border-slate-800/80 pt-3">
            <button
              type="button"
              onClick={() => setShowManualFallback((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200"
            >
              {showManualFallback ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
              <span>Manual Callback URL / Code Fallback</span>
            </button>

            {showManualFallback && (
              <form
                onSubmit={handleCompleteSubmit}
                className="mt-3 space-y-3 rounded-lg border border-slate-800 bg-slate-950/70 p-4"
              >
                <p className="text-xs text-slate-400">
                  If your browser did not automatically return to OpenFlow after
                  BankID authorization, paste the full callback URL or
                  authorization code below.
                </p>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="manual-callback-code"
                      className="mb-1 block text-xs font-medium text-slate-300"
                    >
                      Callback URL or Code
                    </label>
                    <input
                      id="manual-callback-code"
                      type="text"
                      required
                      value={callbackUrlOrCode}
                      onChange={(e) => setCallbackUrlOrCode(e.target.value)}
                      placeholder="https://...?code=...&state=... or raw authorization code"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="manual-callback-state"
                      className="mb-1 block text-xs font-medium text-slate-300"
                    >
                      State (optional)
                    </label>
                    <input
                      id="manual-callback-state"
                      type="text"
                      value={callbackState}
                      onChange={(e) => setCallbackState(e.target.value)}
                      placeholder="Only if pasting raw code"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>

                {completeMutation.isError && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{getErrorMessage(completeMutation.error)}</span>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={
                      completeMutation.isPending || !callbackUrlOrCode.trim()
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
                  >
                    {completeMutation.isPending && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Complete Connection</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </section>
      )}

      {/* Connected Banks List */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Connected Banks
            </h2>
            <p className="text-xs text-slate-400">
              Active Open Banking consents, manual sync triggers, and sync run
              logs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void connectionsQuery.refetch()}
            disabled={connectionsQuery.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${connectionsQuery.isFetching ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
        </div>

        {connectionsQuery.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading connected banks…</span>
          </div>
        ) : connectionsQuery.isError ? (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{getErrorMessage(connectionsQuery.error)}</span>
          </div>
        ) : (connectionsQuery.data ?? []).length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-8 text-center">
            <Landmark className="mx-auto h-7 w-7 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              No bank connections yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {isOwner
                ? 'Pick a provider above: SimpleFIN or Teller for US banks, Enable Banking for European banks.'
                : 'Ask the workspace owner to connect a bank.'}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {(connectionsQuery.data ?? []).map((conn) => {
              const badge = getConnectionStatusBadge(conn);
              const isRunsExpanded = expandedRunsIds.has(conn.id);
              const isSyncing =
                syncMutation.isPending && syncingConnectionId === conn.id;
              const isReconnecting =
                authorizeMutation.isPending && reconnectingId === conn.id;

              return (
                <div
                  key={conn.id}
                  className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4"
                >
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-100">
                          {conn.aspsp_name}
                        </span>
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
                          {conn.aspsp_country}
                        </span>
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs text-slate-400">
                          {conn.accounts_count}{' '}
                          {conn.accounts_count === 1 ? 'account' : 'accounts'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5 text-slate-500" />
                          Last synced:{' '}
                          <span className="text-slate-300">
                            {conn.last_synced_at
                              ? formatDateTime(conn.last_synced_at)
                              : 'Never'}
                          </span>
                        </span>
                        {conn.consent_valid_until && (
                          <span>
                            Consent valid until:{' '}
                            <span className="text-slate-300">
                              {formatDate(conn.consent_valid_until)}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionBanner(null);
                            setSyncingConnectionId(conn.id);
                            syncMutation.mutate(conn.id);
                          }}
                          disabled={syncMutation.isPending}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                          />
                          <span>{isSyncing ? 'Syncing…' : 'Sync Now'}</span>
                        </button>
                      )}

                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => handleReconnect(conn)}
                          disabled={
                            conn.provider === 'simplefin'
                              ? simplefinMutation.isPending
                              : conn.provider === 'teller'
                                ? !statusQuery.data?.teller_configured ||
                                  tellerOpening ||
                                  tellerMutation.isPending
                                : !isConfigured || authorizeMutation.isPending
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
                        >
                          {isReconnecting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          <span>Reconnect</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => toggleSyncRuns(conn.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800"
                      >
                        <History className="h-3.5 w-3.5" />
                        <span>Sync History</span>
                        {isRunsExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                      </button>

                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(conn.id)}
                          disabled={deleteMutation.isPending}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-400 transition hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Disconnect</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {(conn.last_error_code || conn.last_error_message) && (
                    <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                      <div>
                        {conn.last_error_code && (
                          <span className="mr-1.5 font-mono font-semibold">
                            [{conn.last_error_code}]
                          </span>
                        )}
                        <span>{conn.last_error_message}</span>
                      </div>
                    </div>
                  )}

                  {isRunsExpanded && <SyncRunsPanel connectionId={conn.id} />}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Balance Over Time */}
      <BalanceHistoryChart title="Account Balance History" />

      {/* Synced Accounts List */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Accounts
            </h2>
            <p className="text-xs text-slate-400">
              Customize display names, account types, and whether balances count
              toward Budget and Safe-to-Spend.
            </p>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
              className="h-4 w-4 rounded border-slate-600 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
            />
            <span>Show archived</span>
          </label>
        </div>

        {accountsQuery.isLoading ? (
          <div className="flex items-center gap-2 py-6 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading accounts…</span>
          </div>
        ) : accountsQuery.isError ? (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{getErrorMessage(accountsQuery.error)}</span>
          </div>
        ) : (accountsQuery.data ?? []).length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-8 text-center">
            <CreditCard className="mx-auto h-7 w-7 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              No accounts yet
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Connect and sync a bank above to import your accounts and balances.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {(accountsQuery.data ?? []).map((account) => (
              <AccountRow
                key={account.id}
                account={account}
                canWrite={canWrite}
                onUpdated={(message) =>
                  setActionBanner({ type: 'success', message })
                }
              />
            ))}
          </div>
        )}
      </section>

      <Modal
        open={Boolean(confirmDeleteId)}
        onClose={() => {
          if (!deleteMutation.isPending) setConfirmDeleteId(null);
        }}
        closeDisabled={deleteMutation.isPending}
        labelledBy="disconnect-bank-title"
        alignBottomOnMobile={false}
        panelClassName="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
      >
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id="disconnect-bank-title"
                className="text-base font-semibold text-slate-50"
              >
                Disconnect Bank &amp; Withdraw Consent
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Disconnecting stops automatic bank syncing and withdraws your
                Art. 9(2)(a) consent for future imports. Choose whether to
                delete the synced accounts and transactions from this connection
                or keep them as manual records:
              </p>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                Choosing to keep transactions as manual records means your
                consent (GDPR Art. 9(2)(a)) to store any sensitive personal data
                they contain continues for those retained records until you
                delete them or delete your account.
              </p>
            </div>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => setConfirmDeleteId(null)}
              aria-label="Close modal"
              className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={deleteMutation.isPending || !confirmDeleteId}
              onClick={() => {
                if (confirmDeleteId) {
                  deleteMutation.mutate({
                    id: confirmDeleteId,
                    deleteTransactions: true,
                  });
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
            >
              {deleteMutation.isPending && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>Disconnect &amp; delete accounts and transactions</span>
            </button>

            <button
              type="button"
              disabled={deleteMutation.isPending || !confirmDeleteId}
              onClick={() => {
                if (confirmDeleteId) {
                  deleteMutation.mutate({
                    id: confirmDeleteId,
                    deleteTransactions: false,
                  });
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-xs font-medium text-slate-100 transition hover:bg-slate-700 disabled:opacity-60"
            >
              <span>Disconnect &amp; keep transactions as manual records</span>
            </button>

            <button
              type="button"
              disabled={deleteMutation.isPending}
              onClick={() => setConfirmDeleteId(null)}
              className="w-full rounded-lg px-4 py-2 text-xs font-medium text-slate-400 transition hover:text-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { type TransactionItem, api } from '../lib/api';
import {
  formatDate,
  formatDateTime,
  formatMinorAmount,
  getErrorMessage,
} from '../lib/format';

const STATUS_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'booked', label: 'Booked' },
  { value: 'pending', label: 'Pending' },
] as const;

const KIND_OPTIONS = [
  { value: 'all', label: 'All kinds' },
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
] as const;

function getStatusPillClass(status: string): string {
  switch (status.toLowerCase()) {
    case 'pending':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    case 'booked':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function getKindBadgeClass(kind: string): string {
  switch (kind.toLowerCase()) {
    case 'income':
      return 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300';
    case 'transfer':
      return 'border-sky-500/25 bg-sky-500/10 text-sky-300';
    case 'expense':
      return 'border-slate-700 bg-slate-800/90 text-slate-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function getTransactionTitle(tx: TransactionItem): string {
  return (
    tx.merchant_normalized ||
    tx.merchant_raw ||
    tx.remittance_info ||
    'Untitled transaction'
  );
}

function getTransactionSubtitle(tx: TransactionItem): string | null {
  const title = getTransactionTitle(tx);
  const candidates = [tx.merchant_raw, tx.remittance_info].filter(
    (v): v is string => Boolean(v && v.trim() && v.trim() !== title.trim()),
  );
  return candidates[0] ?? null;
}

interface TransactionDetailModalProps {
  transactionId: string;
  onClose: () => void;
}

function TransactionDetailModal({
  transactionId,
  onClose,
}: TransactionDetailModalProps) {
  const [showRawPayload, setShowRawPayload] = useState(false);

  const detailQuery = useQuery({
    queryKey: ['transaction-detail', transactionId],
    queryFn: () => api.getTransaction(transactionId),
  });

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const tx = detailQuery.data;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="tx-detail-title"
        className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-5 py-4">
          <div className="min-w-0">
            <h2
              id="tx-detail-title"
              className="truncate text-base font-semibold text-slate-50"
            >
              {tx ? getTransactionTitle(tx) : 'Transaction Details'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {tx
                ? `${tx.account_name} · ${formatDate(tx.booking_date)}`
                : 'Loading metadata…'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close transaction details"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          {detailQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading transaction details…</span>
            </div>
          ) : detailQuery.isError ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(detailQuery.error)}</span>
            </div>
          ) : tx ? (
            <div className="space-y-5">
              {/* Amount Summary */}
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
                <div>
                  <div className="text-xs text-slate-400">Amount</div>
                  <div
                    className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                      tx.amount_minor > 0
                        ? 'text-emerald-400'
                        : tx.amount_minor < 0
                          ? 'text-rose-300'
                          : 'text-slate-100'
                    }`}
                  >
                    {formatMinorAmount(tx.amount_minor, tx.currency, {
                      signed: true,
                    })}
                  </div>
                  {tx.original_amount_minor !== null &&
                    tx.original_currency !== null &&
                    tx.original_currency !== tx.currency && (
                      <div className="mt-1 font-mono text-xs text-slate-400">
                        Original:{' '}
                        {formatMinorAmount(
                          tx.original_amount_minor,
                          tx.original_currency,
                          { signed: true },
                        )}{' '}
                        (FX {tx.fx_rate_used})
                      </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${getStatusPillClass(tx.status)}`}
                  >
                    {tx.status}
                  </span>
                  <span
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium capitalize ${getKindBadgeClass(tx.kind)}`}
                  >
                    {tx.kind}
                  </span>
                </div>
              </div>

              {/* Metadata Grid */}
              <dl className="grid gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Account</dt>
                  <dd className="mt-1 font-medium text-slate-100">
                    {tx.account_name}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Booking / Value Date</dt>
                  <dd className="mt-1 font-mono text-slate-100">
                    {formatDate(tx.booking_date)}
                    {tx.value_date ? ` / ${formatDate(tx.value_date)}` : ''}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Normalized Merchant</dt>
                  <dd className="mt-1 text-slate-100">
                    {tx.merchant_normalized || '—'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Raw Merchant</dt>
                  <dd className="mt-1 font-mono text-slate-200">
                    {tx.merchant_raw || '—'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 sm:col-span-2">
                  <dt className="text-slate-400">Remittance Info</dt>
                  <dd className="mt-1 break-words text-slate-200">
                    {tx.remittance_info || '—'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Counterparty IBAN</dt>
                  <dd className="mt-1 font-mono text-slate-200">
                    {tx.counterparty_iban || '—'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">MCC / Categorization</dt>
                  <dd className="mt-1 text-slate-200">
                    <span className="font-mono">{tx.mcc || '—'}</span>
                    {' · '}
                    <span>{tx.categorization_source}</span>
                    {tx.categorization_confidence !== null && (
                      <span className="text-slate-400">
                        {' '}
                        ({Math.round(tx.categorization_confidence * 100)}%)
                      </span>
                    )}
                    {tx.is_category_locked && (
                      <span className="ml-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Locked
                      </span>
                    )}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">External Transaction ID</dt>
                  <dd className="mt-1 break-all font-mono text-slate-300">
                    {tx.external_transaction_id || '—'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Entry Reference</dt>
                  <dd className="mt-1 break-all font-mono text-slate-300">
                    {tx.entry_reference || '—'}
                  </dd>
                </div>

                {tx.notes && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 sm:col-span-2">
                    <dt className="text-slate-400">Notes</dt>
                    <dd className="mt-1 text-slate-200">{tx.notes}</dd>
                  </div>
                )}

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 sm:col-span-2">
                  <dt className="text-slate-400">Timestamps</dt>
                  <dd className="mt-1 text-slate-300">
                    Created {formatDateTime(tx.created_at)} · Updated{' '}
                    {formatDateTime(tx.updated_at)}
                  </dd>
                </div>
              </dl>

              {/* Collapsible Raw Payload JSON */}
              <div className="rounded-lg border border-slate-800 bg-slate-950/70">
                <button
                  type="button"
                  onClick={() => setShowRawPayload((prev) => !prev)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-xs font-medium text-slate-300 transition hover:text-slate-100"
                >
                  <span>Raw Bank Payload (JSON)</span>
                  {showRawPayload ? (
                    <ChevronUp className="h-4 w-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-slate-400" />
                  )}
                </button>
                {showRawPayload && (
                  <pre className="max-h-72 overflow-auto border-t border-slate-800 p-3.5 font-mono text-[11px] leading-relaxed text-slate-300">
                    {JSON.stringify(tx.raw_payload, null, 2)}
                  </pre>
                )}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function TransactionsTab() {
  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState('all');
  const [kind, setKind] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const accountsQuery = useQuery({
    queryKey: ['accounts', true],
    queryFn: () => api.listAccounts(true),
  });

  const filters = useMemo(
    () => ({
      account_id: accountId || undefined,
      status: status !== 'all' ? status : undefined,
      kind: kind !== 'all' ? kind : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      search: debouncedSearch || undefined,
      limit: 50,
    }),
    [accountId, status, kind, dateFrom, dateTo, debouncedSearch],
  );

  const transactionsQuery = useInfiniteQuery({
    queryKey: ['transactions', filters],
    queryFn: ({ pageParam }) =>
      api.listTransactions({
        ...filters,
        cursor: pageParam,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
  });

  const transactions = useMemo(
    () => transactionsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [transactionsQuery.data],
  );

  const hasActiveFilters =
    Boolean(accountId) ||
    status !== 'all' ||
    kind !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(searchInput.trim());

  function resetFilters() {
    setAccountId('');
    setStatus('all');
    setKind('all');
    setDateFrom('');
    setDateTo('');
    setSearchInput('');
    setDebouncedSearch('');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Transactions
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Browse synced pending and booked transactions across your connected
          accounts.
        </p>
      </div>

      {/* Filter Bar */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label
              htmlFor="tx-search"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Search
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                id="tx-search"
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Merchant, remittance, IBAN…"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="tx-account"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Account
            </label>
            <select
              id="tx-account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              <option value="">All accounts</option>
              {(accountsQuery.data ?? []).map((acct) => (
                <option key={acct.id} value={acct.id}>
                  {acct.display_name || acct.name} ({acct.currency})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="tx-status"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Status
            </label>
            <select
              id="tx-status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="tx-kind"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Kind
            </label>
            <select
              id="tx-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {KIND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:col-span-2 lg:col-span-1 lg:grid-cols-1">
            <div>
              <label
                htmlFor="tx-date-from"
                className="mb-1 block text-xs font-medium text-slate-400"
              >
                From
              </label>
              <input
                id="tx-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div className="w-full sm:w-44">
            <label
              htmlFor="tx-date-to"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Date To
            </label>
            <input
              id="tx-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-400">
            {transactions.length > 0 && (
              <span>
                Showing{' '}
                <strong className="text-slate-200">
                  {transactions.length}
                </strong>{' '}
                {transactions.length === 1 ? 'transaction' : 'transactions'}
              </span>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Clear filters</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Transactions Table / List */}
      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        {transactionsQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-14 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading transactions…</span>
          </div>
        ) : transactionsQuery.isError ? (
          <div className="p-5">
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3.5 text-sm text-rose-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(transactionsQuery.error)}</span>
            </div>
          </div>
        ) : transactions.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <ArrowLeftRight className="mx-auto h-8 w-8 text-slate-600" />
            <p className="mt-2.5 text-sm font-medium text-slate-300">
              No transactions found
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {hasActiveFilters
                ? 'Try widening your date range or clearing active filters.'
                : 'Connect and sync a bank account to view transactions here.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-800 bg-slate-950/60 text-xs font-medium uppercase tracking-wider text-slate-400">
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Merchant / Description</th>
                    <th className="px-4 py-3">Account</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {transactions.map((tx) => {
                    const subtitle = getTransactionSubtitle(tx);
                    const hasForeignOriginal =
                      tx.original_amount_minor !== null &&
                      tx.original_currency !== null &&
                      tx.original_currency !== tx.currency;

                    return (
                      <tr
                        key={tx.id}
                        onClick={() => setSelectedTxId(tx.id)}
                        className="cursor-pointer transition hover:bg-slate-800/45"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-300">
                          {formatDate(tx.booking_date)}
                        </td>
                        <td className="max-w-xs px-4 py-3 lg:max-w-md">
                          <div className="truncate font-medium text-slate-100">
                            {getTransactionTitle(tx)}
                          </div>
                          {subtitle && (
                            <div className="mt-0.5 truncate text-xs text-slate-400">
                              {subtitle}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-300">
                          {tx.account_name}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          <span
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${getStatusPillClass(tx.status)}`}
                          >
                            {tx.status}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div
                            className={`font-mono text-sm font-medium tabular-nums ${
                              tx.amount_minor > 0
                                ? 'text-emerald-400'
                                : 'text-rose-300'
                            }`}
                          >
                            {formatMinorAmount(tx.amount_minor, tx.currency, {
                              signed: true,
                            })}
                          </div>
                          {hasForeignOriginal && (
                            <div className="mt-0.5 inline-block rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                              {formatMinorAmount(
                                tx.original_amount_minor!,
                                tx.original_currency!,
                                { signed: true },
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="divide-y divide-slate-800/70 md:hidden">
              {transactions.map((tx) => {
                const subtitle = getTransactionSubtitle(tx);
                const hasForeignOriginal =
                  tx.original_amount_minor !== null &&
                  tx.original_currency !== null &&
                  tx.original_currency !== tx.currency;

                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => setSelectedTxId(tx.id)}
                    className="flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-slate-800/40"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="truncate text-sm font-medium text-slate-100">
                        {getTransactionTitle(tx)}
                      </div>
                      {subtitle && (
                        <div className="truncate text-xs text-slate-400">
                          {subtitle}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                        <span className="font-mono">
                          {formatDate(tx.booking_date)}
                        </span>
                        <span>·</span>
                        <span className="truncate">{tx.account_name}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-medium capitalize ${getStatusPillClass(tx.status)}`}
                        >
                          {tx.status}
                        </span>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <div
                        className={`font-mono text-sm font-medium tabular-nums ${
                          tx.amount_minor > 0
                            ? 'text-emerald-400'
                            : 'text-rose-300'
                        }`}
                      >
                        {formatMinorAmount(tx.amount_minor, tx.currency, {
                          signed: true,
                        })}
                      </div>
                      {hasForeignOriginal && (
                        <div className="mt-1 inline-block rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                          {formatMinorAmount(
                            tx.original_amount_minor!,
                            tx.original_currency!,
                            { signed: true },
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Cursor-based Pagination */}
            {transactionsQuery.hasNextPage && (
              <div className="flex justify-center border-t border-slate-800/80 bg-slate-950/40 px-4 py-4">
                <button
                  type="button"
                  onClick={() => void transactionsQuery.fetchNextPage()}
                  disabled={transactionsQuery.isFetchingNextPage}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
                >
                  {transactionsQuery.isFetchingNextPage && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                  )}
                  <span>
                    {transactionsQuery.isFetchingNextPage
                      ? 'Loading more…'
                      : 'Load More'}
                  </span>
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {selectedTxId && (
        <TransactionDetailModal
          transactionId={selectedTxId}
          onClose={() => setSelectedTxId(null)}
        />
      )}
    </div>
  );
}

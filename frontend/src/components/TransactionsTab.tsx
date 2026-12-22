import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  EyeOff,
  Landmark,
  ListFilter,
  Loader2,
  Lock,
  Repeat,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  type CategoryItem,
  type RecurringItemResponse,
  type RuleProposal,
  type TransactionItem,
  type UpdateTransactionRequest,
  type UpdateTransactionResponse,
  api,
  getActiveWorkspaceOwnerId,
} from '../lib/api';
import { CategoryIcon } from '../lib/categoryIcons';
import { Collapsible } from './Collapsible';
import { Modal } from './Modal';
import {
  formatDate,
  formatDateTime,
  formatMinorAmount,
  formatRuleConditionChips,
  getErrorMessage,
  getTransactionTitle,
  minorToMajorString,
  parseMajorAmountToMinor,
} from '../lib/format';
import {
  categoriesForKind,
  CategorySelect,
  SelectDropdown,
  type SelectOption,
} from './SelectDropdown';

const STATUS_OPTIONS: SelectOption[] = [
  {
    value: 'all',
    label: 'All statuses',
    icon: <ListFilter className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'booked',
    label: 'Booked',
    icon: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'pending',
    label: 'Pending',
    icon: <Clock className="h-3.5 w-3.5 text-amber-400" />,
  },
];

const KIND_OPTIONS: SelectOption[] = [
  {
    value: 'all',
    label: 'All kinds',
    icon: <ListFilter className="h-3.5 w-3.5 text-slate-400" />,
  },
  {
    value: 'expense',
    label: 'Expense',
    icon: <ArrowDownRight className="h-3.5 w-3.5 text-rose-400" />,
  },
  {
    value: 'income',
    label: 'Income',
    icon: <ArrowUpRight className="h-3.5 w-3.5 text-emerald-400" />,
  },
  {
    value: 'transfer',
    label: 'Transfer',
    icon: <ArrowLeftRight className="h-3.5 w-3.5 text-sky-400" />,
  },
  {
    value: 'ignored',
    label: 'Ignored',
    icon: <EyeOff className="h-3.5 w-3.5 text-slate-400" />,
  },
];

const EDITABLE_KIND_OPTIONS: SelectOption[] = KIND_OPTIONS.filter(
  (opt) => opt.value !== 'all',
);

const RECURRING_KIND_OPTIONS: SelectOption[] = [
  { value: 'bill', label: 'Bill' },
  { value: 'subscription', label: 'Subscription' },
  { value: 'income', label: 'Income' },
  { value: 'savings_transfer', label: 'Savings Transfer' },
];

const RECURRING_FREQUENCY_OPTIONS: SelectOption[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Yearly' },
];

type ReviewFilter = 'all' | 'uncategorized' | 'needs_review';

const REVIEW_PILLS: { value: ReviewFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'uncategorized', label: 'Uncategorized' },
  { value: 'needs_review', label: 'Needs Review' },
];

function toLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDatePresets(): { label: string; dateFrom: string; dateTo: string }[] {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const last30 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
  const last90 = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 89);

  return [
    { label: 'All time', dateFrom: '', dateTo: '' },
    { label: 'This month', dateFrom: toLocalIsoDate(monthStart), dateTo: '' },
    { label: 'Last 30 days', dateFrom: toLocalIsoDate(last30), dateTo: '' },
    { label: 'Last 90 days', dateFrom: toLocalIsoDate(last90), dateTo: '' },
    { label: 'This year', dateFrom: toLocalIsoDate(yearStart), dateTo: '' },
  ];
}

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
    case 'ignored':
      return 'border-slate-700/80 bg-slate-900 text-slate-400';
    case 'expense':
      return 'border-slate-700 bg-slate-800/90 text-slate-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-300';
  }
}

function getTransactionSubtitle(tx: TransactionItem): string | null {
  const title = getTransactionTitle(tx);
  const candidates = [tx.merchant_raw, tx.remittance_info].filter(
    (v): v is string => Boolean(v && v.trim() && v.trim().toLowerCase() !== title.trim().toLowerCase()),
  );
  return candidates[0] ?? null;
}

interface TransactionDetailModalProps {
  open: boolean;
  transactionId: string;
  categories: CategoryItem[];
  matchedRecurring?: RecurringItemResponse;
  canWrite?: boolean;
  onClose: () => void;
  onUpdated: (response: UpdateTransactionResponse, txId: string) => void;
}

function TransactionDetailModal({
  open,
  transactionId,
  categories,
  matchedRecurring,
  canWrite = true,
  onClose,
  onUpdated,
}: TransactionDetailModalProps) {
  const queryClient = useQueryClient();
  const [showRawPayload, setShowRawPayload] = useState(false);

  const [categoryId, setCategoryId] = useState('');
  const [kind, setKind] = useState('expense');
  const [isLocked, setIsLocked] = useState(false);
  const [notes, setNotes] = useState('');
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  const [showRecurringForm, setShowRecurringForm] = useState(false);
  const [recurringName, setRecurringName] = useState('');
  const [recurringKind, setRecurringKind] = useState('bill');
  const [recurringExpectedAmount, setRecurringExpectedAmount] = useState('');
  const [recurringCurrency, setRecurringCurrency] = useState('NOK');
  const [recurringFrequency, setRecurringFrequency] = useState('monthly');
  const [recurringDueDay, setRecurringDueDay] = useState('1');
  const [recurringCategoryId, setRecurringCategoryId] = useState('');
  const [recurringError, setRecurringError] = useState<string | null>(null);
  const [recurringNotice, setRecurringNotice] = useState<string | null>(null);

  useEffect(() => {
    setShowRecurringForm(false);
    setShowRawPayload(false);
    setSaveNotice(null);
    setRecurringNotice(null);
    setRecurringError(null);
  }, [transactionId]);

  const detailQuery = useQuery({
    queryKey: ['transaction-detail', transactionId],
    queryFn: () => api.getTransaction(transactionId),
    enabled: Boolean(transactionId),
  });

  const tx = detailQuery.data;

  useEffect(() => {
    if (!tx) return;
    setCategoryId(tx.category_id ?? '');
    setKind(tx.kind || 'expense');
    setIsLocked(tx.is_category_locked);
    setNotes(tx.notes ?? '');
  }, [tx]);

  const updateMutation = useMutation({
    mutationFn: (payload: UpdateTransactionRequest) =>
      api.updateTransaction(transactionId, payload),
    onSuccess: (response) => {
      queryClient.setQueryData(
        ['transaction-detail', transactionId],
        response.transaction,
      );
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
      setSaveNotice('Saved');
      onUpdated(response, transactionId);
    },
  });

  const createRecurringMutation = useMutation({
    mutationFn: api.createRecurringItem,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['recurring-items'] });
      void queryClient.invalidateQueries({ queryKey: ['budget'] });
      setShowRecurringForm(false);
      setRecurringError(null);
      setRecurringNotice('Added to recurring items');
    },
    onError: (error) => {
      setRecurringError(getErrorMessage(error));
    },
  });

  function handleToggleRecurringForm() {
    if (!tx || !canWrite) return;
    if (showRecurringForm) {
      setShowRecurringForm(false);
      setRecurringError(null);
      return;
    }
    setRecurringName(getTransactionTitle(tx));
    setRecurringKind(tx.amount_minor > 0 ? 'income' : 'bill');
    setRecurringExpectedAmount(
      minorToMajorString(Math.abs(tx.amount_minor), tx.currency),
    );
    setRecurringCurrency(tx.currency);
    setRecurringFrequency('monthly');
    setRecurringDueDay(
      String(Math.min(31, Math.max(1, Number(tx.booking_date.slice(8, 10)) || 1))),
    );
    setRecurringCategoryId(tx.category_id ?? '');
    setRecurringError(null);
    setRecurringNotice(null);
    setShowRecurringForm(true);
  }

  function handleCreateRecurring(event: FormEvent) {
    event.preventDefault();
    if (!canWrite) return;
    setRecurringError(null);

    const trimmedName = recurringName.trim();
    if (!trimmedName) {
      setRecurringError('Name is required.');
      return;
    }

    const currency = recurringCurrency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      setRecurringError('Currency must be a 3-letter ISO code (e.g., NOK, EUR).');
      return;
    }

    let expectedAmountMinor: number;
    try {
      expectedAmountMinor = parseMajorAmountToMinor(
        recurringExpectedAmount,
        currency,
      );
    } catch (error) {
      setRecurringError(getErrorMessage(error));
      return;
    }

    let dueDay: number | null = null;
    if (recurringDueDay.trim() !== '') {
      const parsedDay = Number(recurringDueDay);
      if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 31) {
        setRecurringError('Due day must be between 1 and 31.');
        return;
      }
      dueDay = parsedDay;
    }

    createRecurringMutation.mutate({
      name: trimmedName,
      kind: recurringKind,
      expected_amount_minor: expectedAmountMinor,
      currency,
      frequency: recurringFrequency,
      due_day: dueDay,
      category_id: recurringCategoryId || null,
    });
  }

  function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!canWrite) return;
    setSaveNotice(null);
    const trimmedNotes = notes.trim();
    const payload: UpdateTransactionRequest = {
      ...(categoryId
        ? { category_id: categoryId }
        : { clear_category: true, category_id: null }),
      kind,
      is_category_locked: isLocked,
      notes: trimmedNotes || null,
    };
    updateMutation.mutate(payload);
  }

  const categoryOptions = useMemo<CategoryItem[]>(() => {
    if (
      tx?.category_id &&
      !categories.some((cat) => cat.id === tx.category_id)
    ) {
      return [
        {
          id: tx.category_id,
          bucket_id: null,
          bucket_name: null,
          name: tx.category_name ?? 'Current category (archived)',
          kind: tx.kind,
          icon: null,
          color: tx.category_color ?? null,
          is_system: false,
          is_archived: true,
          created_at: '',
        },
        ...categories,
      ];
    }
    return categories;
  }, [categories, tx]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy="tx-detail-title"
      panelClassName="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl"
    >
      <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-5 py-4 sm:px-6">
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

        <div className="overflow-y-auto p-5 sm:p-6">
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
            <div className="space-y-6">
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
                  {canWrite && !matchedRecurring && (
                    <button
                      type="button"
                      onClick={handleToggleRecurringForm}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/35 bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-200 transition hover:bg-violet-500/20"
                    >
                      <Repeat className="h-3.5 w-3.5 text-violet-300" />
                      <span>Make Recurring</span>
                    </button>
                  )}
                </div>
              </div>

              {recurringNotice && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs font-medium text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{recurringNotice}</span>
                </div>
              )}

              {matchedRecurring && (
                <div className="flex items-center gap-2.5 rounded-xl border border-violet-500/30 bg-violet-500/10 px-4 py-3 text-xs text-violet-200">
                  <Repeat className="h-4 w-4 shrink-0 text-violet-300" />
                  <span>
                    Matched to recurring item: {matchedRecurring.name} (
                    {matchedRecurring.frequency})
                  </span>
                </div>
              )}

              <Collapsible open={Boolean(canWrite && !matchedRecurring && showRecurringForm)}>
                <form
                  onSubmit={handleCreateRecurring}
                  className="space-y-3 rounded-xl border border-violet-500/30 bg-slate-950/70 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-violet-200">
                      <Repeat className="h-3.5 w-3.5 text-violet-300" />
                      <span>New Recurring Item</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRecurringForm(false);
                        setRecurringError(null);
                      }}
                      className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                      aria-label="Cancel recurring item form"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {recurringError && (
                    <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-200">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                      <span>{recurringError}</span>
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor="tx-recurring-name"
                        className="mb-1 block text-xs font-medium text-slate-400"
                      >
                        Name
                      </label>
                      <input
                        id="tx-recurring-name"
                        type="text"
                        value={recurringName}
                        onChange={(e) => setRecurringName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 placeholder-slate-500 focus:border-violet-500 focus:outline-none"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="tx-recurring-kind"
                        className="mb-1 block text-xs font-medium text-slate-400"
                      >
                        Kind
                      </label>
                      <SelectDropdown
                        id="tx-recurring-kind"
                        value={recurringKind}
                        onChange={setRecurringKind}
                        options={RECURRING_KIND_OPTIONS}
                        ariaLabel="Recurring item kind"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="tx-recurring-frequency"
                        className="mb-1 block text-xs font-medium text-slate-400"
                      >
                        Frequency
                      </label>
                      <SelectDropdown
                        id="tx-recurring-frequency"
                        value={recurringFrequency}
                        onChange={setRecurringFrequency}
                        options={RECURRING_FREQUENCY_OPTIONS}
                        ariaLabel="Recurring item frequency"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="tx-recurring-amount"
                        className="mb-1 block text-xs font-medium text-slate-400"
                      >
                        Expected Amount ({recurringCurrency})
                      </label>
                      <input
                        id="tx-recurring-amount"
                        type="text"
                        inputMode="decimal"
                        value={recurringExpectedAmount}
                        onChange={(e) =>
                          setRecurringExpectedAmount(e.target.value)
                        }
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-violet-500 focus:outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label
                          htmlFor="tx-recurring-currency"
                          className="mb-1 block text-xs font-medium text-slate-400"
                        >
                          Currency
                        </label>
                        <input
                          id="tx-recurring-currency"
                          type="text"
                          maxLength={3}
                          value={recurringCurrency}
                          onChange={(e) =>
                            setRecurringCurrency(e.target.value.toUpperCase())
                          }
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm uppercase text-slate-100 focus:border-violet-500 focus:outline-none"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="tx-recurring-due-day"
                          className="mb-1 block text-xs font-medium text-slate-400"
                        >
                          Due Day
                        </label>
                        <input
                          id="tx-recurring-due-day"
                          type="number"
                          min={1}
                          max={31}
                          value={recurringDueDay}
                          onChange={(e) => setRecurringDueDay(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-violet-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="sm:col-span-2">
                      <label
                        htmlFor="tx-recurring-category"
                        className="mb-1 block text-xs font-medium text-slate-400"
                      >
                        Category
                      </label>
                      <CategorySelect
                        id="tx-recurring-category"
                        categories={categoryOptions}
                        value={recurringCategoryId}
                        onChange={setRecurringCategoryId}
                        emptyLabel="Uncategorized"
                        ariaLabel="Recurring item category"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setShowRecurringForm(false);
                        setRecurringError(null);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={createRecurringMutation.isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-violet-400 disabled:opacity-60"
                    >
                      {createRecurringMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Repeat className="h-3.5 w-3.5" />
                      )}
                      <span>Create Recurring Item</span>
                    </button>
                  </div>
                </form>
              </Collapsible>

              {/* Editable Classification & Notes */}
              <form
                onSubmit={handleSave}
                className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                    Classification &amp; Notes
                  </h3>
                  {!canWrite ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                      <Eye className="h-3 w-3" />
                      Read-only workspace
                    </span>
                  ) : (
                    saveNotice && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        {saveNotice}
                      </span>
                    )
                  )}
                </div>

                {updateMutation.isError && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{getErrorMessage(updateMutation.error)}</span>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="tx-detail-category"
                      className="mb-1.5 block text-xs font-medium text-slate-400"
                    >
                      Category
                    </label>
                    <CategorySelect
                      id="tx-detail-category"
                      categories={categoriesForKind(
                        categoryOptions,
                        kind,
                        categoryId,
                      )}
                      value={categoryId}
                      disabled={!canWrite}
                      onChange={(nextId) => {
                        setCategoryId(nextId);
                        setSaveNotice(null);
                      }}
                      emptyLabel="Uncategorized"
                      ariaLabel="Transaction category"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="tx-detail-kind"
                      className="mb-1.5 block text-xs font-medium text-slate-400"
                    >
                      Kind
                    </label>
                    <SelectDropdown
                      id="tx-detail-kind"
                      value={kind}
                      disabled={!canWrite}
                      onChange={(nextKind) => {
                        setKind(nextKind);
                        // Clear a category that does not fit the new kind
                        if (
                          !categoriesForKind(categoryOptions, nextKind, null).some(
                            (cat) => cat.id === categoryId,
                          )
                        ) {
                          setCategoryId('');
                        }
                        setSaveNotice(null);
                      }}
                      options={EDITABLE_KIND_OPTIONS}
                      ariaLabel="Transaction kind"
                    />
                  </div>
                </div>

                <label
                  className={`flex items-center gap-2 text-xs text-slate-300 ${
                    canWrite ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isLocked}
                    disabled={!canWrite}
                    onChange={(e) => {
                      setIsLocked(e.target.checked);
                      setSaveNotice(null);
                    }}
                    className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 disabled:cursor-not-allowed"
                  />
                  <span>Lock category from auto-rules</span>
                </label>

                <div>
                  <label
                    htmlFor="tx-detail-notes"
                    className="mb-1 block text-xs font-medium text-slate-400"
                  >
                    Notes
                  </label>
                  <textarea
                    id="tx-detail-notes"
                    rows={2}
                    value={notes}
                    readOnly={!canWrite}
                    disabled={!canWrite}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      setSaveNotice(null);
                    }}
                    placeholder={
                      canWrite ? 'Add optional context or split details…' : 'No notes'
                    }
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                  />
                </div>

                {canWrite && (
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={updateMutation.isPending}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                      {updateMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>Save Changes</span>
                    </button>
                  </div>
                )}
              </form>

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
                    {tx.merchant_normalized || '–'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Raw Merchant</dt>
                  <dd className="mt-1 font-mono text-slate-200">
                    {tx.merchant_raw || '–'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3 sm:col-span-2">
                  <dt className="text-slate-400">Remittance Info</dt>
                  <dd className="mt-1 break-words text-slate-200">
                    {tx.remittance_info || '–'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Counterparty IBAN</dt>
                  <dd className="mt-1 font-mono text-slate-200">
                    {tx.counterparty_iban || '–'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">MCC / Categorization</dt>
                  <dd className="mt-1 text-slate-200">
                    <span className="font-mono">{tx.mcc || '–'}</span>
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
                    {tx.external_transaction_id || '–'}
                  </dd>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/50 p-3">
                  <dt className="text-slate-400">Entry Reference</dt>
                  <dd className="mt-1 break-all font-mono text-slate-300">
                    {tx.entry_reference || '–'}
                  </dd>
                </div>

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
                <Collapsible open={showRawPayload}>
                  <pre className="max-h-72 overflow-auto border-t border-slate-800 p-3.5 font-mono text-[11px] leading-relaxed text-slate-300">
                    {JSON.stringify(tx.raw_payload, null, 2)}
                  </pre>
                </Collapsible>
              </div>
            </div>
          ) : null}
        </div>
    </Modal>
  );
}

interface PendingRuleProposal {
  proposal: RuleProposal;
  sourceTxId: string;
}

export function TransactionsTab({ canWrite = true }: { canWrite?: boolean }) {
  const queryClient = useQueryClient();

  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState('all');
  const [kind, setKind] = useState('all');
  const [categoryId, setCategoryId] = useState('');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [renderedTxId, setRenderedTxId] = useState<string | null>(null);
  const [pendingProposals, setPendingProposals] = useState<
    PendingRuleProposal[]
  >([]);
  const [proposalError, setProposalError] = useState<string | null>(null);
  const [isApprovingAll, setIsApprovingAll] = useState(false);
  const [ruleBannerNotice, setRuleBannerNotice] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'json' | null>(
    null,
  );

  useEffect(() => {
    if (selectedTxId) {
      setRenderedTxId(selectedTxId);
    }
  }, [selectedTxId]);

  useEffect(() => {
    if (!ruleBannerNotice) return;
    const timer = window.setTimeout(() => {
      setRuleBannerNotice(null);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [ruleBannerNotice]);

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

  const categoriesQuery = useQuery({
    queryKey: ['categories', false],
    queryFn: () => api.listCategories(false),
  });

  const recurringQuery = useQuery({
    queryKey: ['recurring-items', 'tx-badges'],
    queryFn: () => api.listRecurringItems({ include_inactive: false }),
  });

  const matchedRecurringByTxId = useMemo(() => {
    const map = new Map<string, RecurringItemResponse>();
    for (const item of recurringQuery.data?.items ?? []) {
      if (item.matched_transaction_id) {
        map.set(item.matched_transaction_id, item);
      }
    }
    return map;
  }, [recurringQuery.data]);

  const categories = categoriesQuery.data?.categories ?? [];

  const categoriesById = useMemo(
    () => new Map(categories.map((cat) => [cat.id, cat])),
    [categories],
  );

  const accountNamesById = useMemo(
    () =>
      new Map(
        (accountsQuery.data ?? []).map((acct) => [
          acct.id,
          acct.display_name || acct.name,
        ]),
      ),
    [accountsQuery.data],
  );

  const accountOptions = useMemo<SelectOption[]>(
    () => [
      {
        value: '',
        label: 'All accounts',
        icon: <Landmark className="h-3.5 w-3.5 text-slate-400" />,
      },
      ...(accountsQuery.data ?? []).map((acct) => ({
        value: acct.id,
        label: acct.display_name || acct.name,
        subtitle: acct.currency,
        icon: <Landmark className="h-3.5 w-3.5 text-slate-400" />,
      })),
    ],
    [accountsQuery.data],
  );

  const filters = useMemo(
    () => ({
      account_id: accountId || undefined,
      status: status !== 'all' ? status : undefined,
      kind: kind !== 'all' ? kind : undefined,
      category_id: categoryId || undefined,
      uncategorized: reviewFilter === 'uncategorized' ? true : undefined,
      needs_review: reviewFilter === 'needs_review' ? true : undefined,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      search: debouncedSearch || undefined,
      limit: 50,
    }),
    [
      accountId,
      status,
      kind,
      categoryId,
      reviewFilter,
      dateFrom,
      dateTo,
      debouncedSearch,
    ],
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

  function handleTransactionUpdated(
    response: UpdateTransactionResponse,
    txId: string,
  ) {
    if (response.rule_proposal) {
      const incoming: PendingRuleProposal = {
        proposal: response.rule_proposal,
        sourceTxId: txId,
      };
      setRuleBannerNotice(null);
      setProposalError(null);
      setPendingProposals((prev) => {
        const existingIdx = prev.findIndex((item) => item.sourceTxId === txId);
        if (existingIdx !== -1) {
          const next = [...prev];
          next[existingIdx] = incoming;
          return next;
        }
        const incomingConditionsJson = JSON.stringify(
          incoming.proposal.conditions,
        );
        const hasDuplicate = prev.some(
          (item) =>
            JSON.stringify(item.proposal.conditions) ===
              incomingConditionsJson &&
            item.proposal.target_category_id ===
              incoming.proposal.target_category_id &&
            item.proposal.target_kind === incoming.proposal.target_kind,
        );
        if (hasDuplicate) {
          return prev;
        }
        return [...prev, incoming];
      });
    }
  }

  const quickUpdateMutation = useMutation({
    mutationFn: ({
      txId,
      payload,
    }: {
      txId: string;
      payload: UpdateTransactionRequest;
    }) => api.updateTransaction(txId, payload),
    onMutate: () => {
      setInlineError(null);
    },
    onSuccess: (response, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({
        queryKey: ['transaction-detail', variables.txId],
      });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
      handleTransactionUpdated(response, variables.txId);
    },
    onError: (error) => {
      setInlineError(getErrorMessage(error));
    },
  });

  const createProposalRuleMutation = useMutation({
    mutationFn: ({ proposal, sourceTxId }: PendingRuleProposal) =>
      api.createRule({
        name: proposal.suggested_name,
        conditions: proposal.conditions,
        target_category_id: proposal.target_category_id,
        target_kind: proposal.target_kind,
        apply_to_existing: true,
        source_transaction_id: sourceTxId,
      }),
    onMutate: () => {
      setProposalError(null);
    },
    onSuccess: (response, variables) => {
      const matched = response.backfill?.rule_matched_count ?? 0;
      setPendingProposals((prev) =>
        prev.filter((item) => item.sourceTxId !== variables.sourceTxId),
      );
      setRuleBannerNotice(
        `Created rule "${response.rule.name}" and matched ${matched} existing ${
          matched === 1 ? 'transaction' : 'transactions'
        }.`,
      );
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['categorization-rules'] });
    },
    onError: (error) => {
      setProposalError(getErrorMessage(error));
    },
  });

  async function handleApproveAllProposals() {
    if (pendingProposals.length === 0 || isApprovingAll) return;
    setProposalError(null);
    setIsApprovingAll(true);
    const snapshot = [...pendingProposals];
    const workspaceOwnerId = getActiveWorkspaceOwnerId();
    let createdCount = 0;
    let totalMatched = 0;

    try {
      for (const item of snapshot) {
        // Requests go to the active workspace, so stop if the user has switched
        if (getActiveWorkspaceOwnerId() !== workspaceOwnerId) break;
        const response = await api.createRule({
          name: item.proposal.suggested_name,
          conditions: item.proposal.conditions,
          target_category_id: item.proposal.target_category_id,
          target_kind: item.proposal.target_kind,
          apply_to_existing: true,
          source_transaction_id: item.sourceTxId,
        });
        createdCount += 1;
        totalMatched += response.backfill?.rule_matched_count ?? 0;
        setPendingProposals((prev) =>
          prev.filter((p) => p.sourceTxId !== item.sourceTxId),
        );
      }
    } catch (error) {
      setProposalError(getErrorMessage(error));
    } finally {
      setIsApprovingAll(false);
      if (createdCount > 0) {
        setRuleBannerNotice(
          `Created ${createdCount} ${
            createdCount === 1 ? 'rule' : 'rules'
          } and matched ${totalMatched} existing ${
            totalMatched === 1 ? 'transaction' : 'transactions'
          }.`,
        );
        void queryClient.invalidateQueries({ queryKey: ['transactions'] });
        void queryClient.invalidateQueries({
          queryKey: ['categorization-rules'],
        });
      }
    }
  }

  function dismissProposal(sourceTxId: string) {
    setProposalError(null);
    setPendingProposals((prev) =>
      prev.filter((item) => item.sourceTxId !== sourceTxId),
    );
  }

  function dismissAllProposals() {
    setProposalError(null);
    setPendingProposals([]);
  }

  const hasActiveFilters =
    Boolean(accountId) ||
    status !== 'all' ||
    kind !== 'all' ||
    Boolean(categoryId) ||
    reviewFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo) ||
    Boolean(searchInput.trim());

  function resetFilters() {
    setAccountId('');
    setStatus('all');
    setKind('all');
    setCategoryId('');
    setReviewFilter('all');
    setDateFrom('');
    setDateTo('');
    setSearchInput('');
    setDebouncedSearch('');
  }

  async function handleExport(format: 'csv' | 'json') {
    setInlineError(null);
    setExportingFormat(format);
    try {
      await api.exportTransactions({
        format,
        account_id: accountId || undefined,
        status: status !== 'all' ? status : undefined,
        kind: kind !== 'all' ? kind : undefined,
        category_id: categoryId || undefined,
        uncategorized: reviewFilter === 'uncategorized' ? true : undefined,
        needs_review: reviewFilter === 'needs_review' ? true : undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        search: debouncedSearch || undefined,
      });
    } catch (error) {
      setInlineError(getErrorMessage(error));
    } finally {
      setExportingFormat(null);
    }
  }

  function renderCategoryCell(tx: TransactionItem) {
    const isRowUpdating =
      quickUpdateMutation.isPending &&
      quickUpdateMutation.variables?.txId === tx.id;
    const categoryObj = tx.category_id
      ? categoriesById.get(tx.category_id)
      : undefined;
    const categoryName = tx.category_name ?? categoryObj?.name ?? null;
    const categoryColor = tx.category_color ?? categoryObj?.color ?? null;
    const categoryIcon = categoryObj?.icon ?? null;
    const categoryKind = categoryObj?.kind ?? tx.kind;
    const suggestedName =
      tx.suggested_category_name ??
      (tx.suggested_category_id
        ? categoriesById.get(tx.suggested_category_id)?.name
        : null);
    const rowCategories: CategoryItem[] =
      tx.category_id && !categoriesById.has(tx.category_id)
        ? [
            {
              id: tx.category_id,
              bucket_id: null,
              bucket_name: null,
              name: tx.category_name ?? 'Archived category',
              kind: tx.kind,
              icon: null,
              color: tx.category_color ?? null,
              is_system: false,
              is_archived: true,
              created_at: '',
            },
            ...categories,
          ]
        : categories;

    return (
      <div className="space-y-1.5">
        {tx.category_id && categoryName ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-xs font-medium text-slate-200">
              <CategoryIcon
                icon={categoryIcon}
                name={categoryName}
                kind={categoryKind}
                color={categoryColor || '#94a3b8'}
                className="h-3.5 w-3.5"
              />
              <span className="max-w-32 truncate">{categoryName}</span>
            </span>
            {tx.is_category_locked && (
              <span
                title="Category locked from auto-rules"
                className="inline-flex items-center text-amber-300"
              >
                <Lock className="h-3 w-3" />
              </span>
            )}
            {tx.categorization_source === 'learned' &&
              tx.categorization_confidence !== null && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {Math.round(tx.categorization_confidence * 100)}%
                </span>
              )}
          </div>
        ) : tx.suggested_category_id ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              Suggested: {suggestedName ?? 'Category'}
            </span>
            {canWrite && (
              <button
                type="button"
                disabled={isRowUpdating}
                onClick={(e) => {
                  e.stopPropagation();
                  quickUpdateMutation.mutate({
                    txId: tx.id,
                    payload: { category_id: tx.suggested_category_id },
                  });
                }}
                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
              >
                {isRowUpdating ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Check className="h-3 w-3" />
                )}
                <span>Accept</span>
              </button>
            )}
          </div>
        ) : (
          <span className="text-xs text-slate-500">Uncategorized</span>
        )}

        {canWrite && (
          <div className="flex items-center gap-1.5">
            <CategorySelect
              categories={categoriesForKind(
                rowCategories,
                tx.kind,
                tx.category_id,
              )}
              value={tx.category_id ?? ''}
              disabled={isRowUpdating}
              compact
              stopPropagation={true}
              emptyLabel="Uncategorized"
              ariaLabel={`Assign category for ${getTransactionTitle(tx)}`}
              className="w-40"
              onChange={(nextCategoryId) => {
                quickUpdateMutation.mutate({
                  txId: tx.id,
                  payload: nextCategoryId
                    ? { category_id: nextCategoryId }
                    : { clear_category: true, category_id: null },
                });
              }}
            />
            {isRowUpdating && (
              <Loader2 className="h-3 w-3 animate-spin text-emerald-400" />
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            Transactions
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Browse synced pending and booked transactions, review suggestions, and
            refine categories across your accounts.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {(['csv', 'json'] as const).map((format) => {
            const isExporting = exportingFormat === format;
            return (
              <button
                key={format}
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => void handleExport(format)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
              >
                {isExporting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                ) : (
                  <Download className="h-3.5 w-3.5 text-slate-400" />
                )}
                <span>Export {format.toUpperCase()}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Dismissible Rule Proposal Queue Banner */}
      <Collapsible open={canWrite && pendingProposals.length > 0}>
        <section className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-950/25 p-4">
          {pendingProposals.length > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-500/20 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    {pendingProposals.length} Rule Proposals
                  </h2>
                  <p className="text-xs text-slate-400">
                    Review each suggested auto-categorization rule or approve
                    all at once.
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  disabled={
                    isApprovingAll || createProposalRuleMutation.isPending
                  }
                  onClick={() => void handleApproveAllProposals()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                >
                  {isApprovingAll ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Check className="h-3.5 w-3.5" />
                  )}
                  <span>Approve All</span>
                </button>
                <button
                  type="button"
                  disabled={isApprovingAll}
                  onClick={dismissAllProposals}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Dismiss All</span>
                </button>
              </div>
            </div>
          )}

          {proposalError && (
            <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
              <span>{proposalError}</span>
            </div>
          )}

          <div
            className={
              pendingProposals.length > 1
                ? 'divide-y divide-emerald-500/20'
                : ''
            }
          >
            {pendingProposals.map((item) => {
              const targetCategory = categoriesById.get(
                item.proposal.target_category_id,
              );
              const chips = formatRuleConditionChips(
                item.proposal.conditions,
                accountNamesById,
              );
              const isCreatingThis =
                createProposalRuleMutation.isPending &&
                createProposalRuleMutation.variables?.sourceTxId ===
                  item.sourceTxId;
              const isBusy =
                isApprovingAll || createProposalRuleMutation.isPending;

              return (
                <div
                  key={item.sourceTxId}
                  className={`flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between ${
                    pendingProposals.length > 1
                      ? 'py-3 first:pt-0 last:pb-0'
                      : ''
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {pendingProposals.length === 1 && (
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                        <Sparkles className="h-4 w-4" />
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-100">
                          {pendingProposals.length === 1
                            ? `Rule Proposal: ${item.proposal.suggested_name}`
                            : item.proposal.suggested_name}
                        </h3>
                        {targetCategory && (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs font-medium text-slate-200">
                            <CategoryIcon
                              icon={targetCategory.icon}
                              name={targetCategory.name}
                              kind={targetCategory.kind}
                              color={targetCategory.color || '#10b981'}
                              className="h-3.5 w-3.5"
                            />
                            {targetCategory.name}
                          </span>
                        )}
                        <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          {item.proposal.matching_unlocked_count} matching
                        </span>
                      </div>

                      {chips.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {chips.map((chip) => (
                            <span
                              key={chip}
                              className="rounded border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                            >
                              {chip}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => createProposalRuleMutation.mutate(item)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                      {isCreatingThis && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      <span>Create Rule</span>
                    </button>
                    <button
                      type="button"
                      disabled={isApprovingAll || isCreatingThis}
                      aria-label="Dismiss rule proposal"
                      onClick={() => dismissProposal(item.sourceTxId)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100 disabled:opacity-60"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </Collapsible>

      {/* Filter Bar */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
        {/* Quick Filter Pills */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {REVIEW_PILLS.map((pill) => {
            const active = reviewFilter === pill.value;
            return (
              <button
                key={pill.value}
                type="button"
                onClick={() => {
                  setReviewFilter(pill.value);
                  if (pill.value === 'uncategorized') {
                    setCategoryId('');
                  }
                }}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                  active
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-slate-700/80 bg-slate-950/70 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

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
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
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
            <SelectDropdown
              id="tx-account"
              value={accountId}
              onChange={setAccountId}
              options={accountOptions}
              placeholder="All accounts"
              searchable={accountOptions.length > 7}
              searchPlaceholder="Search accounts…"
              ariaLabel="Filter by account"
            />
          </div>

          <div>
            <label
              htmlFor="tx-category"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Category
            </label>
            <CategorySelect
              id="tx-category"
              categories={categories}
              value={categoryId}
              onChange={(nextId) => {
                setCategoryId(nextId);
                if (nextId && reviewFilter === 'uncategorized') {
                  setReviewFilter('all');
                }
              }}
              emptyLabel="All categories"
              ariaLabel="Filter by category"
            />
          </div>

          <div>
            <label
              htmlFor="tx-status"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Status
            </label>
            <SelectDropdown
              id="tx-status"
              value={status}
              onChange={setStatus}
              options={STATUS_OPTIONS}
              ariaLabel="Filter by status"
            />
          </div>

          <div>
            <label
              htmlFor="tx-kind"
              className="mb-1 block text-xs font-medium text-slate-400"
            >
              Kind
            </label>
            <SelectDropdown
              id="tx-kind"
              value={kind}
              onChange={setKind}
              options={KIND_OPTIONS}
              ariaLabel="Filter by kind"
            />
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <span className="mb-1 block text-xs font-medium text-slate-400">
                Period
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {getDatePresets().map((preset) => {
                  const isActive =
                    dateFrom === preset.dateFrom && dateTo === preset.dateTo;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setDateFrom(preset.dateFrom);
                        setDateTo(preset.dateTo);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        isActive
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700/80 bg-slate-950/70 text-slate-400 hover:border-slate-600 hover:text-slate-200'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="w-40">
              <label
                htmlFor="tx-date-from"
                className="mb-1 block text-xs font-medium text-slate-400"
              >
                Date From
              </label>
              <input
                id="tx-date-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <div className="w-40">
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
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3">Account</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {transactions.map((tx) => {
                    const subtitle = getTransactionSubtitle(tx);
                    const matchedRecurring = matchedRecurringByTxId.get(tx.id);
                    const hasForeignOriginal =
                      tx.original_amount_minor !== null &&
                      tx.original_currency !== null &&
                      tx.original_currency !== tx.currency;

                    return (
                      <tr
                        key={tx.id}
                        tabIndex={0}
                        onClick={() => setSelectedTxId(tx.id)}
                        onKeyDown={(e) => {
                          if (e.target === e.currentTarget && e.key === 'Enter') {
                            setSelectedTxId(tx.id);
                          }
                        }}
                        className="cursor-pointer transition hover:bg-slate-800/45 focus-visible:bg-slate-800/45 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-500/60"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-slate-300">
                          {formatDate(tx.booking_date)}
                        </td>
                        <td className="max-w-xs px-4 py-3 lg:max-w-sm">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-slate-100">
                              {getTransactionTitle(tx)}
                            </span>
                            {matchedRecurring && (
                              <span
                                title={`Matched recurring: ${matchedRecurring.name}`}
                                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300"
                              >
                                <Repeat className="h-2.5 w-2.5" />
                                <span>Recurring</span>
                              </span>
                            )}
                          </div>
                          {subtitle && (
                            <div className="mt-0.5 truncate text-xs text-slate-400">
                              {subtitle}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 align-top">
                          {renderCategoryCell(tx)}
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
                const matchedRecurring = matchedRecurringByTxId.get(tx.id);
                const hasForeignOriginal =
                  tx.original_amount_minor !== null &&
                  tx.original_currency !== null &&
                  tx.original_currency !== tx.currency;
                const isRowUpdating =
                  quickUpdateMutation.isPending &&
                  quickUpdateMutation.variables?.txId === tx.id;
                const categoryObj = tx.category_id
                  ? categoriesById.get(tx.category_id)
                  : undefined;
                const categoryName =
                  tx.category_name ?? categoryObj?.name ?? null;
                const categoryColor =
                  tx.category_color ?? categoryObj?.color ?? null;
                const categoryIcon = categoryObj?.icon ?? null;
                const categoryKind = categoryObj?.kind ?? tx.kind;
                const suggestedName =
                  tx.suggested_category_name ??
                  (tx.suggested_category_id
                    ? categoriesById.get(tx.suggested_category_id)?.name
                    : null);

                return (
                  <div
                    key={tx.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedTxId(tx.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedTxId(tx.id);
                      }
                    }}
                    className="flex w-full cursor-pointer items-start justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-slate-800/40 focus:bg-slate-800/40 focus:outline-none"
                  >
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {getTransactionTitle(tx)}
                        </span>
                        {matchedRecurring && (
                          <span
                            title={`Matched recurring: ${matchedRecurring.name}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-[10px] font-medium text-violet-300"
                          >
                            <Repeat className="h-2.5 w-2.5" />
                            <span>Recurring</span>
                          </span>
                        )}
                      </div>
                      {subtitle && (
                        <div className="truncate text-xs text-slate-400">
                          {subtitle}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {tx.category_id && categoryName ? (
                          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-slate-200">
                            <CategoryIcon
                              icon={categoryIcon}
                              name={categoryName}
                              kind={categoryKind}
                              color={categoryColor || '#94a3b8'}
                              className="h-3 w-3"
                            />
                            <span>{categoryName}</span>
                            {tx.is_category_locked && (
                              <Lock className="h-2.5 w-2.5 text-amber-300" />
                            )}
                            {tx.categorization_source === 'learned' &&
                              tx.categorization_confidence !== null && (
                                <span className="font-mono text-[10px] text-slate-400">
                                  {Math.round(
                                    tx.categorization_confidence * 100,
                                  )}
                                  %
                                </span>
                              )}
                          </span>
                        ) : tx.suggested_category_id ? (
                          <>
                            <span className="inline-flex items-center rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                              Suggested: {suggestedName ?? 'Category'}
                            </span>
                            {canWrite && (
                              <button
                                type="button"
                                disabled={isRowUpdating}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  quickUpdateMutation.mutate({
                                    txId: tx.id,
                                    payload: {
                                      category_id: tx.suggested_category_id,
                                    },
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 transition hover:bg-emerald-500/25 disabled:opacity-50"
                              >
                                {isRowUpdating ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <Check className="h-3 w-3" />
                                )}
                                <span>Accept</span>
                              </button>
                            )}
                          </>
                        ) : null}
                      </div>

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
                  </div>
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

      {renderedTxId && (
        <TransactionDetailModal
          open={Boolean(selectedTxId)}
          transactionId={renderedTxId}
          categories={categories}
          matchedRecurring={matchedRecurringByTxId.get(renderedTxId)}
          canWrite={canWrite}
          onClose={() => setSelectedTxId(null)}
          onUpdated={handleTransactionUpdated}
        />
      )}

      {(ruleBannerNotice || inlineError) &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed right-5 bottom-5 z-40 flex max-w-sm flex-col gap-2">
            {ruleBannerNotice && (
              <div
                role="status"
                className="animate-toast-enter flex items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-slate-900/95 px-4 py-3 text-xs text-emerald-200 shadow-2xl backdrop-blur-md"
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>{ruleBannerNotice}</span>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => setRuleBannerNotice(null)}
                  className="rounded p-1 text-emerald-300/80 transition hover:bg-emerald-500/15 hover:text-emerald-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {inlineError && (
              <div
                role="alert"
                className="animate-toast-enter flex items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-slate-900/95 px-4 py-3 text-xs text-rose-200 shadow-2xl backdrop-blur-md"
              >
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  <span>{inlineError}</span>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss error"
                  onClick={() => setInlineError(null)}
                  className="rounded p-1 text-rose-300/80 transition hover:bg-rose-500/15 hover:text-rose-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}

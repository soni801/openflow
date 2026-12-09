import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Landmark,
  Lightbulb,
  PieChart,
  ShieldAlert,
  TrendingDown,
  Wallet,
} from 'lucide-react';
import {
  type AuthUserResponse,
  type BankAccount,
  type RecurringItemResponse,
  type TransactionItem,
  api,
} from '../lib/api';
import {
  formatBpsPercent,
  formatDate,
  formatMinorAmount,
  getErrorMessage,
} from '../lib/format';
import { BalanceHistoryChart } from './BalanceHistoryChart';
import { BudgetArcChart } from './BudgetArcChart';
import { UserAvatar } from './UserAvatar';

interface OverviewTabProps {
  user: AuthUserResponse;
  onNavigateToBudget: () => void;
  onNavigateToTransactions: () => void;
  onNavigateToBanking: () => void;
  onNavigateToHealth: () => void;
}

interface LiquidBalanceSummary {
  count: number;
  primaryTotalMinor: number;
  primaryCurrency: string;
  isMixed: boolean;
  otherCurrencies: { currency: string; totalMinor: number; count: number }[];
}

function computeLiquidBalanceSummary(
  accounts: BankAccount[],
  baseCurrency: string,
): LiquidBalanceSummary {
  const liquidAccounts = accounts.filter(
    (account) =>
      !account.is_archived &&
      (account.account_type === 'checking' ||
        account.account_type === 'savings'),
  );

  if (liquidAccounts.length === 0) {
    return {
      count: 0,
      primaryTotalMinor: 0,
      primaryCurrency: baseCurrency || 'NOK',
      isMixed: false,
      otherCurrencies: [],
    };
  }

  const byCurrency = new Map<string, { totalMinor: number; count: number }>();
  for (const account of liquidAccounts) {
    const code = (account.currency || baseCurrency || 'NOK').toUpperCase();
    const existing = byCurrency.get(code) ?? { totalMinor: 0, count: 0 };
    byCurrency.set(code, {
      totalMinor: existing.totalMinor + account.booked_balance_minor,
      count: existing.count + 1,
    });
  }

  const normalizedBase = (baseCurrency || 'NOK').toUpperCase();
  let primaryCurrency = normalizedBase;
  if (!byCurrency.has(primaryCurrency)) {
    let bestCount = -1;
    for (const [currency, entry] of byCurrency.entries()) {
      if (entry.count > bestCount) {
        bestCount = entry.count;
        primaryCurrency = currency;
      }
    }
  }

  const primaryEntry = byCurrency.get(primaryCurrency) ?? {
    totalMinor: 0,
    count: 0,
  };
  const otherCurrencies = Array.from(byCurrency.entries())
    .filter(([currency]) => currency !== primaryCurrency)
    .map(([currency, entry]) => ({
      currency,
      totalMinor: entry.totalMinor,
      count: entry.count,
    }));

  return {
    count: liquidAccounts.length,
    primaryTotalMinor: primaryEntry.totalMinor,
    primaryCurrency,
    isMixed: byCurrency.size > 1,
    otherCurrencies,
  };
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

function getBucketBadgeClass(utilizationBps: number): string {
  if (utilizationBps > 10_000) {
    return 'border-rose-500/30 bg-rose-500/15 text-rose-300';
  }
  if (utilizationBps >= 8_500) {
    return 'border-amber-500/30 bg-amber-500/15 text-amber-300';
  }
  return 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300';
}

function getRecurringKindLabel(kind: string): string {
  switch (kind) {
    case 'bill':
      return 'Bill';
    case 'subscription':
      return 'Subscription';
    case 'income':
      return 'Income';
    case 'savings_transfer':
      return 'Savings';
    default:
      return kind.replace(/_/g, ' ');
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

function sortUpcomingBills(
  items: RecurringItemResponse[],
): RecurringItemResponse[] {
  return items
    .filter((item) => item.is_active && item.due_in_period && !item.is_paid_in_period)
    .slice()
    .sort((a, b) => {
      const dateA = a.occurrence_date ?? a.next_due_date ?? '9999-99-99';
      const dateB = b.occurrence_date ?? b.next_due_date ?? '9999-99-99';
      return dateA.localeCompare(dateB);
    });
}

function getHealthScoreTheme(score: number): {
  strokeClass: string;
  textClass: string;
  badgeClass: string;
} {
  if (score >= 80) {
    return {
      strokeClass: 'stroke-emerald-400',
      textClass: 'text-emerald-300',
      badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    };
  }
  if (score >= 65) {
    return {
      strokeClass: 'stroke-sky-400',
      textClass: 'text-sky-300',
      badgeClass: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
    };
  }
  if (score >= 45) {
    return {
      strokeClass: 'stroke-amber-400',
      textClass: 'text-amber-300',
      badgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    };
  }
  return {
    strokeClass: 'stroke-rose-400',
    textClass: 'text-rose-300',
    badgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
  };
}

function getHealthMetricTheme(status: string): {
  label: string;
  dotClass: string;
  pillClass: string;
} {
  switch (status.trim().toLowerCase()) {
    case 'healthy':
      return {
        label: 'Healthy',
        dotClass: 'bg-emerald-400',
        pillClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
      };
    case 'caution':
      return {
        label: 'Caution',
        dotClass: 'bg-amber-400',
        pillClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
      };
    case 'warning':
      return {
        label: 'Warning',
        dotClass: 'bg-rose-400',
        pillClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
      };
    default:
      return {
        label: status || 'Unknown',
        dotClass: 'bg-slate-400',
        pillClass: 'border-slate-700 bg-slate-800 text-slate-300',
      };
  }
}

function SectionError({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-200">
      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
      <span>{message}</span>
    </div>
  );
}

function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2.5" aria-hidden="true">
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="skeleton-shimmer h-12 rounded-lg border border-slate-800/80 bg-slate-950/60"
        />
      ))}
    </div>
  );
}

export function OverviewTab({
  user,
  onNavigateToBudget,
  onNavigateToTransactions,
  onNavigateToBanking,
  onNavigateToHealth,
}: OverviewTabProps) {
  const budgetQuery = useQuery({
    queryKey: ['budget', 'overview', 'current'],
    queryFn: () => api.getBudgetOverview(),
    retry: 1,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts', false],
    queryFn: () => api.listAccounts(false),
    retry: 1,
  });

  const transactionsQuery = useQuery({
    queryKey: ['transactions', 'overview-recent'],
    queryFn: () => api.listTransactions({ limit: 7 }),
    retry: 1,
  });

  const recurringQuery = useQuery({
    queryKey: ['recurring-items', 'overview'],
    queryFn: () => api.listRecurringItems({ include_inactive: false }),
    retry: 1,
  });

  const healthQuery = useQuery({
    queryKey: ['analytics', 'financial-health', 'overview'],
    queryFn: () => api.getFinancialHealth(),
    retry: 1,
  });

  const balanceHistoryQuery = useQuery({
    queryKey: ['analytics', 'balance-history', 90, ''],
    queryFn: () => api.getBalanceHistory({ days: 90 }),
    retry: 1,
  });

  const [ringAnimated, setRingAnimated] = useState(false);

  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setRingAnimated(true);
      return;
    }
    let f1 = 0;
    let f2 = 0;
    f1 = window.requestAnimationFrame(() => {
      f2 = window.requestAnimationFrame(() => {
        setRingAnimated(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(f1);
      window.cancelAnimationFrame(f2);
    };
  }, []);

  const budget = budgetQuery.data;
  const health = healthQuery.data;
  const balanceHistory = balanceHistoryQuery.data;
  const baseCurrency = budget?.base_currency ?? user.base_currency ?? 'NOK';

  const activeAccounts = (accountsQuery.data ?? []).filter(
    (account) => !account.is_archived,
  );
  const liquidSummary = computeLiquidBalanceSummary(
    activeAccounts,
    baseCurrency,
  );

  const recentTransactions = (transactionsQuery.data?.items ?? []).slice(0, 7);
  const upcomingBills = sortUpcomingBills(recurringQuery.data?.items ?? []);

  const uncategorizedRecentCount = recentTransactions.filter(
    (tx) => !tx.category_id && tx.kind !== 'transfer' && tx.kind !== 'ignored',
  ).length;
  const unpaidBillsCount =
    budget?.recurring_summary.unpaid_bills_count ?? upcomingBills.length;
  const needsAttentionCount = uncategorizedRecentCount + unpaidBillsCount;

  const spentShareBps =
    budget && budget.income.effective_income_minor > 0
      ? Math.round(
          (budget.total_spent_minor / budget.income.effective_income_minor) *
            10_000,
        )
      : null;

  const sts = budget?.safe_to_spend;
  const isBudgetCapped = sts?.binding_constraint === 'budget';
  const safeToneClass = !sts
    ? 'text-slate-100'
    : sts.safe_to_spend_minor > 0
      ? 'text-emerald-300'
      : sts.safe_to_spend_minor === 0
        ? 'text-amber-300'
        : 'text-rose-300';

  const primaryAttentionNav =
    uncategorizedRecentCount > 0 || (budget?.uncategorized_spent_minor ?? 0) > 0
      ? onNavigateToTransactions
      : onNavigateToBudget;

  return (
    <div className="space-y-6">
      {/* 1. Greeting Header */}
      <header
        className="animate-stagger-in flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:flex-row sm:items-center sm:justify-between"
        style={{ animationDelay: '0ms' }}
      >
        <div className="flex items-center gap-3.5">
          <UserAvatar
            name={user.display_name}
            avatarUrl={user.avatar_url}
            size="md"
          />
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
              Welcome back, {user.display_name}
            </h1>
            <p className="mt-0.5 text-xs text-slate-400 sm:text-sm">
              {budgetQuery.isLoading ? (
                'Loading current budget cycle…'
              ) : budget ? (
                <>
                  {budget.plan.name} · {formatDate(budget.period.period_start)}{' '}
                  – {formatDate(budget.period.period_end)} ·{' '}
                  <span className="text-slate-300">
                    {budget.period.remaining_days}{' '}
                    {budget.period.remaining_days === 1 ? 'day' : 'days'} left
                  </span>
                </>
              ) : (
                `Base currency ${user.base_currency}`
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onNavigateToBudget}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
          >
            <PieChart className="h-3.5 w-3.5" />
            <span>Open Budget</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onNavigateToTransactions}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800"
          >
            <ArrowLeftRight className="h-3.5 w-3.5 text-slate-400" />
            <span>Transactions</span>
          </button>
        </div>
      </header>

      {/* 2. 4 KPI Summary Cards */}
      <section
        aria-label="Key financial metrics"
        className="animate-stagger-in grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        style={{ animationDelay: '60ms' }}
      >
        {/* Safe-to-Spend */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/20 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-400">
              Safe-to-Spend
            </span>
            {sts && (
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  isBudgetCapped
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                <ShieldAlert className="h-2.5 w-2.5" />
                {isBudgetCapped ? 'Budget-capped' : 'Liquidity-capped'}
              </span>
            )}
          </div>

          {budgetQuery.isLoading ? (
            <div className="mt-3 space-y-2" aria-hidden="true">
              <div className="skeleton-shimmer h-7 w-32 rounded bg-slate-800" />
              <div className="skeleton-shimmer h-4 w-24 rounded bg-slate-800/70" />
            </div>
          ) : budgetQuery.isError || !sts || !budget ? (
            <p className="mt-3 text-xs text-slate-400">
              Safe-to-Spend unavailable
            </p>
          ) : (
            <div className="mt-2.5">
              <div
                className={`font-mono text-2xl font-bold tracking-tight tabular-nums ${safeToneClass}`}
              >
                {formatMinorAmount(sts.safe_to_spend_minor, budget.base_currency)}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-slate-300">
                {formatMinorAmount(
                  sts.daily_safe_to_spend_minor,
                  budget.base_currency,
                )}{' '}
                <span className="font-sans text-slate-400">/ day</span>
              </div>
            </div>
          )}
        </div>

        {/* Total Balance */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-400">
              Total Balance
            </span>
            <Wallet className="h-4 w-4 text-sky-400" />
          </div>

          {accountsQuery.isLoading || (balanceHistoryQuery.isLoading && !balanceHistory) ? (
            <div className="mt-3 space-y-2" aria-hidden="true">
              <div className="skeleton-shimmer h-7 w-32 rounded bg-slate-800" />
              <div className="skeleton-shimmer h-4 w-28 rounded bg-slate-800/70" />
            </div>
          ) : balanceHistory ? (
            <div className="mt-2.5">
              <div className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-100">
                {formatMinorAmount(
                  balanceHistory.current_balance_minor,
                  baseCurrency,
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {liquidSummary.count > 0 ? (
                  <>
                    {liquidSummary.count} checking &amp; savings{' '}
                    {liquidSummary.count === 1 ? 'account' : 'accounts'}
                    {(liquidSummary.isMixed ||
                      liquidSummary.primaryCurrency !== baseCurrency) &&
                      ` · FX-converted to ${baseCurrency}`}
                  </>
                ) : activeAccounts.length > 0 ||
                  balanceHistory.accounts.length > 0 ? (
                  <>
                    {activeAccounts.length || balanceHistory.accounts.length}{' '}
                    active{' '}
                    {(activeAccounts.length || balanceHistory.accounts.length) ===
                    1
                      ? 'account'
                      : 'accounts'}
                    {(liquidSummary.isMixed ||
                      liquidSummary.primaryCurrency !== baseCurrency) &&
                      ` · FX-converted to ${baseCurrency}`}
                  </>
                ) : (
                  'No active checking or savings accounts'
                )}
              </p>
            </div>
          ) : accountsQuery.isError ? (
            <p className="mt-3 text-xs text-slate-400">Accounts unavailable</p>
          ) : liquidSummary.count === 0 ? (
            <div className="mt-2.5">
              <div className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-200">
                {formatMinorAmount(0, baseCurrency)}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                No active checking or savings accounts
              </p>
            </div>
          ) : (
            <div className="mt-2.5">
              <div className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-100">
                {formatMinorAmount(
                  liquidSummary.primaryTotalMinor,
                  liquidSummary.primaryCurrency,
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {liquidSummary.count} checking &amp; savings{' '}
                {liquidSummary.count === 1 ? 'account' : 'accounts'}
                {liquidSummary.isMixed
                  ? ` · Mixed (${liquidSummary.otherCurrencies
                      .map((entry) =>
                        formatMinorAmount(entry.totalMinor, entry.currency),
                      )
                      .join(', ')})`
                  : liquidSummary.primaryCurrency !== user.base_currency
                    ? ` · Base: ${user.base_currency}`
                    : ''}
              </p>
            </div>
          )}
        </div>

        {/* Spent This Cycle */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-400">
              Spent This Cycle
            </span>
            <TrendingDown className="h-4 w-4 text-rose-400" />
          </div>

          {budgetQuery.isLoading ? (
            <div className="mt-3 space-y-2" aria-hidden="true">
              <div className="skeleton-shimmer h-7 w-32 rounded bg-slate-800" />
              <div className="skeleton-shimmer h-4 w-28 rounded bg-slate-800/70" />
            </div>
          ) : budgetQuery.isError || !budget ? (
            <p className="mt-3 text-xs text-slate-400">
              Cycle spending unavailable
            </p>
          ) : (
            <div className="mt-2.5">
              <div className="font-mono text-2xl font-bold tracking-tight tabular-nums text-slate-100">
                {formatMinorAmount(
                  budget.total_spent_minor,
                  budget.base_currency,
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {spentShareBps !== null ? (
                  <>
                    <span className="font-mono font-medium text-slate-200">
                      {formatBpsPercent(spentShareBps)}
                    </span>{' '}
                    of effective income
                  </>
                ) : (
                  'No effective income set'
                )}
              </p>
            </div>
          )}
        </div>

        {/* Needs Attention */}
        <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <button
            type="button"
            onClick={primaryAttentionNav}
            className="group text-left focus:outline-none"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-400 group-hover:text-slate-200">
                Needs Attention
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-slate-300" />
            </div>

            {budgetQuery.isLoading &&
            transactionsQuery.isLoading &&
            recurringQuery.isLoading ? (
              <div className="skeleton-shimmer mt-3 h-7 w-16 rounded bg-slate-800" />
            ) : (
              <div
                className={`mt-2.5 font-mono text-2xl font-bold tracking-tight tabular-nums ${
                  needsAttentionCount > 0 ? 'text-amber-300' : 'text-emerald-300'
                }`}
              >
                {needsAttentionCount}
              </div>
            )}
          </button>

          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={onNavigateToTransactions}
              className="rounded-md border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
            >
              {uncategorizedRecentCount > 0
                ? `${uncategorizedRecentCount} uncategorized`
                : budget && budget.uncategorized_spent_minor > 0
                  ? `${formatMinorAmount(budget.uncategorized_spent_minor, budget.base_currency)} uncategorized`
                  : '0 uncategorized'}
            </button>
            <button
              type="button"
              onClick={onNavigateToBudget}
              className="rounded-md border border-slate-700/80 bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-slate-100"
            >
              {unpaidBillsCount} unpaid {unpaidBillsCount === 1 ? 'bill' : 'bills'}
            </button>
          </div>
        </div>
      </section>

      {/* Balance Over Time */}
      <div className="animate-stagger-in" style={{ animationDelay: '120ms' }}>
        <BalanceHistoryChart compact title="Balance Over Time" />
      </div>

      {/* Budget Snapshot & Financial Health */}
      <div
        className="animate-stagger-in grid gap-6 lg:grid-cols-2"
        style={{ animationDelay: '180ms' }}
      >
        {/* Left Card: Budget Snapshot */}
        <section className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <PieChart className="h-4 w-4 text-emerald-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Budget Snapshot
                </h2>
                <p className="text-xs text-slate-400">
                  Cycle allocation &amp; spending overview
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onNavigateToBudget}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
            >
              <span>Full Budget</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {budgetQuery.isLoading ? (
            <div className="space-y-4" aria-hidden="true">
              <div className="skeleton-shimmer mx-auto h-44 w-72 rounded-t-full bg-slate-800/70" />
              <div className="grid gap-2.5 sm:grid-cols-2">
                <div className="skeleton-shimmer h-16 rounded-xl border border-slate-800/80 bg-slate-950/60" />
                <div className="skeleton-shimmer h-16 rounded-xl border border-slate-800/80 bg-slate-950/60" />
              </div>
            </div>
          ) : budgetQuery.isError ? (
            <SectionError message={getErrorMessage(budgetQuery.error)} />
          ) : !budget ? (
            <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
              No active budget cycle configured yet.
            </div>
          ) : (
            <BudgetArcChart
              buckets={budget.buckets}
              effectiveIncomeMinor={budget.income.effective_income_minor}
              totalSpentMinor={budget.total_spent_minor}
              baseCurrency={budget.base_currency}
            />
          )}
        </section>

        {/* Right Card: Financial Health */}
        <section className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Financial Health
                </h2>
                <p className="text-xs text-slate-400">
                  Score across your core financial metrics
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onNavigateToHealth}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
            >
              <span>View Health</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {healthQuery.isLoading ? (
            <div className="space-y-3" aria-hidden="true">
              <div className="flex items-center gap-3.5 rounded-xl border border-slate-800/80 bg-slate-950/60 p-3.5">
                <div className="skeleton-shimmer h-14 w-14 shrink-0 rounded-full bg-slate-800/80" />
                <div className="space-y-2">
                  <div className="skeleton-shimmer h-5 w-24 rounded-full bg-slate-800/80" />
                  <div className="skeleton-shimmer h-3.5 w-36 rounded bg-slate-800/70" />
                </div>
              </div>
              <div className="space-y-2">
                {Array.from({ length: 5 }).map((_, index) => (
                  <div
                    key={index}
                    className="skeleton-shimmer h-9 rounded-lg border border-slate-800/80 bg-slate-950/60"
                  />
                ))}
              </div>
              <div className="skeleton-shimmer h-12 rounded-lg border border-slate-800/80 bg-slate-950/60" />
            </div>
          ) : healthQuery.isError ? (
            <SectionError message={getErrorMessage(healthQuery.error)} />
          ) : !health ? (
            <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
              Financial health summary unavailable.
            </div>
          ) : (
            (() => {
              const clampedScore = Number.isFinite(health.overall_score)
                ? Math.max(0, Math.min(100, Math.round(health.overall_score)))
                : 0;
              const scoreTheme = getHealthScoreTheme(clampedScore);
              const ringSize = 60;
              const ringStroke = 5.5;
              const ringRadius = (ringSize - ringStroke) / 2;
              const ringCircumference = 2 * Math.PI * ringRadius;
              const ringDashOffset = ringAnimated
                ? ringCircumference * (1 - clampedScore / 100)
                : ringCircumference;
              const topInsight = health.insights[0];

              return (
                <div className="flex flex-1 flex-col justify-between gap-4">
                  <div className="space-y-3">
                    {/* Compact Score Ring & Grade Pill */}
                    <div className="flex items-center gap-3.5 rounded-xl border border-slate-800/80 bg-slate-950/60 px-3.5 py-3">
                      <div
                        className="relative flex h-15 w-15 shrink-0 items-center justify-center"
                        role="img"
                        aria-label={`Financial health score ${clampedScore} out of 100`}
                      >
                        <svg
                          width={ringSize}
                          height={ringSize}
                          viewBox={`0 0 ${ringSize} ${ringSize}`}
                          className="overflow-visible"
                        >
                          <circle
                            cx={ringSize / 2}
                            cy={ringSize / 2}
                            r={ringRadius}
                            fill="none"
                            strokeWidth={ringStroke}
                            className="stroke-slate-800"
                          />
                          <circle
                            cx={ringSize / 2}
                            cy={ringSize / 2}
                            r={ringRadius}
                            fill="none"
                            strokeWidth={ringStroke}
                            strokeLinecap="round"
                            strokeDasharray={ringCircumference}
                            strokeDashoffset={ringDashOffset}
                            transform={`rotate(-90 ${ringSize / 2} ${ringSize / 2})`}
                            className={`${scoreTheme.strokeClass} transition-[stroke-dashoffset] duration-700 ease-out`}
                          />
                        </svg>
                        <span
                          className={`absolute font-mono text-sm font-bold tabular-nums ${scoreTheme.textClass}`}
                        >
                          {clampedScore}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${scoreTheme.badgeClass}`}
                          >
                            Grade {health.grade}
                          </span>
                          <span className="font-mono text-xs text-slate-300 tabular-nums">
                            {clampedScore} / 100
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          {formatDate(health.period_start)} –{' '}
                          {formatDate(health.period_end)}
                        </p>
                      </div>
                    </div>

                    {/* Compact 5-metric list */}
                    <ul className="space-y-1.5">
                      {health.metrics.slice(0, 5).map((metric) => {
                        const metricTheme = getHealthMetricTheme(metric.status);
                        return (
                          <li
                            key={metric.key}
                            className="flex items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950/50 px-3 py-2 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${metricTheme.dotClass}`}
                              />
                              <span className="truncate font-medium text-slate-200">
                                {metric.label}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              <span className="font-mono font-medium text-slate-300 tabular-nums">
                                {metric.value_label}
                              </span>
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${metricTheme.pillClass}`}
                              >
                                {metricTheme.label}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* First insight callout */}
                  {topInsight && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-200">
                      <Lightbulb className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                      <span className="leading-relaxed">{topInsight}</span>
                    </div>
                  )}
                </div>
              );
            })()
          )}
        </section>
      </div>

      {/* 3. Two-Column Main Grid */}
      <div className="grid gap-6 lg:grid-cols-2">
        {/* Left Column: Budget Buckets Snapshot + Accounts */}
        <div className="space-y-6">
          {/* Budget Buckets Snapshot */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Budget Buckets Snapshot
                </h2>
                <p className="text-xs text-slate-400">
                  Cycle spending progress against bucket targets
                </p>
              </div>
              <button
                type="button"
                onClick={onNavigateToBudget}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
              >
                <span>Open Budget</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {budgetQuery.isLoading ? (
              <ListSkeleton rows={3} />
            ) : budgetQuery.isError ? (
              <SectionError message={getErrorMessage(budgetQuery.error)} />
            ) : !budget || budget.buckets.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
                No budget buckets configured yet.
              </div>
            ) : (
              <div className="space-y-3">
                {budget.buckets.map((bucket) => {
                  const pctWidth = Math.min(
                    100,
                    Math.max(0, bucket.utilization_bps / 100),
                  );
                  const dotColor = bucket.color || '#10b981';
                  const barColor =
                    bucket.utilization_bps > 10_000 ? '#f43f5e' : dotColor;

                  return (
                    <div
                      key={bucket.id}
                      className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-3.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                          <span className="truncate text-sm font-medium text-slate-100">
                            {bucket.name}
                          </span>
                          <span
                            className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${getBucketBadgeClass(
                              bucket.utilization_bps,
                            )}`}
                          >
                            {formatBpsPercent(bucket.utilization_bps)}
                          </span>
                        </div>

                        <div className="font-mono text-xs tabular-nums text-slate-300">
                          <span className="font-semibold text-slate-100">
                            {formatMinorAmount(
                              bucket.spent_total_minor,
                              budget.base_currency,
                            )}
                          </span>{' '}
                          <span className="text-slate-500">
                            /{' '}
                            {formatMinorAmount(
                              bucket.target_amount_minor,
                              budget.base_currency,
                            )}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-900">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${pctWidth}%`,
                            backgroundColor: barColor,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Accounts */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Landmark className="h-4 w-4 text-sky-400" />
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Accounts
                  </h2>
                  <p className="text-xs text-slate-400">
                    Active synced bank &amp; card balances
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateToBanking}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
              >
                <span>Banking</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {accountsQuery.isLoading ? (
              <ListSkeleton rows={3} />
            ) : accountsQuery.isError ? (
              <SectionError message={getErrorMessage(accountsQuery.error)} />
            ) : activeAccounts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
                No active accounts connected yet. Connect a bank in Banking to
                sync balances.
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeAccounts.map((account) => (
                  <div
                    key={account.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3.5 py-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="truncate text-sm font-medium text-slate-100">
                        {account.display_name || account.name}
                      </span>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${getAccountTypeBadgeClass(
                          account.account_type,
                        )}`}
                      >
                        {getAccountTypeLabel(account.account_type)}
                      </span>
                    </div>

                    <div
                      className={`shrink-0 font-mono text-sm font-semibold tabular-nums ${
                        account.booked_balance_minor < 0
                          ? 'text-rose-300'
                          : 'text-slate-100'
                      }`}
                    >
                      {formatMinorAmount(
                        account.booked_balance_minor,
                        account.currency,
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Upcoming Bills + Recent Transactions */}
        <div className="space-y-6">
          {/* Upcoming Bills */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-amber-400" />
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Upcoming Bills
                  </h2>
                  <p className="text-xs text-slate-400">
                    Unpaid recurring items due in the current cycle
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateToBudget}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
              >
                <span>Budget</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {recurringQuery.isLoading ? (
              <ListSkeleton rows={3} />
            ) : recurringQuery.isError ? (
              <SectionError message={getErrorMessage(recurringQuery.error)} />
            ) : upcomingBills.length === 0 ? (
              <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center">
                <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                <p className="text-xs font-medium text-slate-200">
                  All caught up
                </p>
                <p className="text-xs text-slate-400">
                  No unpaid recurring bills due in this budget cycle.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {upcomingBills.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {item.name}
                        </span>
                        <span className="shrink-0 rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                          {getRecurringKindLabel(item.kind)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Due{' '}
                        {formatDate(item.occurrence_date ?? item.next_due_date)}
                      </p>
                    </div>

                    <div className="shrink-0 text-right font-mono text-sm font-semibold tabular-nums text-slate-100">
                      {formatMinorAmount(
                        item.expected_amount_minor,
                        item.currency,
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Recent Transactions */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ArrowLeftRight className="h-4 w-4 text-emerald-400" />
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    Recent Transactions
                  </h2>
                  <p className="text-xs text-slate-400">
                    Latest 7 synced transactions
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateToTransactions}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
              >
                <span>View All</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {transactionsQuery.isLoading ? (
              <ListSkeleton rows={5} />
            ) : transactionsQuery.isError ? (
              <SectionError
                message={getErrorMessage(transactionsQuery.error)}
              />
            ) : recentTransactions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-5 text-center text-xs text-slate-400">
                No transactions synced yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800/80 bg-slate-950/60">
                {recentTransactions.map((tx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-slate-100">
                          {getTransactionTitle(tx)}
                        </span>
                        {tx.status === 'pending' && (
                          <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            Pending
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span>{formatDate(tx.booking_date)}</span>
                        {tx.category_name ? (
                          <span className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-200">
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{
                                backgroundColor: tx.category_color || '#10b981',
                              }}
                            />
                            {tx.category_name}
                          </span>
                        ) : tx.kind === 'transfer' ? (
                          <span className="rounded border border-sky-500/25 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                            Transfer
                          </span>
                        ) : tx.kind === 'ignored' ? (
                          <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                            Ignored
                          </span>
                        ) : (
                          <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                            Uncategorized
                          </span>
                        )}
                      </div>
                    </div>

                    <div
                      className={`shrink-0 font-mono text-sm font-semibold tabular-nums ${
                        tx.amount_minor > 0
                          ? 'text-emerald-300'
                          : tx.amount_minor < 0
                            ? 'text-slate-100'
                            : 'text-slate-400'
                      }`}
                    >
                      {formatMinorAmount(tx.amount_minor, tx.currency, {
                        signed: true,
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

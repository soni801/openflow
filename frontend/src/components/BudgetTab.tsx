import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Coins,
  Download,
  Eye,
  Loader2,
  Pencil,
  PieChart,
  Plus,
  Power,
  RefreshCw,
  Repeat,
  Save,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import {
  type BucketOverview,
  type BudgetOverviewResponse,
  type CashflowTrendsResponse,
  type CreateRecurringItemRequest,
  type RecurringItemResponse,
  type RecurringSuggestion,
  type SpendingBreakdownResponse,
  type UpdateBudgetBucketItem,
  type UpdateRecurringItemRequest,
  api,
} from '../lib/api';
import {
  formatBpsPercent,
  formatDate,
  formatMinorAmount,
  getErrorMessage,
  minorToMajorString,
  parseMajorAmountToMinor,
} from '../lib/format';
import { BudgetArcChart } from './BudgetArcChart';
import { ColorSwatchInput } from './ColorSwatchInput';
import { CategorySelect } from './SelectDropdown';

const BUCKET_COLOR_PRESETS = [
  '#10b981',
  '#38bdf8',
  '#f59e0b',
  '#a78bfa',
  '#f43f5e',
  '#2dd4bf',
  '#fb923c',
  '#94a3b8',
];

const INCOME_BASIS_OPTIONS = [
  { value: 'fixed', label: 'Fixed Monthly Target' },
  { value: 'actual', label: 'Actual Period Income' },
  { value: 'rolling_avg', label: 'Rolling Average Income' },
] as const;

const RECURRING_KIND_OPTIONS = [
  { value: 'bill', label: 'Bill' },
  { value: 'subscription', label: 'Subscription' },
  { value: 'income', label: 'Income' },
  { value: 'savings_transfer', label: 'Savings Transfer' },
] as const;

const RECURRING_FREQUENCY_OPTIONS = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Yearly' },
] as const;

interface EditableBucketRow {
  localKey: string;
  id: string | null;
  name: string;
  slug: string;
  percentageText: string;
  color: string;
}

interface RecurringFormState {
  name: string;
  kind: string;
  amountMajor: string;
  currency: string;
  frequency: string;
  dueDay: string;
  nextDueDate: string;
  categoryId: string;
  matchRuleId: string;
  isActive: boolean;
}

function slugifyBucketName(name: string, index: number): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || `bucket-${index + 1}`;
}

function parsePercentToBps(raw: string): number | null {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return null;
  const pct = Number(normalized);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    return null;
  }
  return Math.round(pct * 100);
}

function formatIncomeSourceLabel(source: string): string {
  switch (source) {
    case 'period_override':
      return 'Period Override';
    case 'fixed':
      return 'Fixed Plan';
    case 'actual':
      return 'Actual Income';
    case 'rolling_avg':
      return 'Rolling Avg';
    default:
      return source;
  }
}

function formatRecurringKindLabel(kind: string): string {
  switch (kind) {
    case 'bill':
      return 'Bill';
    case 'subscription':
      return 'Subscription';
    case 'income':
      return 'Income';
    case 'savings_transfer':
      return 'Savings Transfer';
    default:
      return kind;
  }
}

function formatRecurringFrequencyLabel(frequency: string): string {
  switch (frequency) {
    case 'monthly':
      return 'Monthly';
    case 'quarterly':
      return 'Quarterly';
    case 'yearly':
      return 'Yearly';
    default:
      return frequency;
  }
}

function getBucketBarColor(utilizationBps: number): string {
  if (utilizationBps > 10_000) return '#f43f5e';
  if (utilizationBps >= 8_500) return '#f59e0b';
  return '#10b981';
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

function emptyRecurringForm(baseCurrency: string): RecurringFormState {
  return {
    name: '',
    kind: 'bill',
    amountMajor: '',
    currency: baseCurrency || 'NOK',
    frequency: 'monthly',
    dueDay: '',
    nextDueDate: '',
    categoryId: '',
    matchRuleId: '',
    isActive: true,
  };
}

function recurringItemToForm(item: RecurringItemResponse): RecurringFormState {
  return {
    name: item.name,
    kind: item.kind,
    amountMajor: minorToMajorString(item.expected_amount_minor, item.currency),
    currency: item.currency,
    frequency: item.frequency,
    dueDay: item.due_day !== null ? String(item.due_day) : '',
    nextDueDate: item.next_due_date ?? '',
    categoryId: item.category_id ?? '',
    matchRuleId: item.match_rule_id ?? '',
    isActive: item.is_active,
  };
}

interface BucketCardProps {
  bucket: BucketOverview;
  baseCurrency: string;
  expanded: boolean;
  onToggleExpand: () => void;
}

function BucketCard({
  bucket,
  baseCurrency,
  expanded,
  onToggleExpand,
}: BucketCardProps) {
  const clampedWidth = Math.min(
    100,
    Math.max(0, bucket.utilization_bps / 100),
  );
  const barColor = getBucketBarColor(bucket.utilization_bps);
  const isOverBudget = bucket.remaining_minor < 0;

  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: bucket.color || '#64748b' }}
            />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {bucket.name}
              </h3>
              <p className="text-xs text-slate-400">
                Target {formatBpsPercent(bucket.target_percentage_bps)} ·{' '}
                {formatMinorAmount(bucket.target_amount_minor, baseCurrency)}
              </p>
            </div>
          </div>

          <span
            className={`rounded-md border px-2 py-0.5 font-mono text-xs font-medium ${getBucketBadgeClass(
              bucket.utilization_bps,
            )}`}
          >
            {formatBpsPercent(bucket.utilization_bps)}
          </span>
        </div>

        <div
          className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-slate-950"
          role="progressbar"
          aria-label={`${bucket.name} utilization`}
          aria-valuenow={Math.round(clampedWidth)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: `${clampedWidth}%`,
              backgroundColor: barColor,
            }}
          />
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
          <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5">
            <div className="text-slate-400">Spent</div>
            <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-slate-100">
              {formatMinorAmount(bucket.spent_total_minor, baseCurrency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Booked {formatMinorAmount(bucket.spent_booked_minor, baseCurrency)}
              {bucket.spent_pending_minor > 0 &&
                ` · Pending ${formatMinorAmount(bucket.spent_pending_minor, baseCurrency)}`}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-2.5">
            <div className="text-slate-400">
              {isOverBudget ? 'Over Target' : 'Remaining'}
            </div>
            <div
              className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                isOverBudget ? 'text-rose-300' : 'text-emerald-300'
              }`}
            >
              {formatMinorAmount(Math.abs(bucket.remaining_minor), baseCurrency)}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              {bucket.categories.length}{' '}
              {bucket.categories.length === 1 ? 'category' : 'categories'}
            </div>
          </div>
        </div>
      </div>

      <div className="mt-3 border-t border-slate-800/80 pt-2.5">
        <button
          type="button"
          onClick={onToggleExpand}
          className="flex w-full items-center justify-between text-xs font-medium text-slate-400 transition hover:text-slate-200"
        >
          <span>Category breakdown</span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>

        {expanded && (
          <div className="mt-2.5 space-y-1.5">
            {bucket.categories.length === 0 ? (
              <p className="text-xs text-slate-500">
                No spending recorded in this bucket yet.
              </p>
            ) : (
              bucket.categories.map((cat) => (
                <div
                  key={cat.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-slate-800/70 bg-slate-950/50 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: cat.color || '#64748b' }}
                    />
                    <span className="truncate font-medium text-slate-200">
                      {cat.name}
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-500">
                      ({cat.transaction_count})
                    </span>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono font-medium tabular-nums text-slate-200">
                      {formatMinorAmount(cat.spent_total_minor, baseCurrency)}
                    </div>
                    {cat.spent_pending_minor > 0 && (
                      <div className="font-mono text-[10px] text-amber-400/90">
                        +{formatMinorAmount(cat.spent_pending_minor, baseCurrency)}{' '}
                        pending
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface FormulaRowProps {
  operator?: '+' | '−' | '=';
  label: string;
  amountMinor: number;
  currency: string;
  emphasize?: boolean;
  tone?: 'default' | 'positive' | 'negative';
}

function FormulaRow({
  operator,
  label,
  amountMinor,
  currency,
  emphasize = false,
  tone = 'default',
}: FormulaRowProps) {
  const toneClass =
    tone === 'positive'
      ? 'text-emerald-300'
      : tone === 'negative'
        ? 'text-rose-300'
        : emphasize
          ? 'text-slate-50'
          : 'text-slate-200';

  return (
    <div
      className={`flex items-center justify-between gap-3 text-xs ${
        emphasize ? 'border-t border-slate-800 pt-2 font-semibold' : ''
      }`}
    >
      <span className="flex items-center gap-1.5 text-slate-400">
        <span className="inline-block w-3 text-center font-mono text-slate-500">
          {operator ?? ''}
        </span>
        <span className={emphasize ? 'text-slate-200' : ''}>{label}</span>
      </span>
      <span className={`font-mono tabular-nums ${toneClass}`}>
        {formatMinorAmount(amountMinor, currency)}
      </span>
    </div>
  );
}

type SpendingGroupBy = 'category' | 'bucket' | 'merchant';

const SPENDING_GROUP_OPTIONS: { value: SpendingGroupBy; label: string }[] = [
  { value: 'category', label: 'Category' },
  { value: 'bucket', label: 'Bucket' },
  { value: 'merchant', label: 'Merchant' },
];

interface CashflowTrendsChartProps {
  data: CashflowTrendsResponse;
}

function CashflowTrendsChart({ data }: CashflowTrendsChartProps) {
  const points = data.points;
  const maxMinor = Math.max(
    1,
    ...points.flatMap((pt) => [
      Math.max(0, pt.income_minor),
      Math.max(0, pt.expense_minor),
    ]),
  );

  const chartWidth = 600;
  const chartHeight = 216;
  const topPad = 14;
  const baselineY = 178;
  const plotHeight = baselineY - topPad;
  const slotWidth = points.length > 0 ? chartWidth / points.length : chartWidth;
  const barWidth = Math.min(24, Math.max(10, slotWidth * 0.24));
  const barGap = 4;

  const gridRatios = [0.25, 0.5, 0.75, 1];

  return (
    <div className="space-y-4">
      <div className="grid gap-2.5 sm:grid-cols-3">
        <div className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Avg Income
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-emerald-300">
            {formatMinorAmount(data.average_income_minor, data.base_currency)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Avg Expense
          </div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-rose-300">
            {formatMinorAmount(data.average_expense_minor, data.base_currency)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3 py-2">
          <div className="text-[11px] uppercase tracking-wider text-slate-400">
            Avg Net Cashflow
          </div>
          <div
            className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
              data.average_net_cashflow_minor >= 0
                ? 'text-emerald-300'
                : 'text-rose-300'
            }`}
          >
            {formatMinorAmount(
              data.average_net_cashflow_minor,
              data.base_currency,
              { signed: true },
            )}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800/80 bg-slate-950/60 p-3">
        <div className="mb-2 flex items-center justify-end gap-4 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
            <span>Income</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-xs bg-rose-500" />
            <span>Expense</span>
          </span>
        </div>

        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="block h-52 w-full"
          role="img"
          aria-label="6-Month Cashflow Trends grouped bar chart"
        >
          {gridRatios.map((ratio) => {
            const y = baselineY - plotHeight * ratio;
            return (
              <line
                key={ratio}
                x1="0"
                y1={y}
                x2={chartWidth}
                y2={y}
                stroke="#1e293b"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
            );
          })}
          <line
            x1="0"
            y1={baselineY}
            x2={chartWidth}
            y2={baselineY}
            stroke="#334155"
            strokeWidth="1"
          />

          {points.map((pt, idx) => {
            const centerX = slotWidth * idx + slotWidth / 2;
            const incomeX = centerX - barGap / 2 - barWidth;
            const expenseX = centerX + barGap / 2;

            const rawIncomeH =
              (Math.max(0, pt.income_minor) / maxMinor) * plotHeight;
            const rawExpenseH =
              (Math.max(0, pt.expense_minor) / maxMinor) * plotHeight;

            const incomeH = pt.income_minor > 0 ? Math.max(3, rawIncomeH) : 0;
            const expenseH =
              pt.expense_minor > 0 ? Math.max(3, rawExpenseH) : 0;

            const tooltip = [
              `${pt.label} (${formatDate(pt.period_start)} – ${formatDate(pt.period_end)})`,
              `Income: ${formatMinorAmount(pt.income_minor, data.base_currency)}`,
              `Expense: ${formatMinorAmount(pt.expense_minor, data.base_currency)}`,
              `Net: ${formatMinorAmount(pt.net_cashflow_minor, data.base_currency, { signed: true })}`,
              pt.savings_rate_bps !== null
                ? `Savings rate: ${formatBpsPercent(pt.savings_rate_bps)}`
                : null,
              `${pt.transaction_count} transactions`,
            ]
              .filter(Boolean)
              .join('\n');

            return (
              <g key={pt.period_start}>
                <title>{tooltip}</title>
                <rect
                  x={incomeX}
                  y={baselineY - incomeH}
                  width={barWidth}
                  height={incomeH}
                  rx="3"
                  fill="#10b981"
                />
                <rect
                  x={expenseX}
                  y={baselineY - expenseH}
                  width={barWidth}
                  height={expenseH}
                  rx="3"
                  fill="#f43f5e"
                />
                <text
                  x={centerX}
                  y={baselineY + 20}
                  textAnchor="middle"
                  fill="#94a3b8"
                  fontSize="11"
                  fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                >
                  {pt.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

interface SpendingBreakdownListProps {
  data: SpendingBreakdownResponse;
}

const DONUT_SIZE = 200;
const DONUT_CENTER = 100;
const DONUT_RADIUS = 74;
const DONUT_STROKE_WIDTH = 24;
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS;

function SpendingBreakdownList({ data }: SpendingBreakdownListProps) {
  const [viewMode, setViewMode] = useState<'bars' | 'donut'>('bars');
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const coloredItems = useMemo(
    () =>
      data.items.map((item, idx) => ({
        item,
        color:
          item.color || BUCKET_COLOR_PRESETS[idx % BUCKET_COLOR_PRESETS.length],
      })),
    [data.items],
  );

  const donutSlices = useMemo(() => {
    const positive = coloredItems.filter(
      ({ item }) => Math.max(0, item.share_bps) > 0,
    );
    const totalBps = positive.reduce(
      (sum, { item }) => sum + Math.max(0, item.share_bps),
      0,
    );
    if (totalBps <= 0) return [];

    const hasMultiple = positive.length > 1;
    let cumulativeLen = 0;

    return positive.map(({ item, color }) => {
      const fraction = Math.max(0, item.share_bps) / totalBps;
      const arcLen = fraction * DONUT_CIRCUMFERENCE;
      const gap = hasMultiple ? Math.min(2, arcLen * 0.2) : 0;
      const dashLen = Math.max(0.5, arcLen - gap);
      const offset = -cumulativeLen;
      cumulativeLen += arcLen;

      return {
        item,
        color,
        dashLen,
        offset,
      };
    });
  }, [coloredItems]);

  const hoveredEntry = useMemo(
    () => coloredItems.find(({ item }) => item.key === hoveredKey) ?? null,
    [coloredItems, hoveredKey],
  );

  if (data.items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
        No spending transactions recorded for this cycle yet.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {formatDate(data.date_from)} – {formatDate(data.date_to)}
          </span>
          <span>
            Total:{' '}
            <strong className="font-mono text-slate-100">
              {formatMinorAmount(data.total_spent_minor, data.base_currency)}
            </strong>{' '}
            ({data.transaction_count}{' '}
            {data.transaction_count === 1 ? 'transaction' : 'transactions'})
          </span>
        </div>

        <div
          role="group"
          aria-label="Spending breakdown display mode"
          className="inline-flex w-fit rounded-lg border border-slate-800 bg-slate-950/70 p-0.5"
        >
          <button
            type="button"
            onClick={() => setViewMode('bars')}
            aria-pressed={viewMode === 'bars'}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
              viewMode === 'bars'
                ? 'bg-slate-800 text-emerald-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            <span>Bars</span>
          </button>
          <button
            type="button"
            onClick={() => setViewMode('donut')}
            aria-pressed={viewMode === 'donut'}
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
              viewMode === 'donut'
                ? 'bg-slate-800 text-emerald-300'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <PieChart className="h-3.5 w-3.5" />
            <span>Donut</span>
          </button>
        </div>
      </div>

      {viewMode === 'donut' ? (
        <div className="grid items-center gap-4 rounded-xl border border-slate-800/80 bg-slate-950/60 p-4 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div className="relative mx-auto h-[200px] w-[200px]">
            <svg
              viewBox={`0 0 ${DONUT_SIZE} ${DONUT_SIZE}`}
              className="block h-full w-full select-none"
              role="img"
              aria-label="Spending breakdown donut chart"
              onMouseLeave={() => setHoveredKey(null)}
            >
              <circle
                cx={DONUT_CENTER}
                cy={DONUT_CENTER}
                r={DONUT_RADIUS}
                fill="none"
                stroke="#1e293b"
                strokeWidth={DONUT_STROKE_WIDTH}
              />
              {donutSlices.map((slice) => {
                const isSelected = hoveredKey === slice.item.key;
                const isDimmed = hoveredKey !== null && !isSelected;

                return (
                  <circle
                    key={slice.item.key}
                    cx={DONUT_CENTER}
                    cy={DONUT_CENTER}
                    r={DONUT_RADIUS}
                    fill="none"
                    stroke={slice.color}
                    strokeWidth={
                      isSelected ? DONUT_STROKE_WIDTH + 4 : DONUT_STROKE_WIDTH
                    }
                    strokeDasharray={`${slice.dashLen.toFixed(3)} ${(DONUT_CIRCUMFERENCE - slice.dashLen).toFixed(3)}`}
                    strokeDashoffset={slice.offset.toFixed(3)}
                    transform={`rotate(-90 ${DONUT_CENTER} ${DONUT_CENTER})`}
                    className="cursor-pointer outline-none"
                    style={{
                      opacity: isDimmed ? 0.35 : 1,
                      filter: isSelected ? 'brightness(1.15)' : undefined,
                      transition:
                        'opacity 160ms ease, stroke-width 160ms ease, filter 160ms ease',
                    }}
                    tabIndex={0}
                    role="button"
                    aria-label={`${slice.item.label}: ${formatMinorAmount(slice.item.spent_minor, data.base_currency)} (${formatBpsPercent(slice.item.share_bps)})`}
                    onMouseEnter={() => setHoveredKey(slice.item.key)}
                    onMouseLeave={() =>
                      setHoveredKey((prev) =>
                        prev === slice.item.key ? null : prev,
                      )
                    }
                    onFocus={() => setHoveredKey(slice.item.key)}
                    onBlur={() =>
                      setHoveredKey((prev) =>
                        prev === slice.item.key ? null : prev,
                      )
                    }
                  />
                );
              })}
            </svg>

            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
              {hoveredEntry ? (
                <>
                  <div className="flex max-w-full items-center justify-center gap-1.5">
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ backgroundColor: hoveredEntry.color }}
                    />
                    <span className="truncate text-[11px] font-medium text-slate-200">
                      {hoveredEntry.item.label}
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-100">
                    {formatMinorAmount(
                      hoveredEntry.item.spent_minor,
                      data.base_currency,
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-emerald-300">
                    {formatBpsPercent(hoveredEntry.item.share_bps)}
                  </div>
                </>
              ) : (
                <>
                  <div className="text-[11px] font-medium text-slate-400">
                    Total Spent
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-100">
                    {formatMinorAmount(
                      data.total_spent_minor,
                      data.base_currency,
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {data.items.length}{' '}
                    {data.items.length === 1 ? 'group' : 'groups'}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
            {coloredItems.map(({ item, color }) => {
              const isSelected = hoveredKey === item.key;

              return (
                <div
                  key={item.key}
                  role="button"
                  tabIndex={0}
                  onMouseEnter={() => setHoveredKey(item.key)}
                  onMouseLeave={() =>
                    setHoveredKey((prev) => (prev === item.key ? null : prev))
                  }
                  onFocus={() => setHoveredKey(item.key)}
                  onBlur={() =>
                    setHoveredKey((prev) => (prev === item.key ? null : prev))
                  }
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition outline-none ${
                    isSelected
                      ? 'border-slate-600 bg-slate-800/80'
                      : 'border-slate-800/80 bg-slate-900/60 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="truncate font-medium text-slate-200">
                      {item.label}
                    </span>
                  </div>
                  <div className="shrink-0 font-mono tabular-nums">
                    <span className="text-slate-100">
                      {formatMinorAmount(item.spent_minor, data.base_currency)}
                    </span>
                    <span className="ml-2 text-[11px] text-slate-400">
                      {formatBpsPercent(item.share_bps)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="max-h-80 space-y-2.5 overflow-y-auto pr-1">
          {coloredItems.map(({ item, color: barColor }) => {
            const widthPct = Math.min(100, Math.max(0, item.share_bps / 100));

            return (
              <div
                key={item.key}
                className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-3"
              >
                <div className="flex items-start justify-between gap-3 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: barColor }}
                    />
                    <span className="truncate font-medium text-slate-100">
                      {item.label}
                    </span>
                    {item.bucket_name && (
                      <span className="hidden shrink-0 rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-400 sm:inline">
                        {item.bucket_name}
                      </span>
                    )}
                  </div>

                  <div className="shrink-0 text-right">
                    <span className="font-mono font-semibold tabular-nums text-slate-100">
                      {formatMinorAmount(item.spent_minor, data.base_currency)}
                    </span>
                    <span className="ml-2 font-mono text-[11px] text-slate-400">
                      {formatBpsPercent(item.share_bps)}
                    </span>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-900">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${widthPct}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-slate-500">
                    {item.transaction_count}{' '}
                    {item.transaction_count === 1 ? 'tx' : 'txs'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function BudgetTab({ canWrite = true }: { canWrite?: boolean }) {
  const queryClient = useQueryClient();

  const [selectedPeriodDate, setSelectedPeriodDate] = useState<
    string | undefined
  >(undefined);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Expanded bucket category breakdown state
  const [expandedBucketIds, setExpandedBucketIds] = useState<
    Record<string, boolean>
  >({});

  // Inline period income override editor
  const [editingIncomeOverride, setEditingIncomeOverride] = useState(false);
  const [incomeOverrideInput, setIncomeOverrideInput] = useState('');

  // Collapsible Plan & Buckets settings panel
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [planName, setPlanName] = useState('');
  const [cycleStartDay, setCycleStartDay] = useState('1');
  const [incomeBasis, setIncomeBasis] = useState('fixed');
  const [expectedIncomeInput, setExpectedIncomeInput] = useState('');
  const [rollingAvgMonths, setRollingAvgMonths] = useState('3');
  const [editableBuckets, setEditableBuckets] = useState<EditableBucketRow[]>(
    [],
  );
  const [settingsError, setSettingsError] = useState<string | null>(null);

  // Recurring items state
  const [includeInactiveRecurring, setIncludeInactiveRecurring] =
    useState(false);
  const [recurringFormOpen, setRecurringFormOpen] = useState(false);
  const [editingRecurringId, setEditingRecurringId] = useState<string | null>(
    null,
  );
  const [recurringForm, setRecurringForm] = useState<RecurringFormState>(() =>
    emptyRecurringForm('NOK'),
  );
  const [recurringFormError, setRecurringFormError] = useState<string | null>(
    null,
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dismissedSuggestionKeys, setDismissedSuggestionKeys] = useState<
    string[]
  >([]);
  const [addingSuggestionKey, setAddingSuggestionKey] = useState<string | null>(
    null,
  );
  const [spendingGroupBy, setSpendingGroupBy] =
    useState<SpendingGroupBy>('category');
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'json' | null>(
    null,
  );

  const overviewQuery = useQuery({
    queryKey: ['budget', 'overview', selectedPeriodDate ?? 'current'],
    queryFn: () => api.getBudgetOverview(selectedPeriodDate),
  });

  const planQuery = useQuery({
    queryKey: ['budget', 'plan'],
    queryFn: api.getBudgetPlan,
    enabled: canWrite && settingsOpen,
  });

  const recurringQuery = useQuery({
    queryKey: [
      'budget',
      'recurring',
      includeInactiveRecurring,
      selectedPeriodDate ?? 'current',
    ],
    queryFn: () =>
      api.listRecurringItems({
        include_inactive: includeInactiveRecurring,
        period_date: selectedPeriodDate,
      }),
  });

  const recurringSuggestionsQuery = useQuery({
    queryKey: ['recurring-items', 'suggestions'],
    queryFn: api.listRecurringSuggestions,
  });

  const categoriesQuery = useQuery({
    queryKey: ['categories', false],
    queryFn: () => api.listCategories(false),
    enabled: canWrite && recurringFormOpen,
  });

  const rulesQuery = useQuery({
    queryKey: ['categorization-rules'],
    queryFn: api.listRules,
    enabled: canWrite && recurringFormOpen,
  });

  const cashflowTrendsQuery = useQuery({
    queryKey: ['budget', 'analytics', 'cashflow-trends', 6],
    queryFn: () => api.getCashflowTrends({ months: 6 }),
  });

  const spendingBreakdownQuery = useQuery({
    queryKey: [
      'budget',
      'analytics',
      'spending-breakdown',
      selectedPeriodDate ?? 'current',
      spendingGroupBy,
    ],
    queryFn: () =>
      api.getSpendingBreakdown({
        period_date: selectedPeriodDate ?? undefined,
        group_by: spendingGroupBy,
      }),
  });

  // Keep the last known currency while another cycle loads
  const loadedCurrency = overviewQuery.data?.base_currency;
  const [baseCurrency, setBaseCurrency] = useState('NOK');
  if (loadedCurrency && loadedCurrency !== baseCurrency) {
    setBaseCurrency(loadedCurrency);
  }

  // An override typed for one cycle must not be saved to another
  useEffect(() => {
    setEditingIncomeOverride(false);
    setIncomeOverrideInput('');
  }, [selectedPeriodDate]);

  // Hydrate the plan and bucket forms separately, so saving one keeps unsaved edits in the other
  const plan = planQuery.data?.plan;
  const planBuckets = planQuery.data?.buckets;
  useEffect(() => {
    if (!plan) return;
    setPlanName(plan.name);
    setCycleStartDay(String(plan.cycle_start_day));
    setIncomeBasis(plan.income_basis);
    setExpectedIncomeInput(
      minorToMajorString(plan.expected_monthly_income_minor, baseCurrency),
    );
    setRollingAvgMonths(String(plan.rolling_avg_months));
    setSettingsError(null);
  }, [plan, baseCurrency]);

  useEffect(() => {
    if (!planBuckets) return;
    setEditableBuckets(
      planBuckets.map((b) => ({
        localKey: b.id,
        id: b.id,
        name: b.name,
        slug: b.slug,
        percentageText: (b.target_percentage_bps / 100).toFixed(
          b.target_percentage_bps % 100 === 0 ? 0 : 2,
        ),
        color: b.color || '#64748b',
      })),
    );
    setSettingsError(null);
  }, [planBuckets]);

  function invalidateBudgetQueries() {
    void queryClient.invalidateQueries({ queryKey: ['budget'] });
  }

  async function handleExport(format: 'csv' | 'json') {
    setBanner(null);
    setExportingFormat(format);
    try {
      await api.exportBudget({
        format,
        period_date: selectedPeriodDate,
      });
    } catch (error) {
      setBanner({
        type: 'error',
        message: getErrorMessage(error),
      });
    } finally {
      setExportingFormat(null);
    }
  }

  const refreshFxMutation = useMutation({
    mutationFn: api.refreshFxRates,
    onSuccess: (res) => {
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: `FX rates updated (${res.source}): ${res.upserted_count} rates cached, ${res.revalued_transactions_count} foreign transactions revalued.`,
      });
    },
    onError: (err) => {
      setBanner({ type: 'error', message: getErrorMessage(err) });
    },
  });

  const periodOverrideMutation = useMutation({
    mutationFn: api.updateCurrentPeriod,
    onSuccess: () => {
      setEditingIncomeOverride(false);
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Cycle income override updated.',
      });
    },
    onError: (err) => {
      setBanner({ type: 'error', message: getErrorMessage(err) });
    },
  });

  const updatePlanMutation = useMutation({
    mutationFn: api.updateBudgetPlan,
    onSuccess: () => {
      setSettingsError(null);
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Budget plan settings saved.',
      });
    },
    onError: (err) => {
      setSettingsError(getErrorMessage(err));
    },
  });

  const updateBucketsMutation = useMutation({
    mutationFn: api.updateBudgetBuckets,
    onSuccess: () => {
      setSettingsError(null);
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Budget bucket allocations saved.',
      });
    },
    onError: (err) => {
      setSettingsError(getErrorMessage(err));
    },
  });

  const createRecurringMutation = useMutation({
    mutationFn: api.createRecurringItem,
    onSuccess: () => {
      setRecurringFormOpen(false);
      setEditingRecurringId(null);
      setRecurringFormError(null);
      setAddingSuggestionKey(null);
      void queryClient.invalidateQueries({ queryKey: ['recurring-items'] });
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Recurring item created.',
      });
    },
    onError: (err) => {
      const message = getErrorMessage(err);
      setAddingSuggestionKey(null);
      if (recurringFormOpen) {
        setRecurringFormError(message);
      } else {
        setBanner({ type: 'error', message });
      }
    },
  });

  const updateRecurringMutation = useMutation({
    mutationFn: (payload: { id: string; body: UpdateRecurringItemRequest }) =>
      api.updateRecurringItem(payload.id, payload.body),
    onSuccess: () => {
      setRecurringFormOpen(false);
      setEditingRecurringId(null);
      setRecurringFormError(null);
      void queryClient.invalidateQueries({ queryKey: ['recurring-items'] });
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Recurring item updated.',
      });
    },
    onError: (err) => {
      setRecurringFormError(getErrorMessage(err));
    },
  });

  const deleteRecurringMutation = useMutation({
    mutationFn: api.deleteRecurringItem,
    onSuccess: () => {
      setConfirmDeleteId(null);
      void queryClient.invalidateQueries({ queryKey: ['recurring-items'] });
      invalidateBudgetQueries();
      setBanner({
        type: 'success',
        message: 'Recurring item deleted.',
      });
    },
    onError: (err) => {
      setBanner({ type: 'error', message: getErrorMessage(err) });
    },
  });

  const visibleSuggestions = useMemo(() => {
    const dismissed = new Set(dismissedSuggestionKeys);
    return (recurringSuggestionsQuery.data ?? []).filter(
      (s) => !dismissed.has(s.key),
    );
  }, [recurringSuggestionsQuery.data, dismissedSuggestionKeys]);

  const totalEditableBps = useMemo(() => {
    let total = 0;
    for (const row of editableBuckets) {
      const bps = parsePercentToBps(row.percentageText);
      if (bps === null) return null;
      total += bps;
    }
    return total;
  }, [editableBuckets]);

  const bucketsValid =
    editableBuckets.length > 0 &&
    totalEditableBps === 10_000 &&
    editableBuckets.every((b) => b.name.trim().length > 0);

  function handleSaveIncomeOverride(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    const data = overviewQuery.data;
    if (!data) return;

    try {
      const minor = parseMajorAmountToMinor(
        incomeOverrideInput,
        data.base_currency,
      );
      periodOverrideMutation.mutate({
        period_date: data.period.period_start,
        income_override_minor: minor,
      });
    } catch (err) {
      setBanner({ type: 'error', message: getErrorMessage(err) });
    }
  }

  function handleClearIncomeOverride() {
    if (!canWrite) return;
    const data = overviewQuery.data;
    if (!data) return;
    periodOverrideMutation.mutate({
      period_date: data.period.period_start,
      clear_income_override: true,
    });
  }

  function handleSavePlan(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    setSettingsError(null);

    const parsedCycleDay = Number(cycleStartDay);
    if (
      !Number.isInteger(parsedCycleDay) ||
      parsedCycleDay < 1 ||
      parsedCycleDay > 28
    ) {
      setSettingsError('Cycle start day must be an integer between 1 and 28.');
      return;
    }

    const parsedRolling = Number(rollingAvgMonths);
    if (
      !Number.isInteger(parsedRolling) ||
      parsedRolling < 1 ||
      parsedRolling > 24
    ) {
      setSettingsError('Rolling average months must be between 1 and 24.');
      return;
    }

    let expectedMinor: number;
    try {
      expectedMinor = parseMajorAmountToMinor(expectedIncomeInput, baseCurrency);
    } catch (err) {
      setSettingsError(getErrorMessage(err));
      return;
    }

    const trimmedName = planName.trim();
    if (!trimmedName) {
      setSettingsError('Plan name cannot be empty.');
      return;
    }

    updatePlanMutation.mutate({
      name: trimmedName,
      cycle_start_day: parsedCycleDay,
      income_basis: incomeBasis,
      expected_monthly_income_minor: expectedMinor,
      rolling_avg_months: parsedRolling,
    });
  }

  function handleAddBucketRow() {
    const nextIdx = editableBuckets.length;
    setEditableBuckets((prev) => [
      ...prev,
      {
        localKey: `new-${Date.now()}-${nextIdx}`,
        id: null,
        name: '',
        slug: '',
        percentageText: '0',
        color: BUCKET_COLOR_PRESETS[nextIdx % BUCKET_COLOR_PRESETS.length],
      },
    ]);
  }

  function handleSaveBuckets() {
    if (!canWrite) return;
    setSettingsError(null);
    if (!bucketsValid) {
      setSettingsError(
        'Bucket allocations must have valid names and sum to exactly 100.00%.',
      );
      return;
    }

    const usedSlugs = new Set<string>();
    const payload: UpdateBudgetBucketItem[] = editableBuckets.map((row, idx) => {
      const bps = parsePercentToBps(row.percentageText) ?? 0;
      let candidateSlug =
        row.id && row.slug.trim()
          ? row.slug.trim().toLowerCase()
          : slugifyBucketName(row.name, idx);
      while (usedSlugs.has(candidateSlug)) {
        candidateSlug = `${candidateSlug}-${idx + 1}`;
      }
      usedSlugs.add(candidateSlug);

      return {
        id: row.id,
        name: row.name.trim(),
        slug: candidateSlug,
        target_percentage_bps: bps,
        color: row.color,
        sort_order: idx + 1,
      };
    });

    updateBucketsMutation.mutate(payload);
  }

  function openCreateRecurring() {
    if (!canWrite) return;
    setEditingRecurringId(null);
    setRecurringForm(emptyRecurringForm(baseCurrency));
    setRecurringFormError(null);
    setRecurringFormOpen(true);
  }

  function openEditRecurring(item: RecurringItemResponse) {
    if (!canWrite) return;
    setEditingRecurringId(item.id);
    setRecurringForm(recurringItemToForm(item));
    setRecurringFormError(null);
    setRecurringFormOpen(true);
  }

  function openCustomizeSuggestion(suggestion: RecurringSuggestion) {
    if (!canWrite) return;
    setEditingRecurringId(null);
    setRecurringForm({
      name: suggestion.name,
      kind: suggestion.kind,
      amountMajor: minorToMajorString(
        suggestion.expected_amount_minor,
        suggestion.currency,
      ),
      currency: suggestion.currency,
      frequency: suggestion.frequency,
      dueDay: suggestion.due_day !== null ? String(suggestion.due_day) : '',
      nextDueDate: suggestion.next_due_date ?? '',
      categoryId: suggestion.category_id ?? '',
      matchRuleId: '',
      isActive: true,
    });
    setRecurringFormError(null);
    setRecurringFormOpen(true);
  }

  function handleAddSuggestion(suggestion: RecurringSuggestion) {
    if (!canWrite) return;
    setAddingSuggestionKey(suggestion.key);
    createRecurringMutation.mutate({
      name: suggestion.name,
      kind: suggestion.kind,
      expected_amount_minor: suggestion.expected_amount_minor,
      currency: suggestion.currency,
      frequency: suggestion.frequency,
      due_day: suggestion.due_day,
      next_due_date: suggestion.next_due_date,
      category_id: suggestion.category_id,
      is_active: true,
    });
  }

  function handleDismissSuggestion(key: string) {
    setDismissedSuggestionKeys((prev) =>
      prev.includes(key) ? prev : [...prev, key],
    );
  }

  function handleSubmitRecurring(e: FormEvent) {
    e.preventDefault();
    if (!canWrite) return;
    setRecurringFormError(null);

    const trimmedName = recurringForm.name.trim();
    if (!trimmedName) {
      setRecurringFormError('Name is required.');
      return;
    }

    const currency = recurringForm.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      setRecurringFormError('Currency must be a 3-letter ISO code (e.g., NOK, EUR, USD).');
      return;
    }

    let expectedMinor: number;
    try {
      expectedMinor = parseMajorAmountToMinor(recurringForm.amountMajor, currency);
    } catch (err) {
      setRecurringFormError(getErrorMessage(err));
      return;
    }

    let dueDay: number | null = null;
    if (recurringForm.dueDay.trim() !== '') {
      const parsedDay = Number(recurringForm.dueDay);
      if (!Number.isInteger(parsedDay) || parsedDay < 1 || parsedDay > 31) {
        setRecurringFormError('Due day must be between 1 and 31.');
        return;
      }
      dueDay = parsedDay;
    }

    const nextDueDate = recurringForm.nextDueDate.trim() || null;
    const categoryId = recurringForm.categoryId || null;
    const matchRuleId = recurringForm.matchRuleId || null;

    if (editingRecurringId) {
      const body: UpdateRecurringItemRequest = {
        name: trimmedName,
        kind: recurringForm.kind,
        expected_amount_minor: expectedMinor,
        currency,
        frequency: recurringForm.frequency,
        due_day: dueDay,
        clear_due_day: dueDay === null,
        next_due_date: nextDueDate,
        clear_next_due_date: nextDueDate === null,
        category_id: categoryId,
        clear_category: categoryId === null,
        match_rule_id: matchRuleId,
        clear_match_rule: matchRuleId === null,
        is_active: recurringForm.isActive,
      };
      updateRecurringMutation.mutate({ id: editingRecurringId, body });
    } else {
      const body: CreateRecurringItemRequest = {
        name: trimmedName,
        kind: recurringForm.kind,
        expected_amount_minor: expectedMinor,
        currency,
        frequency: recurringForm.frequency,
        due_day: dueDay,
        next_due_date: nextDueDate,
        category_id: categoryId,
        match_rule_id: matchRuleId,
        is_active: recurringForm.isActive,
      };
      createRecurringMutation.mutate(body);
    }
  }

  function handleToggleRecurringActive(item: RecurringItemResponse) {
    if (!canWrite) return;
    updateRecurringMutation.mutate({
      id: item.id,
      body: { is_active: !item.is_active },
    });
  }

  const overview: BudgetOverviewResponse | undefined = overviewQuery.data;

  if (overviewQuery.isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-20 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
        <div className="h-56 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
        <div className="grid gap-4 md:grid-cols-3">
          <div className="h-44 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
          <div className="h-44 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
          <div className="h-44 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
        </div>
      </div>
    );
  }

  if (overviewQuery.isError || !overview) {
    return (
      <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-sm text-rose-200">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            <div>
              <h2 className="font-semibold">Failed to load budget overview</h2>
              <p className="mt-1 text-xs text-rose-300/90">
                {getErrorMessage(overviewQuery.error)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void overviewQuery.refetch()}
            className="rounded-lg border border-rose-400/30 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const {
    period,
    income,
    buckets,
    safe_to_spend: sts,
    recurring_summary: recurringSummary,
    fx_status: fxStatus,
  } = overview;

  const isBudgetCapped = sts.binding_constraint === 'budget';
  const safeToneClass =
    sts.safe_to_spend_minor > 0
      ? 'text-emerald-300'
      : sts.safe_to_spend_minor === 0
        ? 'text-amber-300'
        : 'text-rose-300';

  return (
    <div className="space-y-6">
      {!canWrite && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200"
        >
          <Eye className="h-4 w-4 shrink-0 text-amber-400" />
          <span>
            Read-only workspace: budget settings, FX refresh, income overrides,
            and recurring items cannot be modified.
          </span>
        </div>
      )}

      {/* Feedback banner */}
      {banner && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            banner.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            )}
            <span>{banner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-slate-400 hover:text-slate-200"
            aria-label="Dismiss notification"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Period Header */}
      <section className="flex flex-col gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold tracking-tight text-slate-50 sm:text-xl">
              {overview.plan.name}
            </h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
              <Calendar className="h-3 w-3" />
              {period.remaining_days > 0
                ? `${period.remaining_days} ${period.remaining_days === 1 ? 'day' : 'days'} left`
                : 'Cycle ended'}
            </span>
            {!period.is_current_period && (
              <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                Historical / Future Cycle
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="font-medium text-slate-200">
              {formatDate(period.period_start)} – {formatDate(period.period_end)}
            </span>
            <span>·</span>
            <span>
              Day {period.days_elapsed} of {period.total_days}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Cycle navigator */}
          <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950/70 p-0.5">
            <button
              type="button"
              onClick={() => setSelectedPeriodDate(period.previous_period_date)}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
              title="Previous cycle"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Prev</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedPeriodDate(undefined)}
              disabled={period.is_current_period}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition ${
                period.is_current_period
                  ? 'bg-slate-800 text-emerald-300'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100'
              }`}
            >
              Current Cycle
            </button>
            <button
              type="button"
              onClick={() => setSelectedPeriodDate(period.next_period_date)}
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-slate-100"
              title="Next cycle"
            >
              <span className="hidden sm:inline">Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Exchange rate status pill (only shown when multi-currency data exists) */}
          {(fxStatus.has_foreign_currencies ||
            fxStatus.has_fallback_conversions) && (
            <div
              className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-xs"
              title={`Exchange rates convert foreign-currency accounts, bills, and transactions into ${overview.base_currency}.`}
            >
              <Coins className="h-3.5 w-3.5 text-sky-400" />
              <span className="text-slate-300">
                Exchange rates:{' '}
                <span className="font-mono text-slate-200">
                  {fxStatus.latest_rate_date
                    ? formatDate(fxStatus.latest_rate_date)
                    : 'Not synced'}
                </span>
              </span>
              {fxStatus.has_fallback_conversions && (
                <span
                  className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300"
                  title="Some foreign-currency transactions are using fallback 1:1 or estimated rates until exchange rates are updated."
                >
                  <AlertTriangle className="h-3 w-3" />
                  Estimated
                </span>
              )}
              {canWrite && (
                <button
                  type="button"
                  onClick={() => refreshFxMutation.mutate()}
                  disabled={refreshFxMutation.isPending}
                  className="ml-1 inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-700 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-3 w-3 ${refreshFxMutation.isPending ? 'animate-spin' : ''}`}
                  />
                  <span>Update rates</span>
                </button>
              )}
            </div>
          )}

          {/* Export JSON & CSV */}
          {(['json', 'csv'] as const).map((format) => {
            const isExporting = exportingFormat === format;
            return (
              <button
                key={format}
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => void handleExport(format)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-60"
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

          {/* Plan & Buckets Settings toggle */}
          {canWrite && (
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                settingsOpen
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                  : 'border-slate-700/80 bg-slate-800/70 text-slate-200 hover:border-slate-600 hover:bg-slate-800'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>Plan &amp; Buckets Settings</span>
            </button>
          )}
        </div>
      </section>

      {/* Collapsible Plan & Buckets Settings Panel */}
      {canWrite && settingsOpen && (
        <section className="rounded-xl border border-emerald-500/30 bg-slate-900/90 p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Plan &amp; Buckets Settings
              </h2>
              <p className="text-xs text-slate-400">
                Configure your pay cycle, income basis, and 50/30/20 bucket
                allocation targets.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              aria-label="Close settings"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {settingsError && (
            <div className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
              <span>{settingsError}</span>
            </div>
          )}

          {planQuery.isLoading ? (
            <div className="py-6 text-center text-xs text-slate-400">
              Loading plan settings…
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              {/* Plan Settings Form */}
              <form
                onSubmit={handleSavePlan}
                className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4"
              >
                <h3 className="text-sm font-semibold text-slate-100">
                  Budget Plan &amp; Cycle
                </h3>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="plan-name"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Plan Name
                    </label>
                    <input
                      id="plan-name"
                      type="text"
                      value={planName}
                      onChange={(e) => setPlanName(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="cycle-start-day"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Cycle Start Day (1–28)
                    </label>
                    <input
                      id="cycle-start-day"
                      type="number"
                      min={1}
                      max={28}
                      value={cycleStartDay}
                      onChange={(e) => setCycleStartDay(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="income-basis"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Income Basis
                    </label>
                    <select
                      id="income-basis"
                      value={incomeBasis}
                      onChange={(e) => setIncomeBasis(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {INCOME_BASIS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="expected-income"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Expected Monthly Income ({baseCurrency})
                    </label>
                    <input
                      id="expected-income"
                      type="text"
                      inputMode="decimal"
                      value={expectedIncomeInput}
                      onChange={(e) => setExpectedIncomeInput(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="rolling-avg-months"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Rolling Average Window (Months)
                    </label>
                    <input
                      id="rolling-avg-months"
                      type="number"
                      min={1}
                      max={24}
                      value={rollingAvgMonths}
                      onChange={(e) => setRollingAvgMonths(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={updatePlanMutation.isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>
                      {updatePlanMutation.isPending ? 'Saving…' : 'Save Plan'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Buckets Editor */}
              <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Bucket Allocations
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Percentages must total exactly 100.00%.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono text-xs font-semibold ${
                        totalEditableBps === 10_000
                          ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                          : 'border-amber-500/30 bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      Total:{' '}
                      {totalEditableBps !== null
                        ? `${(totalEditableBps / 100).toFixed(2)}%`
                        : 'Invalid'}
                    </span>
                    <button
                      type="button"
                      onClick={handleAddBucketRow}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-2.5">
                  {editableBuckets.map((row, index) => (
                    <div
                      key={row.localKey}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/70 p-2.5"
                    >
                      <ColorSwatchInput
                        value={row.color}
                        onChange={(hex) =>
                          setEditableBuckets((prev) =>
                            prev.map((item, idx) =>
                              idx === index ? { ...item, color: hex } : item,
                            ),
                          )
                        }
                        ariaLabel={`Bucket ${index + 1} color`}
                      />

                      <input
                        type="text"
                        value={row.name}
                        placeholder="Bucket name"
                        onChange={(e) =>
                          setEditableBuckets((prev) =>
                            prev.map((item, idx) =>
                              idx === index
                                ? { ...item, name: e.target.value }
                                : item,
                            ),
                          )
                        }
                        className="min-w-32 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                      />

                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={row.percentageText}
                          onChange={(e) =>
                            setEditableBuckets((prev) =>
                              prev.map((item, idx) =>
                                idx === index
                                  ? { ...item, percentageText: e.target.value }
                                  : item,
                              ),
                            )
                          }
                          aria-label={`Bucket ${index + 1} percentage`}
                          className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-right font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                        />
                        <span className="font-mono text-xs text-slate-400">
                          %
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={editableBuckets.length <= 1}
                        onClick={() =>
                          setEditableBuckets((prev) =>
                            prev.filter((_, idx) => idx !== index),
                          )
                        }
                        aria-label={`Remove ${row.name || 'bucket'}`}
                        className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300 disabled:opacity-30"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={!bucketsValid || updateBucketsMutation.isPending}
                    onClick={handleSaveBuckets}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>
                      {updateBucketsMutation.isPending
                        ? 'Saving…'
                        : 'Save Buckets'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Inspectable Safe-to-Spend Hero Card */}
      <section className="rounded-xl border border-slate-800 bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950/20 p-5 sm:p-6">
        <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Safe-to-Spend
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  isBudgetCapped
                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                <ShieldAlert className="h-3 w-3" />
                {isBudgetCapped ? 'Budget-capped' : 'Liquidity-capped'}
              </span>
            </div>
            <div
              className={`mt-2 font-mono text-3xl font-bold tracking-tight tabular-nums sm:text-4xl ${safeToneClass}`}
            >
              {formatMinorAmount(sts.safe_to_spend_minor, overview.base_currency)}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Minimum of your remaining discretionary budget and available liquid
              cash buffer ({sts.remaining_days} remaining{' '}
              {sts.remaining_days === 1 ? 'day' : 'days'}).
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-3 text-left sm:text-right">
            <div className="text-xs text-slate-400">Daily Safe-to-Spend</div>
            <div className="mt-0.5 font-mono text-xl font-semibold tabular-nums text-slate-100">
              {formatMinorAmount(
                sts.daily_safe_to_spend_minor,
                overview.base_currency,
              )}{' '}
              <span className="text-xs font-normal text-slate-400">/ day</span>
            </div>
          </div>
        </div>

        {/* Two-column inspectable formula breakdown */}
        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <div
            className={`space-y-2 rounded-xl border p-4 ${
              isBudgetCapped
                ? 'border-sky-500/35 bg-sky-950/15'
                : 'border-slate-800 bg-slate-950/60'
            }`}
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Budget Cap
              </h2>
              {isBudgetCapped && (
                <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-300">
                  Binding
                </span>
              )}
            </div>
            <FormulaRow
              operator="+"
              label="Discretionary allocation (Wants)"
              amountMinor={sts.discretionary_allocation_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Discretionary spent"
              amountMinor={sts.discretionary_spent_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Uncovered needs overrun"
              amountMinor={sts.uncovered_needs_overrun_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Uncategorized expenses"
              amountMinor={sts.uncategorized_expenses_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="="
              label="Budget Safe-to-Spend"
              amountMinor={sts.budget_safe_to_spend_minor}
              currency={overview.base_currency}
              emphasize
              tone={
                sts.budget_safe_to_spend_minor >= 0 ? 'positive' : 'negative'
              }
            />
          </div>

          <div
            className={`space-y-2 rounded-xl border p-4 ${
              !isBudgetCapped
                ? 'border-amber-500/35 bg-amber-950/15'
                : 'border-slate-800 bg-slate-950/60'
            }`}
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                Liquidity Cap
              </h2>
              {!isBudgetCapped && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
                  Binding
                </span>
              )}
            </div>
            <FormulaRow
              operator="+"
              label="Liquid checking balance"
              amountMinor={sts.liquid_checking_balance_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Unpaid credit card balances"
              amountMinor={sts.unpaid_credit_card_balances_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Reserved unpaid bills and savings transfers"
              amountMinor={sts.reserved_unpaid_recurring_bills_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="−"
              label="Pending outflows"
              amountMinor={sts.pending_outflows_minor}
              currency={overview.base_currency}
            />
            <FormulaRow
              operator="="
              label="Liquidity Safe-to-Spend"
              amountMinor={sts.liquidity_cap_minor}
              currency={overview.base_currency}
              emphasize
              tone={sts.liquidity_cap_minor >= 0 ? 'positive' : 'negative'}
            />
          </div>
        </div>
      </section>

      {/* Income & Cashflow Strip */}
      <section className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {/* Effective Income with inline override */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-slate-400">Effective Income</span>
              <span className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                {formatIncomeSourceLabel(income.income_source)}
              </span>
            </div>
            <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-slate-100">
              {formatMinorAmount(
                income.effective_income_minor,
                overview.base_currency,
              )}
            </div>

            {canWrite &&
              (editingIncomeOverride ? (
                <form
                  onSubmit={handleSaveIncomeOverride}
                  className="mt-2.5 flex items-center gap-1.5"
                >
                  <input
                    type="text"
                    inputMode="decimal"
                    value={incomeOverrideInput}
                    onChange={(e) => setIncomeOverrideInput(e.target.value)}
                    placeholder={`Amount (${overview.base_currency})`}
                    className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={periodOverrideMutation.isPending}
                    className="rounded-md bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingIncomeOverride(false)}
                    className="rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setIncomeOverrideInput(
                        minorToMajorString(
                          income.income_override_minor ??
                            income.effective_income_minor,
                          overview.base_currency,
                        ),
                      );
                      setEditingIncomeOverride(true);
                    }}
                    className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>
                      {income.income_override_minor !== null
                        ? 'Edit override'
                        : 'Override cycle income'}
                    </span>
                  </button>
                  {income.income_override_minor !== null && (
                    <button
                      type="button"
                      disabled={periodOverrideMutation.isPending}
                      onClick={handleClearIncomeOverride}
                      className="text-slate-400 hover:text-rose-300"
                    >
                      Clear
                    </button>
                  )}
                </div>
              ))}
          </div>

          {/* Actual Income */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-xs text-slate-400">Actual Cycle Income</div>
            <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-emerald-300">
              {formatMinorAmount(
                income.actual_income_minor,
                overview.base_currency,
              )}
            </div>
            <div className="mt-2 text-[11px] text-slate-500">
              Booked{' '}
              {formatMinorAmount(
                income.actual_income_booked_minor,
                overview.base_currency,
              )}{' '}
              · Pending{' '}
              {formatMinorAmount(
                income.actual_income_pending_minor,
                overview.base_currency,
              )}
            </div>
          </div>

          {/* Total Spent */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-xs text-slate-400">Total Cycle Spending</div>
            <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-slate-100">
              {formatMinorAmount(
                overview.total_spent_minor,
                overview.base_currency,
              )}
            </div>
            <div className="mt-2 text-[11px] text-slate-500">
              Booked{' '}
              {formatMinorAmount(
                overview.total_spent_booked_minor,
                overview.base_currency,
              )}{' '}
              · Pending{' '}
              {formatMinorAmount(
                overview.total_spent_pending_minor,
                overview.base_currency,
              )}
            </div>
          </div>

          {/* Net Cashflow */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-xs text-slate-400">Net Cashflow</div>
            <div
              className={`mt-1.5 font-mono text-lg font-semibold tabular-nums ${
                overview.net_cashflow_minor >= 0
                  ? 'text-emerald-300'
                  : 'text-rose-300'
              }`}
            >
              {formatMinorAmount(
                overview.net_cashflow_minor,
                overview.base_currency,
                { signed: true },
              )}
            </div>
            <div className="mt-2 text-[11px] text-slate-500">
              {income.rolling_avg_months}-mo rolling avg:{' '}
              {formatMinorAmount(
                income.rolling_avg_income_minor,
                overview.base_currency,
              )}
            </div>
          </div>
        </div>

        {overview.uncategorized_spent_minor > 0 && (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div>
              <span className="font-semibold">
                {formatMinorAmount(
                  overview.uncategorized_spent_minor,
                  overview.base_currency,
                )}{' '}
                in uncategorized expenses
              </span>{' '}
              (Booked{' '}
              {formatMinorAmount(
                overview.uncategorized_spent_booked_minor,
                overview.base_currency,
              )}
              {overview.uncategorized_spent_pending_minor > 0 &&
                `, Pending ${formatMinorAmount(
                  overview.uncategorized_spent_pending_minor,
                  overview.base_currency,
                )}`}
              ). Uncategorized spending reduces your Safe-to-Spend directly until
              assigned to a bucket category.
            </div>
          </div>
        )}
      </section>

      {/* 50/30/20 Bucket Allocation Section */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <PieChart className="h-4 w-4 text-emerald-400" />
            <h2 className="text-base font-semibold text-slate-100">
              Bucket Allocations
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Targets computed from effective cycle income of{' '}
            <span className="font-mono font-medium text-slate-200">
              {formatMinorAmount(
                income.effective_income_minor,
                overview.base_currency,
              )}
            </span>
          </span>
        </div>

        <BudgetArcChart
          buckets={buckets}
          effectiveIncomeMinor={income.effective_income_minor}
          totalSpentMinor={overview.total_spent_minor}
          baseCurrency={overview.base_currency}
        />

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {buckets.map((bucket) => (
            <BucketCard
              key={bucket.id}
              bucket={bucket}
              baseCurrency={overview.base_currency}
              expanded={Boolean(expandedBucketIds[bucket.id])}
              onToggleExpand={() =>
                setExpandedBucketIds((prev) => ({
                  ...prev,
                  [bucket.id]: !prev[bucket.id],
                }))
              }
            />
          ))}
        </div>
      </section>

      {/* Analytics Section */}
      <section className="grid gap-6 lg:grid-cols-2">
        {/* 6-Month Cashflow Trends */}
        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-emerald-400" />
              <h2 className="text-base font-semibold text-slate-100">
                6-Month Cashflow Trends
              </h2>
            </div>
            <span className="text-xs text-slate-400">Income vs Expense</span>
          </div>

          {cashflowTrendsQuery.isLoading ? (
            <div className="h-64 animate-pulse rounded-xl border border-slate-800 bg-slate-950/60" />
          ) : cashflowTrendsQuery.isError || !cashflowTrendsQuery.data ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              {getErrorMessage(cashflowTrendsQuery.error)}
            </div>
          ) : cashflowTrendsQuery.data.points.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
              Not enough historical transaction data to plot monthly cashflow
              trends yet.
            </div>
          ) : (
            <CashflowTrendsChart data={cashflowTrendsQuery.data} />
          )}
        </div>

        {/* Spending Breakdown */}
        <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-emerald-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Spending Breakdown
              </h2>
            </div>

            <div
              role="group"
              aria-label="Group spending breakdown by"
              className="inline-flex w-fit rounded-lg border border-slate-800 bg-slate-950/70 p-0.5"
            >
              {SPENDING_GROUP_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setSpendingGroupBy(opt.value)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    spendingGroupBy === opt.value
                      ? 'bg-slate-800 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {spendingBreakdownQuery.isLoading ? (
            <div className="h-64 animate-pulse rounded-xl border border-slate-800 bg-slate-950/60" />
          ) : spendingBreakdownQuery.isError || !spendingBreakdownQuery.data ? (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
              {getErrorMessage(spendingBreakdownQuery.error)}
            </div>
          ) : (
            <SpendingBreakdownList data={spendingBreakdownQuery.data} />
          )}
        </div>
      </section>

      {/* Recurring Items Manager */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Repeat className="h-4 w-4 text-emerald-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Recurring Bills &amp; Subscriptions
              </h2>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-md border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-300">
                Due in cycle:{' '}
                <strong className="font-mono text-slate-100">
                  {recurringSummary.due_in_period_count}
                </strong>
              </span>
              <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-emerald-300">
                Paid:{' '}
                <strong className="font-mono">
                  {recurringSummary.paid_in_period_count}
                </strong>
              </span>
              <span className="rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-amber-300">
                Unpaid bills and savings:{' '}
                <strong className="font-mono">
                  {recurringSummary.unpaid_bills_count}
                </strong>
              </span>
              <span className="rounded-md border border-slate-800 bg-slate-950/70 px-2 py-0.5 text-slate-300">
                Reserved:{' '}
                <strong className="font-mono text-slate-100">
                  {formatMinorAmount(
                    recurringSummary.reserved_unpaid_bills_minor,
                    overview.base_currency,
                  )}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={includeInactiveRecurring}
                onChange={(e) => setIncludeInactiveRecurring(e.target.checked)}
                className="rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
              />
              <span>Show inactive</span>
            </label>

            {canWrite && (
              <button
                type="button"
                onClick={openCreateRecurring}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Recurring Item</span>
              </button>
            )}
          </div>
        </div>

        {/* Detected Recurring Patterns */}
        {visibleSuggestions.length > 0 && (
          <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-emerald-950/20 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Detected Recurring Patterns
                </h3>
                <span className="rounded-md border border-emerald-500/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] font-medium text-emerald-300">
                  {visibleSuggestions.length}
                </span>
              </div>
              <span className="text-xs text-slate-400">
                Suggested from recent transaction history
              </span>
            </div>

            <div className="divide-y divide-slate-800/80 overflow-hidden rounded-lg border border-slate-800/90 bg-slate-950/60">
              {visibleSuggestions.map((suggestion) => {
                const isAddingThis =
                  createRecurringMutation.isPending &&
                  addingSuggestionKey === suggestion.key;

                return (
                  <div
                    key={suggestion.key}
                    className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-slate-100">
                          {suggestion.name}
                        </span>
                        <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11px] font-medium text-emerald-300">
                          {suggestion.occurrence_count}x
                        </span>
                        <span className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-300">
                          {formatRecurringFrequencyLabel(suggestion.frequency)}
                        </span>
                        {suggestion.category_name && (
                          <span className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-400">
                            {suggestion.category_name}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-xs font-semibold tabular-nums text-slate-200">
                        {formatMinorAmount(
                          suggestion.expected_amount_minor,
                          suggestion.currency,
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {canWrite && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleAddSuggestion(suggestion)}
                            disabled={createRecurringMutation.isPending}
                            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
                          >
                            {isAddingThis ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            <span>{isAddingThis ? 'Adding…' : 'Add'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => openCustomizeSuggestion(suggestion)}
                            disabled={createRecurringMutation.isPending}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-60"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Customize</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDismissSuggestion(suggestion.key)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-800 px-2 py-1 text-xs text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
                      >
                        <X className="h-3.5 w-3.5" />
                        <span>Dismiss</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Create / Edit Recurring Item Form */}
        {canWrite && recurringFormOpen && (
          <form
            onSubmit={handleSubmitRecurring}
            className="space-y-4 rounded-xl border border-emerald-500/30 bg-slate-950/80 p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-100">
                {editingRecurringId
                  ? 'Edit Recurring Item'
                  : 'New Recurring Item'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setRecurringFormOpen(false);
                  setEditingRecurringId(null);
                  setRecurringFormError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {recurringFormError && (
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{recurringFormError}</span>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="sm:col-span-2">
                <label
                  htmlFor="rec-name"
                  className="block text-xs font-medium text-slate-300"
                >
                  Name
                </label>
                <input
                  id="rec-name"
                  type="text"
                  required
                  value={recurringForm.name}
                  onChange={(e) =>
                    setRecurringForm((f) => ({ ...f, name: e.target.value }))
                  }
                  placeholder="e.g., Apartment Rent, Spotify"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-kind"
                  className="block text-xs font-medium text-slate-300"
                >
                  Kind
                </label>
                <select
                  id="rec-kind"
                  value={recurringForm.kind}
                  onChange={(e) =>
                    setRecurringForm((f) => ({ ...f, kind: e.target.value }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  {RECURRING_KIND_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rec-frequency"
                  className="block text-xs font-medium text-slate-300"
                >
                  Frequency
                </label>
                <select
                  id="rec-frequency"
                  value={recurringForm.frequency}
                  onChange={(e) =>
                    setRecurringForm((f) => ({
                      ...f,
                      frequency: e.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  {RECURRING_FREQUENCY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="rec-amount"
                  className="block text-xs font-medium text-slate-300"
                >
                  Expected Amount
                </label>
                <input
                  id="rec-amount"
                  type="text"
                  inputMode="decimal"
                  required
                  value={recurringForm.amountMajor}
                  onChange={(e) =>
                    setRecurringForm((f) => ({
                      ...f,
                      amountMajor: e.target.value,
                    }))
                  }
                  placeholder="0.00"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-currency"
                  className="block text-xs font-medium text-slate-300"
                >
                  Currency (3-letter)
                </label>
                <input
                  id="rec-currency"
                  type="text"
                  maxLength={3}
                  value={recurringForm.currency}
                  onChange={(e) =>
                    setRecurringForm((f) => ({
                      ...f,
                      currency: e.target.value.toUpperCase(),
                    }))
                  }
                  placeholder="NOK"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm uppercase text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-due-day"
                  className="block text-xs font-medium text-slate-300"
                >
                  Due Day (1–31, optional)
                </label>
                <input
                  id="rec-due-day"
                  type="number"
                  min={1}
                  max={31}
                  value={recurringForm.dueDay}
                  onChange={(e) =>
                    setRecurringForm((f) => ({ ...f, dueDay: e.target.value }))
                  }
                  placeholder="15"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-next-date"
                  className="block text-xs font-medium text-slate-300"
                >
                  {recurringForm.frequency === 'monthly'
                    ? 'Next Due Date (optional)'
                    : 'Next Due Date'}
                </label>
                <input
                  id="rec-next-date"
                  type="date"
                  required={recurringForm.frequency !== 'monthly'}
                  value={recurringForm.nextDueDate}
                  onChange={(e) =>
                    setRecurringForm((f) => ({
                      ...f,
                      nextDueDate: e.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-category"
                  className="mb-1 block text-xs font-medium text-slate-300"
                >
                  Category (optional)
                </label>
                <CategorySelect
                  id="rec-category"
                  categories={categoriesQuery.data?.categories ?? []}
                  value={recurringForm.categoryId}
                  onChange={(val) =>
                    setRecurringForm((f) => ({
                      ...f,
                      categoryId: val,
                    }))
                  }
                  emptyLabel="None"
                  ariaLabel="Recurring item category"
                />
              </div>

              <div>
                <label
                  htmlFor="rec-rule"
                  className="block text-xs font-medium text-slate-300"
                >
                  Match Rule (optional)
                </label>
                <select
                  id="rec-rule"
                  value={recurringForm.matchRuleId}
                  onChange={(e) =>
                    setRecurringForm((f) => ({
                      ...f,
                      matchRuleId: e.target.value,
                    }))
                  }
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="">None</option>
                  {(rulesQuery.data ?? []).map((rule) => (
                    <option key={rule.id} value={rule.id}>
                      {rule.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end pb-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-300">
                  <input
                    type="checkbox"
                    checked={recurringForm.isActive}
                    onChange={(e) =>
                      setRecurringForm((f) => ({
                        ...f,
                        isActive: e.target.checked,
                      }))
                    }
                    className="rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500"
                  />
                  <span>Active item</span>
                </label>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRecurringFormOpen(false);
                  setEditingRecurringId(null);
                }}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  createRecurringMutation.isPending ||
                  updateRecurringMutation.isPending
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-60"
              >
                <Save className="h-3.5 w-3.5" />
                <span>
                  {createRecurringMutation.isPending ||
                  updateRecurringMutation.isPending
                    ? 'Saving…'
                    : editingRecurringId
                      ? 'Save Changes'
                      : 'Create Item'}
                </span>
              </button>
            </div>
          </form>
        )}

        {/* Recurring Items List */}
        {recurringQuery.isLoading ? (
          <div className="py-6 text-center text-xs text-slate-400">
            Loading recurring items…
          </div>
        ) : recurringQuery.isError ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
            {getErrorMessage(recurringQuery.error)}
          </div>
        ) : (recurringQuery.data?.items ?? []).length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
            No recurring bills or subscriptions configured yet. Add recurring
            bills so Safe-to-Spend can reserve upcoming obligations automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/50">
            {(recurringQuery.data?.items ?? []).map((item) => {
              const isForeign =
                item.currency.toUpperCase() !==
                overview.base_currency.toUpperCase();

              const statusBadge = item.due_in_period
                ? item.is_paid_in_period
                  ? {
                      label: 'Paid',
                      cls: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
                    }
                  : {
                      label: 'Unpaid',
                      cls: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
                    }
                : {
                    label: 'Not due',
                    cls: 'border-slate-700 bg-slate-800 text-slate-400',
                  };

              const dueLabel = item.occurrence_date
                ? `Due ${formatDate(item.occurrence_date)}`
                : item.next_due_date
                  ? `Next ${formatDate(item.next_due_date)}`
                  : item.due_day !== null
                    ? `Day ${item.due_day}`
                    : 'No due date';

              return (
                <div
                  key={item.id}
                  className={`flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                    !item.is_active ? 'opacity-65' : ''
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-100">
                        {item.name}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${statusBadge.cls}`}
                      >
                        {statusBadge.label}
                      </span>
                      {item.matched_transaction_id && (
                        <span
                          title="Matched to transaction in this cycle"
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/25 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-300"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          <span>Matched</span>
                        </span>
                      )}
                      {!item.is_active && (
                        <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-400">
                          Inactive
                        </span>
                      )}
                      <span className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-300">
                        {formatRecurringKindLabel(item.kind)}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {formatRecurringFrequencyLabel(item.frequency)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span>{dueLabel}</span>
                      {item.category_name && (
                        <span>Category: {item.category_name}</span>
                      )}
                      {item.match_rule_name && (
                        <span>Rule: {item.match_rule_name}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 sm:justify-end">
                    <div className="text-left sm:text-right">
                      <div className="font-mono text-sm font-semibold tabular-nums text-slate-100">
                        {formatMinorAmount(
                          item.expected_amount_minor,
                          item.currency,
                        )}
                      </div>
                      {isForeign && (
                        <div className="font-mono text-[11px] text-slate-400">
                          ≈{' '}
                          {formatMinorAmount(
                            item.expected_base_amount_minor,
                            overview.base_currency,
                          )}
                        </div>
                      )}
                    </div>

                    {canWrite && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditRecurring(item)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                          title="Edit item"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleRecurringActive(item)}
                          disabled={updateRecurringMutation.isPending}
                          className={`rounded-lg p-1.5 transition ${
                            item.is_active
                              ? 'text-emerald-400 hover:bg-slate-800'
                              : 'text-slate-500 hover:bg-slate-800 hover:text-slate-200'
                          }`}
                          title={item.is_active ? 'Deactivate' : 'Activate'}
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>

                        {confirmDeleteId === item.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                deleteRecurringMutation.mutate(item.id)
                              }
                              disabled={deleteRecurringMutation.isPending}
                              className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-500"
                            >
                              Delete
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-md border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-300"
                            title="Delete item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

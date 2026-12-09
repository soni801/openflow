import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Landmark, RefreshCw, TrendingUp } from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  useId,
  useMemo,
  useState,
} from 'react';
import { type BalanceHistoryPoint, api } from '../lib/api';
import {
  formatBpsPercent,
  formatDate,
  formatMinorAmount,
  getCurrencyDivisor,
  getErrorMessage,
} from '../lib/format';
import { SelectDropdown, type SelectOption } from './SelectDropdown';

export interface BalanceHistoryChartProps {
  compact?: boolean;
  title?: string;
}

type RangeDays = 30 | 90 | 180 | 365;

const RANGE_OPTIONS: readonly { value: RangeDays; label: string }[] = [
  { value: 30, label: '30D' },
  { value: 90, label: '90D' },
  { value: 180, label: '6M' },
  { value: 365, label: '1Y' },
];

const SVG_WIDTH = 720;
const SVG_HEIGHT = 220;
const PAD_LEFT = 104;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 30;
const PLOT_WIDTH = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

interface ChartCoordinate {
  x: number;
  y: number;
  point: BalanceHistoryPoint;
}

function formatShortAxisDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

/**
 * Builds a smooth monotone cubic spline SVG path through the given coordinates
 * so the curve never overshoots flat segments or sharp inflection points.
 */
function buildSmoothLinePath(coords: ChartCoordinate[]): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) {
    const p = coords[0];
    return `M ${PAD_LEFT} ${p.y.toFixed(2)} L ${SVG_WIDTH - PAD_RIGHT} ${p.y.toFixed(2)}`;
  }
  if (coords.length === 2) {
    return `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)} L ${coords[1].x.toFixed(2)} ${coords[1].y.toFixed(2)}`;
  }

  const n = coords.length;
  const dx: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const deltaX = Math.max(1e-6, coords[i + 1].x - coords[i].x);
    dx.push(deltaX);
    slopes.push((coords[i + 1].y - coords[i].y) / deltaX);
  }

  const tangents: number[] = new Array(n).fill(0);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  // Clamp tangents to preserve monotonicity
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(slopes[i]) < 1e-9) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / slopes[i];
      const b = tangents[i + 1] / slopes[i];
      const hypot = Math.hypot(a, b);
      if (hypot > 3) {
        const scale = 3 / hypot;
        tangents[i] = scale * a * slopes[i];
        tangents[i + 1] = scale * b * slopes[i];
      }
    }
  }

  let path = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const c1x = coords[i].x + dx[i] / 3;
    const c1y = coords[i].y + (tangents[i] * dx[i]) / 3;
    const c2x = coords[i + 1].x - dx[i] / 3;
    const c2y = coords[i + 1].y - (tangents[i + 1] * dx[i]) / 3;
    path += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${coords[i + 1].x.toFixed(2)} ${coords[i + 1].y.toFixed(2)}`;
  }

  return path;
}

function buildAreaPath(linePath: string, coords: ChartCoordinate[]): string {
  if (!linePath || coords.length === 0) return '';
  const baselineY = (PAD_TOP + PLOT_HEIGHT).toFixed(2);
  const startX = coords.length === 1 ? PAD_LEFT : coords[0].x;
  const endX =
    coords.length === 1 ? SVG_WIDTH - PAD_RIGHT : coords[coords.length - 1].x;
  return `${linePath} L ${endX.toFixed(2)} ${baselineY} L ${startX.toFixed(2)} ${baselineY} Z`;
}

export function BalanceHistoryChart({
  compact = false,
  title = 'Balance Over Time',
}: BalanceHistoryChartProps) {
  const uid = useId().replace(/:/g, '');
  const areaGradientId = `balance-area-${uid}`;
  const strokeGradientId = `balance-stroke-${uid}`;

  const [days, setDays] = useState<RangeDays>(90);
  const [accountId, setAccountId] = useState<string>('');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const historyQuery = useQuery({
    queryKey: ['analytics', 'balance-history', days, accountId],
    queryFn: () =>
      api.getBalanceHistory({
        days,
        account_id: accountId || undefined,
      }),
    retry: 1,
  });

  const data = historyQuery.data;
  const currency = data?.base_currency ?? 'NOK';
  const points = data?.points ?? [];

  const accountOptions = useMemo<SelectOption[]>(() => {
    const allOption: SelectOption = {
      value: '',
      label: 'All Accounts',
      icon: <Landmark className="h-3.5 w-3.5 text-slate-400" />,
    };

    const individualOptions: SelectOption[] = (data?.accounts ?? []).map(
      (acc) => ({
        value: acc.id,
        label: acc.name,
        subtitle: `${acc.account_type.replace(/_/g, ' ')} · ${formatMinorAmount(acc.current_balance_minor, acc.currency)}`,
        icon: <Landmark className="h-3.5 w-3.5 text-emerald-400/80" />,
      }),
    );

    return [allOption, ...individualOptions];
  }, [data?.accounts]);

  const chartGeometry = useMemo(() => {
    if (points.length === 0) {
      return null;
    }

    const values = points.map((p) => p.balance_minor);
    const rawMin = Math.min(...values);
    const rawMax = Math.max(...values);
    const divisor = getCurrencyDivisor(currency);

    let yMin: number;
    let yMax: number;

    if (rawMin === rawMax) {
      const pad = Math.max(Math.abs(rawMin) * 0.05, divisor * 10);
      yMin = rawMin - pad;
      yMax = rawMax + pad;
    } else {
      const span = rawMax - rawMin;
      const pad = span * 0.1;
      yMin = rawMin - pad;
      yMax = rawMax + pad;
    }

    const yMid = (yMin + yMax) / 2;
    const yRange = Math.max(1, yMax - yMin);

    const coords: ChartCoordinate[] = points.map((point, index) => {
      const x =
        points.length === 1
          ? PAD_LEFT + PLOT_WIDTH / 2
          : PAD_LEFT + (index / (points.length - 1)) * PLOT_WIDTH;
      const y =
        PAD_TOP + (1 - (point.balance_minor - yMin) / yRange) * PLOT_HEIGHT;
      return { x, y, point };
    });

    const linePath = buildSmoothLinePath(coords);
    const areaPath = buildAreaPath(linePath, coords);

    const yTicks = [
      { value: yMax, y: PAD_TOP },
      { value: yMid, y: PAD_TOP + PLOT_HEIGHT / 2 },
      { value: yMin, y: PAD_TOP + PLOT_HEIGHT },
    ];

    const zeroY =
      yMin < 0 && yMax > 0
        ? PAD_TOP + (1 - (0 - yMin) / yRange) * PLOT_HEIGHT
        : null;

    const midIndex = Math.floor((points.length - 1) / 2);
    const xLabels: { label: string; x: number; anchor: 'start' | 'middle' | 'end' }[] =
      points.length === 1
        ? [
            {
              label: formatShortAxisDate(points[0].date),
              x: coords[0].x,
              anchor: 'middle',
            },
          ]
        : points.length === 2
          ? [
              {
                label: formatShortAxisDate(points[0].date),
                x: PAD_LEFT,
                anchor: 'start',
              },
              {
                label: formatShortAxisDate(points[1].date),
                x: SVG_WIDTH - PAD_RIGHT,
                anchor: 'end',
              },
            ]
          : [
              {
                label: formatShortAxisDate(points[0].date),
                x: PAD_LEFT,
                anchor: 'start',
              },
              {
                label: formatShortAxisDate(points[midIndex].date),
                x: coords[midIndex].x,
                anchor: 'middle',
              },
              {
                label: formatShortAxisDate(points[points.length - 1].date),
                x: SVG_WIDTH - PAD_RIGHT,
                anchor: 'end',
              },
            ];

    return {
      coords,
      linePath,
      areaPath,
      yTicks,
      zeroY,
      xLabels,
    };
  }, [points, currency]);

  const activeHoverIndex =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < points.length
      ? hoverIndex
      : null;

  const activeCoord =
    activeHoverIndex !== null && chartGeometry
      ? chartGeometry.coords[activeHoverIndex]
      : null;

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    if (!chartGeometry || chartGeometry.coords.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;

    const svgX = ((event.clientX - rect.left) / rect.width) * SVG_WIDTH;
    if (chartGeometry.coords.length === 1) {
      setHoverIndex(0);
      return;
    }

    const ratio = Math.min(
      1,
      Math.max(0, (svgX - PAD_LEFT) / PLOT_WIDTH),
    );
    const nearestIndex = Math.round(ratio * (chartGeometry.coords.length - 1));
    setHoverIndex(nearestIndex);
  }

  const isPositiveChange = (data?.change_minor ?? 0) >= 0;
  const changeBpsText =
    data && data.change_bps !== null && data.change_bps !== undefined
      ? ` (${data.change_bps > 0 ? '+' : ''}${formatBpsPercent(data.change_bps)})`
      : '';

  return (
    <section
      className={`rounded-xl border border-slate-800 bg-slate-900/75 ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
          </div>

          {historyQuery.isLoading ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
              <div className="skeleton-shimmer h-7 w-40 rounded-md bg-slate-800/80" />
              <div className="skeleton-shimmer h-5 w-28 rounded-full bg-slate-800/70" />
            </div>
          ) : data ? (
            <div className="mt-1.5 flex flex-wrap items-baseline gap-2.5">
              <span
                className={`font-mono font-semibold tabular-nums tracking-tight text-slate-50 ${
                  compact ? 'text-xl' : 'text-2xl'
                }`}
              >
                {formatMinorAmount(data.current_balance_minor, currency)}
              </span>

              <span
                className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-xs font-medium tabular-nums ${
                  isPositiveChange
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                }`}
              >
                {formatMinorAmount(data.change_minor, currency, {
                  signed: true,
                })}
                {changeBpsText}
              </span>
            </div>
          ) : (
            <p className="mt-1.5 text-xs text-slate-500">
              Historical account balance trend
            </p>
          )}
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <SelectDropdown
            value={accountId}
            onChange={(nextId) => {
              setAccountId(nextId);
              setHoverIndex(null);
            }}
            options={accountOptions}
            placeholder="All Accounts"
            searchable={(data?.accounts.length ?? 0) > 6}
            searchPlaceholder="Search accounts…"
            compact
            disabled={historyQuery.isLoading}
            ariaLabel="Filter balance history by account"
            className="w-44 sm:w-52"
          />

          <div
            role="group"
            aria-label="Time range"
            className="inline-flex rounded-lg border border-slate-800 bg-slate-950 p-0.5"
          >
            {RANGE_OPTIONS.map((opt) => {
              const active = days === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setDays(opt.value);
                    setHoverIndex(null);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Chart body */}
      <div className={compact ? 'mt-3' : 'mt-4'}>
        {historyQuery.isLoading ? (
          <div
            aria-label="Loading balance history chart"
            className={`skeleton-shimmer rounded-xl border border-slate-800/80 bg-slate-950/60 p-4 ${
              compact ? 'h-44' : 'h-56'
            }`}
          >
            <div className="flex h-full flex-col justify-between">
              <div className="h-px w-full bg-slate-800/70" />
              <div className="h-px w-full bg-slate-800/70" />
              <div className="h-px w-full bg-slate-800/70" />
              <div className="h-px w-full bg-slate-800/70" />
            </div>
          </div>
        ) : historyQuery.isError ? (
          <div
            className={`flex flex-col items-center justify-center gap-2.5 rounded-xl border border-rose-500/20 bg-rose-500/5 px-4 text-center ${
              compact ? 'h-44' : 'h-56'
            }`}
          >
            <AlertCircle className="h-5 w-5 text-rose-400" />
            <p className="max-w-md text-xs text-rose-200">
              {getErrorMessage(historyQuery.error)}
            </p>
            <button
              type="button"
              onClick={() => historyQuery.refetch()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry
            </button>
          </div>
        ) : !chartGeometry || points.length === 0 ? (
          <div
            className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-slate-800/80 bg-slate-950/50 px-4 text-center ${
              compact ? 'h-44' : 'h-56'
            }`}
          >
            <TrendingUp className="h-5 w-5 text-slate-500" />
            <p className="text-xs font-medium text-slate-300">
              No balance history yet
            </p>
            <p className="max-w-sm text-[11px] text-slate-500">
              Sync an account or import transactions to see balance changes over
              this {days}-day window.
            </p>
          </div>
        ) : (
          <div className="relative select-none rounded-xl border border-slate-800/80 bg-slate-950/60 p-2 sm:p-3">
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
              className={`block w-full overflow-visible ${
                compact ? 'h-44' : 'h-56'
              }`}
              role="img"
              aria-label={`${title} chart from ${formatDate(data?.date_from ?? null)} to ${formatDate(data?.date_to ?? null)}`}
              onPointerMove={handlePointerMove}
              onPointerLeave={() => setHoverIndex(null)}
            >
              <defs>
                <linearGradient
                  id={areaGradientId}
                  x1="0%"
                  y1="0%"
                  x2="0%"
                  y2="100%"
                >
                  <stop offset="0%" stopColor="#10b981" stopOpacity={0.34} />
                  <stop offset="55%" stopColor="#38bdf8" stopOpacity={0.14} />
                  <stop offset="100%" stopColor="#38bdf8" stopOpacity={0} />
                </linearGradient>
                <linearGradient
                  id={strokeGradientId}
                  x1="0%"
                  y1="0%"
                  x2="100%"
                  y2="0%"
                >
                  <stop offset="0%" stopColor="#34d399" />
                  <stop offset="100%" stopColor="#38bdf8" />
                </linearGradient>
              </defs>

              {/* Horizontal gridlines & Y-axis labels */}
              {chartGeometry.yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={PAD_LEFT}
                    y1={tick.y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={tick.y}
                    stroke="#1e293b"
                    strokeWidth={1}
                    strokeDasharray={idx === 2 ? undefined : '3 3'}
                  />
                  <text
                    x={PAD_LEFT - 10}
                    y={tick.y}
                    textAnchor="end"
                    dominantBaseline="middle"
                    fill="#64748b"
                    fontSize={10}
                    className="font-mono tabular-nums"
                  >
                    {formatMinorAmount(Math.round(tick.value), currency)}
                  </text>
                </g>
              ))}

              {/* Zero reference line if range spans negative & positive */}
              {chartGeometry.zeroY !== null && (
                <line
                  x1={PAD_LEFT}
                  y1={chartGeometry.zeroY}
                  x2={SVG_WIDTH - PAD_RIGHT}
                  y2={chartGeometry.zeroY}
                  stroke="#334155"
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
              )}

              {/* Area gradient fill */}
              <path
                d={chartGeometry.areaPath}
                fill={`url(#${areaGradientId})`}
              />

              {/* Smooth balance curve */}
              <path
                d={chartGeometry.linePath}
                fill="none"
                stroke={`url(#${strokeGradientId})`}
                strokeWidth={2.25}
                strokeLinecap="round"
                strokeLinejoin="round"
              />

              {/* X-axis date labels */}
              {chartGeometry.xLabels.map((item, idx) => (
                <text
                  key={idx}
                  x={item.x}
                  y={SVG_HEIGHT - 8}
                  textAnchor={item.anchor}
                  fill="#64748b"
                  fontSize={10}
                >
                  {item.label}
                </text>
              ))}

              {/* Hover crosshair & active point marker */}
              {activeCoord && (
                <g className="pointer-events-none">
                  <line
                    x1={activeCoord.x}
                    y1={PAD_TOP}
                    x2={activeCoord.x}
                    y2={PAD_TOP + PLOT_HEIGHT}
                    stroke="#475569"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                  />
                  <circle
                    cx={activeCoord.x}
                    cy={activeCoord.y}
                    r={7}
                    fill="#34d399"
                    fillOpacity={0.22}
                  />
                  <circle
                    cx={activeCoord.x}
                    cy={activeCoord.y}
                    r={4}
                    fill="#10b981"
                    stroke="#020617"
                    strokeWidth={2}
                  />
                </g>
              )}

              {/* Invisible vertical hit-targets for reliable hover across points */}
              {chartGeometry.coords.map((coord, idx) => {
                const prevX =
                  idx === 0
                    ? PAD_LEFT
                    : (chartGeometry.coords[idx - 1].x + coord.x) / 2;
                const nextX =
                  idx === chartGeometry.coords.length - 1
                    ? SVG_WIDTH - PAD_RIGHT
                    : (coord.x + chartGeometry.coords[idx + 1].x) / 2;
                return (
                  <rect
                    key={coord.point.date}
                    x={prevX}
                    y={PAD_TOP}
                    width={Math.max(1, nextX - prevX)}
                    height={PLOT_HEIGHT}
                    fill="transparent"
                    onMouseEnter={() => setHoverIndex(idx)}
                  />
                );
              })}
            </svg>

            {/* Floating tooltip */}
            {activeCoord && (
              <div
                className="pointer-events-none absolute top-3 z-10 rounded-lg border border-slate-700/90 bg-slate-900/95 px-2.5 py-1.5 shadow-xl backdrop-blur-sm"
                style={{
                  left: `${Math.min(78, Math.max(18, (activeCoord.x / SVG_WIDTH) * 100))}%`,
                  transform: 'translateX(-50%)',
                }}
              >
                <div className="text-[10px] font-medium text-slate-400">
                  {formatDate(activeCoord.point.date)}
                </div>
                <div className="font-mono text-xs font-semibold tabular-nums text-slate-100">
                  {formatMinorAmount(activeCoord.point.balance_minor, currency)}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

import { useMemo, useState } from 'react';
import type { BucketOverview } from '../lib/api';
import { formatBpsPercent, formatMinorAmount } from '../lib/format';

export interface BudgetArcChartProps {
  buckets: BucketOverview[];
  effectiveIncomeMinor: number;
  totalSpentMinor: number;
  baseCurrency: string;
}

interface ArcSlice {
  bucket: BucketOverview;
  color: string;
  startAngle: number;
  endAngle: number;
  spentEndAngle: number;
  spentRatio: number;
  isOverBudget: boolean;
}

const SVG_WIDTH = 420;
const SVG_HEIGHT = 235;
const CENTER_X = 210;
const CENTER_Y = 200;
const ARC_RADIUS = 148;
const OUTER_STROKE_WIDTH = 24;
const INNER_STROKE_WIDTH = 14;
const HIT_STROKE_WIDTH = 34;
const MIN_ARC_SPAN_DEG = 0.08;

function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy - radius * Math.sin(rad),
  };
}

function describeArc(
  cx: number,
  cy: number,
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number,
): string {
  const start = polarToCartesian(cx, cy, radius, startAngleDeg);
  const end = polarToCartesian(cx, cy, radius, endAngleDeg);
  const span = Math.abs(startAngleDeg - endAngleDeg);
  const largeArcFlag = span > 180 ? 1 : 0;
  return `M ${start.x.toFixed(3)} ${start.y.toFixed(3)} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x.toFixed(3)} ${end.y.toFixed(3)}`;
}

export function BudgetArcChart({
  buckets,
  effectiveIncomeMinor,
  totalSpentMinor,
  baseCurrency,
}: BudgetArcChartProps) {
  const [activeBucketId, setActiveBucketId] = useState<string | null>(null);

  const slices = useMemo<ArcSlice[]>(() => {
    const positiveBuckets = buckets.filter(
      (b) => Math.max(0, b.target_percentage_bps) > 0,
    );
    if (positiveBuckets.length === 0) return [];

    const totalBps = positiveBuckets.reduce(
      (sum, b) => sum + Math.max(0, b.target_percentage_bps),
      0,
    );
    if (totalBps <= 0) return [];

    const gapCount = positiveBuckets.length - 1;
    const gapDeg = gapCount > 0 ? Math.min(2.4, 36 / gapCount) : 0;
    const usableDeg = 180 - gapCount * gapDeg;

    let cursorAngle = 180;
    return positiveBuckets.map((bucket) => {
      const spanDeg = (Math.max(0, bucket.target_percentage_bps) / totalBps) * usableDeg;
      const startAngle = cursorAngle;
      const endAngle = cursorAngle - spanDeg;
      cursorAngle = endAngle - gapDeg;

      const spentRatio =
        bucket.target_amount_minor > 0
          ? Math.min(1, Math.max(0, bucket.spent_total_minor / bucket.target_amount_minor))
          : bucket.spent_total_minor > 0
            ? 1
            : 0;
      const spentEndAngle = startAngle - spanDeg * spentRatio;
      const isOverBudget = bucket.utilization_bps > 10_000;

      return {
        bucket,
        color: bucket.color || '#64748b',
        startAngle,
        endAngle,
        spentEndAngle,
        spentRatio,
        isOverBudget,
      };
    });
  }, [buckets]);

  const activeBucket = useMemo(
    () => buckets.find((b) => b.id === activeBucketId) ?? null,
    [buckets, activeBucketId],
  );

  const overallPct =
    effectiveIncomeMinor > 0
      ? Math.round((totalSpentMinor / effectiveIncomeMinor) * 100)
      : 0;

  const overallPctColorClass =
    overallPct > 100
      ? 'text-rose-400'
      : overallPct >= 85
        ? 'text-amber-300'
        : 'text-slate-100';

  const emptyTrackPath = describeArc(CENTER_X, CENTER_Y, ARC_RADIUS, 180, 0);

  return (
    <div className="space-y-5">
      {/* Semi-donut chart with center hero readout */}
      <div className="relative mx-auto w-full max-w-[420px]">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="block h-auto w-full overflow-visible select-none"
          role="img"
          aria-label="Budget allocation and spending semi-donut chart"
          onMouseLeave={() => setActiveBucketId(null)}
        >
          {slices.length === 0 ? (
            <path
              d={emptyTrackPath}
              fill="none"
              stroke="#1e293b"
              strokeWidth={OUTER_STROKE_WIDTH}
              strokeLinecap="butt"
            />
          ) : (
            slices.map((slice) => {
              const isSelected = activeBucketId === slice.bucket.id;
              const isDimmed = activeBucketId !== null && !isSelected;
              const targetSpan = slice.startAngle - slice.endAngle;
              const spentSpan = slice.startAngle - slice.spentEndAngle;
              const targetPath =
                targetSpan > MIN_ARC_SPAN_DEG
                  ? describeArc(
                      CENTER_X,
                      CENTER_Y,
                      ARC_RADIUS,
                      slice.startAngle,
                      slice.endAngle,
                    )
                  : null;
              const spentPath =
                spentSpan > MIN_ARC_SPAN_DEG
                  ? describeArc(
                      CENTER_X,
                      CENTER_Y,
                      ARC_RADIUS,
                      slice.startAngle,
                      slice.spentEndAngle,
                    )
                  : null;
              const hitPath =
                targetSpan > MIN_ARC_SPAN_DEG
                  ? describeArc(
                      CENTER_X,
                      CENTER_Y,
                      ARC_RADIUS,
                      slice.startAngle,
                      slice.endAngle,
                    )
                  : null;
              const spentStrokeColor = slice.isOverBudget ? '#f43f5e' : slice.color;

              return (
                <g
                  key={slice.bucket.id}
                  className="cursor-pointer outline-none"
                  style={{
                    opacity: isDimmed ? 0.38 : 1,
                    filter: isSelected ? 'brightness(1.15)' : undefined,
                    transition: 'opacity 180ms ease, filter 180ms ease',
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={`${slice.bucket.name}: budgeted ${formatBpsPercent(slice.bucket.target_percentage_bps)}, spent ${formatBpsPercent(slice.bucket.utilization_bps)}`}
                  onMouseEnter={() => setActiveBucketId(slice.bucket.id)}
                  onMouseLeave={() =>
                    setActiveBucketId((prev) =>
                      prev === slice.bucket.id ? null : prev,
                    )
                  }
                  onFocus={() => setActiveBucketId(slice.bucket.id)}
                  onBlur={() =>
                    setActiveBucketId((prev) =>
                      prev === slice.bucket.id ? null : prev,
                    )
                  }
                >
                  {/* Outer target track */}
                  {targetPath && (
                    <path
                      d={targetPath}
                      fill="none"
                      stroke={slice.color}
                      strokeOpacity={isSelected ? 0.42 : 0.28}
                      strokeWidth={isSelected ? OUTER_STROKE_WIDTH + 3 : OUTER_STROKE_WIDTH}
                      strokeLinecap="butt"
                      style={{ transition: 'stroke-width 180ms ease, stroke-opacity 180ms ease' }}
                    />
                  )}

                  {/* Inner actual spent arc */}
                  {spentPath && (
                    <path
                      d={spentPath}
                      fill="none"
                      stroke={spentStrokeColor}
                      strokeOpacity={0.96}
                      strokeWidth={isSelected ? INNER_STROKE_WIDTH + 3 : INNER_STROKE_WIDTH}
                      strokeLinecap="butt"
                      style={{ transition: 'stroke-width 180ms ease' }}
                    />
                  )}

                  {/* Generous invisible hit area for pointer hovering */}
                  {hitPath && (
                    <path
                      d={hitPath}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={HIT_STROKE_WIDTH}
                      strokeLinecap="butt"
                    />
                  )}
                </g>
              );
            })
          )}
        </svg>

        {/* Center hero readout inside the semi-donut */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[13%] flex flex-col items-center justify-end px-[22%] text-center">
          {activeBucket ? (
            <div className="w-full space-y-1">
              <div className="flex items-center justify-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: activeBucket.color || '#64748b' }}
                />
                <span className="truncate text-sm font-semibold text-slate-100 sm:text-base">
                  {activeBucket.name}
                </span>
              </div>

              <div className="space-y-0.5 text-xs">
                <p className="text-slate-400">
                  Budgeted:{' '}
                  <span className="font-semibold text-slate-200">
                    {formatBpsPercent(activeBucket.target_percentage_bps)}
                  </span>{' '}
                  <span className="font-mono text-slate-300">
                    ({formatMinorAmount(activeBucket.target_amount_minor, baseCurrency)})
                  </span>
                </p>
                <p className="text-slate-400">
                  Spent:{' '}
                  <span
                    className={`font-semibold ${
                      activeBucket.utilization_bps > 10_000
                        ? 'text-rose-400'
                        : 'text-slate-200'
                    }`}
                  >
                    {formatBpsPercent(activeBucket.utilization_bps)}
                  </span>{' '}
                  of bucket{' '}
                  <span className="font-mono text-slate-300">
                    ({formatMinorAmount(activeBucket.spent_total_minor, baseCurrency)})
                  </span>
                </p>
              </div>

              <p
                className={`pt-0.5 font-mono text-xs font-semibold ${
                  activeBucket.remaining_minor < 0
                    ? 'text-rose-400'
                    : 'text-emerald-400'
                }`}
              >
                {activeBucket.remaining_minor < 0
                  ? `Over by ${formatMinorAmount(Math.abs(activeBucket.remaining_minor), baseCurrency)}`
                  : `Remaining ${formatMinorAmount(activeBucket.remaining_minor, baseCurrency)}`}
              </p>
            </div>
          ) : (
            <div className="space-y-0.5">
              <div
                className={`text-3xl font-bold tracking-tight tabular-nums sm:text-4xl ${overallPctColorClass}`}
              >
                {overallPct}%
              </div>
              <div className="text-xs font-medium text-slate-400">
                of cycle budget used
              </div>
              <div className="pt-1 font-mono text-xs text-slate-300 tabular-nums">
                {formatMinorAmount(totalSpentMinor, baseCurrency)} /{' '}
                {formatMinorAmount(effectiveIncomeMinor, baseCurrency)}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Interactive legend */}
      {buckets.length > 0 && (
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {buckets.map((bucket) => {
            const isSelected = activeBucketId === bucket.id;
            const isOver = bucket.remaining_minor < 0;
            const isOverUtilization = bucket.utilization_bps > 10_000;
            const dotColor = bucket.color || '#64748b';

            return (
              <div
                key={bucket.id}
                role="button"
                tabIndex={0}
                onMouseEnter={() => setActiveBucketId(bucket.id)}
                onMouseLeave={() =>
                  setActiveBucketId((prev) => (prev === bucket.id ? null : prev))
                }
                onFocus={() => setActiveBucketId(bucket.id)}
                onBlur={() =>
                  setActiveBucketId((prev) => (prev === bucket.id ? null : prev))
                }
                className={`cursor-pointer rounded-xl border p-3 transition-colors outline-none ${
                  isSelected
                    ? 'border-slate-600 bg-slate-800/80 ring-1 ring-slate-600/60'
                    : 'border-slate-800 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-900'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: dotColor }}
                    />
                    <span className="truncate text-sm font-semibold text-slate-100">
                      {bucket.name}
                    </span>
                  </div>

                  <span
                    className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                      isOver
                        ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
                        : 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {isOver
                      ? `Over ${formatMinorAmount(Math.abs(bucket.remaining_minor), baseCurrency)}`
                      : `${formatMinorAmount(bucket.remaining_minor, baseCurrency)} left`}
                  </span>
                </div>

                <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-400">
                  <span>
                    Budgeted{' '}
                    <span className="font-mono font-medium text-slate-200">
                      {formatBpsPercent(bucket.target_percentage_bps)}
                    </span>
                  </span>
                  <span>
                    Spent{' '}
                    <span
                      className={`font-mono font-medium ${
                        isOverUtilization ? 'text-rose-400' : 'text-slate-200'
                      }`}
                    >
                      {formatBpsPercent(bucket.utilization_bps)}
                    </span>
                  </span>
                </div>

                <div className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums">
                  {formatMinorAmount(bucket.spent_total_minor, baseCurrency)} /{' '}
                  {formatMinorAmount(bucket.target_amount_minor, baseCurrency)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

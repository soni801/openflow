import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  Calendar,
  Coins,
  Lightbulb,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { type HealthMetric, api } from '../lib/api';
import { formatDate, getErrorMessage } from '../lib/format';

interface ScoreTheme {
  gradeLabel: 'Excellent' | 'Good' | 'Fair' | 'Needs Attention';
  strokeClass: string;
  textClass: string;
  badgeClass: string;
  barClass: string;
}

interface MetricStatusTheme {
  label: string;
  badgeClass: string;
  barClass: string;
  scoreClass: string;
}

const SCORE_THEMES: Record<
  'excellent' | 'good' | 'fair' | 'needs_attention',
  ScoreTheme
> = {
  excellent: {
    gradeLabel: 'Excellent',
    strokeClass: 'stroke-emerald-400',
    textClass: 'text-emerald-300',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    barClass: 'bg-emerald-500',
  },
  good: {
    gradeLabel: 'Good',
    strokeClass: 'stroke-sky-400',
    textClass: 'text-sky-300',
    badgeClass: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
    barClass: 'bg-sky-500',
  },
  fair: {
    gradeLabel: 'Fair',
    strokeClass: 'stroke-amber-400',
    textClass: 'text-amber-300',
    badgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    barClass: 'bg-amber-500',
  },
  needs_attention: {
    gradeLabel: 'Needs Attention',
    strokeClass: 'stroke-rose-400',
    textClass: 'text-rose-300',
    badgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    barClass: 'bg-rose-500',
  },
};

const METRIC_STATUS_THEMES: Record<string, MetricStatusTheme> = {
  healthy: {
    label: 'Healthy',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
    barClass: 'bg-emerald-500',
    scoreClass: 'text-emerald-300',
  },
  caution: {
    label: 'Caution',
    badgeClass: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
    barClass: 'bg-amber-500',
    scoreClass: 'text-amber-300',
  },
  warning: {
    label: 'Warning',
    badgeClass: 'border-rose-500/30 bg-rose-500/15 text-rose-300',
    barClass: 'bg-rose-500',
    scoreClass: 'text-rose-300',
  },
};

function clampScore(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(100, Math.round(score)));
}

function resolveScoreTheme(score: number, grade?: string): ScoreTheme {
  const clamped = clampScore(score);
  const baseTheme =
    clamped >= 80
      ? SCORE_THEMES.excellent
      : clamped >= 65
        ? SCORE_THEMES.good
        : clamped >= 45
          ? SCORE_THEMES.fair
          : SCORE_THEMES.needs_attention;

  const normalizedGrade = grade?.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalizedGrade === 'excellent') {
    return { ...baseTheme, gradeLabel: 'Excellent' };
  }
  if (normalizedGrade === 'good') {
    return { ...baseTheme, gradeLabel: 'Good' };
  }
  if (normalizedGrade === 'fair') {
    return { ...baseTheme, gradeLabel: 'Fair' };
  }
  if (normalizedGrade === 'needs_attention' || normalizedGrade === 'poor') {
    return { ...baseTheme, gradeLabel: 'Needs Attention' };
  }

  return baseTheme;
}

function resolveMetricStatusTheme(metric: HealthMetric): MetricStatusTheme {
  const key = metric.status.trim().toLowerCase();
  const matched = METRIC_STATUS_THEMES[key];
  if (matched) return matched;

  const fallback = resolveScoreTheme(metric.score);
  return {
    label: metric.status || fallback.gradeLabel,
    badgeClass: fallback.badgeClass,
    barClass: fallback.barClass,
    scoreClass: fallback.textClass,
  };
}

function ScoreGauge({
  score,
  strokeClass,
  textClass,
}: {
  score: number;
  strokeClass: string;
  textClass: string;
}) {
  const clamped = clampScore(score);
  const [animatedScore, setAnimatedScore] = useState(0);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setAnimatedScore(clamped);
    });
    return () => cancelAnimationFrame(frame);
  }, [clamped]);

  const size = 148;
  const strokeWidth = 11;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - animatedScore / 100);

  return (
    <div
      className="relative flex h-37 w-37 shrink-0 items-center justify-center"
      role="img"
      aria-label={`Financial health score ${clamped} out of 100`}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="overflow-visible"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-slate-800"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          className={`${strokeClass} transition-[stroke-dashoffset] duration-700 ease-out`}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span
          className={`text-4xl font-bold tracking-tight tabular-nums ${textClass}`}
        >
          {clamped}
        </span>
        <span className="mt-0.5 text-xs font-medium text-slate-400">
          / 100
        </span>
      </div>
    </div>
  );
}

function HealthLoadingSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading financial health">
      <div className="skeleton-shimmer rounded-xl border border-slate-800 bg-slate-900/70 p-6">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
          <div className="h-37 w-37 shrink-0 rounded-full bg-slate-800/80" />
          <div className="flex-1 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="h-6 w-28 rounded-full bg-slate-800/80" />
              <div className="h-5 w-44 rounded bg-slate-800/70" />
            </div>
            <div className="space-y-2">
              <div className="h-4 w-32 rounded bg-slate-800/80" />
              <div className="h-10 w-full rounded-lg bg-slate-800/60" />
              <div className="h-10 w-5/6 rounded-lg bg-slate-800/60" />
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 5 }).map((_, index) => (
          <div
            key={index}
            className="skeleton-shimmer h-56 rounded-xl border border-slate-800 bg-slate-900/70 p-5"
          >
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="h-5 w-32 rounded bg-slate-800/80" />
                <div className="h-5 w-16 rounded-full bg-slate-800/80" />
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-800/70" />
              <div className="h-12 w-full rounded-lg bg-slate-800/60" />
              <div className="h-8 w-4/5 rounded bg-slate-800/50" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MetricCard({ metric }: { metric: HealthMetric }) {
  const score = clampScore(metric.score);
  const statusTheme = resolveMetricStatusTheme(metric);

  return (
    <article className="card-interactive flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5">
      <div className="space-y-3.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-100">
              {metric.label}
            </h3>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-full border border-slate-700 bg-slate-800/90 px-2 py-0.5 text-[11px] font-medium text-slate-300 tabular-nums">
              {metric.weight_pct}%
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTheme.badgeClass}`}
            >
              {statusTheme.label}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between text-xs">
            <span className="text-slate-400">Metric score</span>
            <span
              className={`font-semibold tabular-nums ${statusTheme.scoreClass}`}
            >
              {score} / 100
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full rounded-full transition-[width] duration-500 ease-out ${statusTheme.barClass}`}
              style={{ width: `${score}%` }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2.5 text-xs">
          <div className="min-w-0">
            <span className="block text-[11px] text-slate-400">Current</span>
            <span className="mt-0.5 block truncate font-medium text-slate-100 tabular-nums">
              {metric.value_label}
            </span>
          </div>
          <div className="min-w-0 border-l border-slate-800/80 pl-3">
            <span className="block text-[11px] text-slate-400">Target</span>
            <span className="mt-0.5 block truncate font-medium text-slate-300 tabular-nums">
              {metric.target_label}
            </span>
          </div>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-slate-400">
        {metric.description}
      </p>
    </article>
  );
}

export function HealthTab() {
  const healthQuery = useQuery({
    queryKey: ['analytics', 'financial-health'],
    queryFn: api.getFinancialHealth,
    retry: 1,
  });

  const data = healthQuery.data;
  const scoreTheme = data
    ? resolveScoreTheme(data.overall_score, data.grade)
    : null;

  return (
    <div className="animate-tab-enter space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-emerald-400">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
              Financial Health
            </h1>
            <p className="text-xs text-slate-400 sm:text-sm">
              Transparent 0–100 score across your core financial metrics
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            void healthQuery.refetch();
          }}
          disabled={healthQuery.isFetching}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 sm:self-auto"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${healthQuery.isFetching ? 'animate-spin' : ''}`}
          />
          <span>{healthQuery.isFetching ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </header>

      {healthQuery.isLoading ? (
        <HealthLoadingSkeleton />
      ) : healthQuery.isError ? (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-medium text-rose-100">
                  Failed to load financial health score
                </p>
                <p className="mt-0.5 text-xs text-rose-200/80">
                  {getErrorMessage(healthQuery.error)}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                void healthQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 self-start rounded-lg border border-rose-500/40 bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 transition hover:bg-rose-500/30 sm:self-auto"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
          </div>
        </div>
      ) : data && scoreTheme ? (
        <>
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-6">
            <div className="flex flex-col gap-6 lg:flex-row lg:items-center">
              <div className="flex flex-col items-center gap-2 sm:flex-row sm:gap-5 lg:flex-col lg:gap-2">
                <ScoreGauge
                  score={data.overall_score}
                  strokeClass={scoreTheme.strokeClass}
                  textClass={scoreTheme.textClass}
                />
              </div>

              <div className="flex-1 space-y-4">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${scoreTheme.badgeClass}`}
                  >
                    {scoreTheme.gradeLabel}
                  </span>
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-300">
                    <Coins className="h-3.5 w-3.5 text-slate-400" />
                    <span>{data.base_currency}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
                    <Calendar className="h-3.5 w-3.5 text-slate-500" />
                    <span>
                      {formatDate(data.period_start)} –{' '}
                      {formatDate(data.period_end)}
                    </span>
                  </span>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-slate-300 uppercase">
                    <Lightbulb className="h-3.5 w-3.5 text-amber-400" />
                    <h2>Key Insights</h2>
                  </div>

                  {data.insights.length > 0 ? (
                    <ul className="space-y-2">
                      {data.insights.map((insight, index) => (
                        <li
                          key={index}
                          className="flex items-start gap-2.5 rounded-lg border border-slate-800/90 bg-slate-950/60 px-3.5 py-2.5 text-sm text-slate-200"
                        >
                          <span
                            className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${scoreTheme.barClass}`}
                          />
                          <span>{insight}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="rounded-lg border border-slate-800/90 bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-400">
                      No additional insights for this evaluation period.
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold tracking-wide text-slate-200 uppercase">
                Metric Breakdown
              </h2>
              <span className="text-xs text-slate-400">
                {data.metrics.length}{' '}
                {data.metrics.length === 1 ? 'metric' : 'metrics'}
              </span>
            </div>

            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.metrics.map((metric) => (
                <MetricCard key={metric.key} metric={metric} />
              ))}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}

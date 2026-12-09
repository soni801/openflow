import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronDown,
  History,
  Loader2,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, type ChangelogRelease } from '../lib/api';
import { formatDate, getErrorMessage } from '../lib/format';

interface ChangelogModalProps {
  onClose: () => void;
}

const LATEST_HIGHLIGHT_LIMIT = 4;

interface ParsedChangelogItem {
  title: string | null;
  description: string;
}

function parseChangelogItem(raw: string): ParsedChangelogItem {
  const match = raw.match(/^\*\*(.+?)\*\*:\s*(.*)$/);
  if (match) {
    return {
      title: match[1].trim(),
      description: match[2].trim(),
    };
  }
  return {
    title: null,
    description: raw.replace(/\*\*/g, '').trim(),
  };
}

function formatReleaseDate(raw: string): string {
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const parsed = new Date(`${raw}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: 'UTC',
      }).format(parsed);
    }
  }
  return formatDate(raw);
}

function countReleaseChanges(release: ChangelogRelease): number {
  return release.sections.reduce((sum, sec) => sum + sec.items.length, 0);
}

function ChangelogItemRow({
  raw,
  sectionTitle,
  showSectionBadge = false,
}: {
  raw: string;
  sectionTitle: string;
  showSectionBadge?: boolean;
}) {
  const { title, description } = parseChangelogItem(raw);
  const isFix = sectionTitle.toLowerCase() === 'fixed';

  return (
    <li className="flex items-start gap-3 text-sm leading-relaxed">
      <span
        className={`mt-2 h-1.5 w-1.5 shrink-0 rounded-full ${
          isFix ? 'bg-sky-400/80' : 'bg-emerald-400/80'
        }`}
      />
      <div className="min-w-0 flex-1">
        {title ? (
          <>
            <span className="font-semibold text-slate-100">{title}</span>
            {description && (
              <>
                <span className="text-slate-500"> — </span>
                <span className="text-slate-400">{description}</span>
              </>
            )}
          </>
        ) : (
          <span className="text-slate-400">{description}</span>
        )}
        {showSectionBadge && isFix && (
          <span className="ml-2 inline-flex items-center rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 align-middle text-[10px] font-medium uppercase tracking-wider text-sky-300">
            Fixed
          </span>
        )}
      </div>
    </li>
  );
}

function LatestReleaseCard({ release }: { release: ChangelogRelease }) {
  const [showAll, setShowAll] = useState(false);

  const flatItems = release.sections.flatMap((section) =>
    section.items.map((item) => ({
      sectionTitle: section.title,
      raw: item,
    })),
  );

  const visiblePreview = flatItems.slice(0, LATEST_HIGHLIGHT_LIMIT);
  const hiddenItems = flatItems.slice(LATEST_HIGHLIGHT_LIMIT);
  const hasMore = hiddenItems.length > 0;
  const formattedDate = formatReleaseDate(release.date);

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-950/60 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3.5">
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
            <Sparkles className="h-3 w-3" />v{release.version}
          </span>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
            Latest
          </span>
        </div>
        {formattedDate && (
          <span className="text-xs text-slate-400">{formattedDate}</span>
        )}
      </div>

      <ul className="mt-4 space-y-2.5">
        {visiblePreview.map((item) => (
          <ChangelogItemRow
            key={`${item.sectionTitle}:${item.raw}`}
            raw={item.raw}
            sectionTitle={item.sectionTitle}
            showSectionBadge
          />
        ))}
      </ul>

      {hasMore && showAll && (
        <ul className="animate-expand-in mt-2.5 space-y-2.5">
          {hiddenItems.map((item) => (
            <ChangelogItemRow
              key={`${item.sectionTitle}:${item.raw}`}
              raw={item.raw}
              sectionTitle={item.sectionTitle}
              showSectionBadge
            />
          ))}
        </ul>
      )}

      {hasMore && (
        <div className="mt-4 border-t border-slate-800/70 pt-3">
          <button
            type="button"
            onClick={() => setShowAll((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-emerald-300 transition hover:text-emerald-200"
          >
            <span>
              {showAll
                ? 'Show fewer'
                : `Show all ${flatItems.length} changes`}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-200 ${
                showAll ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      )}
    </section>
  );
}

function OlderReleaseRow({
  release,
  isExpanded,
  onToggle,
}: {
  release: ChangelogRelease;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const changeCount = countReleaseChanges(release);
  const formattedDate = formatReleaseDate(release.date);

  return (
    <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/40">
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between gap-3 px-5 py-3.5 text-left transition hover:bg-slate-900/60"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center rounded-md border border-slate-700/80 bg-slate-900 px-2.5 py-0.5 font-mono text-xs font-semibold text-slate-200">
            v{release.version}
          </span>
          {formattedDate && (
            <span className="text-xs text-slate-400">{formattedDate}</span>
          )}
        </div>

        <div className="flex items-center gap-2.5 text-xs text-slate-400">
          <span>
            {changeCount} {changeCount === 1 ? 'change' : 'changes'}
          </span>
          <ChevronDown
            className={`h-4 w-4 text-slate-400 transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </div>
      </button>

      {isExpanded && (
        <div className="animate-expand-in space-y-4 border-t border-slate-800/80 px-5 py-4">
          {release.sections.map((section) => (
            <div key={section.title}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                {section.title}
              </h3>
              <ul className="mt-2.5 space-y-2.5">
                {section.items.map((item) => (
                  <ChangelogItemRow
                    key={item}
                    raw={item}
                    sectionTitle={section.title}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function ChangelogModal({ onClose }: ChangelogModalProps) {
  const [expandedVersions, setExpandedVersions] = useState<
    Record<string, boolean>
  >({});

  const changelogQuery = useQuery({
    queryKey: ['changelog'],
    queryFn: api.getChangelog,
    staleTime: 300_000,
  });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="changelog-modal-title"
        className="animate-modal-enter flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <History className="h-4 w-4" />
            </div>
            <div>
              <h2
                id="changelog-modal-title"
                className="text-base font-semibold text-slate-50"
              >
                What&apos;s New in OpenFlow
              </h2>
              <p className="text-xs text-slate-400">
                Current version:{' '}
                <span className="font-mono text-emerald-300">
                  v{changelogQuery.data?.version ?? '0.3.0'}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close changelog"
            className="cursor-pointer rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-6">
          {changelogQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Loading release history…</span>
            </div>
          ) : changelogQuery.isError ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <span>{getErrorMessage(changelogQuery.error)}</span>
            </div>
          ) : (
            <div className="space-y-4">
              {(changelogQuery.data?.releases ?? []).map((release, idx) =>
                idx === 0 ? (
                  <LatestReleaseCard key={release.version} release={release} />
                ) : (
                  <OlderReleaseRow
                    key={release.version}
                    release={release}
                    isExpanded={Boolean(expandedVersions[release.version])}
                    onToggle={() =>
                      setExpandedVersions((prev) => ({
                        ...prev,
                        [release.version]: !prev[release.version],
                      }))
                    }
                  />
                ),
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

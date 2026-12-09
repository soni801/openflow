import { useQuery } from '@tanstack/react-query';
import { AlertCircle, History, Loader2, Sparkles, X } from 'lucide-react';
import { useEffect } from 'react';
import { api } from '../lib/api';
import { getErrorMessage } from '../lib/format';

interface ChangelogModalProps {
  onClose: () => void;
}

export function ChangelogModal({ onClose }: ChangelogModalProps) {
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
                  v{changelogQuery.data?.version ?? '0.2.0'}
                </span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close changelog"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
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
            <div className="space-y-6">
              {(changelogQuery.data?.releases ?? []).map((release, idx) => (
                <section
                  key={release.version}
                  className="rounded-xl border border-slate-800 bg-slate-950/60 p-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                        {idx === 0 && <Sparkles className="h-3 w-3" />}
                        v{release.version}
                      </span>
                      {idx === 0 && (
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                          Latest
                        </span>
                      )}
                    </div>
                    {release.date && (
                      <span className="font-mono text-xs text-slate-400">
                        {release.date}
                      </span>
                    )}
                  </div>

                  <div className="mt-4 space-y-4">
                    {release.sections.map((section) => (
                      <div key={section.title}>
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                          {section.title}
                        </h3>
                        <ul className="mt-2 space-y-1.5 text-sm text-slate-300">
                          {section.items.map((item) => (
                            <li
                              key={item}
                              className="flex items-start gap-2 leading-relaxed"
                            >
                              <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400/80" />
                              <span>{item.replace(/\*\*/g, '')}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

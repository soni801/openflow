import { useMutation } from '@tanstack/react-query';
import {
  ExternalLink,
  KeyRound,
  LayoutDashboard,
  Loader2,
  LogOut,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import { type AuthUserResponse, api } from '../lib/api';
import { OverviewTab } from './OverviewTab';
import { TokensTab } from './TokensTab';

type NavTab = 'overview' | 'tokens';

interface DashboardShellProps {
  user: AuthUserResponse;
  onSignedOut: () => void;
}

export function DashboardShell({ user, onSignedOut }: DashboardShellProps) {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');

  const logoutMutation = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      onSignedOut();
    },
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <Wallet className="h-4 w-4" />
              </div>
              <span className="text-base font-semibold tracking-tight text-slate-50">
                OpenFlow
              </span>
            </div>

            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-1 sm:flex"
            >
              <button
                type="button"
                onClick={() => setActiveTab('overview')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  activeTab === 'overview'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <LayoutDashboard className="h-4 w-4" />
                <span>Overview</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('tokens')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                  activeTab === 'tokens'
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <KeyRound className="h-4 w-4" />
                <span>API Tokens</span>
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3">
            <div className="hidden items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-2.5 py-1 text-xs md:flex">
              <span className="max-w-36 truncate font-medium text-slate-200">
                {user.display_name}
              </span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                {user.base_currency}
              </span>
            </div>

            <a
              href="/api/docs"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-slate-100"
            >
              <span className="hidden sm:inline">OpenAPI Docs</span>
              <span className="sm:hidden">Docs</span>
              <ExternalLink className="h-3.5 w-3.5 text-slate-400" />
            </a>

            <button
              type="button"
              onClick={() => logoutMutation.mutate()}
              disabled={logoutMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-60"
            >
              {logoutMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">Sign Out</span>
            </button>
          </div>
        </div>

        {/* Mobile navigation & user pill */}
        <div className="flex items-center justify-between border-t border-slate-800/70 px-4 py-2 sm:hidden">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                activeTab === 'overview'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400'
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              <span>Overview</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('tokens')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                activeTab === 'tokens'
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>API Tokens</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <span className="max-w-28 truncate text-slate-300">
              {user.display_name}
            </span>
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {user.base_currency}
            </span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {activeTab === 'overview' ? (
          <OverviewTab
            user={user}
            onNavigateToTokens={() => setActiveTab('tokens')}
          />
        ) : (
          <TokensTab />
        )}
      </main>
    </div>
  );
}

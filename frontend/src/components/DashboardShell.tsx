import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  PieChart,
  ShieldCheck,
  Tags,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { type AuthUserResponse, api } from '../lib/api';
import { type BankingBanner, BankingTab } from './BankingTab';
import { BudgetTab } from './BudgetTab';
import { OverviewTab } from './OverviewTab';
import { RulesTab } from './RulesTab';
import { SecurityTab } from './SecurityTab';
import { TokensTab } from './TokensTab';
import { TransactionsTab } from './TransactionsTab';

type NavTab =
  | 'overview'
  | 'budget'
  | 'banking'
  | 'transactions'
  | 'rules'
  | 'tokens'
  | 'security';

const NAV_ITEMS: {
  id: NavTab;
  label: string;
  icon: typeof LayoutDashboard;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'budget', label: 'Budget', icon: PieChart },
  { id: 'banking', label: 'Banking', icon: Landmark },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'rules', label: 'Categories & Rules', icon: Tags },
  { id: 'tokens', label: 'API & MCP', icon: KeyRound },
  { id: 'security', label: 'Security', icon: ShieldCheck },
];

function parseInitialBankingRoute(): {
  tab: NavTab;
  banner: BankingBanner | null;
  shouldCleanUrl: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get('tab');
  const bankConnected = params.get('bank_connected');
  const bankError = params.get('bank_error');

  if (tabParam !== 'banking' && bankConnected === null && bankError === null) {
    return { tab: 'overview', banner: null, shouldCleanUrl: false };
  }

  let banner: BankingBanner | null = null;
  if (bankError) {
    banner = { type: 'error', message: bankError };
  } else if (bankConnected !== null) {
    const normalized = bankConnected.trim().toLowerCase();
    banner = {
      type: 'success',
      message:
        normalized === '' || normalized === '1' || normalized === 'true'
          ? 'Bank connection authorized and synced successfully.'
          : `Bank connected: ${bankConnected}`,
    };
  }

  return { tab: 'banking', banner, shouldCleanUrl: true };
}

interface DashboardShellProps {
  user: AuthUserResponse;
  emailNotice?: { variant: 'success' | 'error'; message: string } | null;
  onDismissEmailNotice?: () => void;
  onSignedOut: () => void;
}

export function DashboardShell({
  user,
  emailNotice,
  onDismissEmailNotice,
  onSignedOut,
}: DashboardShellProps) {
  const [initialRoute] = useState(parseInitialBankingRoute);
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [bankingBanner, setBankingBanner] = useState<BankingBanner | null>(
    initialRoute.banner,
  );
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });

  const resendMutation = useMutation({
    mutationFn: () => api.resendVerification({ email: user.email }),
    onSuccess: (res) => {
      setResendMessage(res.message);
    },
  });

  useEffect(() => {
    if (initialRoute.shouldCleanUrl) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [initialRoute.shouldCleanUrl]);

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const logoutMutation = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      if (typeof window !== 'undefined' && 'caches' in window) {
        void window.caches.delete('openflow-api-read-v1');
      }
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
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    activeTab === id
                      ? 'bg-slate-800 text-slate-50'
                      : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              ))}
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
              {user.is_admin && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                  Admin
                </span>
              )}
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
        <div className="flex items-center justify-between gap-2 border-t border-slate-800/70 px-4 py-2 sm:hidden">
          <div className="flex items-center gap-1 overflow-x-auto">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  activeTab === id
                    ? 'bg-slate-800 text-slate-50'
                    : 'text-slate-400'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="hidden items-center gap-1.5 text-xs min-[420px]:flex">
            <span className="max-w-24 truncate text-slate-300">
              {user.display_name}
            </span>
            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              {user.base_currency}
            </span>
          </div>
        </div>
      </header>

      {!isOnline && (
        <div
          role="status"
          className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl items-center gap-2">
            <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Offline mode — showing cached read-only data. Edits and sync
              require a connection.
            </span>
          </div>
        </div>
      )}

      {emailNotice && (
        <div
          role={emailNotice.variant === 'error' ? 'alert' : 'status'}
          className={`border-b px-4 py-2.5 text-xs sm:px-6 ${
            emailNotice.variant === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {emailNotice.variant === 'error' ? (
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              )}
              <span>{emailNotice.message}</span>
            </div>
            {onDismissEmailNotice && (
              <button
                type="button"
                onClick={onDismissEmailNotice}
                aria-label="Dismiss notice"
                className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {!user.email_verified && authConfigQuery.data?.email_enabled && (
        <div
          role="status"
          className="border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200 sm:px-6"
        >
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>
                {resendMessage ??
                  `Your email (${user.email}) is not verified yet.`}
              </span>
            </div>
            <button
              type="button"
              disabled={resendMutation.isPending}
              onClick={() => resendMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-100 transition hover:bg-amber-500/25 disabled:opacity-60"
            >
              {resendMutation.isPending ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Sending…</span>
                </>
              ) : (
                <span>Resend verification email</span>
              )}
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {activeTab === 'overview' && (
          <OverviewTab
            user={user}
            onNavigateToBudget={() => setActiveTab('budget')}
            onNavigateToTokens={() => setActiveTab('tokens')}
          />
        )}
        {activeTab === 'budget' && <BudgetTab />}
        {activeTab === 'banking' && (
          <BankingTab
            initialBanner={bankingBanner}
            onDismissInitialBanner={() => setBankingBanner(null)}
          />
        )}
        {activeTab === 'transactions' && <TransactionsTab />}
        {activeTab === 'rules' && <RulesTab />}
        {activeTab === 'tokens' && <TokensTab />}
        {activeTab === 'security' && (
          <SecurityTab
            userEmail={user.email}
            isAdmin={user.is_admin}
            onSignedOut={() => {
              if (typeof window !== 'undefined' && 'caches' in window) {
                void window.caches.delete('openflow-api-read-v1');
              }
              onSignedOut();
            }}
          />
        )}
      </main>
    </div>
  );
}

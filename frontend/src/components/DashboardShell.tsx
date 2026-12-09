import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  HeartPulse,
  History,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  PieChart,
  Settings,
  Shield,
  Tags,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type AuthUserResponse, api } from '../lib/api';
import { AdminTab } from './AdminTab';
import { type BankingBanner, BankingTab } from './BankingTab';
import { BudgetTab } from './BudgetTab';
import { ChangelogModal } from './ChangelogModal';
import { HealthTab } from './HealthTab';
import { OverviewTab } from './OverviewTab';
import { RulesTab } from './RulesTab';
import { SettingsTab } from './SettingsTab';
import { TransactionsTab } from './TransactionsTab';
import { UserAvatar } from './UserAvatar';

type NavTab =
  | 'overview'
  | 'budget'
  | 'transactions'
  | 'banking'
  | 'rules'
  | 'health'
  | 'settings'
  | 'admin';

const NAV_ITEMS: {
  id: NavTab;
  label: string;
  icon: typeof LayoutDashboard;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'budget', label: 'Budget', icon: PieChart },
  { id: 'transactions', label: 'Transactions', icon: ArrowLeftRight },
  { id: 'banking', label: 'Banking', icon: Landmark },
  { id: 'rules', label: 'Categories & Rules', icon: Tags },
  { id: 'health', label: 'Health', icon: HeartPulse },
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
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const userMenuRef = useRef<HTMLDivElement>(null);

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });

  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: api.getHealth,
    staleTime: 300_000,
    retry: 1,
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

  useEffect(() => {
    if (!userMenuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (
        userMenuRef.current &&
        !userMenuRef.current.contains(event.target as Node)
      ) {
        setUserMenuOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setUserMenuOpen(false);
    }
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [userMenuOpen]);

  const logoutMutation = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      if (typeof window !== 'undefined' && 'caches' in window) {
        void window.caches.delete('openflow-api-read-v1');
      }
      onSignedOut();
    },
  });

  const appVersion = healthQuery.data?.version ?? '0.2.0';

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className="flex items-center gap-2.5 text-left transition hover:opacity-90"
            >
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <Wallet className="h-4 w-4" />
              </div>
              <span className="text-base font-semibold tracking-tight text-slate-50">
                OpenFlow
              </span>
            </button>

            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-1 md:flex"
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

          <div className="flex items-center gap-2.5">
            {/* User Account Menu */}
            <div className="relative" ref={userMenuRef}>
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                className="inline-flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 py-1 pr-2.5 pl-1.5 text-xs transition hover:border-slate-700 hover:bg-slate-900"
              >
                <UserAvatar
                  name={user.display_name}
                  avatarUrl={user.avatar_url}
                  size="sm"
                />
                <span className="hidden max-w-32 truncate font-medium text-slate-200 sm:inline">
                  {user.display_name}
                </span>
                <span className="hidden rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 sm:inline">
                  {user.base_currency}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    userMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="animate-dropdown-enter absolute right-0 mt-2 w-64 origin-top-right overflow-hidden rounded-xl border border-slate-800 bg-slate-900 shadow-2xl"
                >
                  <div className="border-b border-slate-800 px-4 py-3">
                    <div className="flex items-center gap-2.5">
                      <UserAvatar
                        name={user.display_name}
                        avatarUrl={user.avatar_url}
                        size="md"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-slate-100">
                            {user.display_name}
                          </span>
                          {user.is_admin && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                              Admin
                            </span>
                          )}
                        </div>
                        <p className="truncate text-xs text-slate-400">
                          {user.email}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="p-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActiveTab('settings');
                        setUserMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                        activeTab === 'settings'
                          ? 'bg-slate-800 text-slate-50'
                          : 'text-slate-300 hover:bg-slate-800/70 hover:text-slate-100'
                      }`}
                    >
                      <Settings className="h-4 w-4 text-slate-400" />
                      <span>Settings</span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setChangelogOpen(true);
                        setUserMenuOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-300 transition hover:bg-slate-800/70 hover:text-slate-100"
                    >
                      <span className="flex items-center gap-2.5">
                        <History className="h-4 w-4 text-slate-400" />
                        <span>What&apos;s New</span>
                      </span>
                      <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        v{appVersion}
                      </span>
                    </button>

                    {user.is_admin && (
                      <>
                        <div className="my-1.5 border-t border-slate-800" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActiveTab('admin');
                            setUserMenuOpen(false);
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium transition ${
                            activeTab === 'admin'
                              ? 'bg-amber-500/15 text-amber-200'
                              : 'text-amber-300/90 hover:bg-amber-500/10 hover:text-amber-200'
                          }`}
                        >
                          <Shield className="h-4 w-4 text-amber-400" />
                          <span>Admin Console</span>
                        </button>
                      </>
                    )}

                    <div className="my-1.5 border-t border-slate-800" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setUserMenuOpen(false);
                        logoutMutation.mutate();
                      }}
                      disabled={logoutMutation.isPending}
                      className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-rose-300 transition hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-60"
                    >
                      {logoutMutation.isPending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <LogOut className="h-4 w-4" />
                      )}
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile navigation */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-800/70 px-4 py-2 md:hidden">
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

      <main className="mx-auto w-full max-w-7xl flex-1 px-5 py-7 sm:px-8 sm:py-10">
        <div key={activeTab} className="animate-tab-enter">
        {activeTab === 'overview' && (
          <OverviewTab
            user={user}
            onNavigateToBudget={() => setActiveTab('budget')}
            onNavigateToTransactions={() => setActiveTab('transactions')}
            onNavigateToBanking={() => setActiveTab('banking')}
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
        {activeTab === 'health' && <HealthTab />}
        {activeTab === 'settings' && (
          <SettingsTab
            user={user}
            onSignedOut={() => {
              if (typeof window !== 'undefined' && 'caches' in window) {
                void window.caches.delete('openflow-api-read-v1');
              }
              onSignedOut();
            }}
          />
        )}
        {activeTab === 'admin' && user.is_admin && (
          <AdminTab currentUserEmail={user.email} />
        )}
        </div>
      </main>

      <footer className="border-t border-slate-900 bg-slate-950/80 px-5 py-5 sm:px-8">
        <div className="mx-auto flex max-w-7xl items-center justify-between text-xs text-slate-500">
          <span>OpenFlow Personal Finance</span>
          <button
            type="button"
            onClick={() => setChangelogOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-slate-400 transition hover:bg-slate-900 hover:text-emerald-300"
          >
            <History className="h-3 w-3" />
            <span>v{appVersion}</span>
          </button>
        </div>
      </footer>

      {changelogOpen && (
        <ChangelogModal onClose={() => setChangelogOpen(false)} />
      )}
    </div>
  );
}

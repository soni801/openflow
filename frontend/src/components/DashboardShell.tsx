import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  Bug,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Eye,
  FileText,
  HeartPulse,
  History,
  Landmark,
  LayoutDashboard,
  Loader2,
  LogOut,
  Mail,
  Pencil,
  PieChart,
  Settings,
  Shield,
  ShieldCheck,
  Tags,
  Users,
  Wallet,
  WifiOff,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  type AuthUserResponse,
  api,
  getActiveWorkspaceOwnerId,
  setActiveWorkspaceOwnerId,
} from '../lib/api';
import { AdminTab } from './AdminTab';
import { type BankingBanner, BankingTab } from './BankingTab';
import { BudgetTab } from './BudgetTab';
import { ChangelogModal } from './ChangelogModal';
import { HealthTab } from './HealthTab';
import { OverviewTab } from './OverviewTab';
import { navigateToPrivacy } from './PrivacyPolicy';
import { RulesTab } from './RulesTab';
import { navigateToTerms } from './TermsOfService';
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

const WORKSPACE_QUERY_KEYS = [
  'accounts',
  'transactions',
  'transaction-detail',
  'budget',
  'categories',
  'categorization-rules',
  'recurring-items',
  'bank-connections',
  'sync-runs',
  'analytics',
  'audit-logs',
] as const;

/** Drops cached data from the previous workspace, so it is never shown under the new one. */
function resetWorkspaceQueries(queryClient: QueryClient) {
  for (const key of WORKSPACE_QUERY_KEYS) {
    void queryClient.resetQueries({ queryKey: [key] });
  }
}

// Only fixed messages are shown: the code comes from the URL, so free text would let a
// crafted link make the app display arbitrary content.
const BANK_ERROR_MESSAGES: Record<string, string> = {
  signin_required: 'Please sign in to OpenFlow before completing bank authorization.',
  provider_rejected: 'The bank authorization was cancelled or rejected. Please try again.',
  missing_params: 'The bank did not return an authorization code. Please try again.',
  state_expired: 'The bank authorization expired. Please start again.',
  state_mismatch: 'This bank authorization belongs to a different OpenFlow account.',
  failed: 'Failed to complete bank authorization. Please try again.',
};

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
    banner = {
      type: 'error',
      message: BANK_ERROR_MESSAGES[bankError] ?? BANK_ERROR_MESSAGES.failed,
    };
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
  const queryClient = useQueryClient();
  const [initialRoute] = useState(parseInitialBankingRoute);
  const [activeTab, setActiveTab] = useState<NavTab>(initialRoute.tab);
  const [bankingBanner, setBankingBanner] = useState<BankingBanner | null>(
    initialRoute.banner,
  );
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [workspaceOwnerId, setWorkspaceOwnerId] = useState<string | null>(() =>
    getActiveWorkspaceOwnerId(),
  );
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  const userMenuRef = useRef<HTMLDivElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);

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

  const sharesQuery = useQuery({
    queryKey: ['shares'],
    queryFn: api.listShares,
    staleTime: 60_000,
  });

  const sharedWithMe = sharesQuery.data?.shared_with_me ?? [];

  const activeShare = useMemo(
    () =>
      workspaceOwnerId
        ? sharedWithMe.find((s) => s.owner_user_id === workspaceOwnerId) ?? null
        : null,
    [sharedWithMe, workspaceOwnerId],
  );

  // Reset if a shared workspace was revoked or no longer exists once shares have loaded
  useEffect(() => {
    if (
      workspaceOwnerId &&
      sharesQuery.isSuccess &&
      !sharedWithMe.some((s) => s.owner_user_id === workspaceOwnerId)
    ) {
      setActiveWorkspaceOwnerId(null);
      setWorkspaceOwnerId(null);
      resetWorkspaceQueries(queryClient);
    }
  }, [workspaceOwnerId, sharesQuery.isSuccess, sharedWithMe, queryClient]);

  useEffect(() => {
    if (activeTab === 'admin' && !user.is_admin) {
      setActiveTab('overview');
    }
  }, [activeTab, user.is_admin]);

  const effectiveTab: NavTab =
    activeTab === 'admin' && !user.is_admin ? 'overview' : activeTab;

  const isOwner = workspaceOwnerId === null;
  // Until the share is loaded there is no telling whose data this is or what the user may change
  const isWorkspaceUnresolved = !isOwner && !activeShare;
  const canWrite = isOwner || activeShare?.permission === 'write';
  const effectiveUser = useMemo<AuthUserResponse>(
    () =>
      activeShare
        ? {
            ...user,
            display_name: activeShare.owner_display_name,
            email: activeShare.owner_email,
            base_currency: activeShare.owner_base_currency,
            avatar_url: activeShare.owner_avatar_url,
          }
        : user,
    [activeShare, user],
  );

  function switchWorkspace(nextOwnerId: string | null) {
    setActiveWorkspaceOwnerId(nextOwnerId);
    setWorkspaceOwnerId(nextOwnerId);
    setWorkspaceMenuOpen(false);
    if (nextOwnerId && (activeTab === 'settings' || activeTab === 'admin')) {
      setActiveTab('overview');
    }
    resetWorkspaceQueries(queryClient);
  }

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
    if (!userMenuOpen && !workspaceMenuOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (
        userMenuOpen &&
        userMenuRef.current &&
        !userMenuRef.current.contains(event.target as Node)
      ) {
        setUserMenuOpen(false);
      }
      if (
        workspaceMenuOpen &&
        workspaceMenuRef.current &&
        !workspaceMenuRef.current.contains(event.target as Node)
      ) {
        setWorkspaceMenuOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setUserMenuOpen(false);
        setWorkspaceMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [userMenuOpen, workspaceMenuOpen]);

  const logoutMutation = useMutation({
    // Fail right away when offline instead of waiting silently for a connection
    networkMode: 'always',
    mutationFn: async () => {
      try {
        await api.logout();
      } catch (error) {
        // The session is already gone, so the user is signed out
        if (error instanceof ApiError && error.status === 401) return;
        throw error;
      }
    },
    onSuccess: () => {
      setActiveWorkspaceOwnerId(null);
      if (typeof window !== 'undefined' && 'caches' in window) {
        void window.caches.delete('openflow-api-read-v1');
      }
      onSignedOut();
    },
  });

  const externalPrivacyUrl =
    authConfigQuery.data?.privacy_policy_url?.trim() || null;
  const externalTermsUrl = authConfigQuery.data?.terms_url?.trim() || null;

  const appVersion = healthQuery.data?.version ?? '0.4.2';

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
              className="hidden items-center gap-1 lg:flex"
            >
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    effectiveTab === id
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
            {/* Workspace Switcher (visible when other users share workspaces with you) */}
            {sharedWithMe.length > 0 && (
              <div className="relative" ref={workspaceMenuRef}>
                <button
                  type="button"
                  onClick={() => setWorkspaceMenuOpen((prev) => !prev)}
                  aria-expanded={workspaceMenuOpen}
                  aria-haspopup="menu"
                  className={`inline-flex h-10 items-center gap-2 rounded-xl border py-1 pr-2.5 pl-1.5 text-xs transition ${
                    activeShare
                      ? 'border-sky-500/40 bg-sky-500/10 text-sky-100 hover:bg-sky-500/15'
                      : 'border-slate-800 bg-slate-900/90 text-slate-200 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  {activeShare ? (
                    <UserAvatar
                      name={activeShare.owner_display_name}
                      avatarUrl={activeShare.owner_avatar_url}
                      size="sm"
                    />
                  ) : (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-sky-500/30 bg-sky-500/15 text-sky-300">
                      <Users className="h-3.5 w-3.5" />
                    </span>
                  )}
                  <span className="hidden max-w-28 truncate font-medium sm:inline">
                    {activeShare
                      ? activeShare.owner_display_name
                      : isOwner
                        ? 'My Finances'
                        : 'Shared workspace'}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                      workspaceMenuOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {workspaceMenuOpen && (
                  <div
                    role="menu"
                    className="animate-dropdown-enter absolute right-0 mt-2 w-72 origin-top-right overflow-hidden rounded-xl border border-slate-800 bg-slate-900 p-1.5 shadow-2xl"
                  >
                    <div className="px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Switch Workspace
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => switchWorkspace(null)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                        isOwner
                          ? 'bg-emerald-500/15 text-emerald-200'
                          : 'text-slate-300 hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <UserAvatar
                          name={user.display_name}
                          avatarUrl={user.avatar_url}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-semibold">
                            {user.display_name}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            My Finances · Owner ({user.base_currency})
                          </div>
                        </div>
                      </div>
                      {isOwner && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                    </button>

                    <div className="my-1.5 border-t border-slate-800" />

                    {sharedWithMe.map((share) => {
                      const isSelected =
                        activeShare?.owner_user_id === share.owner_user_id;
                      return (
                        <button
                          key={share.id}
                          type="button"
                          role="menuitem"
                          onClick={() => switchWorkspace(share.owner_user_id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                            isSelected
                              ? 'bg-sky-500/15 text-sky-200'
                              : 'text-slate-300 hover:bg-slate-800/70'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <UserAvatar
                              name={share.owner_display_name}
                              avatarUrl={share.owner_avatar_url}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <div className="truncate font-semibold">
                                {share.owner_display_name}
                              </div>
                              <div className="flex items-center gap-1.5 text-[10px] text-slate-400">
                                <span>{share.owner_base_currency}</span>
                                <span>·</span>
                                <span
                                  className={
                                    share.permission === 'write'
                                      ? 'text-emerald-300'
                                      : 'text-amber-300'
                                  }
                                >
                                  {share.permission === 'write'
                                    ? 'Can modify'
                                    : 'Read-only'}
                                </span>
                              </div>
                            </div>
                          </div>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* User Account Menu */}
            <div className="relative" ref={userMenuRef}>
              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/90 py-1 pr-2.5 pl-1.5 text-xs transition hover:border-slate-700 hover:bg-slate-900"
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
                        if (!isOwner) {
                          switchWorkspace(null);
                        }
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
                            if (!isOwner) {
                              switchWorkspace(null);
                            }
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
        <div className="flex items-center justify-between gap-2 border-t border-slate-800/70 px-4 py-2 lg:hidden">
          <div className="flex items-center gap-1 overflow-x-auto">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium ${
                  effectiveTab === id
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

      {/* Shared Workspace Banner */}
      {activeShare && (
        <div
          role="status"
          className="border-b border-sky-500/30 bg-sky-500/10 px-5 py-2.5 text-xs text-sky-100 sm:px-8"
        >
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <UserAvatar
                name={activeShare.owner_display_name}
                avatarUrl={activeShare.owner_avatar_url}
                size="xs"
              />
              <span>
                Viewing{' '}
                <strong className="font-semibold text-white">
                  {activeShare.owner_display_name}
                </strong>
                &apos;s finances ({activeShare.owner_base_currency})
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                  activeShare.permission === 'write'
                    ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-200'
                    : 'border-amber-500/35 bg-amber-500/15 text-amber-200'
                }`}
              >
                {activeShare.permission === 'write' ? (
                  <>
                    <Pencil className="h-3 w-3" />
                    Can modify
                  </>
                ) : (
                  <>
                    <Eye className="h-3 w-3" />
                    Read-only
                  </>
                )}
              </span>
            </div>

            <button
              type="button"
              onClick={() => switchWorkspace(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-100 transition hover:bg-sky-500/25"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to my finances</span>
            </button>
          </div>
        </div>
      )}

      {!isOnline && (
        <div
          role="status"
          className="border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs text-amber-200 sm:px-8"
        >
          <div className="mx-auto flex max-w-7xl items-center gap-2">
            <WifiOff className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span>
              Offline mode: showing cached read-only data. Edits and sync
              require a connection.
            </span>
          </div>
        </div>
      )}

      {logoutMutation.isError && (
        <div
          role="alert"
          className="border-b border-rose-500/30 bg-rose-500/10 px-5 py-2.5 text-xs text-rose-200 sm:px-8"
        >
          <div className="mx-auto flex max-w-7xl items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            <span>
              Sign out failed and you are still signed in. Check your
              connection and try again.
            </span>
          </div>
        </div>
      )}

      {emailNotice && (
        <div
          role={emailNotice.variant === 'error' ? 'alert' : 'status'}
          className={`border-b px-5 py-2.5 text-xs sm:px-8 ${
            emailNotice.variant === 'error'
              ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
          }`}
        >
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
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
          className="border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs text-amber-200 sm:px-8"
        >
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2">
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
        {isWorkspaceUnresolved ? (
          <div
            role="status"
            className="flex flex-col items-center gap-4 py-16 text-center text-sm text-slate-300"
          >
            {sharesQuery.isError ? (
              <>
                <span>The shared workspace could not be loaded.</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void sharesQuery.refetch()}
                    disabled={sharesQuery.isFetching}
                    className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                  >
                    Try again
                  </button>
                  <button
                    type="button"
                    onClick={() => switchWorkspace(null)}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
                  >
                    Back to my finances
                  </button>
                </div>
              </>
            ) : (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-emerald-400" />
                <span>Loading shared workspace…</span>
              </>
            )}
          </div>
        ) : (
          <div
            key={`${effectiveTab}:${workspaceOwnerId ?? 'self'}`}
            className="animate-tab-enter"
          >
            {effectiveTab === 'overview' && (
              <OverviewTab
                user={effectiveUser}
                onNavigateToBudget={() => setActiveTab('budget')}
                onNavigateToTransactions={() => setActiveTab('transactions')}
                onNavigateToBanking={() => setActiveTab('banking')}
                onNavigateToHealth={() => setActiveTab('health')}
              />
            )}
            {effectiveTab === 'budget' && <BudgetTab canWrite={canWrite} />}
            {effectiveTab === 'banking' && (
              <BankingTab
                initialBanner={bankingBanner}
                onDismissInitialBanner={() => setBankingBanner(null)}
                canWrite={canWrite}
                isOwner={isOwner}
              />
            )}
            {effectiveTab === 'transactions' && (
              <TransactionsTab canWrite={canWrite} />
            )}
            {effectiveTab === 'rules' && <RulesTab canWrite={canWrite} />}
            {effectiveTab === 'health' && <HealthTab />}
            {effectiveTab === 'settings' && (
              <SettingsTab
                user={user}
                onSelectWorkspace={(ownerId) => {
                  switchWorkspace(ownerId);
                  setActiveTab('overview');
                }}
                onSignedOut={() => {
                  setActiveWorkspaceOwnerId(null);
                  if (typeof window !== 'undefined' && 'caches' in window) {
                    void window.caches.delete('openflow-api-read-v1');
                  }
                  onSignedOut();
                }}
              />
            )}
            {effectiveTab === 'admin' && user.is_admin && (
              <AdminTab currentUserEmail={user.email} />
            )}
          </div>
        )}
      </main>

      <footer className="border-t border-slate-900 bg-slate-950/80 px-5 py-5 sm:px-8">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 text-xs text-slate-500">
          <span>OpenFlow Personal Finance</span>
          <div className="flex flex-wrap items-center gap-2 sm:gap-3">
            <a
              href="https://github.com/soni801/openflow"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-900 hover:text-slate-200"
            >
              <Code2 className="h-3.5 w-3.5" />
              <span>GitHub</span>
            </a>
            <a
              href="https://github.com/soni801/openflow/issues/new"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-900 hover:text-rose-300"
            >
              <Bug className="h-3.5 w-3.5" />
              <span>Report a Bug</span>
            </a>
            <a
              href="/api/docs"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-900 hover:text-sky-300"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>API Docs</span>
            </a>
            <a
              href={externalPrivacyUrl ?? '/privacy'}
              onClick={externalPrivacyUrl ? undefined : navigateToPrivacy}
              {...(externalPrivacyUrl
                ? { target: '_blank', rel: 'noopener noreferrer' }
                : {})}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-900 hover:text-emerald-300"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Privacy Policy</span>
            </a>
            <a
              href={externalTermsUrl ?? '/terms'}
              onClick={externalTermsUrl ? undefined : navigateToTerms}
              {...(externalTermsUrl
                ? { target: '_blank', rel: 'noopener noreferrer' }
                : {})}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-slate-400 transition hover:bg-slate-900 hover:text-emerald-300"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Terms</span>
            </a>
            <button
              type="button"
              onClick={() => setChangelogOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-slate-400 transition hover:bg-slate-900 hover:text-emerald-300"
            >
              <History className="h-3 w-3" />
              <span>v{appVersion}</span>
            </button>
          </div>
        </div>
      </footer>

      <ChangelogModal
        open={changelogOpen}
        onClose={() => setChangelogOpen(false)}
      />
    </div>
  );
}

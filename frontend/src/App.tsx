import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Wallet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AuthView } from './components/AuthView';
import { DashboardShell } from './components/DashboardShell';
import { PrivacyPolicyPage } from './components/PrivacyPolicy';
import { TermsOfServicePage } from './components/TermsOfService';
import {
  ApiError,
  type AuthUserResponse,
  api,
  setActiveWorkspaceOwnerId,
} from './lib/api';
import { getErrorMessage } from './lib/format';

interface InitialEmailTokens {
  verifyToken: string | null;
  resetToken: string | null;
  inviteToken: string | null;
  emailChangeToken: string | null;
}

function readInitialEmailTokens(): InitialEmailTokens {
  if (typeof window === 'undefined') {
    return {
      verifyToken: null,
      resetToken: null,
      inviteToken: null,
      emailChangeToken: null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const verifyToken = params.get('verify_email');
  const resetToken = params.get('reset_password');
  const inviteToken = params.get('invite');
  const emailChangeToken = params.get('confirm_email_change');
  if (
    verifyToken !== null ||
    resetToken !== null ||
    inviteToken !== null ||
    emailChangeToken !== null
  ) {
    window.history.replaceState({}, '', window.location.pathname);
  }
  return {
    verifyToken: verifyToken?.trim() || null,
    resetToken: resetToken?.trim() || null,
    inviteToken: inviteToken?.trim() || null,
    emailChangeToken: emailChangeToken?.trim() || null,
  };
}

export function App() {
  const queryClient = useQueryClient();
  const [legalRoute, setLegalRoute] = useState<'privacy' | 'terms' | null>(
    () => {
      if (typeof window === 'undefined') return null;
      if (window.location.pathname === '/privacy') return 'privacy';
      if (window.location.pathname === '/terms') return 'terms';
      return null;
    },
  );
  const [initialTokens] = useState<InitialEmailTokens>(readInitialEmailTokens);
  const [verifyToken, setVerifyToken] = useState<string | null>(
    initialTokens.verifyToken,
  );
  const [resetToken, setResetToken] = useState<string | null>(
    initialTokens.resetToken,
  );
  const [inviteToken, setInviteToken] = useState<string | null>(
    initialTokens.inviteToken,
  );
  const [emailChangeToken, setEmailChangeToken] = useState<string | null>(
    initialTokens.emailChangeToken,
  );
  const [emailNotice, setEmailNotice] = useState<{
    variant: 'success' | 'error';
    message: string;
  } | null>(null);
  const verifiedTokenRef = useRef<string | null>(null);
  const emailChangeTokenRef = useRef<string | null>(null);

  useEffect(() => {
    function handlePopState() {
      if (window.location.pathname === '/privacy') setLegalRoute('privacy');
      else if (window.location.pathname === '/terms') setLegalRoute('terms');
      else setLegalRoute(null);
    }
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  function navigateHome() {
    window.history.pushState({}, '', '/');
    setLegalRoute(null);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  const meQuery = useQuery({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      try {
        return await api.getMe();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          return null;
        }
        throw error;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  const user = meQuery.data;

  // The session can also end without Sign Out, so never leave data behind for the next user
  const isSignedOut = user === null;
  useEffect(() => {
    if (!isSignedOut) return;
    setActiveWorkspaceOwnerId(null);
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'auth',
    });
  }, [isSignedOut, queryClient]);

  useEffect(() => {
    if (!user || !verifyToken) return;
    if (verifiedTokenRef.current === verifyToken) return;
    verifiedTokenRef.current = verifyToken;

    let cancelled = false;
    void api
      .verifyEmail({ token: verifyToken })
      .then((res) => {
        if (cancelled) return;
        setEmailNotice({
          variant: 'success',
          message: `Email address ${res.email} has been verified.`,
        });
        setVerifyToken(null);
        void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
        void queryClient.invalidateQueries({ queryKey: ['security', 'status'] });
      })
      .catch((error) => {
        if (cancelled) return;
        setEmailNotice({
          variant: 'error',
          message: getErrorMessage(error),
        });
        setVerifyToken(null);
      });

    return () => {
      cancelled = true;
    };
  }, [user, verifyToken, queryClient]);

  useEffect(() => {
    if (!user || !inviteToken) return;
    setEmailNotice({
      variant: 'error',
      message: `You opened an invitation link while already signed in as ${user.email}. Sign out first to accept an invitation.`,
    });
    setInviteToken(null);
  }, [user, inviteToken]);

  useEffect(() => {
    if (!user || !emailChangeToken) return;
    if (emailChangeTokenRef.current === emailChangeToken) return;
    emailChangeTokenRef.current = emailChangeToken;

    let cancelled = false;
    void api
      .confirmEmailChange({ token: emailChangeToken })
      .then((res) => {
        if (cancelled) return;
        setEmailNotice({
          variant: 'success',
          message: res.message,
        });
        setEmailChangeToken(null);
        void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
      })
      .catch((error) => {
        if (cancelled) return;
        setEmailNotice({
          variant: 'error',
          message: getErrorMessage(error),
        });
        setEmailChangeToken(null);
      });

    return () => {
      cancelled = true;
    };
  }, [user, emailChangeToken, queryClient]);

  function handleAuthenticated(authenticatedUser: AuthUserResponse) {
    queryClient.setQueryData(['auth', 'me'], authenticatedUser);
    void queryClient.invalidateQueries({ queryKey: ['auth', 'config'] });
  }

  function handleSignedOut() {
    queryClient.setQueryData(['auth', 'me'], null);
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'auth',
    });
    void queryClient.invalidateQueries({ queryKey: ['auth', 'config'] });
  }

  if (legalRoute === 'privacy') {
    return <PrivacyPolicyPage onBack={navigateHome} />;
  }

  if (legalRoute === 'terms') {
    return <TermsOfServicePage onBack={navigateHome} />;
  }

  if (meQuery.isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-950 text-slate-400">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
          <Wallet className="h-5 w-5" />
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading OpenFlow…</span>
        </div>
      </div>
    );
  }

  if (resetToken) {
    return (
      <AuthView
        initialResetToken={resetToken}
        onResetComplete={() => {
          setResetToken(null);
          queryClient.setQueryData(['auth', 'me'], null);
        }}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  if (!user) {
    return (
      <AuthView
        initialVerifyToken={verifyToken}
        onVerifyHandled={() => setVerifyToken(null)}
        initialInviteToken={inviteToken}
        onInviteHandled={() => setInviteToken(null)}
        initialEmailChangeToken={emailChangeToken}
        onEmailChangeHandled={() => setEmailChangeToken(null)}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <DashboardShell
      user={user}
      emailNotice={emailNotice}
      onDismissEmailNotice={() => setEmailNotice(null)}
      onSignedOut={handleSignedOut}
    />
  );
}

export default App;

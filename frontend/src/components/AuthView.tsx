import { useMutation, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  KeyRound,
  Loader2,
  Mail,
  ShieldCheck,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  type AuthUserResponse,
  type InvitationPreviewResponse,
  api,
} from '../lib/api';
import { navigateToPrivacy } from './PrivacyPolicy';
import {
  DEFAULT_PASSWORD_POLICY,
  evaluatePassword,
  PasswordRequirements,
} from './PasswordRequirements';
import { navigateToTerms } from './TermsOfService';

type AuthMode =
  | 'signin'
  | 'register'
  | 'verify-pending'
  | 'forgot-password'
  | 'reset-password'
  | 'verify-token'
  | 'accept-invite';

const TOTP_REQUIRED_ERROR_TYPE = 'https://openflow.local/errors/totp-required';
const EMAIL_NOT_VERIFIED_ERROR_TYPE =
  'https://openflow.local/errors/email-not-verified';

const CURRENCY_OPTIONS = [
  { code: 'NOK', label: 'NOK — Norwegian Krone' },
  { code: 'EUR', label: 'EUR — Euro' },
  { code: 'USD', label: 'USD — US Dollar' },
  { code: 'SEK', label: 'SEK — Swedish Krona' },
  { code: 'DKK', label: 'DKK — Danish Krone' },
  { code: 'GBP', label: 'GBP — British Pound' },
  { code: 'CHF', label: 'CHF — Swiss Franc' },
] as const;

interface AuthViewProps {
  onAuthenticated: (user: AuthUserResponse) => void;
  initialVerifyToken?: string | null;
  onVerifyHandled?: () => void;
  initialResetToken?: string | null;
  onResetComplete?: () => void;
  initialInviteToken?: string | null;
  onInviteHandled?: () => void;
  initialEmailChangeToken?: string | null;
  onEmailChangeHandled?: () => void;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.detail;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'An unexpected error occurred. Please try again.';
}

export function AuthView({
  onAuthenticated,
  initialVerifyToken,
  onVerifyHandled,
  initialResetToken,
  onResetComplete,
  initialInviteToken,
  onInviteHandled,
  initialEmailChangeToken,
  onEmailChangeHandled,
}: AuthViewProps) {
  const [mode, setMode] = useState<AuthMode>(() => {
    if (initialResetToken) return 'reset-password';
    if (initialInviteToken) return 'accept-invite';
    if (initialVerifyToken) return 'verify-token';
    return 'signin';
  });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmResetPassword, setConfirmResetPassword] = useState('');
  const [confirmInvitePassword, setConfirmInvitePassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [baseCurrency, setBaseCurrency] = useState('NOK');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [requiresTotp, setRequiresTotp] = useState(false);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [pendingEmail, setPendingEmail] = useState('');
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [invitePreview, setInvitePreview] =
    useState<InvitationPreviewResponse | null>(null);
  const [inviteLoading, setInviteLoading] = useState(Boolean(initialInviteToken));
  const [clientError, setClientError] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const verifyProcessedRef = useRef<string | null>(null);
  const inviteProcessedRef = useRef<string | null>(null);
  const emailChangeProcessedRef = useRef<string | null>(null);

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });
  const externalPrivacyUrl =
    authConfigQuery.data?.privacy_policy_url?.trim() || null;
  const externalTermsUrl = authConfigQuery.data?.terms_url?.trim() || null;

  useEffect(() => {
    if (!initialVerifyToken) return;
    if (verifyProcessedRef.current === initialVerifyToken) return;
    verifyProcessedRef.current = initialVerifyToken;

    let cancelled = false;
    void api
      .verifyEmail({ token: initialVerifyToken })
      .then((res) => {
        if (cancelled) return;
        setEmail(res.email);
        setInfoMessage(
          `Email verified (${res.email})! You can now sign in.`,
        );
        setClientError(null);
        setMode('signin');
        onVerifyHandled?.();
      })
      .catch((error) => {
        if (cancelled) return;
        setClientError(getErrorMessage(error));
        setMode('signin');
        onVerifyHandled?.();
      });

    return () => {
      cancelled = true;
    };
  }, [initialVerifyToken, onVerifyHandled]);

  useEffect(() => {
    if (!initialEmailChangeToken) return;
    if (emailChangeProcessedRef.current === initialEmailChangeToken) return;
    emailChangeProcessedRef.current = initialEmailChangeToken;

    let cancelled = false;
    void api
      .confirmEmailChange({ token: initialEmailChangeToken })
      .then((res) => {
        if (cancelled) return;
        setEmail(res.email);
        setInfoMessage(
          `Email address updated to ${res.email} — sign in with your new email address.`,
        );
        setClientError(null);
        setMode('signin');
        onEmailChangeHandled?.();
      })
      .catch((error) => {
        if (cancelled) return;
        setClientError(getErrorMessage(error));
        setMode('signin');
        onEmailChangeHandled?.();
      });

    return () => {
      cancelled = true;
    };
  }, [initialEmailChangeToken, onEmailChangeHandled]);

  useEffect(() => {
    if (!initialInviteToken) return;
    if (inviteProcessedRef.current === initialInviteToken) return;
    inviteProcessedRef.current = initialInviteToken;

    let cancelled = false;
    setInviteLoading(true);
    void api
      .validateInvitation(initialInviteToken)
      .then((preview) => {
        if (cancelled) return;
        setInvitePreview(preview);
        setInviteLoading(false);
        setClientError(null);
      })
      .catch((error) => {
        if (cancelled) return;
        setInviteLoading(false);
        setClientError(getErrorMessage(error));
        setMode('signin');
        onInviteHandled?.();
      });

    return () => {
      cancelled = true;
    };
  }, [initialInviteToken, onInviteHandled]);

  const loginMutation = useMutation({
    mutationFn: api.login,
    onSuccess: (user) => {
      setPassword('');
      setTotpCode('');
      setRecoveryCode('');
      setRequiresTotp(false);
      setUseRecoveryCode(false);
      setNeedsEmailVerification(false);
      onAuthenticated(user);
    },
    onError: (error, variables) => {
      if (
        !variables.totp_code &&
        !variables.recovery_code &&
        error instanceof ApiError &&
        error.type === TOTP_REQUIRED_ERROR_TYPE
      ) {
        setRequiresTotp(true);
        setUseRecoveryCode(false);
        setNeedsEmailVerification(false);
        setClientError(null);
        loginMutation.reset();
        return;
      }
      if (
        error instanceof ApiError &&
        error.type === EMAIL_NOT_VERIFIED_ERROR_TYPE
      ) {
        setNeedsEmailVerification(true);
        return;
      }
      setNeedsEmailVerification(false);
    },
  });

  const registerMutation = useMutation({
    mutationFn: api.register,
    onSuccess: (user) => {
      if (user.verification_required) {
        setPendingEmail(user.email);
        setPassword('');
        setClientError(null);
        setInfoMessage(
          `We sent a verification link to ${user.email}. Please check your inbox before signing in.`,
        );
        setMode('verify-pending');
        return;
      }
      onAuthenticated(user);
    },
  });

  const resendMutation = useMutation({
    mutationFn: api.resendVerification,
    onSuccess: (res) => {
      setClientError(null);
      setInfoMessage(res.message);
    },
    onError: (error) => {
      setClientError(getErrorMessage(error));
    },
  });

  const forgotPasswordMutation = useMutation({
    mutationFn: api.forgotPassword,
    onSuccess: (res) => {
      setClientError(null);
      setInfoMessage(res.message);
    },
    onError: (error) => {
      setClientError(getErrorMessage(error));
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: api.resetPassword,
    onSuccess: (res) => {
      setPassword('');
      setConfirmResetPassword('');
      setClientError(null);
      setInfoMessage(res.message);
      setMode('signin');
      onResetComplete?.();
    },
    onError: (error) => {
      setClientError(getErrorMessage(error));
    },
  });

  const acceptInvitationMutation = useMutation({
    mutationFn: api.acceptInvitation,
    onSuccess: (user) => {
      setPassword('');
      setConfirmInvitePassword('');
      setInvitePreview(null);
      onInviteHandled?.();
      onAuthenticated(user);
    },
    onError: (error) => {
      setClientError(getErrorMessage(error));
    },
  });

  const isPending =
    loginMutation.isPending ||
    registerMutation.isPending ||
    resendMutation.isPending ||
    forgotPasswordMutation.isPending ||
    resetPasswordMutation.isPending ||
    acceptInvitationMutation.isPending;

  const activeError =
    clientError ??
    (mode === 'signin' && loginMutation.error
      ? getErrorMessage(loginMutation.error)
      : mode === 'register' && registerMutation.error
        ? getErrorMessage(registerMutation.error)
        : null);

  function resetTransientState() {
    setRequiresTotp(false);
    setUseRecoveryCode(false);
    setTotpCode('');
    setRecoveryCode('');
    setNeedsEmailVerification(false);
    setClientError(null);
    setInfoMessage(null);
    loginMutation.reset();
    registerMutation.reset();
    resendMutation.reset();
    forgotPasswordMutation.reset();
    resetPasswordMutation.reset();
    acceptInvitationMutation.reset();
  }

  function switchMode(nextMode: AuthMode) {
    setMode(nextMode);
    resetTransientState();
  }

  function handleBackToSignIn() {
    setMode('signin');
    resetTransientState();
  }

  function toggleRecoveryMode() {
    setUseRecoveryCode((prev) => !prev);
    setClientError(null);
    loginMutation.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setClientError(null);
    setInfoMessage(null);

    if (mode === 'forgot-password') {
      const trimmedEmail = email.trim();
      if (!trimmedEmail) {
        setClientError('Please enter your email address.');
        return;
      }
      forgotPasswordMutation.mutate({ email: trimmedEmail });
      return;
    }

    if (mode === 'reset-password') {
      if (!initialResetToken) {
        setClientError('Password reset link is missing or invalid.');
        return;
      }
      const resetEval = evaluatePassword(password, passwordPolicy);
      if (!resetEval.valid) {
        setClientError(resetEval.error ?? 'Password does not meet requirements.');
        return;
      }
      if (password !== confirmResetPassword) {
        setClientError('Passwords do not match.');
        return;
      }
      resetPasswordMutation.mutate({
        token: initialResetToken,
        new_password: password,
      });
      return;
    }

    if (mode === 'accept-invite') {
      if (!initialInviteToken || !invitePreview) {
        setClientError('Invitation link is missing or invalid.');
        return;
      }
      const trimmedInviteName = displayName.trim();
      if (!trimmedInviteName) {
        setClientError('Please enter a display name.');
        return;
      }
      const inviteEval = evaluatePassword(password, passwordPolicy);
      if (!inviteEval.valid) {
        setClientError(
          inviteEval.error ?? 'Password does not meet requirements.',
        );
        return;
      }
      if (password !== confirmInvitePassword) {
        setClientError('Passwords do not match.');
        return;
      }
      if (!acceptedTerms) {
        setClientError(
          'Please confirm that you are at least 18 years old and agree to the Terms of Service.',
        );
        return;
      }
      acceptInvitationMutation.mutate({
        token: initialInviteToken,
        display_name: trimmedInviteName,
        password,
        base_currency: baseCurrency,
      });
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setClientError('Please enter your email address.');
      return;
    }

    if (mode === 'signin') {
      if (!password) {
        setClientError('Please enter your password.');
        return;
      }

      if (requiresTotp) {
        if (useRecoveryCode) {
          const trimmedRecovery = recoveryCode.trim();
          if (!trimmedRecovery) {
            setClientError('Please enter a recovery code.');
            return;
          }
          loginMutation.mutate({
            email: trimmedEmail,
            password,
            recovery_code: trimmedRecovery,
          });
          return;
        }

        const trimmedTotp = totpCode.trim();
        if (!/^\d{6}$/.test(trimmedTotp)) {
          setClientError('Please enter the 6-digit code from your authenticator app.');
          return;
        }
        loginMutation.mutate({
          email: trimmedEmail,
          password,
          totp_code: trimmedTotp,
        });
        return;
      }

      loginMutation.mutate({ email: trimmedEmail, password });
      return;
    }

    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setClientError('Please enter a display name.');
      return;
    }

    const registerEval = evaluatePassword(password, passwordPolicy);
    if (!registerEval.valid) {
      setClientError(
        registerEval.error ?? 'Password does not meet requirements.',
      );
      return;
    }

    if (!acceptedTerms) {
      setClientError(
        'Please confirm that you are at least 18 years old and agree to the Terms of Service.',
      );
      return;
    }

    registerMutation.mutate({
      email: trimmedEmail,
      password,
      display_name: trimmedName,
      base_currency: baseCurrency,
    });
  }

  const emailEnabled = authConfigQuery.data?.email_enabled ?? false;
  const allowRegistration = authConfigQuery.data?.allow_registration ?? true;
  const passwordPolicy =
    authConfigQuery.data?.password_policy ?? DEFAULT_PASSWORD_POLICY;
  const minPasswordLen = passwordPolicy.min_length;
  const showModeTabs =
    !requiresTotp &&
    allowRegistration &&
    (mode === 'signin' || mode === 'register');

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-12">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-emerald-500/10 blur-3xl" />
      </div>

      <div className="relative w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 shadow-lg shadow-emerald-950/50">
            <Wallet className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-50">
            OpenFlow
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Self-hosted personal budgeting &amp; Open Banking
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl shadow-black/40 backdrop-blur-sm sm:p-8">
          {showModeTabs && (
            <div
              className="mb-6 grid grid-cols-2 rounded-lg border border-slate-800 bg-slate-950/70 p-1"
              role="tablist"
              aria-label="Authentication mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signin'}
                onClick={() => switchMode('signin')}
                className={`rounded-md px-3 py-2 text-sm font-medium transition ${
                  mode === 'signin'
                    ? 'bg-slate-800 text-slate-50 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'register'}
                onClick={() => switchMode('register')}
                className={`rounded-md px-3 py-2 text-sm font-medium transition ${
                  mode === 'register'
                    ? 'bg-slate-800 text-slate-50 shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {requiresTotp && (
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-50">
                  Two-Factor Verification
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  {useRecoveryCode
                    ? 'Enter one of your one-time recovery codes for '
                    : 'Enter the 6-digit code from your authenticator app for '}
                  <span className="font-medium text-slate-200">
                    {email.trim()}
                  </span>
                </p>
              </div>
            </div>
          )}

          {mode === 'forgot-password' && (
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <Mail className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-50">
                  Reset Password
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Enter your email address and we will send you a password reset
                  link.
                </p>
              </div>
            </div>
          )}

          {mode === 'reset-password' && (
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-50">
                  Choose New Password
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Setting a new password signs out all active sessions.
                </p>
              </div>
            </div>
          )}

          {mode === 'verify-token' && (
            <div className="flex items-center justify-center gap-2.5 py-8 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Verifying your email address…</span>
            </div>
          )}

          {mode === 'accept-invite' && inviteLoading && (
            <div className="flex items-center justify-center gap-2.5 py-8 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              <span>Validating your invitation…</span>
            </div>
          )}

          {mode === 'accept-invite' && !inviteLoading && invitePreview && (
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <UserPlus className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-50">
                  You&apos;re Invited
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  <span className="font-medium text-slate-200">
                    {invitePreview.invited_by_name}
                  </span>{' '}
                  invited you to join OpenFlow.
                </p>
              </div>
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="mb-5 flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-3 text-sm text-emerald-200"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{infoMessage}</span>
            </div>
          )}

          {activeError && (
            <div
              role="alert"
              className="mb-5 space-y-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-3 text-sm text-rose-200"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{activeError}</span>
              </div>
              {needsEmailVerification && email.trim() && (
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    resendMutation.mutate({ email: email.trim() })
                  }
                  className="inline-flex items-center gap-1.5 rounded-md border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-100 transition hover:bg-rose-500/30 disabled:opacity-60"
                >
                  <Mail className="h-3.5 w-3.5" />
                  <span>Resend verification email</span>
                </button>
              )}
            </div>
          )}

          {mode === 'verify-pending' && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                  <Mail className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-slate-50">
                    Check your inbox
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Open the verification link sent to{' '}
                    <span className="font-medium text-slate-200">
                      {pendingEmail}
                    </span>{' '}
                    before signing in.
                  </p>
                </div>
              </div>

              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={isPending || !pendingEmail}
                  onClick={() => resendMutation.mutate({ email: pendingEmail })}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm font-medium text-slate-100 transition hover:bg-slate-700 disabled:opacity-60"
                >
                  {resendMutation.isPending ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Sending…</span>
                    </>
                  ) : (
                    <>
                      <Mail className="h-4 w-4" />
                      <span>Resend verification email</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleBackToSignIn}
                  className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  <span>Back to Sign In</span>
                </button>
              </div>
            </div>
          )}

          {mode !== 'verify-pending' &&
            mode !== 'verify-token' &&
            !(mode === 'accept-invite' && (inviteLoading || !invitePreview)) && (
            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              {requiresTotp ? (
                <>
                  {useRecoveryCode ? (
                    <div>
                      <label
                        htmlFor="auth-recovery-code"
                        className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Recovery Code
                      </label>
                      <input
                        id="auth-recovery-code"
                        type="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        autoFocus
                        required
                        value={recoveryCode}
                        onChange={(e) => setRecoveryCode(e.target.value)}
                        placeholder="XXXX-XXXX"
                        disabled={isPending}
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm tracking-wider text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                      />
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="auth-totp-code"
                        className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Authenticator Code
                      </label>
                      <input
                        id="auth-totp-code"
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        autoFocus
                        maxLength={6}
                        required
                        value={totpCode}
                        onChange={(e) =>
                          setTotpCode(
                            e.target.value.replace(/\D/g, '').slice(0, 6),
                          )
                        }
                        placeholder="123456"
                        disabled={isPending}
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-center font-mono text-lg tracking-[0.35em] text-slate-100 placeholder:tracking-normal placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                      />
                    </div>
                  )}

                  {mode === 'register' && (
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
                      <input
                        type="checkbox"
                        checked={acceptedTerms}
                        onChange={(e) => setAcceptedTerms(e.target.checked)}
                        disabled={isPending}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-500"
                      />
                      <span>
                        I confirm that I am at least 18 years old and agree to
                        the{' '}
                        <a
                          href={externalTermsUrl ?? '/terms'}
                          onClick={
                            externalTermsUrl ? undefined : navigateToTerms
                          }
                          {...(externalTermsUrl
                            ? { target: '_blank', rel: 'noopener noreferrer' }
                            : {})}
                          className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                        >
                          Terms of Service
                        </a>
                        . (
                        <a
                          href={externalPrivacyUrl ?? '/privacy'}
                          onClick={
                            externalPrivacyUrl ? undefined : navigateToPrivacy
                          }
                          {...(externalPrivacyUrl
                            ? { target: '_blank', rel: 'noopener noreferrer' }
                            : {})}
                          className="text-slate-300 underline decoration-slate-600 underline-offset-2 hover:text-white"
                        >
                          Read the Privacy Policy
                        </a>
                        )
                      </span>
                    </label>
                  )}

                  <button
                    type="submit"
                    disabled={isPending || (mode === 'register' && !acceptedTerms)}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Verifying…</span>
                      </>
                    ) : (
                      <>
                        <span>Verify &amp; Sign In</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:justify-between">
                    <button
                      type="button"
                      onClick={toggleRecoveryMode}
                      disabled={isPending}
                      className="text-xs font-medium text-emerald-400 transition hover:text-emerald-300 disabled:opacity-60"
                    >
                      {useRecoveryCode
                        ? 'Use authenticator app instead'
                        : 'Use a recovery code instead'}
                    </button>

                    <button
                      type="button"
                      onClick={handleBackToSignIn}
                      disabled={isPending}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200 disabled:opacity-60"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" />
                      <span>Back to Sign In</span>
                    </button>
                  </div>
                </>
              ) : mode === 'forgot-password' ? (
                <>
                  <div>
                    <label
                      htmlFor="auth-forgot-email"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Email
                    </label>
                    <input
                      id="auth-forgot-email"
                      type="email"
                      autoComplete="email"
                      autoFocus
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isPending}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {forgotPasswordMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Sending link…</span>
                      </>
                    ) : (
                      <>
                        <span>Send Reset Link</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleBackToSignIn}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200 disabled:opacity-60"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </>
              ) : mode === 'reset-password' ? (
                <>
                  <div>
                    <label
                      htmlFor="auth-reset-password"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      New Password
                    </label>
                    <input
                      id="auth-reset-password"
                      type="password"
                      autoComplete="new-password"
                      autoFocus
                      minLength={minPasswordLen}
                      maxLength={128}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={`At least ${minPasswordLen} characters`}
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="auth-reset-password-confirm"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Confirm New Password
                    </label>
                    <input
                      id="auth-reset-password-confirm"
                      type="password"
                      autoComplete="new-password"
                      minLength={minPasswordLen}
                      maxLength={128}
                      required
                      value={confirmResetPassword}
                      onChange={(e) => setConfirmResetPassword(e.target.value)}
                      placeholder="Repeat new password"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <PasswordRequirements
                    password={password}
                    confirmPassword={confirmResetPassword}
                    policy={passwordPolicy}
                  />

                  <button
                    type="submit"
                    disabled={isPending}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {resetPasswordMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Updating password…</span>
                      </>
                    ) : (
                      <>
                        <span>Reset Password</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onResetComplete?.();
                      handleBackToSignIn();
                    }}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200 disabled:opacity-60"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </>
              ) : mode === 'accept-invite' && invitePreview ? (
                <>
                  <div>
                    <label
                      htmlFor="auth-invite-email"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Invited Email
                    </label>
                    <input
                      id="auth-invite-email"
                      type="email"
                      value={invitePreview.email}
                      disabled
                      className="w-full rounded-lg border border-slate-800 bg-slate-950/50 px-3.5 py-2.5 text-sm text-slate-400"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="auth-invite-display-name"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Display Name
                    </label>
                    <input
                      id="auth-invite-display-name"
                      type="text"
                      autoComplete="name"
                      autoFocus
                      required
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Ola Nordmann"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="auth-invite-password"
                        className="block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Password
                      </label>
                      <span className="text-xs text-slate-500">
                        Min. {minPasswordLen} characters
                      </span>
                    </div>
                    <input
                      id="auth-invite-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={minPasswordLen}
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="auth-invite-password-confirm"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Confirm Password
                    </label>
                    <input
                      id="auth-invite-password-confirm"
                      type="password"
                      autoComplete="new-password"
                      required
                      minLength={minPasswordLen}
                      maxLength={128}
                      value={confirmInvitePassword}
                      onChange={(e) => setConfirmInvitePassword(e.target.value)}
                      placeholder="Repeat password"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <PasswordRequirements
                    password={password}
                    confirmPassword={confirmInvitePassword}
                    policy={passwordPolicy}
                  />

                  <div>
                    <label
                      htmlFor="auth-invite-currency"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Base Currency
                    </label>
                    <select
                      id="auth-invite-currency"
                      value={baseCurrency}
                      onChange={(e) => setBaseCurrency(e.target.value)}
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    >
                      {CURRENCY_OPTIONS.map((currency) => (
                        <option key={currency.code} value={currency.code}>
                          {currency.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      disabled={isPending}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-500"
                    />
                    <span>
                      I confirm that I am at least 18 years old and agree to the{' '}
                      <a
                        href={externalTermsUrl ?? '/terms'}
                        onClick={externalTermsUrl ? undefined : navigateToTerms}
                        {...(externalTermsUrl
                          ? { target: '_blank', rel: 'noopener noreferrer' }
                          : {})}
                        className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                      >
                        Terms of Service
                      </a>
                      . (
                      <a
                        href={externalPrivacyUrl ?? '/privacy'}
                        onClick={
                          externalPrivacyUrl ? undefined : navigateToPrivacy
                        }
                        {...(externalPrivacyUrl
                          ? { target: '_blank', rel: 'noopener noreferrer' }
                          : {})}
                        className="text-slate-300 underline decoration-slate-600 underline-offset-2 hover:text-white"
                      >
                        Read the Privacy Policy
                      </a>
                      )
                    </span>
                  </label>

                  <button
                    type="submit"
                    disabled={isPending || !acceptedTerms}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {acceptInvitationMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Creating account…</span>
                      </>
                    ) : (
                      <>
                        <span>Accept Invitation &amp; Create Account</span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInvitePreview(null);
                      onInviteHandled?.();
                      handleBackToSignIn();
                    }}
                    disabled={isPending}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200 disabled:opacity-60"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back to Sign In</span>
                  </button>
                </>
              ) : (
                <>
                  {mode === 'register' && (
                    <div>
                      <label
                        htmlFor="auth-display-name"
                        className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Display Name
                      </label>
                      <input
                        id="auth-display-name"
                        type="text"
                        autoComplete="name"
                        required
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Ola Nordmann"
                        disabled={isPending}
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                      />
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="auth-email"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Email
                    </label>
                    <input
                      id="auth-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label
                        htmlFor="auth-password"
                        className="block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Password
                      </label>
                      {mode === 'signin' && emailEnabled && (
                        <button
                          type="button"
                          onClick={() => switchMode('forgot-password')}
                          className="text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
                        >
                          Forgot password?
                        </button>
                      )}
                      {mode === 'register' && (
                        <span className="text-xs text-slate-500">
                          Min. {minPasswordLen} characters
                        </span>
                      )}
                    </div>
                    <input
                      id="auth-password"
                      type="password"
                      autoComplete={
                        mode === 'signin' ? 'current-password' : 'new-password'
                      }
                      required
                      minLength={mode === 'register' ? minPasswordLen : undefined}
                      maxLength={128}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••••••"
                      disabled={isPending}
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                    />
                  </div>

                  {mode === 'register' && (
                    <PasswordRequirements
                      password={password}
                      policy={passwordPolicy}
                    />
                  )}

                  {mode === 'register' && (
                    <div>
                      <label
                        htmlFor="auth-currency"
                        className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                      >
                        Base Currency
                      </label>
                      <select
                        id="auth-currency"
                        value={baseCurrency}
                        onChange={(e) => setBaseCurrency(e.target.value)}
                        disabled={isPending}
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                      >
                        {CURRENCY_OPTIONS.map((currency) => (
                          <option key={currency.code} value={currency.code}>
                            {currency.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {mode === 'register' && (
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3 text-xs leading-relaxed text-slate-300">
                      <input
                        type="checkbox"
                        checked={acceptedTerms}
                        onChange={(e) => setAcceptedTerms(e.target.checked)}
                        disabled={isPending}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-emerald-500"
                      />
                      <span>
                        I confirm that I am at least 18 years old and agree to
                        the{' '}
                        <a
                          href={externalTermsUrl ?? '/terms'}
                          onClick={
                            externalTermsUrl ? undefined : navigateToTerms
                          }
                          {...(externalTermsUrl
                            ? { target: '_blank', rel: 'noopener noreferrer' }
                            : {})}
                          className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                        >
                          Terms of Service
                        </a>
                        . (
                        <a
                          href={externalPrivacyUrl ?? '/privacy'}
                          onClick={
                            externalPrivacyUrl ? undefined : navigateToPrivacy
                          }
                          {...(externalPrivacyUrl
                            ? { target: '_blank', rel: 'noopener noreferrer' }
                            : {})}
                          className="text-slate-300 underline decoration-slate-600 underline-offset-2 hover:text-white"
                        >
                          Read the Privacy Policy
                        </a>
                        )
                      </span>
                    </label>
                  )}

                  <button
                    type="submit"
                    disabled={isPending || (mode === 'register' && !acceptedTerms)}
                    className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>
                          {mode === 'signin'
                            ? 'Signing in…'
                            : 'Creating account…'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>
                          {mode === 'signin' ? 'Sign In' : 'Create Account'}
                        </span>
                        <ArrowRight className="h-4 w-4" />
                      </>
                    )}
                  </button>

                  {mode === 'signin' && !allowRegistration && (
                    <p className="pt-1 text-center text-xs text-slate-500">
                      New accounts are invite-only on this server.
                    </p>
                  )}
                </>
              )}
            </form>
          )}
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500/80" />
          <span>Local-first encryption • HTTP-only session cookies</span>
          <span>•</span>
          <a
            href={externalPrivacyUrl ?? '/privacy'}
            onClick={externalPrivacyUrl ? undefined : navigateToPrivacy}
            {...(externalPrivacyUrl
              ? { target: '_blank', rel: 'noopener noreferrer' }
              : {})}
            className="text-slate-400 underline decoration-slate-700 underline-offset-2 transition hover:text-emerald-300 hover:decoration-emerald-400/50"
          >
            Privacy Policy
          </a>
          <span>•</span>
          <a
            href={externalTermsUrl ?? '/terms'}
            onClick={externalTermsUrl ? undefined : navigateToTerms}
            {...(externalTermsUrl
              ? { target: '_blank', rel: 'noopener noreferrer' }
              : {})}
            className="text-slate-400 underline decoration-slate-700 underline-offset-2 transition hover:text-emerald-300 hover:decoration-emerald-400/50"
          >
            Terms
          </a>
        </div>
      </div>
    </div>
  );
}

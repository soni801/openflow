import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  MonitorSmartphone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { encode } from 'uqr';
import {
  type SessionSummary,
  type TotpSetupResponse,
  api,
} from '../lib/api';
import { formatDateTime, getErrorMessage } from '../lib/format';
import {
  DEFAULT_PASSWORD_POLICY,
  evaluatePassword,
  PasswordRequirements,
} from './PasswordRequirements';

interface SecurityTabProps {
  userEmail: string;
  onSignedOut: () => void;
}

const INPUT_CLASS =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60';

function clearApiReadCacheAndSignOut(onSignedOut: () => void): void {
  if (typeof window !== 'undefined' && 'caches' in window) {
    void window.caches.delete('openflow-api-read-v1');
  }
  onSignedOut();
}

/**
 * Produces a concise browser/OS label from a raw User-Agent header while
 * gracefully truncating unrecognized strings.
 */
function formatUserAgent(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const ua = userAgent.trim();
  if (!ua) return 'Unknown device';

  let browser = '';
  if (ua.includes('Ladybird/')) browser = 'Ladybird';
  else if (ua.includes('Edg/')) browser = 'Edge';
  else if (ua.includes('OPR/') || ua.includes('Opera')) browser = 'Opera';
  else if (ua.includes('Vivaldi/')) browser = 'Vivaldi';
  else if (ua.includes('Chrome/') || ua.includes('CriOS/')) browser = 'Chrome';
  else if (ua.includes('Firefox/') || ua.includes('FxiOS/')) browser = 'Firefox';
  else if (ua.includes('Safari/')) browser = 'Safari';
  else if (ua.includes('curl/')) browser = 'curl';

  let os = '';
  if (ua.includes('iPhone')) os = 'iPhone';
  else if (ua.includes('iPad')) os = 'iPad';
  else if (ua.includes('Android')) os = 'Android';
  else if (ua.includes('Mac OS X') || ua.includes('Macintosh')) os = 'macOS';
  else if (ua.includes('Windows')) os = 'Windows';
  else if (ua.includes('Linux')) os = 'Linux';

  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return os;
  return ua.length > 64 ? `${ua.slice(0, 61)}…` : ua;
}

function InlineBanner({
  variant,
  message,
}: {
  variant: 'error' | 'success';
  message: string;
}) {
  const isError = variant === 'error';
  return (
    <div
      role={isError ? 'alert' : 'status'}
      className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm ${
        isError
          ? 'border-rose-500/30 bg-rose-500/10 text-rose-200'
          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
      }`}
    >
      {isError ? (
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
      ) : (
        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
      )}
      <span>{message}</span>
    </div>
  );
}

export function SecurityTab({
  userEmail,
  onSignedOut,
}: SecurityTabProps) {
  const queryClient = useQueryClient();

  // --- Queries ---
  const statusQuery = useQuery({
    queryKey: ['security', 'status'],
    queryFn: api.getSecurityStatus,
  });

  const sessionsQuery = useQuery({
    queryKey: ['security', 'sessions'],
    queryFn: api.listSessions,
  });

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });
  const passwordPolicy =
    authConfigQuery.data?.password_policy ?? DEFAULT_PASSWORD_POLICY;

  // --- 2FA Setup / Manage State ---
  const [setupPassword, setSetupPassword] = useState('');
  const [setupData, setSetupData] = useState<TotpSetupResponse | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);

  const [regenPassword, setRegenPassword] = useState('');
  const [regenCode, setRegenCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');

  const [totpError, setTotpError] = useState<string | null>(null);
  const [totpSuccess, setTotpSuccess] = useState<string | null>(null);

  // --- Change Password State ---
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [revokeOthersOnPasswordChange, setRevokeOthersOnPasswordChange] =
    useState(true);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  // --- Sessions Feedback State ---
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [sessionsSuccess, setSessionsSuccess] = useState<string | null>(null);

  // --- Email Verification Feedback State ---
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);

  const resendVerificationMutation = useMutation({
    mutationFn: () => api.resendVerification({ email: userEmail }),
    onSuccess: (res) => {
      setEmailError(null);
      setEmailSuccess(res.message);
    },
    onError: (error) => {
      setEmailSuccess(null);
      setEmailError(getErrorMessage(error));
    },
  });

  const qrMatrix = useMemo(() => {
    if (!setupData?.otpauth_uri) return null;
    return encode(setupData.otpauth_uri, { ecc: 'M', border: 2 });
  }, [setupData]);

  async function copyToClipboard(
    value: string,
    setCopiedFlag: (copied: boolean) => void,
  ) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedFlag(true);
      window.setTimeout(() => setCopiedFlag(false), 2500);
    } catch {
      setCopiedFlag(false);
    }
  }

  function downloadRecoveryCodes(codes: string[]) {
    const content = [
      'OpenFlow Two-Factor Authentication Recovery Codes',
      '==================================================',
      'Each code can only be used once. Store them in a safe place.',
      '',
      ...codes,
      '',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'openflow-recovery-codes.txt';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function invalidateSecurityQueries() {
    void queryClient.invalidateQueries({ queryKey: ['security', 'status'] });
    void queryClient.invalidateQueries({ queryKey: ['security', 'sessions'] });
    void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
  }

  // --- 2FA Mutations ---
  const setupTotpMutation = useMutation({
    mutationFn: api.setupTotp,
    onSuccess: (data) => {
      setSetupData(data);
      setSetupPassword('');
      setConfirmCode('');
      setTotpError(null);
      setTotpSuccess(null);
    },
    onError: (error) => {
      setTotpError(getErrorMessage(error));
    },
  });

  const confirmTotpMutation = useMutation({
    mutationFn: api.confirmTotp,
    onSuccess: (data) => {
      setSetupData(null);
      setConfirmCode('');
      setRecoveryCodes(data.recovery_codes);
      setTotpError(null);
      setTotpSuccess(
        'Two-factor authentication is now enabled. Save your recovery codes below.',
      );
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setTotpError(getErrorMessage(error));
    },
  });

  const regenerateCodesMutation = useMutation({
    mutationFn: api.regenerateRecoveryCodes,
    onSuccess: (data) => {
      setRegenPassword('');
      setRegenCode('');
      setRecoveryCodes(data.recovery_codes);
      setTotpError(null);
      setTotpSuccess(
        'New recovery codes generated. Previous recovery codes are no longer valid.',
      );
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setTotpError(getErrorMessage(error));
    },
  });

  const disableTotpMutation = useMutation({
    mutationFn: api.disableTotp,
    onSuccess: () => {
      setDisablePassword('');
      setDisableCode('');
      setRecoveryCodes(null);
      setTotpError(null);
      setTotpSuccess('Two-factor authentication has been disabled.');
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setTotpError(getErrorMessage(error));
    },
  });

  // --- Password Mutation ---
  const changePasswordMutation = useMutation({
    mutationFn: api.changePassword,
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      setPasswordError(null);
      setPasswordSuccess(
        revokeOthersOnPasswordChange
          ? 'Password updated, other active sessions signed out, and API tokens revoked.'
          : 'Password updated and API tokens revoked.',
      );
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setPasswordSuccess(null);
      setPasswordError(getErrorMessage(error));
    },
  });

  // --- Session Mutations ---
  const revokeSessionMutation = useMutation({
    mutationFn: async (session: SessionSummary) => {
      await api.revokeSession(session.id);
      return session.is_current;
    },
    onSuccess: (wasCurrent) => {
      if (wasCurrent) {
        clearApiReadCacheAndSignOut(onSignedOut);
        return;
      }
      setSessionsError(null);
      setSessionsSuccess('Session revoked.');
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setSessionsSuccess(null);
      setSessionsError(getErrorMessage(error));
    },
  });

  const revokeOtherSessionsMutation = useMutation({
    mutationFn: api.revokeOtherSessions,
    onSuccess: (res) => {
      setSessionsError(null);
      setSessionsSuccess(
        res.revoked_count === 0
          ? 'No other active sessions to sign out.'
          : `Signed out ${res.revoked_count} other ${
              res.revoked_count === 1 ? 'session' : 'sessions'
            }.`,
      );
      invalidateSecurityQueries();
    },
    onError: (error) => {
      setSessionsSuccess(null);
      setSessionsError(getErrorMessage(error));
    },
  });

  const revokeAllSessionsMutation = useMutation({
    mutationFn: api.revokeAllSessions,
    onSuccess: () => {
      clearApiReadCacheAndSignOut(onSignedOut);
    },
    onError: (error) => {
      setSessionsSuccess(null);
      setSessionsError(getErrorMessage(error));
    },
  });

  // --- Form Handlers ---
  function handleSetupSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpError(null);
    setTotpSuccess(null);
    if (!setupPassword) {
      setTotpError('Please enter your current password to start 2FA setup.');
      return;
    }
    setupTotpMutation.mutate({ current_password: setupPassword });
  }

  function handleConfirmSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpError(null);
    setTotpSuccess(null);
    const trimmed = confirmCode.trim();
    if (!/^\d{6}$/.test(trimmed)) {
      setTotpError('Enter the 6-digit verification code from your authenticator app.');
      return;
    }
    confirmTotpMutation.mutate({ code: trimmed });
  }

  function handleRegenerateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpError(null);
    setTotpSuccess(null);
    if (!regenPassword) {
      setTotpError('Please enter your current password.');
      return;
    }
    const trimmedCode = regenCode.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      setTotpError('Enter a valid 6-digit authenticator code.');
      return;
    }
    regenerateCodesMutation.mutate({
      current_password: regenPassword,
      code: trimmedCode,
    });
  }

  function handleDisableSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpError(null);
    setTotpSuccess(null);
    if (!disablePassword) {
      setTotpError('Please enter your current password.');
      return;
    }
    const trimmedCode = disableCode.trim();
    if (!trimmedCode) {
      setTotpError('Enter a 6-digit authenticator code or a recovery code.');
      return;
    }
    disableTotpMutation.mutate({
      current_password: disablePassword,
      code: trimmedCode,
    });
  }

  function handleChangePasswordSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
      setPasswordError('Please enter your current password.');
      return;
    }
    const pwEval = evaluatePassword(newPassword, passwordPolicy);
    if (!pwEval.valid) {
      setPasswordError(
        pwEval.error ?? 'New password does not meet requirements.',
      );
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }

    changePasswordMutation.mutate({
      current_password: currentPassword,
      new_password: newPassword,
      revoke_other_sessions: revokeOthersOnPasswordChange,
    });
  }

  const securityStatus = statusQuery.data;
  const sessions = sessionsQuery.data ?? [];
  const hasOtherSessions = sessions.some((s) => !s.is_current);
  const totpBusy =
    setupTotpMutation.isPending ||
    confirmTotpMutation.isPending ||
    regenerateCodesMutation.isPending ||
    disableTotpMutation.isPending;
  const sessionsBusy =
    revokeSessionMutation.isPending ||
    revokeOtherSessionsMutation.isPending ||
    revokeAllSessionsMutation.isPending;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Account Security
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Manage two-factor authentication, update your password, and monitor
          active sessions.
        </p>
      </div>

      {/* Section 0: Email Verification */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200">
              <Mail className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-slate-100">
                  Email Verification
                </h2>
                {statusQuery.isLoading ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Checking…
                  </span>
                ) : securityStatus?.email_verified ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    Verified
                  </span>
                ) : (
                  <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
                    Not Verified
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {securityStatus?.email_verified
                  ? `Verified ${formatDateTime(securityStatus.email_verified_at)} (${userEmail}).`
                  : securityStatus?.email_enabled
                    ? `Verify ${userEmail} to enable email-based password reset and account recovery.`
                    : `SMTP email delivery is not configured on this server (${userEmail}).`}
              </p>
            </div>
          </div>

          {!statusQuery.isLoading &&
            securityStatus &&
            !securityStatus.email_verified &&
            securityStatus.email_enabled && (
              <button
                type="button"
                disabled={resendVerificationMutation.isPending}
                onClick={() => resendVerificationMutation.mutate()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-60"
              >
                {resendVerificationMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Sending…</span>
                  </>
                ) : (
                  <>
                    <Mail className="h-3.5 w-3.5" />
                    <span>Resend verification email</span>
                  </>
                )}
              </button>
            )}
        </div>

        {emailError && <InlineBanner variant="error" message={emailError} />}
        {emailSuccess && (
          <InlineBanner variant="success" message={emailSuccess} />
        )}
      </section>

      {/* Section 1: Two-Factor Authentication */}
      <section className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-slate-100">
                  Two-Factor Authentication (2FA)
                </h2>
                {statusQuery.isLoading ? (
                  <span className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-400">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Checking…
                  </span>
                ) : securityStatus?.totp_enabled ? (
                  <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                    Enabled
                  </span>
                ) : (
                  <span className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                    Not Enabled
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Protect your account with time-based one-time passwords (TOTP)
                using an authenticator app.
              </p>
              {securityStatus?.totp_enabled && (
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                  <span>
                    Enabled {formatDateTime(securityStatus.totp_enabled_at)}
                  </span>
                  <span
                    className={
                      securityStatus.recovery_codes_remaining <= 2
                        ? 'font-medium text-amber-300'
                        : 'text-slate-300'
                    }
                  >
                    {securityStatus.recovery_codes_remaining} recovery{' '}
                    {securityStatus.recovery_codes_remaining === 1
                      ? 'code'
                      : 'codes'}{' '}
                    remaining
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {statusQuery.isError && (
          <InlineBanner
            variant="error"
            message={getErrorMessage(statusQuery.error)}
          />
        )}
        {totpError && <InlineBanner variant="error" message={totpError} />}
        {totpSuccess && (
          <InlineBanner variant="success" message={totpSuccess} />
        )}

        {/* Recovery codes one-time display */}
        {recoveryCodes && (
          <div
            role="region"
            aria-label="Recovery codes"
            className="space-y-4 rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-4 sm:p-5"
          >
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                <KeyRound className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-emerald-200">
                  Save your one-time recovery codes
                </h3>
                <p className="mt-0.5 text-xs text-emerald-300/80">
                  Store these {recoveryCodes.length} codes in a password manager
                  or safe location. Each code works once if you lose access to
                  your authenticator app.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4">
              {recoveryCodes.map((code) => (
                <code
                  key={code}
                  className="rounded-lg border border-emerald-500/30 bg-slate-950/90 px-3 py-2 text-center font-mono text-xs font-medium tracking-wider text-emerald-200 select-all"
                >
                  {code}
                </code>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() =>
                  void copyToClipboard(recoveryCodes.join('\n'), setCopiedCodes)
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
              >
                {copiedCodes ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-300" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy All</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => downloadRecoveryCodes(recoveryCodes)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download .txt</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRecoveryCodes(null);
                  setTotpSuccess(null);
                }}
                className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
              >
                <span>I have saved my recovery codes</span>
              </button>
            </div>
          </div>
        )}

        {/* Setup Flow (when 2FA is disabled) */}
        {!statusQuery.isLoading &&
          securityStatus &&
          !securityStatus.totp_enabled && (
            <>
              {!setupData ? (
                <form
                  onSubmit={handleSetupSubmit}
                  className="max-w-md space-y-3 border-t border-slate-800/80 pt-4"
                >
                  <div>
                    <label
                      htmlFor="totp-setup-password"
                      className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      Confirm Current Password
                    </label>
                    <input
                      id="totp-setup-password"
                      type="password"
                      autoComplete="current-password"
                      maxLength={128}
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      placeholder="Enter your password to begin setup"
                      disabled={totpBusy}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={totpBusy}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {setupTotpMutation.isPending ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Starting Setup…</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="h-4 w-4" />
                        <span>Set Up 2FA</span>
                      </>
                    )}
                  </button>
                </form>
              ) : (
                <div className="grid gap-6 border-t border-slate-800/80 pt-5 md:grid-cols-[auto_1fr]">
                  <div className="flex flex-col items-center gap-2">
                    {qrMatrix && (
                      <div className="rounded-xl bg-white p-3 shadow-sm">
                        <svg
                          viewBox={`0 0 ${qrMatrix.size} ${qrMatrix.size}`}
                          className="h-44 w-44"
                          role="img"
                          aria-label="Two-factor authentication QR code"
                          shapeRendering="crispEdges"
                        >
                          <rect
                            width={qrMatrix.size}
                            height={qrMatrix.size}
                            fill="#ffffff"
                          />
                          {qrMatrix.data.map((row, y) =>
                            row.map((cell, x) =>
                              cell ? (
                                <rect
                                  key={`${x}-${y}`}
                                  x={x}
                                  y={y}
                                  width={1}
                                  height={1}
                                  fill="#000000"
                                />
                              ) : null,
                            ),
                          )}
                        </svg>
                      </div>
                    )}
                    <span className="text-[11px] text-slate-400">
                      Scan with your authenticator app
                    </span>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-slate-400">
                        Manual Entry Secret (Base32)
                      </p>
                      <div className="mt-1.5 flex items-center gap-2">
                        <code className="flex-1 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950/90 px-3 py-2 font-mono text-xs tracking-wider text-slate-200 select-all">
                          {setupData.secret}
                        </code>
                        <button
                          type="button"
                          onClick={() =>
                            void copyToClipboard(
                              setupData.secret,
                              setCopiedSecret,
                            )
                          }
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
                        >
                          {copiedSecret ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-400" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>

                    <form onSubmit={handleConfirmSubmit} className="space-y-3">
                      <div>
                        <label
                          htmlFor="totp-confirm-code"
                          className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                        >
                          Verification Code
                        </label>
                        <input
                          id="totp-confirm-code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={confirmCode}
                          onChange={(e) =>
                            setConfirmCode(
                              e.target.value.replace(/\D/g, '').slice(0, 6),
                            )
                          }
                          placeholder="Enter 6-digit code"
                          disabled={totpBusy}
                          className="w-full max-w-xs rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm tracking-[0.25em] text-slate-100 placeholder:tracking-normal placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="submit"
                          disabled={totpBusy}
                          className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
                        >
                          {confirmTotpMutation.isPending ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>Verifying…</span>
                            </>
                          ) : (
                            <span>Verify &amp; Enable 2FA</span>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={totpBusy}
                          onClick={() => {
                            setSetupData(null);
                            setConfirmCode('');
                            setTotpError(null);
                          }}
                          className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </>
          )}

        {/* Manage Flow (when 2FA is enabled) */}
        {!statusQuery.isLoading && securityStatus?.totp_enabled && (
          <div className="grid gap-5 border-t border-slate-800/80 pt-5 lg:grid-cols-2">
            {/* Regenerate Recovery Codes */}
            <form
              onSubmit={handleRegenerateSubmit}
              className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4"
            >
              <div className="flex items-center gap-2">
                <RefreshCw className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Regenerate Recovery Codes
                </h3>
              </div>
              <p className="text-xs text-slate-400">
                Issues 8 new recovery codes and invalidates any unused codes.
              </p>

              <div>
                <label
                  htmlFor="regen-password"
                  className="mb-1 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Current Password
                </label>
                <input
                  id="regen-password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  value={regenPassword}
                  onChange={(e) => setRegenPassword(e.target.value)}
                  placeholder="Current password"
                  disabled={totpBusy}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  htmlFor="regen-totp-code"
                  className="mb-1 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Authenticator Code
                </label>
                <input
                  id="regen-totp-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={regenCode}
                  onChange={(e) =>
                    setRegenCode(e.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                  placeholder="6-digit code"
                  disabled={totpBusy}
                  className={`${INPUT_CLASS} font-mono`}
                />
              </div>

              <button
                type="submit"
                disabled={totpBusy}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 disabled:opacity-60"
              >
                {regenerateCodesMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Regenerating…</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Regenerate Recovery Codes</span>
                  </>
                )}
              </button>
            </form>

            {/* Disable 2FA */}
            <form
              onSubmit={handleDisableSubmit}
              className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/50 p-4"
            >
              <div className="flex items-center gap-2">
                <ShieldOff className="h-4 w-4 text-rose-400" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Disable Two-Factor Authentication
                </h3>
              </div>
              <p className="text-xs text-slate-400">
                Requires your password and an authenticator or recovery code.
              </p>

              <div>
                <label
                  htmlFor="disable-password"
                  className="mb-1 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Current Password
                </label>
                <input
                  id="disable-password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={128}
                  value={disablePassword}
                  onChange={(e) => setDisablePassword(e.target.value)}
                  placeholder="Current password"
                  disabled={totpBusy}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  htmlFor="disable-code"
                  className="mb-1 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Authenticator or Recovery Code
                </label>
                <input
                  id="disable-code"
                  type="text"
                  autoComplete="off"
                  maxLength={16}
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value)}
                  placeholder="123456 or XXXX-XXXX"
                  disabled={totpBusy}
                  className={`${INPUT_CLASS} font-mono`}
                />
              </div>

              <button
                type="submit"
                disabled={totpBusy}
                className="inline-flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-60"
              >
                {disableTotpMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Disabling…</span>
                  </>
                ) : (
                  <>
                    <ShieldOff className="h-3.5 w-3.5" />
                    <span>Disable 2FA</span>
                  </>
                )}
              </button>
            </form>
          </div>
        )}
      </section>

      {/* Section 2: Change Password */}
      <section className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Change Password
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Use a strong password between 10 and 128 characters.
            </p>
          </div>
        </div>

        {passwordError && (
          <InlineBanner variant="error" message={passwordError} />
        )}
        {passwordSuccess && (
          <InlineBanner variant="success" message={passwordSuccess} />
        )}

        <form
          onSubmit={handleChangePasswordSubmit}
          className="max-w-lg space-y-4"
        >
          <div>
            <label
              htmlFor="sec-current-password"
              className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
            >
              Current Password
            </label>
            <input
              id="sec-current-password"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="••••••••••••"
              disabled={changePasswordMutation.isPending}
              className={INPUT_CLASS}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="sec-new-password"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                New Password
              </label>
              <input
                id="sec-new-password"
                type="password"
                autoComplete="new-password"
                minLength={passwordPolicy.min_length}
                maxLength={128}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={`Min. ${passwordPolicy.min_length} characters`}
                disabled={changePasswordMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor="sec-confirm-new-password"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Confirm New Password
              </label>
              <input
                id="sec-confirm-new-password"
                type="password"
                autoComplete="new-password"
                minLength={passwordPolicy.min_length}
                maxLength={128}
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                placeholder="Repeat new password"
                disabled={changePasswordMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>
          </div>

          <PasswordRequirements
            password={newPassword}
            confirmPassword={confirmNewPassword}
            policy={passwordPolicy}
          />

          <label className="flex cursor-pointer items-center gap-2.5 text-sm text-slate-300">
            <input
              type="checkbox"
              checked={revokeOthersOnPasswordChange}
              onChange={(e) =>
                setRevokeOthersOnPasswordChange(e.target.checked)
              }
              disabled={changePasswordMutation.isPending}
              className="h-4 w-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-2 focus:ring-emerald-500/30"
            />
            <span>Sign out all other devices</span>
          </label>
          <p className="text-xs text-slate-400">
            Changing your password also revokes all your API tokens.
          </p>

          <button
            type="submit"
            disabled={changePasswordMutation.isPending}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {changePasswordMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Updating Password…</span>
              </>
            ) : (
              <span>Update Password</span>
            )}
          </button>
        </form>
      </section>

      {/* Section 3: Active Sessions */}
      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
        <div className="flex flex-col gap-4 border-b border-slate-800 p-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-800/80 text-slate-200">
              <MonitorSmartphone className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-slate-100">
                  Active Sessions
                </h2>
                {securityStatus && (
                  <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                    {securityStatus.active_sessions_count}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Review signed-in browsers and revoke sessions you no longer
                recognize.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={sessionsBusy || !hasOtherSessions}
              onClick={() => revokeOtherSessionsMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {revokeOtherSessionsMutation.isPending && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>Sign out other devices</span>
            </button>

            <button
              type="button"
              disabled={sessionsBusy || sessions.length === 0}
              onClick={() => revokeAllSessionsMutation.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {revokeAllSessionsMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LogOut className="h-3.5 w-3.5" />
              )}
              <span>Sign out all devices</span>
            </button>
          </div>
        </div>

        {(sessionsError || sessionsSuccess) && (
          <div className="border-b border-slate-800/80 px-5 py-3 sm:px-6">
            {sessionsError && (
              <InlineBanner variant="error" message={sessionsError} />
            )}
            {sessionsSuccess && (
              <InlineBanner variant="success" message={sessionsSuccess} />
            )}
          </div>
        )}

        {sessionsQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2.5 py-12 text-sm text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading active sessions…</span>
          </div>
        ) : sessionsQuery.isError ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <ShieldAlert className="h-8 w-8 text-rose-400" />
            <p className="mt-3 text-sm font-medium text-slate-200">
              Unable to load active sessions
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {getErrorMessage(sessionsQuery.error)}
            </p>
            <button
              type="button"
              onClick={() => void sessionsQuery.refetch()}
              className="mt-4 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Retry
            </button>
          </div>
        ) : sessions.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-400">
            No active sessions found.
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {sessions.map((session) => {
              const isRevokingThis =
                revokeSessionMutation.isPending &&
                revokeSessionMutation.variables?.id === session.id;

              return (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 p-4 transition hover:bg-slate-900 sm:flex-row sm:items-center sm:justify-between sm:px-6"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        title={session.user_agent ?? undefined}
                        className="text-sm font-medium text-slate-100"
                      >
                        {formatUserAgent(session.user_agent)}
                      </span>
                      {session.is_current && (
                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                          Current session
                        </span>
                      )}
                      {session.ip_address && (
                        <code className="rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                          {session.ip_address}
                        </code>
                      )}
                    </div>

                    {session.user_agent && (
                      <p className="truncate text-xs text-slate-500">
                        {session.user_agent}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                      <span>Created {formatDateTime(session.created_at)}</span>
                      <span>
                        Last seen {formatDateTime(session.last_seen_at)}
                      </span>
                      <span>Expires {formatDateTime(session.expires_at)}</span>
                    </div>
                  </div>

                  <div className="shrink-0">
                    <button
                      type="button"
                      disabled={sessionsBusy}
                      onClick={() => revokeSessionMutation.mutate(session)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isRevokingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      <span>Revoke</span>
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

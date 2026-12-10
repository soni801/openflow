import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  BookOpen,
  Camera,
  CheckCircle2,
  ExternalLink,
  History,
  Info,
  KeyRound,
  Loader2,
  Mail,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  User,
  UserPlus,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react';
import { type AuthUserResponse, type CurrencyMigrationSummary, type SharePermission, api } from '../lib/api';
import { formatMinorAmount, getErrorMessage } from '../lib/format';
import { AuditLogsPanel } from './AuditLogsPanel';
import { Collapsible } from './Collapsible';
import { Modal } from './Modal';
import { SecurityTab } from './SecurityTab';
import { SelectDropdown, type SelectOption } from './SelectDropdown';
import { TokensTab } from './TokensTab';
import { UserAvatar } from './UserAvatar';
import { WebhooksPanel } from './WebhooksPanel';

export type SettingsSection =
  | 'profile'
  | 'sharing'
  | 'security'
  | 'api'
  | 'webhooks'
  | 'activity'
  | 'about';

interface SettingsTabProps {
  user: AuthUserResponse;
  onSignedOut: () => void;
  onSelectWorkspace?: (ownerId: string) => void;
}

const SECTIONS: {
  id: SettingsSection;
  label: string;
  description: string;
  icon: typeof User;
}[] = [
  {
    id: 'profile',
    label: 'Profile & Currency',
    description: 'Avatar, name, and FX base',
    icon: User,
  },
  {
    id: 'sharing',
    label: 'Sharing',
    description: 'Share finances & access',
    icon: Users,
  },
  {
    id: 'security',
    label: 'Security',
    description: '2FA, password, and sessions',
    icon: ShieldCheck,
  },
  {
    id: 'api',
    label: 'API & MCP',
    description: 'Tokens, MCP, and docs',
    icon: KeyRound,
  },
  {
    id: 'webhooks',
    label: 'Webhooks',
    description: 'Event notifications & HMAC',
    icon: Webhook,
  },
  {
    id: 'activity',
    label: 'Activity & Access',
    description: 'API, MCP & shared access log',
    icon: Activity,
  },
  {
    id: 'about',
    label: 'About',
    description: 'Version & release history',
    icon: Info,
  },
];

const CURRENCY_PRESETS = [
  'NOK',
  'EUR',
  'USD',
  'SEK',
  'DKK',
  'GBP',
  'CHF',
] as const;

const AVATAR_SIZE_PX = 256;

const INPUT_CLASS =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60';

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

/**
 * Loads an image file, center-crops it to a 256x256 square on an offscreen
 * canvas, and encodes it as WebP (with PNG fallback if WebP encoding returns null).
 */
async function resizeAvatarToSquareBlob(file: File): Promise<Blob> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(new Error('Could not read the selected image file.'));
      image.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const cropSize = Math.min(width, height);
    if (cropSize <= 0) {
      throw new Error('The selected image has invalid dimensions.');
    }

    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_SIZE_PX;
    canvas.height = AVATAR_SIZE_PX;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context is unavailable in this browser.');
    }

    const sx = Math.floor((width - cropSize) / 2);
    const sy = Math.floor((height - cropSize) / 2);
    ctx.drawImage(
      img,
      sx,
      sy,
      cropSize,
      cropSize,
      0,
      0,
      AVATAR_SIZE_PX,
      AVATAR_SIZE_PX,
    );

    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob) {
            resolve(webpBlob);
            return;
          }
          canvas.toBlob(
            (pngBlob) => {
              if (pngBlob) {
                resolve(pngBlob);
              } else {
                reject(new Error('Failed to encode avatar image.'));
              }
            },
            'image/png',
          );
        },
        'image/webp',
        0.88,
      );
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function ProfileSection({
  user,
  onSignedOut,
}: {
  user: AuthUserResponse;
  onSignedOut: () => void;
}) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [displayName, setDisplayName] = useState(user.display_name);
  const [baseCurrency, setBaseCurrency] = useState(
    user.base_currency.toUpperCase(),
  );
  const [convertBudgetIncome, setConvertBudgetIncome] = useState(true);
  const [avatarError, setAvatarError] = useState<string | null>(null);
  const [avatarSuccess, setAvatarSuccess] = useState<string | null>(null);
  const [isProcessingAvatar, setIsProcessingAvatar] = useState(false);

  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  const [currencyMigration, setCurrencyMigration] =
    useState<CurrencyMigrationSummary | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteTotpCode, setDeleteTotpCode] = useState('');
  const [deleteUseRecovery, setDeleteUseRecovery] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteEmailCode, setDeleteEmailCode] = useState('');
  const [deleteCodeSentMessage, setDeleteCodeSentMessage] = useState<
    string | null
  >(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [emailChangeOpen, setEmailChangeOpen] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailChangePassword, setEmailChangePassword] = useState('');
  const [emailChangeError, setEmailChangeError] = useState<string | null>(null);
  const [emailChangeSuccess, setEmailChangeSuccess] = useState<string | null>(
    null,
  );

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 300_000,
  });
  const emailEnabled = Boolean(authConfigQuery.data?.email_enabled);

  useEffect(() => {
    setDisplayName(user.display_name);
    setBaseCurrency(user.base_currency.toUpperCase());
  }, [user.display_name, user.base_currency]);

  const uploadAvatarMutation = useMutation({
    mutationFn: api.uploadAvatar,
    onSuccess: (updatedUser) => {
      queryClient.setQueryData(['auth', 'me'], updatedUser);
      setAvatarError(null);
      setAvatarSuccess('Profile photo updated.');
    },
    onError: (error) => {
      setAvatarSuccess(null);
      setAvatarError(getErrorMessage(error));
    },
  });

  const deleteAvatarMutation = useMutation({
    mutationFn: api.deleteAvatar,
    onSuccess: (updatedUser) => {
      queryClient.setQueryData(['auth', 'me'], updatedUser);
      setAvatarError(null);
      setAvatarSuccess('Profile photo removed.');
    },
    onError: (error) => {
      setAvatarSuccess(null);
      setAvatarError(getErrorMessage(error));
    },
  });

  const requestDeleteCodeMutation = useMutation({
    mutationFn: api.requestDeleteAccountCode,
    onSuccess: (res) => {
      setDeleteError(null);
      setDeleteCodeSentMessage(res.message);
    },
    onError: (err) => {
      setDeleteCodeSentMessage(null);
      setDeleteError(getErrorMessage(err));
    },
  });

  const deleteAccountMutation = useMutation({
    mutationFn: api.deleteAccount,
    onSuccess: () => {
      setDeleteOpen(false);
      onSignedOut();
    },
    onError: (err) => {
      setDeleteError(getErrorMessage(err));
    },
  });

  function closeDeleteModal() {
    if (deleteAccountMutation.isPending) return;
    setDeleteOpen(false);
    setDeleteConfirmText('');
    setDeletePassword('');
    setDeleteTotpCode('');
    setDeleteEmailCode('');
    setDeleteCodeSentMessage(null);
    setDeleteError(null);
  }

  function handleDeleteAccount(event: FormEvent) {
    event.preventDefault();
    setDeleteError(null);
    if (!deletePassword) {
      setDeleteError('Please enter your current password.');
      return;
    }
    if (emailEnabled && !deleteEmailCode.trim()) {
      setDeleteError(
        'Please request and enter the 6-digit email confirmation code.',
      );
      return;
    }
    if (deleteConfirmText.trim() !== 'DELETE') {
      setDeleteError('Type DELETE to confirm permanent account deletion.');
      return;
    }
    if (user.totp_enabled && !deleteTotpCode.trim()) {
      setDeleteError(
        deleteUseRecovery
          ? 'Please enter a recovery code.'
          : 'Please enter your authenticator code.',
      );
      return;
    }
    deleteAccountMutation.mutate({
      password: deletePassword,
      ...(emailEnabled ? { email_code: deleteEmailCode.trim() } : {}),
      ...(user.totp_enabled
        ? deleteUseRecovery
          ? { recovery_code: deleteTotpCode.trim() }
          : { totp_code: deleteTotpCode.trim() }
        : {}),
    });
  }

  const updateProfileMutation = useMutation({
    mutationFn: api.updateProfile,
    onSuccess: (updatedUser) => {
      queryClient.setQueryData(['auth', 'me'], updatedUser);
      void queryClient.invalidateQueries({ queryKey: ['budget'] });
      void queryClient.invalidateQueries({ queryKey: ['transactions'] });
      void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      void queryClient.invalidateQueries({ queryKey: ['accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['recurring-items'] });
      setProfileError(null);
      setCurrencyMigration(updatedUser.currency_migration ?? null);
      setProfileSuccess(
        updatedUser.currency_migration
          ? `Profile saved and base currency switched to ${updatedUser.base_currency}.`
          : 'Profile saved.',
      );
    },
    onError: (error) => {
      setProfileSuccess(null);
      setCurrencyMigration(null);
      setProfileError(getErrorMessage(error));
    },
  });

  const requestEmailChangeMutation = useMutation({
    mutationFn: api.requestEmailChange,
    onSuccess: (res) => {
      setEmailChangeError(null);
      setEmailChangeSuccess(res.message);
      setNewEmailInput('');
      setEmailChangePassword('');
      setEmailChangeOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (error) => {
      setEmailChangeSuccess(null);
      setEmailChangeError(getErrorMessage(error));
    },
  });

  const cancelEmailChangeMutation = useMutation({
    mutationFn: api.cancelEmailChange,
    onSuccess: () => {
      setEmailChangeError(null);
      setEmailChangeSuccess('Pending email change cancelled.');
      void queryClient.invalidateQueries({ queryKey: ['auth', 'me'] });
    },
    onError: (error) => {
      setEmailChangeSuccess(null);
      setEmailChangeError(getErrorMessage(error));
    },
  });

  function handleEmailChangeSubmit(event: FormEvent) {
    event.preventDefault();
    setEmailChangeError(null);
    setEmailChangeSuccess(null);
    const trimmed = newEmailInput.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setEmailChangeError('Please enter a valid new email address.');
      return;
    }
    if (!emailChangePassword) {
      setEmailChangeError('Please enter your current password.');
      return;
    }
    requestEmailChangeMutation.mutate({
      new_email: trimmed,
      current_password: emailChangePassword,
    });
  }

  async function handleAvatarFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setAvatarError(null);
    setAvatarSuccess(null);

    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setAvatarError('Please choose a PNG, JPEG, or WebP image.');
      return;
    }

    setIsProcessingAvatar(true);
    try {
      const blob = await resizeAvatarToSquareBlob(file);
      await uploadAvatarMutation.mutateAsync(blob);
    } catch (error) {
      if (!uploadAvatarMutation.isError) {
        setAvatarError(getErrorMessage(error));
      }
    } finally {
      setIsProcessingAvatar(false);
    }
  }

  function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileError(null);
    setProfileSuccess(null);
    setCurrencyMigration(null);

    const trimmedName = displayName.trim();
    if (!trimmedName) {
      setProfileError('Display name is required.');
      return;
    }

    const normalizedCurrency = baseCurrency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      setProfileError(
        'Base currency must be a 3-letter ISO currency code (e.g. NOK, EUR, USD).',
      );
      return;
    }

    updateProfileMutation.mutate({
      display_name: trimmedName,
      base_currency: normalizedCurrency,
      convert_budget_income: convertBudgetIncome,
    });
  }

  const avatarBusy =
    isProcessingAvatar ||
    uploadAvatarMutation.isPending ||
    deleteAvatarMutation.isPending;

  const hasProfileChanges =
    displayName.trim() !== user.display_name ||
    baseCurrency.trim().toUpperCase() !== user.base_currency.toUpperCase();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Profile &amp; Currency
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Customize your profile identity and choose the base currency used
          across budgets and FX conversion.
        </p>
      </div>

      {/* Profile Picture Card */}
      <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <UserAvatar
              name={user.display_name}
              avatarUrl={user.avatar_url}
              size="xl"
            />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Profile Picture
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Upload a PNG, JPEG, or WebP image. It will be center-cropped to
                256×256 px.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Upload profile picture"
              onChange={(e) => void handleAvatarFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={avatarBusy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isProcessingAvatar || uploadAvatarMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Uploading…</span>
                </>
              ) : (
                <>
                  <Camera className="h-3.5 w-3.5" />
                  <span>{user.avatar_url ? 'Change photo' : 'Upload photo'}</span>
                </>
              )}
            </button>

            {user.avatar_url && (
              <button
                type="button"
                disabled={avatarBusy}
                onClick={() => {
                  setAvatarError(null);
                  setAvatarSuccess(null);
                  deleteAvatarMutation.mutate();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {deleteAvatarMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                <span>Remove photo</span>
              </button>
            )}
          </div>
        </div>

        {avatarError && <InlineBanner variant="error" message={avatarError} />}
        {avatarSuccess && (
          <InlineBanner variant="success" message={avatarSuccess} />
        )}
      </section>

      {/* Profile & Base Currency Form */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <form onSubmit={handleProfileSubmit} className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label
                htmlFor="settings-display-name"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Display Name
              </label>
              <input
                id="settings-display-name"
                type="text"
                required
                maxLength={100}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setProfileSuccess(null);
                }}
                placeholder="Your name"
                disabled={updateProfileMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="block text-xs font-medium uppercase tracking-wider text-slate-400">
                  Email Address
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setEmailChangeOpen((prev) => !prev);
                    setEmailChangeError(null);
                    setEmailChangeSuccess(null);
                  }}
                  className="text-xs font-medium text-emerald-400 transition hover:text-emerald-300"
                >
                  {emailChangeOpen ? 'Cancel' : 'Change'}
                </button>
              </div>
              <div className="flex h-[42px] items-center rounded-lg border border-slate-800 bg-slate-950/50 px-3.5 text-sm text-slate-300">
                <span className="truncate">{user.email}</span>
              </div>
              {user.pending_email && (
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                  <span>
                    Pending confirmation for{' '}
                    <strong className="font-semibold">
                      {user.pending_email}
                    </strong>
                    . Check your inbox.
                  </span>
                  <button
                    type="button"
                    disabled={cancelEmailChangeMutation.isPending}
                    onClick={() => cancelEmailChangeMutation.mutate()}
                    className="font-semibold text-amber-100 underline hover:text-white disabled:opacity-60"
                  >
                    {cancelEmailChangeMutation.isPending
                      ? 'Cancelling…'
                      : 'Cancel'}
                  </button>
                </div>
              )}
              {emailChangeSuccess && !user.pending_email && (
                <p className="mt-2 text-xs text-emerald-300">
                  {emailChangeSuccess}
                </p>
              )}
            </div>
          </div>

          <div className="space-y-3 border-t border-slate-800/80 pt-5">
            <label
              htmlFor="settings-base-currency"
              className="block text-xs font-medium uppercase tracking-wider text-slate-400"
            >
              Base Currency (ISO 4217)
            </label>

            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div
                role="group"
                aria-label="Quick currency presets"
                className="flex flex-wrap gap-1.5"
              >
                {CURRENCY_PRESETS.map((code) => {
                  const isActive =
                    baseCurrency.trim().toUpperCase() === code;
                  return (
                    <button
                      key={code}
                      type="button"
                      disabled={updateProfileMutation.isPending}
                      onClick={() => {
                        setBaseCurrency(code);
                        setProfileSuccess(null);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition ${
                        isActive
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                          : 'border-slate-700/80 bg-slate-950/70 text-slate-300 hover:border-slate-600 hover:bg-slate-800'
                      }`}
                    >
                      {code}
                    </button>
                  );
                })}
              </div>

              <input
                id="settings-base-currency"
                type="text"
                required
                maxLength={3}
                value={baseCurrency}
                onChange={(e) => {
                  setBaseCurrency(
                    e.target.value.toUpperCase().replace(/[^A-Z]/g, ''),
                  );
                  setProfileSuccess(null);
                }}
                placeholder="NOK"
                disabled={updateProfileMutation.isPending}
                className="w-28 rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2 font-mono text-sm font-semibold uppercase tracking-wider text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
              />
            </div>

            <p className="text-xs leading-relaxed text-slate-400">
              Your bank accounts keep their native currencies from your bank.
              Base currency is used for budget targets, Safe-to-Spend, and
              automatic FX conversion of foreign transactions.
            </p>

            {baseCurrency.trim().toUpperCase() !==
              user.base_currency.toUpperCase() &&
              /^[A-Z]{3}$/.test(baseCurrency.trim().toUpperCase()) && (
                <div className="animate-expand-in space-y-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-100">
                  <div className="font-semibold text-amber-200">
                    Switching base currency from {user.base_currency.toUpperCase()} to{' '}
                    {baseCurrency.trim().toUpperCase()}
                  </div>
                  <ul className="space-y-1 text-amber-100/90">
                    <li>
                      • Bank account balances and original transaction amounts
                      stay in their native bank currency.
                    </li>
                    <li>
                      • Historical transactions will be revalued into{' '}
                      {baseCurrency.trim().toUpperCase()} using cached/live FX
                      rates.
                    </li>
                  </ul>
                  <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-xs font-medium text-amber-50">
                    <input
                      type="checkbox"
                      checked={convertBudgetIncome}
                      onChange={(e) => setConvertBudgetIncome(e.target.checked)}
                      className="h-4 w-4 rounded border-amber-500/50 bg-slate-950 text-emerald-500 focus:ring-emerald-500"
                    />
                    <span>
                      Convert fixed monthly budget income target using current FX
                      rate
                    </span>
                  </label>
                </div>
              )}
          </div>

          {profileError && (
            <InlineBanner variant="error" message={profileError} />
          )}
          {profileSuccess && (
            <InlineBanner variant="success" message={profileSuccess} />
          )}
          {currencyMigration && (
            <div
              className={`animate-expand-in space-y-1.5 rounded-xl border p-3.5 text-xs ${
                currencyMigration.fx_fallback
                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-100'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-100'
              }`}
            >
              <div className="font-semibold">
                {currencyMigration.fx_fallback
                  ? 'FX rates unavailable — fallback 1.0 rate used'
                  : `Currency migration complete (${currencyMigration.from_currency} → ${currencyMigration.to_currency})`}
              </div>
              <div className="space-y-0.5 text-slate-200">
                <div>
                  • Revalued{' '}
                  <span className="font-mono font-semibold">
                    {currencyMigration.transactions_revalued}
                  </span>{' '}
                  historical{' '}
                  {currencyMigration.transactions_revalued === 1
                    ? 'transaction'
                    : 'transactions'}
                  {currencyMigration.fx_rate_used !== null
                    ? ` (FX rate ${currencyMigration.fx_rate_used.toFixed(4)})`
                    : ''}
                  .
                </div>
                {currencyMigration.budget_income_converted &&
                  currencyMigration.previous_expected_income_minor !== null &&
                  currencyMigration.new_expected_income_minor !== null && (
                    <div>
                      • Converted budget income target from{' '}
                      <span className="font-mono">
                        {formatMinorAmount(
                          currencyMigration.previous_expected_income_minor,
                          currencyMigration.from_currency,
                        )}
                      </span>{' '}
                      to{' '}
                      <span className="font-mono font-semibold">
                        {formatMinorAmount(
                          currencyMigration.new_expected_income_minor,
                          currencyMigration.to_currency,
                        )}
                      </span>
                      .
                    </div>
                  )}
              </div>
            </div>
          )}

          <div className="flex justify-end border-t border-slate-800/80 pt-4">
            <button
              type="submit"
              disabled={updateProfileMutation.isPending || !hasProfileChanges}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {updateProfileMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Saving…</span>
                </>
              ) : (
                <>
                  <Save className="h-4 w-4" />
                  <span>Save Changes</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      <Collapsible open={emailChangeOpen}>
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Change Email Address
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                {emailEnabled
                  ? 'We will send a 24-hour confirmation link to your new email address and notify your current address.'
                  : 'Enter your new email address and current password to update it immediately.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEmailChangeOpen(false)}
              className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
              aria-label="Close email change form"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {emailChangeError && (
            <div className="mb-4">
              <InlineBanner variant="error" message={emailChangeError} />
            </div>
          )}

          <form onSubmit={handleEmailChangeSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="settings-new-email"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  New Email Address
                </label>
                <input
                  id="settings-new-email"
                  type="email"
                  required
                  value={newEmailInput}
                  onChange={(e) => setNewEmailInput(e.target.value)}
                  placeholder="new@example.com"
                  disabled={requestEmailChangeMutation.isPending}
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  htmlFor="settings-email-password"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Current Password
                </label>
                <input
                  id="settings-email-password"
                  type="password"
                  required
                  value={emailChangePassword}
                  onChange={(e) => setEmailChangePassword(e.target.value)}
                  placeholder="Enter your password"
                  disabled={requestEmailChangeMutation.isPending}
                  className={INPUT_CLASS}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={requestEmailChangeMutation.isPending}
                onClick={() => setEmailChangeOpen(false)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={requestEmailChangeMutation.isPending}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
              >
                {requestEmailChangeMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{emailEnabled ? 'Sending…' : 'Updating…'}</span>
                  </>
                ) : (
                  <>
                    <Mail className="h-3.5 w-3.5" />
                    <span>
                      {emailEnabled
                        ? 'Send Confirmation Email'
                        : 'Update Email'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </form>
        </section>
      </Collapsible>

      {/* Delete Account */}
      <section className="rounded-xl border border-rose-500/25 bg-slate-900/70 p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-rose-200">
              Delete Account
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Permanently delete your account, bank connections, transactions,
              budgets, rules, webhooks, tokens, and activity logs. Database
              backups expire according to the server&apos;s backup schedule.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
            className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete Account…</span>
          </button>
        </div>

        <Modal
          open={deleteOpen}
          onClose={closeDeleteModal}
          closeDisabled={deleteAccountMutation.isPending}
          labelledBy="delete-account-modal-title"
          alignBottomOnMobile={false}
          panelClassName="w-full max-w-lg rounded-2xl border border-rose-500/40 bg-slate-900 p-6 shadow-2xl"
        >
          <form onSubmit={handleDeleteAccount} className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/15 text-rose-300">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h2
                    id="delete-account-modal-title"
                    className="text-base font-semibold text-rose-200"
                  >
                    Permanently Delete Account
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    This action is{' '}
                    <strong className="text-rose-200">
                      permanent and cannot be undone
                    </strong>
                    . Export any CSV or JSON backups before continuing.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deleteAccountMutation.isPending}
                onClick={closeDeleteModal}
                aria-label="Close modal"
                className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-rose-500/25 bg-rose-950/25 p-3.5 text-xs text-rose-100/90">
              <p className="font-semibold text-rose-200">
                The following data will be permanently erased:
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-rose-200/85">
                <li>Your user profile, sessions, 2FA, and avatar</li>
                <li>All bank connections, synced accounts, and transactions</li>
                <li>All budgets, categories, rules, and recurring items</li>
                <li>All workspace shares, API/MCP tokens, and webhooks</li>
              </ul>
            </div>

            {deleteError && (
              <InlineBanner variant="error" message={deleteError} />
            )}

            {emailEnabled && (
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-200">
                      Email Confirmation Required
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Send a 6-digit code to{' '}
                      <span className="font-mono text-slate-300">
                        {user.email}
                      </span>{' '}
                      (valid 15 min).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={
                      requestDeleteCodeMutation.isPending ||
                      deleteAccountMutation.isPending
                    }
                    onClick={() => requestDeleteCodeMutation.mutate()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-700 disabled:opacity-60"
                  >
                    {requestDeleteCodeMutation.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Mail className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {deleteCodeSentMessage
                        ? 'Resend code'
                        : 'Send 6-digit confirmation code'}
                    </span>
                  </button>
                </div>

                {deleteCodeSentMessage && (
                  <p className="text-xs text-emerald-300">
                    {deleteCodeSentMessage}
                  </p>
                )}

                <div>
                  <label
                    htmlFor="delete-account-email-code"
                    className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-slate-400"
                  >
                    Email Confirmation Code
                  </label>
                  <input
                    id="delete-account-email-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={deleteEmailCode}
                    onChange={(e) =>
                      setDeleteEmailCode(e.target.value.replace(/\D/g, ''))
                    }
                    placeholder="123456"
                    disabled={deleteAccountMutation.isPending}
                    className="w-full rounded-lg border border-slate-700/80 bg-slate-900 px-3.5 py-2 font-mono text-sm tracking-widest text-slate-100 placeholder:text-slate-500 focus:border-rose-500 focus:outline-none disabled:opacity-60"
                  />
                </div>
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="delete-account-password"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
                >
                  Current Password
                </label>
                <input
                  id="delete-account-password"
                  type="password"
                  required
                  value={deletePassword}
                  onChange={(e) => setDeletePassword(e.target.value)}
                  placeholder="Enter your password"
                  disabled={deleteAccountMutation.isPending}
                  className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-rose-500 focus:outline-none disabled:opacity-60"
                />
              </div>

              {user.totp_enabled && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="delete-account-totp"
                      className="block text-xs font-medium uppercase tracking-wider text-slate-400"
                    >
                      {deleteUseRecovery
                        ? 'Recovery Code'
                        : 'Authenticator Code'}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteUseRecovery((prev) => !prev);
                        setDeleteTotpCode('');
                      }}
                      className="text-[11px] font-medium text-slate-400 underline hover:text-slate-200"
                    >
                      {deleteUseRecovery
                        ? 'Use authenticator'
                        : 'Use recovery code'}
                    </button>
                  </div>
                  <input
                    id="delete-account-totp"
                    type="text"
                    required
                    value={deleteTotpCode}
                    onChange={(e) => setDeleteTotpCode(e.target.value)}
                    placeholder={deleteUseRecovery ? 'XXXX-XXXX' : '123456'}
                    disabled={deleteAccountMutation.isPending}
                    className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-rose-500 focus:outline-none disabled:opacity-60"
                  />
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="delete-account-confirm"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Type <span className="font-mono text-rose-300">DELETE</span> to
                confirm
              </label>
              <input
                id="delete-account-confirm"
                type="text"
                required
                value={deleteConfirmText}
                onChange={(e) => setDeleteConfirmText(e.target.value)}
                placeholder="DELETE"
                disabled={deleteAccountMutation.isPending}
                className="w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-rose-500 focus:outline-none disabled:opacity-60"
              />
            </div>

            {user.is_admin && (
              <p className="text-xs text-slate-400">
                As an administrator, your account cannot be deleted if you are
                the last remaining admin while other users still exist.
              </p>
            )}

            <div className="flex justify-end gap-2.5 border-t border-slate-800 pt-4">
              <button
                type="button"
                disabled={deleteAccountMutation.isPending}
                onClick={closeDeleteModal}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  deleteAccountMutation.isPending ||
                  deleteConfirmText.trim() !== 'DELETE' ||
                  !deletePassword ||
                  (emailEnabled && deleteEmailCode.trim().length !== 6)
                }
                className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deleteAccountMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Deleting Account…</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Permanently Delete My Account</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </Modal>
      </section>
    </div>
  );
}

const SHARE_PERMISSION_FORM_OPTIONS: SelectOption[] = [
  {
    value: 'read',
    label: 'Read-only — View accounts, transactions, budget & health',
  },
  {
    value: 'write',
    label: 'Can modify — Categorize transactions, edit budget, rules & sync',
  },
];

const SHARE_PERMISSION_ROW_OPTIONS: SelectOption[] = [
  {
    value: 'read',
    label: 'Read-only',
    subtitle: 'View accounts, transactions, budget & health',
  },
  {
    value: 'write',
    label: 'Can modify',
    subtitle: 'Categorize transactions, edit budget, rules & sync',
  },
];

function formatSharePermissionLabel(permission: string): string {
  return permission === 'write' ? 'Can modify' : 'Read-only';
}

function SharingSection({
  onSelectWorkspace,
}: {
  onSelectWorkspace?: (ownerId: string) => void;
}) {
  const queryClient = useQueryClient();

  const [email, setEmail] = useState('');
  const [permission, setPermission] = useState<SharePermission>('read');
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listSuccess, setListSuccess] = useState<string | null>(null);

  const sharesQuery = useQuery({
    queryKey: ['shares'],
    queryFn: api.listShares,
  });

  const createShareMutation = useMutation({
    mutationFn: api.createShare,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['shares'] });
      setEmail('');
      setPermission('read');
      setFormError(null);
      setFormSuccess(`Workspace shared with ${created.display_name || created.email}.`);
    },
    onError: (error) => {
      setFormSuccess(null);
      setFormError(getErrorMessage(error));
    },
  });

  const updateShareMutation = useMutation({
    mutationFn: ({
      id,
      permission: nextPermission,
    }: {
      id: string;
      permission: SharePermission;
    }) => api.updateShare(id, { permission: nextPermission }),
    onSuccess: (updated) => {
      void queryClient.invalidateQueries({ queryKey: ['shares'] });
      setListError(null);
      setListSuccess(
        `Updated access for ${updated.display_name || updated.email} to ${formatSharePermissionLabel(updated.permission)}.`,
      );
    },
    onError: (error) => {
      setListSuccess(null);
      setListError(getErrorMessage(error));
    },
  });

  const deleteShareMutation = useMutation({
    mutationFn: ({ id }: { id: string; action: 'revoke' | 'leave'; label: string }) =>
      api.deleteShare(id),
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['shares'] });
      setListError(null);
      setListSuccess(
        variables.action === 'leave'
          ? `Left ${variables.label}'s workspace.`
          : `Revoked access for ${variables.label}.`,
      );
    },
    onError: (error) => {
      setListSuccess(null);
      setListError(getErrorMessage(error));
    },
  });

  function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setFormError('Email address is required.');
      return;
    }

    createShareMutation.mutate({
      email: trimmedEmail,
      permission,
    });
  }

  const ownedShares = sharesQuery.data?.owned_shares ?? [];
  const sharedWithMe = sharesQuery.data?.shared_with_me ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
          Sharing
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Share your financial workspace with trusted people or open workspaces
          shared with you.
        </p>
      </div>

      {/* Share your workspace */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-slate-100">
            Share your workspace
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Security settings, 2FA, sessions, API tokens, and bank connections
            always remain private to you.
          </p>
        </div>

        <form onSubmit={handleCreateSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_1.4fr]">
            <div>
              <label
                htmlFor="share-guest-email"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Email Address
              </label>
              <input
                id="share-guest-email"
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setFormSuccess(null);
                }}
                placeholder="partner@example.com"
                disabled={createShareMutation.isPending}
                className={INPUT_CLASS}
              />
            </div>

            <div>
              <label
                htmlFor="share-guest-permission"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
              >
                Permission
              </label>
              <SelectDropdown
                id="share-guest-permission"
                ariaLabel="Share permission"
                value={permission}
                onChange={(val) => {
                  setPermission(val === 'write' ? 'write' : 'read');
                  setFormSuccess(null);
                }}
                options={SHARE_PERMISSION_FORM_OPTIONS}
                disabled={createShareMutation.isPending}
              />
            </div>
          </div>

          {formError && <InlineBanner variant="error" message={formError} />}
          {formSuccess && (
            <InlineBanner variant="success" message={formSuccess} />
          )}

          <div className="flex justify-end border-t border-slate-800/80 pt-4">
            <button
              type="submit"
              disabled={createShareMutation.isPending || !email.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/40 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {createShareMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Sharing…</span>
                </>
              ) : (
                <>
                  <UserPlus className="h-4 w-4" />
                  <span>Share Workspace</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {listError && <InlineBanner variant="error" message={listError} />}
      {listSuccess && <InlineBanner variant="success" message={listSuccess} />}

      {sharesQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-800 bg-slate-900/70 py-12 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading sharing settings…</span>
        </div>
      ) : sharesQuery.isError ? (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-6">
          <InlineBanner
            variant="error"
            message={getErrorMessage(sharesQuery.error)}
          />
          <button
            type="button"
            onClick={() => void sharesQuery.refetch()}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* People with access to your account */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  People with access to your account
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Manage permissions or revoke access at any time.
                </p>
              </div>
              <span className="rounded-full border border-slate-700/80 bg-slate-950/60 px-2.5 py-0.5 font-mono text-xs text-slate-300">
                {ownedShares.length}
              </span>
            </div>

            {ownedShares.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-6 text-center text-xs text-slate-400">
                You haven&apos;t shared your workspace with anyone yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {ownedShares.map((share) => {
                  const isUpdating =
                    updateShareMutation.isPending &&
                    updateShareMutation.variables?.id === share.id;
                  const isDeleting =
                    deleteShareMutation.isPending &&
                    deleteShareMutation.variables?.id === share.id;
                  const rowBusy = isUpdating || isDeleting;
                  const normalizedPerm: SharePermission =
                    share.permission === 'write' ? 'write' : 'read';

                  return (
                    <div
                      key={share.id}
                      className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <UserAvatar
                          name={share.display_name || share.email}
                          avatarUrl={share.avatar_url}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium text-slate-100">
                            {share.display_name}
                          </div>
                          <div className="truncate text-xs text-slate-400">
                            {share.email}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <SelectDropdown
                          compact
                          ariaLabel={`Permission for ${share.display_name || share.email}`}
                          value={normalizedPerm}
                          onChange={(val) => {
                            const nextPermission: SharePermission =
                              val === 'write' ? 'write' : 'read';
                            if (nextPermission === normalizedPerm) return;
                            setListError(null);
                            setListSuccess(null);
                            updateShareMutation.mutate({
                              id: share.id,
                              permission: nextPermission,
                            });
                          }}
                          options={SHARE_PERMISSION_ROW_OPTIONS}
                          disabled={rowBusy}
                          className="w-36"
                        />

                        <button
                          type="button"
                          disabled={rowBusy}
                          aria-label={`Revoke access for ${share.display_name || share.email}`}
                          onClick={() => {
                            setListError(null);
                            setListSuccess(null);
                            deleteShareMutation.mutate({
                              id: share.id,
                              action: 'revoke',
                              label: share.display_name || share.email,
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isDeleting ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          <span>Revoke</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Accounts shared with you */}
          <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Accounts shared with you
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Switch into another person&apos;s workspace or leave access
                  you no longer need.
                </p>
              </div>
              <span className="rounded-full border border-slate-700/80 bg-slate-950/60 px-2.5 py-0.5 font-mono text-xs text-slate-300">
                {sharedWithMe.length}
              </span>
            </div>

            {sharedWithMe.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 px-4 py-6 text-center text-xs text-slate-400">
                No workspaces have been shared with you yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-800/80">
                {sharedWithMe.map((item) => {
                  const isLeaving =
                    deleteShareMutation.isPending &&
                    deleteShareMutation.variables?.id === item.id;
                  const isWrite = item.permission === 'write';

                  return (
                    <div
                      key={item.id}
                      className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <UserAvatar
                          name={item.owner_display_name || item.owner_email}
                          avatarUrl={item.owner_avatar_url}
                          size="md"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium text-slate-100">
                              {item.owner_display_name}
                            </span>
                            <span className="rounded border border-slate-700/80 bg-slate-950/80 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-300">
                              {item.owner_base_currency}
                            </span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                isWrite
                                  ? 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                                  : 'border-slate-700 bg-slate-800 text-slate-300'
                              }`}
                            >
                              {formatSharePermissionLabel(item.permission)}
                            </span>
                          </div>
                          <div className="truncate text-xs text-slate-400">
                            {item.owner_email}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <button
                          type="button"
                          disabled={isLeaving}
                          onClick={() => onSelectWorkspace?.(item.owner_user_id)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <span>Open</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>

                        <button
                          type="button"
                          disabled={isLeaving}
                          onClick={() => {
                            setListError(null);
                            setListSuccess(null);
                            deleteShareMutation.mutate({
                              id: item.id,
                              action: 'leave',
                              label: item.owner_display_name || item.owner_email,
                            });
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isLeaving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : null}
                          <span>Leave</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function AboutSection() {
  const changelogQuery = useQuery({
    queryKey: ['changelog'],
    queryFn: api.getChangelog,
    staleTime: 300_000,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
            About OpenFlow
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Installed release version and full changelog history.
          </p>
        </div>

        {changelogQuery.data && (
          <div className="inline-flex w-fit items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2">
            <History className="h-4 w-4 text-emerald-400" />
            <span className="text-xs text-slate-300">Version</span>
            <span className="font-mono text-sm font-semibold text-emerald-300">
              v{changelogQuery.data.version}
            </span>
          </div>
        )}
      </div>

      {changelogQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2.5 rounded-xl border border-slate-800 bg-slate-900/70 py-16 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading release history…</span>
        </div>
      ) : changelogQuery.isError ? (
        <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-6">
          <InlineBanner
            variant="error"
            message={getErrorMessage(changelogQuery.error)}
          />
          <button
            type="button"
            onClick={() => void changelogQuery.refetch()}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            Retry
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {(changelogQuery.data?.releases ?? []).map((release, idx) => (
            <section
              key={release.version}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                    {idx === 0 && <Sparkles className="h-3 w-3" />}v
                    {release.version}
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
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                      {section.title}
                    </h2>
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
  );
}

/**
 * Unified Settings view containing Profile & Currency, Sharing, Security,
 * API & MCP (with OpenAPI Docs link), and About / Release History sections.
 */
export function SettingsTab({
  user,
  onSignedOut,
  onSelectWorkspace,
}: SettingsTabProps) {
  const [activeSection, setActiveSection] =
    useState<SettingsSection>('profile');

  return (
    <div className="grid gap-6 lg:grid-cols-[240px_1fr] lg:items-start">
      {/* Section Switcher: Horizontal pills on mobile, sidebar on desktop */}
      <aside aria-label="Settings sections" className="lg:sticky lg:top-24">
        <div className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:rounded-xl lg:border lg:border-slate-800 lg:bg-slate-900/70 lg:p-2">
          {SECTIONS.map(({ id, label, description, icon: Icon }) => {
            const isActive = activeSection === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setActiveSection(id)}
                className={`flex shrink-0 items-center gap-2.5 rounded-full border px-3.5 py-2 text-left text-xs font-medium transition lg:w-full lg:rounded-lg lg:border-0 lg:px-3 lg:py-2.5 ${
                  isActive
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 lg:bg-slate-800 lg:text-slate-50'
                    : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200 lg:bg-transparent lg:hover:bg-slate-800/50'
                }`}
              >
                <Icon
                  className={`h-4 w-4 shrink-0 ${
                    isActive ? 'text-emerald-400' : 'text-slate-400'
                  }`}
                />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold lg:text-sm">
                    {label}
                  </div>
                  <div className="hidden truncate text-[11px] text-slate-400 lg:block">
                    {description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Active Section Content */}
      <div className="min-w-0">
        {activeSection === 'profile' && (
          <ProfileSection user={user} onSignedOut={onSignedOut} />
        )}

        {activeSection === 'sharing' && (
          <SharingSection onSelectWorkspace={onSelectWorkspace} />
        )}

        {activeSection === 'security' && (
          <SecurityTab
            userEmail={user.email}
            onSignedOut={onSignedOut}
          />
        )}

        {activeSection === 'api' && (
          <div className="space-y-6">
            <section className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                  <BookOpen className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    OpenAPI Swagger Docs
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Explore interactive REST endpoints, schemas, and auth
                    headers.
                  </p>
                </div>
              </div>

              <a
                href="/api/docs"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-emerald-500/40 hover:bg-slate-800 hover:text-emerald-200"
              >
                <span>Open /api/docs</span>
                <ExternalLink className="h-3.5 w-3.5 text-slate-400" />
              </a>
            </section>

            <TokensTab />
          </div>
        )}

        {activeSection === 'webhooks' && <WebhooksPanel />}

        {activeSection === 'activity' && (
          <div className="space-y-4">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-slate-50 sm:text-2xl">
                Activity &amp; Access Log
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Audit trail of changes, API &amp; MCP reads, and shared workspace access.
              </p>
            </div>
            <AuditLogsPanel currentUserId={user.id} />
          </div>
        )}

        {activeSection === 'about' && <AboutSection />}
      </div>
    </div>
  );
}

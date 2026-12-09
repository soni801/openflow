import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  MailPlus,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { type CreateInvitationResponse, api } from '../lib/api';
import { formatDateTime, getErrorMessage } from '../lib/format';

interface AdminInvitationsSectionProps {
  emailEnabled: boolean;
}

const INPUT_CLASS =
  'w-full rounded-lg border border-slate-700/80 bg-slate-950/70 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60';

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'pending':
      return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
    case 'accepted':
      return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    case 'revoked':
      return 'border-rose-500/30 bg-rose-500/10 text-rose-300';
    default:
      return 'border-slate-700 bg-slate-800 text-slate-400';
  }
}

export function AdminInvitationsSection({
  emailEnabled,
}: AdminInvitationsSectionProps) {
  const queryClient = useQueryClient();
  const [inviteEmail, setInviteEmail] = useState('');
  const [expiresInDays, setExpiresInDays] = useState(7);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdInvite, setCreatedInvite] =
    useState<CreateInvitationResponse | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const invitationsQuery = useQuery({
    queryKey: ['admin', 'invitations'],
    queryFn: api.listInvitations,
  });

  const createMutation = useMutation({
    mutationFn: api.createInvitation,
    onSuccess: (res) => {
      setInviteEmail('');
      setFormError(null);
      setCreatedInvite(res);
      setCopiedUrl(false);
      void queryClient.invalidateQueries({ queryKey: ['admin', 'invitations'] });
    },
    onError: (err) => {
      setFormError(getErrorMessage(err));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: api.revokeInvitation,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['admin', 'invitations'] });
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const trimmed = inviteEmail.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setFormError('Please enter a valid email address.');
      return;
    }
    createMutation.mutate({
      email: trimmed,
      expires_in_days: expiresInDays,
    });
  }

  async function handleCopyInviteUrl() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.invite_url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // Clipboard API may be unavailable in insecure contexts; user can still select text
    }
  }

  const invitations = invitationsQuery.data ?? [];

  return (
    <section className="space-y-5 rounded-xl border border-slate-800 bg-slate-900/70 p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <UserPlus className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-slate-100">
                User Invitations
              </h2>
              <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                Admin
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Invite specific email addresses to create an account, even when
              public registration is disabled.
            </p>
          </div>
        </div>
      </div>

      <form
        onSubmit={handleSubmit}
        className="grid gap-3 sm:grid-cols-[1fr_150px_auto]"
        noValidate
      >
        <div>
          <label
            htmlFor="invite-email"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
          >
            Recipient Email
          </label>
          <input
            id="invite-email"
            type="email"
            required
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
            placeholder="family@example.com"
            disabled={createMutation.isPending}
            className={INPUT_CLASS}
          />
        </div>

        <div>
          <label
            htmlFor="invite-expiry"
            className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-slate-400"
          >
            Expires In
          </label>
          <select
            id="invite-expiry"
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(Number(e.target.value))}
            disabled={createMutation.isPending}
            className={INPUT_CLASS}
          >
            <option value={1}>1 day</option>
            <option value={3}>3 days</option>
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
          </select>
        </div>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={createMutation.isPending}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
          >
            {createMutation.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Creating…</span>
              </>
            ) : (
              <>
                <MailPlus className="h-4 w-4" />
                <span>
                  {emailEnabled ? 'Send Invitation' : 'Create Invite Link'}
                </span>
              </>
            )}
          </button>
        </div>
      </form>

      {formError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{formError}</span>
        </div>
      )}

      {createdInvite && (
        <div
          role="status"
          className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-100"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <p className="font-medium text-emerald-50">
                  Invitation created for {createdInvite.invitation.email}
                </p>
                <p className="mt-0.5 text-xs text-emerald-200/80">
                  {createdInvite.email_sent
                    ? 'An invitation email has been sent. You can also copy the one-time link below.'
                    : createdInvite.email_error
                      ? createdInvite.email_error
                      : 'SMTP is not configured on this server. Copy and share this one-time link manually.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCreatedInvite(null)}
              aria-label="Dismiss invitation link"
              className="rounded p-1 text-emerald-300/80 hover:bg-emerald-500/20 hover:text-emerald-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="flex-1 overflow-x-auto rounded-lg border border-emerald-500/30 bg-slate-950/80 px-3 py-2 font-mono text-xs text-slate-200">
              {createdInvite.invite_url}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyInviteUrl()}
              className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-100 transition hover:bg-emerald-500/30"
            >
              {copiedUrl ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Link</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {invitationsQuery.isLoading ? (
        <div className="flex items-center gap-2 py-4 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>Loading invitations…</span>
        </div>
      ) : invitationsQuery.error ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{getErrorMessage(invitationsQuery.error)}</span>
        </div>
      ) : invitations.length === 0 ? (
        <p className="text-sm text-slate-500">
          No invitations sent yet.
        </p>
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-800/80 bg-slate-950/40">
          <ul className="divide-y divide-slate-800/80">
            {invitations.map((inv) => {
              const isRevoking =
                revokeMutation.isPending && revokeMutation.variables === inv.id;

              return (
                <li
                  key={inv.id}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-slate-100">
                        {inv.email}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-medium capitalize ${statusBadgeClass(inv.status)}`}
                      >
                        {inv.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                      <span>Invited by {inv.invited_by_name}</span>
                      <span>Created {formatDateTime(inv.created_at)}</span>
                      {inv.accepted_at ? (
                        <span>Accepted {formatDateTime(inv.accepted_at)}</span>
                      ) : inv.revoked_at ? (
                        <span>Revoked {formatDateTime(inv.revoked_at)}</span>
                      ) : (
                        <span>Expires {formatDateTime(inv.expires_at)}</span>
                      )}
                    </div>
                  </div>

                  {inv.status === 'pending' && (
                    <div className="shrink-0">
                      <button
                        type="button"
                        disabled={isRevoking}
                        onClick={() => revokeMutation.mutate(inv.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-800/60 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        <span>Revoke</span>
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

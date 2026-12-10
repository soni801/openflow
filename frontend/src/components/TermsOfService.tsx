import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Printer } from 'lucide-react';
import { type MouseEvent, useEffect } from 'react';
import { api } from '../lib/api';
import { extractMarkdownTitle, LegalMarkdown } from './LegalMarkdown';
import { navigateToPrivacy, useNoIndexMeta } from './PrivacyPolicy';

export interface TermsOfServicePageProps {
  onBack: () => void;
}

export function navigateToTerms(event?: MouseEvent<HTMLAnchorElement>) {
  if (
    event &&
    (event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0)
  ) {
    return;
  }
  event?.preventDefault();
  window.history.pushState({}, '', '/terms');
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function TermsOfServicePage({ onBack }: TermsOfServicePageProps) {
  useNoIndexMeta();

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const authConfigQuery = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: api.getAuthConfig,
    staleTime: 0,
  });

  const config = authConfigQuery.data;
  const operatorName = config?.privacy_operator_name?.trim() || null;
  const contactEmail = config?.privacy_contact_email?.trim() || null;
  const visibility = config?.privacy_operator_details_visibility ?? 'public';
  const shutdownNoticeDays = config?.privacy_shutdown_notice_days ?? 30;
  const terminationNoticeDays = config?.terms_termination_notice_days ?? 14;
  const backupRetentionDays = config?.privacy_backup_retention_days ?? null;
  const termsVersion = config?.terms_version?.trim() || null;
  const termsUpdatedAt = config?.terms_updated_at?.trim() || null;
  const externalPrivacyUrl = config?.privacy_policy_url?.trim() || null;
  const externalTermsUrl = config?.terms_url?.trim() || null;
  const hasCustomTerms = Boolean(config?.has_custom_terms);

  const legalDocsQuery = useQuery({
    queryKey: ['legal', 'documents'],
    queryFn: api.getLegalDocuments,
    enabled: hasCustomTerms && !externalTermsUrl,
    staleTime: 0,
  });

  useEffect(() => {
    if (externalTermsUrl) {
      window.location.replace(externalTermsUrl);
    }
  }, [externalTermsUrl]);

  const customMarkdown = legalDocsQuery.data?.terms_markdown?.trim() || null;
  const customParsed = customMarkdown
    ? extractMarkdownTitle(customMarkdown)
    : null;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 antialiased">
      <header className="no-print animate-fade-in sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-5 py-3 sm:px-8">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span className="font-semibold tracking-tight text-slate-100">
              OpenFlow
            </span>
            <span className="text-slate-600">/</span>
            <span className="text-emerald-400/90">Terms of Service</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-700 hover:text-slate-100"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Print / PDF</span>
            </button>
            <button
              type="button"
              onClick={onBack}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back</span>
            </button>
          </div>
        </div>
      </header>

      <main className="legal-document mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-14">
        {externalTermsUrl ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
            <h1 className="text-2xl font-bold tracking-tight text-slate-50">
              Terms of Service
            </h1>
            <p className="mt-3 text-sm text-slate-300">
              Redirecting to the instance&apos;s external Terms of Service…
            </p>
            <a
              href={externalTermsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <span>Open Terms of Service</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        ) : authConfigQuery.isLoading ||
          (hasCustomTerms && legalDocsQuery.isLoading) ? (
          <div className="space-y-4 py-4">
            <div className="h-9 w-56 animate-pulse rounded-lg bg-slate-900" />
            <div className="h-4 w-40 animate-pulse rounded bg-slate-900" />
            <div className="h-24 w-full animate-pulse rounded-xl bg-slate-900/70" />
          </div>
        ) : customParsed ? (
          <>
            <div
              className="animate-stagger-in border-b border-slate-800 pb-8"
              style={{ animationDelay: '0ms' }}
            >
              <h1 className="text-3xl font-bold tracking-tight text-slate-50 sm:text-4xl">
                {customParsed.title ?? 'Terms of Service'}
              </h1>
              {(termsUpdatedAt || termsVersion) && (
                <p className="mt-2 text-xs text-slate-400">
                  {termsUpdatedAt && (
                    <span>Last updated: {termsUpdatedAt}</span>
                  )}
                  {termsUpdatedAt && termsVersion && <span> · </span>}
                  {termsVersion && <span>Version {termsVersion}</span>}
                </p>
              )}
            </div>
            <LegalMarkdown markdown={customParsed.body} />
          </>
        ) : (
          <>
        <div
          className="animate-stagger-in border-b border-slate-800 pb-8"
          style={{ animationDelay: '0ms' }}
        >
          <h1 className="text-3xl font-bold tracking-tight text-slate-50 sm:text-4xl">
            Terms of Service
          </h1>
          {(termsUpdatedAt || termsVersion) && (
            <p className="mt-2 text-xs text-slate-400">
              {termsUpdatedAt && <span>Last updated: {termsUpdatedAt}</span>}
              {termsUpdatedAt && termsVersion && <span> · </span>}
              {termsVersion && <span>Version {termsVersion}</span>}
            </p>
          )}
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            These terms govern your use of this OpenFlow instance.{' '}
            {operatorName ? (
              <>
                This instance is operated privately by{' '}
                <strong className="text-slate-200">{operatorName}</strong>.
              </>
            ) : visibility === 'authenticated' ? (
              'This instance is operated privately by the operator (full name is shown to signed-in users).'
            ) : (
              'This instance is operated privately by the operator.'
            )}{' '}
            By creating an account, you agree to these terms.
          </p>
        </div>

        <article
          className="animate-stagger-in divide-y divide-slate-800/80 text-[15px] leading-7 text-slate-300"
          style={{ animationDelay: '100ms' }}
        >
          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">1.</span>
              Free and private operation
            </h2>
            <p className="mt-3">
              This service is provided free of charge as a private,
              non-commercial deployment. It is offered without any guarantee of
              uptime or against data loss. You are encouraged to keep your own
              regular CSV or JSON exports.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">2.</span>
              Eligibility and your account
            </h2>
            <p className="mt-3">
              You must be at least 18 years old to create an account. You are
              responsible for keeping your password, two-factor authentication
              codes, and API tokens confidential.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">3.</span>
              Acceptable use
            </h2>
            <p className="mt-3">
              You may use this instance only for lawful personal budgeting. You
              must not attempt to gain unauthorized access to other users&apos;
              accounts or the underlying server, disrupt or overload the
              service, or misuse webhooks, API tokens, or MCP integrations.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">4.</span>
              Open Banking
            </h2>
            <p className="mt-3">
              Bank data is retrieved by Enable Banking Oy (an authorized account
              information service provider regulated by the Finnish Financial
              Supervisory Authority (FIN-FSA)) under{' '}
              <a
                href="https://auth.enablebanking.com/privacy"
                target="_blank"
                rel="noreferrer"
                className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
              >
                Enable Banking&apos;s terms and privacy notice
              </a>
              . You may disconnect a bank at any time and choose whether
              imported transactions are deleted or kept as manual records.
              Choosing to keep them as manual records means your consent to
              store any sensitive personal data they contain continues until you
              delete those records or your account.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">5.</span>
              Shared workspaces
            </h2>
            <p className="mt-3">
              When you share your workspace with another user, they can view (or
              edit, with write permission) your workspace data. If the owner
              deletes their account, all workspace data and shares are deleted
              immediately. If a shared member deletes their account, their
              access is removed while the owner&apos;s data remains intact.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">6.</span>
              Limitation of liability and no financial advice
            </h2>
            <p className="mt-3">
              Calculations, budget suggestions, and health scores are budgeting
              aids only, not financial, tax, or legal advice. The operator is
              not liable for indirect loss, data loss, or decisions based on
              calculations or budget suggestions in the service. This limitation
              does not apply in cases of intent or gross negligence.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">7.</span>
              Termination and shutdown
            </h2>
            <div className="mt-3 space-y-2.5">
              <p>
                You may delete your account at any time in Settings → Profile →
                Delete Account. If the operator terminates your access for
                reasons other than a security breach or misuse, you will receive
                at least <strong>{terminationNoticeDays} days</strong>&apos;
                advance notice and an opportunity to export your data before
                deletion.
              </p>
              <p>
                If the operator shuts down the instance, users will receive at
                least <strong>{shutdownNoticeDays} days</strong>&apos; advance
                notice with an export window before live data is deleted.{' '}
                {backupRetentionDays !== null
                  ? `Backups rotate out after ${backupRetentionDays} days.`
                  : 'Backups rotate out according to the server’s backup cycle.'}
              </p>
            </div>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">8.</span>
              Changes to these terms
            </h2>
            <p className="mt-3">
              Material changes to these terms are notified in the app and by
              email (where email delivery is enabled) before they take effect.
            </p>
          </section>

          <section className="py-7">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">9.</span>
              Privacy and governing law
            </h2>
            <div className="mt-3 space-y-2.5">
              <p>
                Processing of personal data is described in the{' '}
                {externalPrivacyUrl ? (
                  <a
                    href={externalPrivacyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                  >
                    Privacy Policy
                  </a>
                ) : (
                  <a
                    href="/privacy"
                    onClick={navigateToPrivacy}
                    className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                  >
                    Privacy Policy
                  </a>
                )}
                .{' '}
                {contactEmail && (
                  <>
                    Questions may be sent to{' '}
                    <a
                      href={`mailto:${contactEmail}`}
                      className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                    >
                      {contactEmail}
                    </a>
                    .
                  </>
                )}
              </p>
              <p className="font-medium text-slate-100">
                This agreement is governed by Norwegian law.
              </p>
            </div>
          </section>
        </article>
          </>
        )}

        <footer className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 pt-8 text-xs text-slate-500">
          <span>
            Terms of Service
            {termsVersion ? ` v${termsVersion}` : ''}
            {termsUpdatedAt ? ` · ${termsUpdatedAt}` : ''}
          </span>
          <button
            type="button"
            onClick={onBack}
            className="no-print inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-300 transition hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Return to OpenFlow</span>
          </button>
        </footer>
      </main>
    </div>
  );
}

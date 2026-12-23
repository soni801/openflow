import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, Printer } from 'lucide-react';
import { type MouseEvent, useEffect } from 'react';
import { api } from '../lib/api';
import { extractMarkdownTitle, LegalMarkdown } from './LegalMarkdown';

export interface PrivacyPolicyPageProps {
  onBack: () => void;
}

export function navigateToPrivacy(event?: MouseEvent<HTMLAnchorElement>) {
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
  window.history.pushState({}, '', '/privacy');
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function useNoIndexMeta() {
  useEffect(() => {
    const existing = document.querySelector('meta[name="robots"]');
    const created = !existing;
    const meta = existing ?? document.createElement('meta');
    const prevContent = meta.getAttribute('content');
    meta.setAttribute('name', 'robots');
    meta.setAttribute('content', 'noindex, nofollow');
    if (created) {
      document.head.appendChild(meta);
    }
    return () => {
      if (created) {
        meta.remove();
      } else if (prevContent !== null) {
        meta.setAttribute('content', prevContent);
      } else {
        meta.removeAttribute('content');
      }
    };
  }, []);
}

const TOC_TITLES = [
  'Who is responsible for your personal data',
  'Personal data we process',
  'Purposes and legal bases',
  'Legitimate interest and your right to object',
  'Recipients and data processors',
  'Transfers outside the EU/EEA',
  'Storage periods, deletion, and security',
  'Cookies and local browser storage',
  'Profiling and automated assessments',
  'Your rights and how to complain',
  'Age limit',
  'Changes to this privacy policy',
] as const;

const BANK_PROVIDERS = [
  {
    name: 'Enable Banking Oy',
    role: 'Independent data controller (chosen by you)',
    country: 'Finland (EEA)',
    purpose:
      'Retrieves accounts, balances and transactions from European banks through your own Enable Banking application. When you connect or sync manually, your IP address and browser details are sent along.',
    privacyUrl: 'https://auth.enablebanking.com/privacy',
  },
  {
    name: 'SimpleFIN (One Part Rain, LLC)',
    role: 'Independent data controller (chosen by you)',
    country: 'United States',
    purpose:
      'Retrieves accounts, balances and transactions from US and Canadian banks through your own SimpleFIN account.',
    privacyUrl: 'https://beta-bridge.simplefin.org/info/privacy',
  },
  {
    name: 'Teller, Inc.',
    role: 'Independent data controller (optional; enabled by operator)',
    country: 'United States',
    purpose:
      'Retrieves accounts, balances and transactions from US banks through the operator’s Teller application. The bank login opens in a window that your browser loads from Teller.',
    privacyUrl: 'https://teller.io/legal/user/privacy/',
  },
];

export function PrivacyPolicyPage({ onBack }: PrivacyPolicyPageProps) {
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
  const operatorAddress = config?.privacy_operator_address?.trim() || null;
  const operatorOrgNumber =
    config?.privacy_operator_org_number?.trim() || null;
  const contactEmail = config?.privacy_contact_email?.trim() || null;
  const visibility = config?.privacy_operator_details_visibility ?? 'public';
  const auditRetentionDays = config?.audit_log_retention_days ?? 365;
  const processors = config?.privacy_processors ?? [];
  const thirdCountryTransfers =
    config?.privacy_third_country_transfers?.trim() || null;
  const tellerConfigured = Boolean(config?.teller_configured);
  const bankProviders = BANK_PROVIDERS.filter(
    (provider) => provider.name !== 'Teller, Inc.' || tellerConfigured,
  );
  const emailEnabled = Boolean(config?.email_enabled);
  const policyVersion = config?.privacy_policy_version?.trim() || null;
  const policyUpdatedAt = config?.privacy_policy_updated_at?.trim() || null;
  const externalPrivacyUrl = config?.privacy_policy_url?.trim() || null;
  const hasCustomPrivacy = Boolean(config?.has_custom_privacy_policy);
  const instanceOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';

  const legalDocsQuery = useQuery({
    queryKey: ['legal', 'documents'],
    queryFn: api.getLegalDocuments,
    enabled: hasCustomPrivacy && !externalPrivacyUrl,
    staleTime: 0,
  });

  useEffect(() => {
    if (externalPrivacyUrl) {
      window.location.replace(externalPrivacyUrl);
    }
  }, [externalPrivacyUrl]);

  const customMarkdown = legalDocsQuery.data?.privacy_markdown?.trim() || null;
  const customParsed = customMarkdown
    ? extractMarkdownTitle(customMarkdown)
    : null;

  const hasMailProcessorListed = processors.some((p) => {
    const text = `${p.name} ${p.purpose}`.toLowerCase();
    return (
      text.includes('smtp') ||
      text.includes('mail') ||
      text.includes('e-post') ||
      text.includes('email')
    );
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-200 antialiased">
      <header className="no-print animate-fade-in sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-5 py-3 sm:px-8">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <span className="font-semibold tracking-tight text-slate-100">
              OpenFlow
            </span>
            <span className="text-slate-600">/</span>
            <span className="text-emerald-400/90">Privacy Policy</span>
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
        {externalPrivacyUrl ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-6">
            <h1 className="text-2xl font-bold tracking-tight text-slate-50">
              Privacy Policy
            </h1>
            <p className="mt-3 text-sm text-slate-300">
              Redirecting to the instance&apos;s external Privacy Policy…
            </p>
            <a
              href={externalPrivacyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400"
            >
              <span>Open Privacy Policy</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        ) : authConfigQuery.isLoading ||
          (hasCustomPrivacy && legalDocsQuery.isLoading) ? (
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
                {customParsed.title ?? 'Privacy Policy'}
              </h1>
              {(policyUpdatedAt || policyVersion) && (
                <p className="mt-2 text-xs text-slate-400">
                  {policyUpdatedAt && (
                    <span>Last updated: {policyUpdatedAt}</span>
                  )}
                  {policyUpdatedAt && policyVersion && <span> · </span>}
                  {policyVersion && <span>Version {policyVersion}</span>}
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
            Privacy Policy
          </h1>
          {(policyUpdatedAt || policyVersion) && (
            <p className="mt-2 text-xs text-slate-400">
              {policyUpdatedAt && <span>Last updated: {policyUpdatedAt}</span>}
              {policyUpdatedAt && policyVersion && <span> · </span>}
              {policyVersion && <span>Version {policyVersion}</span>}
            </p>
          )}
          <p className="mt-4 text-sm leading-relaxed text-slate-400">
            This notice explains how personal data is processed when you use
            this OpenFlow instance ({instanceOrigin}), in accordance with
            Norwegian law, the GDPR, and the Electronic Communications Act
            (ekomloven).
          </p>
        </div>

        <nav
          aria-label="Contents"
          className="no-print animate-stagger-in border-b border-slate-800/80 py-6"
          style={{ animationDelay: '70ms' }}
        >
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Contents
          </h2>
          <ol className="mt-3 grid gap-x-8 gap-y-1.5 text-xs sm:grid-cols-2">
            {TOC_TITLES.map((title, idx) => (
              <li key={title}>
                <a
                  href={`#sec-${idx + 1}`}
                  className="inline-flex items-baseline gap-2 text-slate-300 transition hover:text-emerald-300 hover:underline"
                >
                  <span className="w-5 shrink-0 font-mono text-emerald-400/80">
                    {idx + 1}.
                  </span>
                  <span>{title}</span>
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <article
          className="animate-stagger-in divide-y divide-slate-800/80 text-[15px] leading-7 text-slate-300"
          style={{ animationDelay: '140ms' }}
        >
          {/* 1 */}
          <section id="sec-1" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">1.</span>
              {TOC_TITLES[0]}
            </h2>
            <div className="mt-4 space-y-3">
              <p>
                OpenFlow is self-hosted software operated independently on this
                server. The operator of this instance is the data controller.
                The upstream software project does not receive analytics,
                telemetry, or crash reports from this server.
              </p>
              <p>
                {operatorName ? (
                  <>
                    The data controller for this instance is{' '}
                    <strong className="text-slate-100">{operatorName}</strong>
                    {operatorOrgNumber
                      ? ` (Org. No. ${operatorOrgNumber})`
                      : ''}
                    {operatorAddress ? `, ${operatorAddress}` : ''}.{' '}
                  </>
                ) : visibility === 'authenticated' ? (
                  <>
                    This instance is operated privately by the operator. The
                    operator&apos;s full name is shown to signed-in users and in
                    invitation emails.{' '}
                  </>
                ) : (
                  <>
                    The operator&apos;s name is not set in the server
                    configuration.{' '}
                  </>
                )}
                {contactEmail && (
                  <>
                    You can contact the operator at{' '}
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
            </div>
          </section>

          {/* 2 */}
          <section id="sec-2" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">2.</span>
              {TOC_TITLES[1]}
            </h2>
            <div className="mt-4 space-y-3">
              <ul className="list-disc space-y-2 pl-6">
                <li>
                  <strong>Account and sign-in data:</strong> email address,
                  display name, base currency, password hash, optional
                  two-factor authentication (2FA) secret and recovery code
                  hashes, optional profile image, and email verification /
                  invitation status.
                </li>
                <li>
                  <strong>Financial records you create:</strong> manual
                  accounts, transactions, notes, categories, rules, budgets, and
                  recurring items.
                </li>
                <li>
                  <strong>Bank data from the provider you choose:</strong> when
                  you link a bank, the app retrieves account numbers / IBAN,
                  account names, balances, booked and pending transactions,
                  amounts, currencies, dates, merchant or counterparty names,
                  payment descriptions, and MCC codes.
                </li>
                <li>
                  <strong>Bank provider credentials:</strong> encrypted bank
                  access tokens and SimpleFIN access URLs. If you use Enable
                  Banking, also the application ID and the private key (RSA) you
                  add yourself. The private key is stored encrypted.
                </li>
                <li>
                  <strong>Technical and access logs:</strong> session data (IP
                  address, browser user-agent, expiry), scoped API/MCP token
                  hashes, workspace share grants, webhook settings, and
                  audit/access logs recording who viewed or changed data.
                </li>
              </ul>

              <h3 className="pt-2 text-base font-semibold text-slate-100">
                Special categories of personal data
              </h3>
              <p>
                Bank transaction descriptions and merchant names can reveal
                special categories of personal data under GDPR Article 9(1),
                such as healthcare expenses, union dues, or donations to
                religious or political organizations. Before linking a bank, we
                ask for your explicit consent (GDPR Article 9(2)(a)) to store
                and process imported transactions. You can withdraw this consent
                at any time by disconnecting the bank and choosing whether to
                delete imported transactions or keep them as manual records. If
                you choose to keep imported transactions as manual records, your
                consent to store any sensitive personal data they contain
                continues for those retained records until you delete them or
                delete your account.
              </p>

              <h3 className="pt-2 text-base font-semibold text-slate-100">
                Information about third parties in transactions
              </h3>
              <p>
                Transfers and payment descriptions may contain names, account
                numbers, or messages about other people (such as landlords or
                friends), including incidental sensitive details. This
                information is used only to display and categorize transactions
                in your own overview; it is not used to profile third parties
                and is not shared with others.
              </p>
            </div>
          </section>

          {/* 3 */}
          <section id="sec-3" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">3.</span>
              {TOC_TITLES[2]}
            </h2>
            <p className="mt-4">
              Each purpose relies on one clear legal basis under GDPR Article
              6(1) (plus Article 9(2)(a) where bank transactions may contain
              sensitive data):
            </p>

            <div className="mt-5 overflow-x-auto border-y border-slate-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-300">
                  <tr>
                    <th className="px-3.5 py-3 font-semibold">Purpose</th>
                    <th className="px-3.5 py-3 font-semibold">Personal data</th>
                    <th className="px-3.5 py-3 font-semibold">Legal basis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-slate-300">
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Account registration, login, 2FA, and system emails
                    </td>
                    <td className="px-3.5 py-3">
                      Email, name, password hash, 2FA secret, sessions,
                      single-use tokens
                    </td>
                    <td className="px-3.5 py-3">
                      Contract (GDPR Art. 6(1)(b))
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Budgeting, ledger, exports, workspace sharing, webhooks,
                      and API/MCP
                    </td>
                    <td className="px-3.5 py-3">
                      Accounts, balances, transactions, categories, rules,
                      budgets, shares, webhook URLs
                    </td>
                    <td className="px-3.5 py-3">
                      Contract (GDPR Art. 6(1)(b))
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Retrieving bank accounts and transactions
                    </td>
                    <td className="px-3.5 py-3">
                      Encrypted bank tokens, provider credentials you add
                      (Enable Banking application ID and private key), accounts,
                      balances, transaction history, and the IP address and
                      browser details sent to Enable Banking when you connect or
                      sync manually
                    </td>
                    <td className="px-3.5 py-3">
                      Contract (GDPR Art. 6(1)(b)) and explicit consent (Art.
                      9(2)(a)) for any sensitive data
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Sending account invitations to people without an account
                    </td>
                    <td className="px-3.5 py-3">
                      Recipient email address and inviter display name
                    </td>
                    <td className="px-3.5 py-3">
                      Legitimate interest (GDPR Art. 6(1)(f))
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Security audit logs, access logs, and login and request
                      rate limits (to prevent abuse)
                    </td>
                    <td className="px-3.5 py-3">
                      Audit/access logs and temporary IP/email counters
                    </td>
                    <td className="px-3.5 py-3">
                      Legitimate interest (GDPR Art. 6(1)(f))
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Displaying counterparty names and payment text in your
                      ledger
                    </td>
                    <td className="px-3.5 py-3">
                      Third-party names and descriptions in bank transactions
                    </td>
                    <td className="px-3.5 py-3">
                      Legitimate interest (GDPR Art. 6(1)(f))
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 4 */}
          <section id="sec-4" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">4.</span>
              {TOC_TITLES[3]}
            </h2>
            <div className="mt-4 space-y-3">
              <p>
                Where processing relies on legitimate interest (GDPR Article
                6(1)(f)), our interest is to keep the service secure and
                intelligible:
              </p>
              <ul className="list-disc space-y-1.5 pl-6">
                <li>
                  <strong>
                    Security logs and login and request rate limits (to prevent
                    abuse):
                  </strong>{' '}
                  to block brute-force attempts and let you see who accessed
                  API, MCP, or shared workspaces.
                </li>
                <li>
                  <strong>Invitations:</strong> to allow inviting specific
                  people to a private instance.
                </li>
                <li>
                  <strong>Counterparty details:</strong> so your own transaction
                  history remains readable.
                </li>
              </ul>

              <div className="border-l-2 border-emerald-500/60 pl-4">
                <p className="font-semibold text-slate-100">
                  Your right to object (GDPR Article 21)
                </p>
                <p className="mt-1 text-slate-300">
                  You have the right to object at any time, on grounds relating
                  to your particular situation, to processing based on
                  legitimate interest (security logs, login and request rate
                  limits, invitation records, and counterparty text). If you
                  object, we will stop the processing unless we demonstrate
                  compelling legitimate grounds that override your interests, or
                  the processing is necessary for the establishment, exercise or
                  defence of legal claims. Contact the operator in Section 1 to
                  exercise this right.
                </p>
              </div>
            </div>
          </section>

          {/* 5 */}
          <section id="sec-5" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">5.</span>
              {TOC_TITLES[4]}
            </h2>
            <div className="mt-4 space-y-4">
              <p>
                Personal data is shared only with providers and parties needed
                for the features enabled on this instance:
              </p>

              <div className="overflow-x-auto border-y border-slate-800">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-300">
                    <tr>
                      <th className="px-3.5 py-3 font-semibold">Recipient</th>
                      <th className="px-3.5 py-3 font-semibold">Role</th>
                      <th className="px-3.5 py-3 font-semibold">Country</th>
                      <th className="px-3.5 py-3 font-semibold">Purpose</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80 text-slate-300">
                    {processors.map((proc, idx) => (
                      <tr key={`${proc.name}-${idx}`}>
                        <td className="px-3.5 py-3 font-medium text-slate-100">
                          {proc.name}
                        </td>
                        <td className="px-3.5 py-3">{proc.role}</td>
                        <td className="px-3.5 py-3">{proc.country}</td>
                        <td className="px-3.5 py-3">{proc.purpose}</td>
                      </tr>
                    ))}
                    {emailEnabled && !hasMailProcessorListed && (
                      <tr>
                        <td className="px-3.5 py-3 font-medium text-slate-100">
                          Configured SMTP mail provider
                        </td>
                        <td className="px-3.5 py-3">Data processor</td>
                        <td className="px-3.5 py-3">Configured by operator</td>
                        <td className="px-3.5 py-3">
                          Delivery of verification, password reset, and
                          invitation emails.
                        </td>
                      </tr>
                    )}
                    {bankProviders.map((provider) => (
                      <tr key={provider.name}>
                        <td className="px-3.5 py-3 font-medium text-slate-100">
                          {provider.name}
                        </td>
                        <td className="px-3.5 py-3">{provider.role}</td>
                        <td className="px-3.5 py-3">{provider.country}</td>
                        <td className="px-3.5 py-3">
                          {provider.purpose} See its{' '}
                          <a
                            href={provider.privacyUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                          >
                            privacy notice
                          </a>
                          .
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-sm text-slate-400">
                Bank data comes from the provider you connect with. You accept
                that provider&apos;s own terms, and it is responsible for its
                own processing.
              </p>
              <p className="text-sm text-slate-400">
                Exchange rate requests to Norges Bank and the European Central
                Bank (ECB) send only currency codes and dates, with no personal
                data. Workspace sharing, outbound webhooks, and API/MCP tokens
                expose data only to recipients or users you explicitly
                authorize.
              </p>
            </div>
          </section>

          {/* 6 */}
          <section id="sec-6" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">6.</span>
              {TOC_TITLES[5]}
            </h2>
            <div className="mt-4 space-y-3">
              <p>
                {thirdCountryTransfers
                  ? thirdCountryTransfers
                  : 'No third-country transfer statement is configured. Data is stored in the operator’s PostgreSQL database.'}
              </p>
              <p>
                {tellerConfigured
                  ? 'SimpleFIN and Teller operate in the United States and are only contacted if you choose to connect a bank through them. Unless stated otherwise above, the operator has not entered into Standard Contractual Clauses with these providers,'
                  : 'SimpleFIN operates in the United States and is only contacted if you choose to connect a bank through it. Unless stated otherwise above, the operator has not entered into Standard Contractual Clauses with this provider,'}{' '}
                and transfers to the United States may not be covered by an
                EU/EEA adequacy decision. Any transfer occurs only at your
                explicit request when you link a bank, as necessary to provide
                the connection you asked for (GDPR Article 49(1)(b)).
              </p>
              {processors.some((p) => p.transfer_safeguard) && (
                <ul className="list-disc space-y-1 pl-6 text-sm text-slate-300">
                  {processors
                    .filter((p) => p.transfer_safeguard)
                    .map((p, idx) => (
                      <li key={`${p.name}-tf-${idx}`}>
                        <strong>{p.name}</strong> ({p.country}):{' '}
                        {p.transfer_safeguard}
                      </li>
                    ))}
                </ul>
              )}
              <p className="text-sm text-slate-400">
                If you configure outbound webhooks or API/MCP clients outside
                the EU/EEA, data is sent there at your own instruction.
              </p>
            </div>
          </section>

          {/* 7 */}
          <section id="sec-7" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">7.</span>
              {TOC_TITLES[6]}
            </h2>
            <p className="mt-4">
              The table below lists concrete storage periods and how data is
              deleted:
            </p>

            <div className="mt-5 overflow-x-auto border-y border-slate-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-300">
                  <tr>
                    <th className="px-3.5 py-3 font-semibold">Category</th>
                    <th className="px-3.5 py-3 font-semibold">
                      Storage period &amp; deletion
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-slate-300">
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Account, profile, and financial records
                    </td>
                    <td className="px-3.5 py-3">
                      Stored while your account is active. Deleting your account
                      in <strong>Settings → Profile → Delete Account</strong>{' '}
                      removes your user record, accounts, transactions, budgets,
                      rules, bank connections, tokens, shares, and webhooks from
                      the live database.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Audit and access logs
                    </td>
                    <td className="px-3.5 py-3">
                      Automatically deleted after{' '}
                      <strong>{auditRetentionDays} days</strong> while the
                      account is active, and removed from the live database on
                      account deletion.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Bank provider credentials (Enable Banking app ID &amp;
                      private key)
                    </td>
                    <td className="px-3.5 py-3">
                      Stored until you remove the application in the Banking tab
                      or delete your account.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Bank consent records (GDPR Art. 7(1))
                    </td>
                    <td className="px-3.5 py-3">
                      Stored in a dedicated consent log for as long as the bank
                      connection is active (or while retained manual
                      transactions remain stored) and for{' '}
                      <strong>365 days</strong> after disconnection or consent
                      withdrawal, or until account deletion from the live
                      database.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Login and request rate limits (to prevent abuse)
                    </td>
                    <td className="px-3.5 py-3">
                      Temporary IP and email counters held in server RAM only
                      for a <strong>15-minute</strong> sliding window; cleared
                      on expiry or restart.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Authentication sessions
                    </td>
                    <td className="px-3.5 py-3">
                      Up to 30 days, or removed upon sign-out or session
                      revocation.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Verification, password reset &amp; invite tokens
                    </td>
                    <td className="px-3.5 py-3">
                      Email verification: 24 hours. Password reset: 30 minutes
                      (used tokens pruned after 7 days). Unused or revoked
                      invitations are deleted 30 days after expiry or
                      revocation.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Temporary security tokens for bank sign-in and preventing
                      duplicate requests
                    </td>
                    <td className="px-3.5 py-3">
                      Bank sign-in security tokens (OAuth state): 30 minutes.
                      Duplicate-request prevention keys (idempotency keys): 24
                      hours.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-medium text-slate-100">
                      Webhook delivery logs
                    </td>
                    <td className="px-3.5 py-3">
                      Latest 50 deliveries per webhook.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-300">
              Removing your Enable Banking application deletes the application ID
              and private key and stops further syncing through it. It does not
              withdraw your consent under Article 9 or delete imported
              transactions. To do that, disconnect the bank and choose to delete
              its transactions, or delete your account.
            </p>

            <h3 className="mt-6 text-base font-semibold text-slate-100">
              How we protect your data
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
              Passwords are stored as salted cryptographic hashes, and sensitive
              credentials such as bank access tokens, Enable Banking private
              keys you add, and 2FA secrets are encrypted at rest in the
              database. You can enable two-factor authentication (2FA), and
              access is limited to your own account and workspace shares you
              grant. When deployed with TLS/HTTPS, traffic between your browser
              and the server is encrypted.
            </p>
          </section>

          {/* 8 */}
          <section id="sec-8" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">8.</span>
              {TOC_TITLES[7]}
            </h2>
            <p className="mt-4">
              This application uses only storage strictly necessary to keep you
              signed in and render the interface, and is exempt from consent
              requirements under Norwegian ekomloven § 3-15 second paragraph
              (b). Financial API responses are not cached in Cache Storage, and
              no localStorage keys are used.
            </p>
            {tellerConfigured && (
              <p className="mt-3">
                If you open the Teller Connect window, your browser loads
                content directly from Teller, which may set its own cookies or
                use browser storage under{' '}
                <a
                  href="https://teller.io/legal/user/privacy/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                >
                  Teller&apos;s privacy policy
                </a>
                .
              </p>
            )}

            <div className="mt-5 overflow-x-auto border-y border-slate-800">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-300">
                  <tr>
                    <th className="px-3.5 py-3 font-semibold">Key / Name</th>
                    <th className="px-3.5 py-3 font-semibold">Mechanism</th>
                    <th className="px-3.5 py-3 font-semibold">Duration</th>
                    <th className="px-3.5 py-3 font-semibold">Purpose</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-slate-300">
                  <tr>
                    <td className="px-3.5 py-3 font-mono text-slate-100">
                      openflow_session
                    </td>
                    <td className="px-3.5 py-3">
                      Cookie (HttpOnly, SameSite=Lax, Path=/)
                    </td>
                    <td className="px-3.5 py-3">Up to 30 days</td>
                    <td className="px-3.5 py-3">
                      Authenticates your session with the API.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-mono text-slate-100">
                      openflow_workspace_owner
                    </td>
                    <td className="px-3.5 py-3">sessionStorage</td>
                    <td className="px-3.5 py-3">Current tab</td>
                    <td className="px-3.5 py-3">
                      Remembers which shared workspace is active in the current
                      tab.
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3.5 py-3 font-mono text-slate-100">
                      workbox-precache-v2-*
                    </td>
                    <td className="px-3.5 py-3">Cache Storage</td>
                    <td className="px-3.5 py-3">Until app update</td>
                    <td className="px-3.5 py-3">
                      Caches static app files (HTML, CSS, JS, icons) only; no
                      personal data.
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 9 */}
          <section id="sec-9" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">9.</span>
              {TOC_TITLES[8]}
            </h2>
            <div className="mt-4 space-y-3">
              <p>
                OpenFlow analyzes your transactions locally on the server to
                normalize merchant names, apply your rules, suggest categories
                from your prior categorizations, detect recurring items, and
                calculate a 0–100 financial health score.
              </p>
              <p>
                This constitutes profiling under GDPR Article 4(4), but serves
                only as a personal budgeting aid with no legal or similarly
                significant effect under Article 22. You can override or lock
                any category at any time.
              </p>
            </div>
          </section>

          {/* 10 */}
          <section id="sec-10" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">10.</span>
              {TOC_TITLES[9]}
            </h2>
            <div className="mt-4 space-y-3">
              <ul className="list-disc space-y-1.5 pl-6">
                <li>
                  <strong>Access and copy (Art. 15):</strong> confirm what we
                  process and request a copy of your personal data (Art. 15(3)).
                </li>
                <li>
                  <strong>Rectification (Art. 16):</strong> update your profile,
                  categories, or notes in the app.
                </li>
                <li>
                  <strong>Erasure (Art. 17):</strong> delete your account in{' '}
                  <strong>Settings → Profile → Delete Account</strong> or
                  contact the operator.
                </li>
                <li>
                  <strong>Restriction (Art. 18):</strong> request temporary
                  restriction of processing under Article 18.
                </li>
                <li>
                  <strong>Data portability (Art. 20):</strong> export
                  transactions and budgets in CSV or JSON format.
                </li>
                <li>
                  <strong>Object (Art. 21):</strong> see Section 4.
                </li>
                <li>
                  <strong>Withdraw consent (Art. 7(3)):</strong> withdraw your
                  Article 9(2)(a) consent by disconnecting your bank.
                </li>
              </ul>

              <p>
                Requests are handled free of charge as a general rule (Art.
                12(5)) and answered within one month, extendable by up to two
                months for complex requests with notice during the first month
                (Art. 12(3)). If there is reasonable doubt about your identity,
                we may ask you to confirm it (Art. 12(6)).
              </p>

              <p>
                You may lodge a complaint with the Norwegian Data Protection
                Authority (<strong>Datatilsynet</strong>, Postboks 458 Sentrum,
                0105 Oslo, Norway ·{' '}
                <a
                  href="https://www.datatilsynet.no"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
                >
                  https://www.datatilsynet.no
                </a>
                ).
              </p>
            </div>
          </section>

          {/* 11 */}
          <section id="sec-11" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">11.</span>
              {TOC_TITLES[10]}
            </h2>
            <p className="mt-4">
              This service is for individuals aged 18 years or older, as
              creating an account is based on entering into a service agreement
              requiring legal capacity under the Norwegian Guardianship Act
              (vergemålsloven §§ 8–9).
            </p>
          </section>

          {/* 12 */}
          <section id="sec-12" className="scroll-mt-16 py-8">
            <h2 className="text-lg font-semibold text-slate-50">
              <span className="mr-2 font-mono text-emerald-400/90">12.</span>
              {TOC_TITLES[11]}
            </h2>
            <p className="mt-4">
              When material changes are made to how this instance processes
              personal data, registered users are notified in the app and by
              email (where email delivery is enabled) before the changes take
              effect. The current version and date are shown at the top of this
              page.
            </p>
          </section>
        </article>
          </>
        )}

        <footer className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800 pt-8 text-xs text-slate-500">
          <span>
            Privacy Policy
            {policyVersion ? ` v${policyVersion}` : ''}
            {policyUpdatedAt ? ` · ${policyUpdatedAt}` : ''}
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

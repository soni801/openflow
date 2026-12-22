export const VALID_TOKEN_SCOPES = [
  'read:accounts',
  'read:transactions',
  'write:transactions',
  'read:budget',
  'write:budget',
  'sync:trigger',
] as const;

export type TokenScope = (typeof VALID_TOKEN_SCOPES)[number];

export interface HealthResponse {
  status: string;
  database: string;
  version: string;
}

export interface CurrencyMigrationSummary {
  from_currency: string;
  to_currency: string;
  fx_rate_used: number | null;
  fx_fallback: boolean;
  transactions_revalued: number;
  budget_income_converted: boolean;
  previous_expected_income_minor: number | null;
  new_expected_income_minor: number | null;
}

export interface AuthUserResponse {
  id: string;
  email: string;
  display_name: string;
  base_currency: string;
  auth_method: string;
  scopes: string[];
  totp_enabled: boolean;
  email_verified: boolean;
  is_admin: boolean;
  avatar_url: string | null;
  verification_required?: boolean;
  currency_migration?: CurrencyMigrationSummary | null;
  pending_email?: string | null;
}

export interface UpdateProfileRequest {
  display_name?: string;
  base_currency?: string;
  convert_budget_income?: boolean;
}

export interface DeleteAccountRequest {
  password: string;
  totp_code?: string;
  recovery_code?: string;
  email_code?: string;
}

export interface DeleteCodeResponse {
  message: string;
  expires_in_minutes: number;
}

export interface ChangeEmailRequest {
  new_email: string;
  current_password: string;
}

export interface ChangeEmailResponse {
  status: 'verification_sent' | 'updated' | string;
  email: string;
  pending_email: string | null;
  message: string;
}

export interface ConfirmEmailChangeResponse {
  email: string;
  message: string;
}

export interface ChangelogSection {
  title: string;
  items: string[];
}

export interface ChangelogRelease {
  version: string;
  date: string;
  sections: ChangelogSection[];
}

export interface ChangelogResponse {
  version: string;
  markdown: string;
  releases: ChangelogRelease[];
}

export interface AdminUserSummary {
  id: string;
  email: string;
  display_name: string;
  base_currency: string;
  is_admin: boolean;
  email_verified: boolean;
  totp_enabled: boolean;
  avatar_url: string | null;
  created_at: string;
}

export interface RecurringSuggestion {
  key: string;
  name: string;
  kind: 'bill' | 'subscription' | 'income' | string;
  expected_amount_minor: number;
  currency: string;
  frequency: 'monthly' | 'quarterly' | 'yearly' | string;
  due_day: number | null;
  next_due_date: string | null;
  category_id: string | null;
  category_name: string | null;
  occurrence_count: number;
  last_booking_date: string;
  confidence: number;
}

export interface BalanceHistoryAccount {
  id: string;
  name: string;
  account_type: string;
  currency: string;
  current_balance_minor: number;
}

export interface BalanceHistoryPoint {
  date: string;
  balance_minor: number;
}

export interface BalanceHistoryResponse {
  base_currency: string;
  date_from: string;
  date_to: string;
  current_balance_minor: number;
  start_balance_minor: number;
  change_minor: number;
  change_bps: number | null;
  accounts: BalanceHistoryAccount[];
  points: BalanceHistoryPoint[];
}

export interface HealthMetric {
  key: string;
  label: string;
  score: number;
  weight_pct: number;
  status: 'healthy' | 'caution' | 'warning' | string;
  value_label: string;
  target_label: string;
  description: string;
}

export interface FinancialHealthResponse {
  base_currency: string;
  period_start: string;
  period_end: string;
  overall_score: number;
  grade: string;
  metrics: HealthMetric[];
  insights: string[];
}

export type SharePermission = 'read' | 'write';

export interface OwnedShareItem {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  base_currency: string;
  avatar_url: string | null;
  permission: SharePermission | string;
  created_at: string;
}

export interface SharedWorkspaceItem {
  id: string;
  owner_user_id: string;
  owner_email: string;
  owner_display_name: string;
  owner_base_currency: string;
  owner_avatar_url: string | null;
  permission: SharePermission | string;
  created_at: string;
}

export interface ListSharesResponse {
  owned_shares: OwnedShareItem[];
  shared_with_me: SharedWorkspaceItem[];
}

export interface PrivacyProcessorConfig {
  name: string;
  role: string;
  purpose: string;
  country: string;
  transfer_safeguard?: string | null;
}

export interface PasswordPolicy {
  min_length: number;
  max_length: number;
  require_uppercase: boolean;
  require_lowercase: boolean;
  require_digit: boolean;
  require_special: boolean;
}

export interface UpdatePasswordPolicyRequest {
  min_length: number;
  require_uppercase: boolean;
  require_lowercase: boolean;
  require_digit: boolean;
  require_special: boolean;
}

export interface AuthConfigResponse {
  allow_registration: boolean;
  email_enabled: boolean;
  require_email_verification: boolean;
  privacy_operator_name?: string | null;
  privacy_operator_address?: string | null;
  privacy_operator_org_number?: string | null;
  privacy_contact_email?: string | null;
  privacy_operator_details_visibility?: 'public' | 'authenticated' | string;
  audit_log_retention_days?: number;
  privacy_shutdown_notice_days?: number;
  privacy_processors?: PrivacyProcessorConfig[];
  privacy_third_country_transfers?: string | null;
  enable_banking_gdpr_role?: string;
  privacy_policy_version?: string;
  privacy_policy_updated_at?: string | null;
  privacy_policy_url?: string | null;
  has_custom_privacy_policy?: boolean;
  terms_version?: string;
  terms_updated_at?: string | null;
  terms_url?: string | null;
  has_custom_terms?: boolean;
  terms_termination_notice_days?: number;
  consent_valid_days?: number;
  password_policy?: PasswordPolicy;
}

export interface LegalDocumentsResponse {
  privacy_markdown?: string | null;
  privacy_url?: string | null;
  terms_markdown?: string | null;
  terms_url?: string | null;
}

export interface VerifyEmailRequest {
  token: string;
}

export interface VerifyEmailResponse {
  email: string;
  verified: boolean;
}

export interface EmailActionRequest {
  email: string;
}

export interface MessageResponse {
  message: string;
}

export interface ResetPasswordRequest {
  token: string;
  new_password: string;
}

export interface InvitationSummary {
  id: string;
  email: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired' | string;
  invited_by_name: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateInvitationRequest {
  email: string;
  expires_in_days?: number;
}

export interface CreateInvitationResponse {
  invitation: InvitationSummary;
  invite_url: string;
  email_sent: boolean;
  email_error: string | null;
}

export interface InvitationPreviewResponse {
  email: string;
  invited_by_name: string;
  expires_at: string;
}

export interface AcceptInvitationRequest {
  token: string;
  display_name: string;
  password: string;
  base_currency: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  display_name: string;
  base_currency: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  totp_code?: string;
  recovery_code?: string;
}

export interface SecurityStatusResponse {
  email_verified: boolean;
  email_verified_at: string | null;
  email_enabled: boolean;
  totp_enabled: boolean;
  totp_enabled_at: string | null;
  recovery_codes_remaining: number;
  active_sessions_count: number;
}

export interface ChangePasswordRequest {
  current_password: string;
  new_password: string;
  revoke_other_sessions?: boolean;
}

export interface SessionSummary {
  id: string;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface RevokeSessionsResponse {
  revoked_count: number;
}

export interface TotpSetupRequest {
  current_password: string;
}

export interface TotpSetupResponse {
  secret: string;
  otpauth_uri: string;
}

export interface TotpConfirmRequest {
  code: string;
}

export interface RecoveryCodesResponse {
  recovery_codes: string[];
}

export interface TotpDisableRequest {
  current_password: string;
  code: string;
}

export interface TotpRegenerateRequest {
  current_password: string;
  code: string;
}

export interface ApiTokenSummary {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateApiTokenRequest {
  name: string;
  scopes: TokenScope[];
  expires_in_days?: number | null;
}

export interface CreateApiTokenResponse {
  token: ApiTokenSummary;
  plaintext_token: string;
}

export interface BankIntegrationStatus {
  configured: boolean;
  sandbox: boolean;
  enable_banking_app_id: string | null;
  callback_url: string;
  sync_interval_hours: number;
  consent_valid_days: number;
  simplefin_available?: boolean;
  teller_configured?: boolean;
  teller_application_id?: string | null;
  teller_environment?: string;
}

export interface SaveEnableBankingAppRequest {
  app_id: string;
  private_key: string;
}

export interface ConnectTellerRequest {
  access_token: string;
  enrollment_id?: string | null;
  reconnect_connection_id?: string | null;
}

export interface ConnectSimplefinRequest {
  setup_token: string;
  reconnect_connection_id?: string | null;
}

export interface AspspInfo {
  name: string;
  country: string;
  logo: string | null;
  bic: string | null;
  psu_types: string[];
  maximum_consent_validity: number | null;
}

export interface BankConnection {
  id: string;
  provider: string;
  provider_ref?: string | null;
  aspsp_name: string;
  aspsp_country: string;
  status: string;
  consent_valid_until: string | null;
  days_until_expiry: number | null;
  last_synced_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  accounts_count: number;
  created_at: string;
}

export interface AuthorizeBankRequest {
  aspsp_name: string;
  aspsp_country: string;
  reconnect_connection_id?: string | null;
}

export interface AuthorizeBankResponse {
  redirect_url: string;
  state: string;
  expires_at: string;
}

export interface CompleteBankRequest {
  callback_url_or_code: string;
  state?: string | null;
}

export interface SyncRunSummary {
  id: string;
  connection_id: string;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  fetched_count: number;
  inserted_count: number;
  updated_count: number;
  error_code: string | null;
  error_message: string | null;
}

export interface BankAccount {
  id: string;
  connection_id: string | null;
  iban: string | null;
  bban: string | null;
  name: string;
  display_name: string | null;
  account_type: string;
  currency: string;
  booked_balance_minor: number;
  available_balance_minor: number;
  include_in_budget: boolean;
  include_in_safe_to_spend: boolean;
  is_archived: boolean;
  updated_at: string;
}

export interface UpdateAccountRequest {
  display_name?: string | null;
  account_type?: string;
  include_in_budget?: boolean;
  include_in_safe_to_spend?: boolean;
  is_archived?: boolean;
}

export interface TransactionItem {
  id: string;
  account_id: string;
  account_name: string;
  status: string;
  booking_date: string;
  value_date: string | null;
  amount_minor: number;
  currency: string;
  original_amount_minor: number | null;
  original_currency: string | null;
  base_amount_minor: number;
  fx_rate_used: number;
  merchant_raw: string | null;
  merchant_normalized: string | null;
  counterparty_iban: string | null;
  remittance_info: string | null;
  mcc: string | null;
  kind: string;
  transfer_pair_id: string | null;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  suggested_category_id: string | null;
  suggested_category_name: string | null;
  matched_rule_id: string | null;
  categorization_source: string;
  categorization_confidence: number | null;
  is_category_locked: boolean;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransactionDetail extends TransactionItem {
  external_transaction_id: string | null;
  entry_reference: string | null;
  raw_payload: unknown;
}

export interface ListTransactionsResponse {
  items: TransactionItem[];
  next_cursor: string | null;
}

export interface ListTransactionsParams {
  account_id?: string;
  status?: string;
  kind?: string;
  category_id?: string;
  uncategorized?: boolean;
  needs_review?: boolean;
  date_from?: string;
  date_to?: string;
  search?: string;
  cursor?: string;
  limit?: number;
}

export interface BudgetBucketSummary {
  id: string;
  name: string;
  slug: string;
  target_percentage_bps: number;
  color: string;
  sort_order: number;
}

export interface CategoryItem {
  id: string;
  bucket_id: string | null;
  bucket_name: string | null;
  name: string;
  kind: 'expense' | 'income' | 'transfer' | string;
  icon: string | null;
  color: string | null;
  is_system: boolean;
  is_archived: boolean;
  created_at: string;
}

export interface ListCategoriesResponse {
  categories: CategoryItem[];
  buckets: BudgetBucketSummary[];
}

export interface CreateCategoryRequest {
  name: string;
  bucket_id?: string | null;
  kind: string;
  icon?: string | null;
  color?: string | null;
}

export interface UpdateCategoryRequest {
  name?: string;
  bucket_id?: string | null;
  clear_bucket?: boolean;
  kind?: string;
  icon?: string | null;
  color?: string | null;
  is_archived?: boolean;
}

export interface UpdateTransactionRequest {
  category_id?: string | null;
  clear_category?: boolean;
  kind?: string;
  is_category_locked?: boolean;
  notes?: string | null;
}

export interface RuleConditions {
  counterparty_iban?: string | null;
  merchant_exact?: string | null;
  merchant_contains?: string | null;
  remittance_contains?: string | null;
  remittance_regex?: string | null;
  mcc?: string | null;
  min_amount_minor?: number | null;
  max_amount_minor?: number | null;
  direction?: 'debit' | 'credit' | string | null;
  account_id?: string | null;
}

export interface RuleProposal {
  suggested_name: string;
  conditions: RuleConditions;
  target_category_id: string;
  target_kind: string | null;
  matching_unlocked_count: number;
}

export interface UpdateTransactionResponse {
  transaction: TransactionDetail;
  rule_proposal: RuleProposal | null;
}

export interface CategorizationRule {
  id: string;
  name: string;
  source: string;
  priority: number;
  is_active: boolean;
  conditions: RuleConditions;
  target_category_id: string | null;
  target_category_name: string | null;
  target_category_color: string | null;
  target_kind: string | null;
  confidence_score: number;
  hit_count: number;
  override_count: number;
  is_degraded: boolean;
  last_matched_at: string | null;
  created_at: string;
}

export interface CategorizationRunSummary {
  scanned_count: number;
  transfers_paired_count: number;
  rule_matched_count: number;
  learned_auto_count: number;
  review_flagged_count: number;
  uncategorized_count: number;
}

export interface CreateRuleRequest {
  name: string;
  priority?: number;
  is_active?: boolean;
  conditions: RuleConditions;
  target_category_id?: string | null;
  target_kind?: string | null;
  apply_to_existing?: boolean;
  source_transaction_id?: string | null;
}

export interface CreateRuleResponse {
  rule: CategorizationRule;
  backfill: CategorizationRunSummary | null;
}

export interface UpdateRuleRequest {
  name?: string;
  priority?: number;
  is_active?: boolean;
  conditions?: RuleConditions;
  target_category_id?: string | null;
  clear_target_category?: boolean;
  target_kind?: string | null;
  clear_target_kind?: boolean;
}

export interface BudgetPlanSummary {
  id: string;
  name: string;
  is_active: boolean;
  cycle_start_day: number;
  income_basis: 'fixed' | 'actual' | 'rolling_avg' | string;
  expected_monthly_income_minor: number;
  rolling_avg_months: number;
  created_at: string;
}

export interface BudgetPeriodSummary {
  period_start: string;
  period_end: string;
  total_days: number;
  days_elapsed: number;
  remaining_days: number;
  is_current_period: boolean;
  previous_period_date: string;
  next_period_date: string;
  income_override_minor: number | null;
}

export interface IncomeOverview {
  effective_income_minor: number;
  income_source: 'period_override' | 'fixed' | 'actual' | 'rolling_avg' | string;
  expected_monthly_income_minor: number;
  actual_income_minor: number;
  actual_income_booked_minor: number;
  actual_income_pending_minor: number;
  rolling_avg_income_minor: number;
  rolling_avg_months: number;
  income_override_minor: number | null;
}

export interface CategorySpendingItem {
  id: string;
  name: string;
  color: string | null;
  spent_booked_minor: number;
  spent_pending_minor: number;
  spent_total_minor: number;
  transaction_count: number;
}

export interface BucketOverview {
  id: string;
  name: string;
  slug: string;
  target_percentage_bps: number;
  color: string;
  sort_order: number;
  target_amount_minor: number;
  spent_booked_minor: number;
  spent_pending_minor: number;
  spent_total_minor: number;
  remaining_minor: number;
  utilization_bps: number;
  categories: CategorySpendingItem[];
}

export interface SafeToSpendBreakdown {
  safe_to_spend_minor: number;
  daily_safe_to_spend_minor: number;
  binding_constraint: 'budget' | 'liquidity' | string;
  budget_safe_to_spend_minor: number;
  discretionary_allocation_minor: number;
  discretionary_spent_minor: number;
  uncovered_needs_overrun_minor: number;
  uncategorized_expenses_minor: number;
  liquidity_cap_minor: number;
  liquid_checking_balance_minor: number;
  unpaid_credit_card_balances_minor: number;
  reserved_unpaid_recurring_bills_minor: number;
  pending_outflows_minor: number;
  remaining_days: number;
}

export interface FxStatusSummary {
  latest_rate_date: string | null;
  cached_rates_count: number;
  has_fallback_conversions: boolean;
  has_foreign_currencies?: boolean;
}

export interface RecurringSummary {
  due_in_period_count: number;
  paid_in_period_count: number;
  unpaid_bills_count: number;
  reserved_unpaid_bills_minor: number;
}

export interface BudgetOverviewResponse {
  base_currency: string;
  plan: BudgetPlanSummary;
  period: BudgetPeriodSummary;
  income: IncomeOverview;
  buckets: BucketOverview[];
  total_spent_booked_minor: number;
  total_spent_pending_minor: number;
  total_spent_minor: number;
  uncategorized_spent_booked_minor: number;
  uncategorized_spent_pending_minor: number;
  uncategorized_spent_minor: number;
  net_cashflow_minor: number;
  safe_to_spend: SafeToSpendBreakdown;
  recurring_summary: RecurringSummary;
  fx_status: FxStatusSummary;
}

export interface BudgetPlanAndBucketsResponse {
  plan: BudgetPlanSummary;
  buckets: BudgetBucketSummary[];
}

export interface UpdateBudgetPlanRequest {
  name?: string;
  cycle_start_day?: number;
  income_basis?: string;
  expected_monthly_income_minor?: number;
  rolling_avg_months?: number;
}

export interface UpdateBudgetBucketItem {
  id?: string | null;
  name: string;
  slug: string;
  target_percentage_bps: number;
  color?: string | null;
  sort_order?: number;
}

export interface UpdateCurrentPeriodRequest {
  period_date?: string | null;
  income_override_minor?: number | null;
  clear_income_override?: boolean;
}

export interface ExchangeRateItem {
  rate_date: string;
  base_currency: string;
  quote_currency: string;
  rate: number;
  source: string;
}

export interface FxRatesListResponse {
  rates: ExchangeRateItem[];
}

export interface FxRefreshResponse {
  source: string;
  upserted_count: number;
  latest_rate_date: string | null;
  revalued_transactions_count: number;
}

export interface RecurringItemResponse {
  id: string;
  name: string;
  kind: 'bill' | 'subscription' | 'income' | 'savings_transfer' | string;
  expected_amount_minor: number;
  currency: string;
  expected_base_amount_minor: number;
  frequency: 'monthly' | 'quarterly' | 'yearly' | string;
  due_day: number | null;
  next_due_date: string | null;
  category_id: string | null;
  category_name: string | null;
  match_rule_id: string | null;
  match_rule_name: string | null;
  is_active: boolean;
  due_in_period: boolean;
  occurrence_date: string | null;
  is_paid_in_period: boolean;
  matched_transaction_id: string | null;
  created_at: string;
}

export interface ListRecurringItemsResponse {
  period_start: string;
  period_end: string;
  items: RecurringItemResponse[];
}

export interface CreateRecurringItemRequest {
  name: string;
  kind: string;
  expected_amount_minor: number;
  currency?: string;
  frequency: string;
  due_day?: number | null;
  next_due_date?: string | null;
  category_id?: string | null;
  match_rule_id?: string | null;
  is_active?: boolean;
}

export interface UpdateRecurringItemRequest {
  name?: string;
  kind?: string;
  expected_amount_minor?: number;
  currency?: string;
  frequency?: string;
  due_day?: number | null;
  clear_due_day?: boolean;
  next_due_date?: string | null;
  clear_next_due_date?: boolean;
  category_id?: string | null;
  clear_category?: boolean;
  match_rule_id?: string | null;
  clear_match_rule?: boolean;
  is_active?: boolean;
}

export interface ProblemDetails {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
}

/**
 * Error thrown by the API client, normalized from RFC 7807 Problem Details.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly type?: string;

  constructor(status: number, title: string, detail: string, type?: string) {
    super(detail || title || `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.detail = detail;
    this.type = type;
  }
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const status = response.status;
  const fallbackTitle = response.statusText || 'Request Error';

  const contentType = response.headers.get('content-type') ?? '';
  if (
    contentType.includes('application/problem+json') ||
    contentType.includes('application/json')
  ) {
    try {
      const problem = (await response.json()) as ProblemDetails;
      const title = problem.title ?? fallbackTitle;
      const detail = problem.detail ?? title;
      return new ApiError(
        problem.status ?? status,
        title,
        detail,
        problem.type,
      );
    } catch {
      return new ApiError(status, fallbackTitle, `Request failed (${status})`);
    }
  }

  try {
    const text = (await response.text()).trim();
    return new ApiError(
      status,
      fallbackTitle,
      text || `Request failed with status ${status}`,
    );
  } catch {
    return new ApiError(
      status,
      fallbackTitle,
      `Request failed with status ${status}`,
    );
  }
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').replace(
  /\/+$/,
  '',
);

const WORKSPACE_STORAGE_KEY = 'openflow_workspace_owner';

let activeWorkspaceOwnerId: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    const val = window.sessionStorage.getItem(WORKSPACE_STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
})();

export function getActiveWorkspaceOwnerId(): string | null {
  return activeWorkspaceOwnerId;
}

export function setActiveWorkspaceOwnerId(ownerId: string | null): void {
  activeWorkspaceOwnerId = ownerId && ownerId.trim() ? ownerId.trim() : null;
  if (typeof window === 'undefined') return;
  try {
    if (activeWorkspaceOwnerId) {
      window.sessionStorage.setItem(WORKSPACE_STORAGE_KEY, activeWorkspaceOwnerId);
    } else {
      window.sessionStorage.removeItem(WORKSPACE_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function shouldAttachWorkspaceHeader(path: string): boolean {
  if (!activeWorkspaceOwnerId) return false;
  return !(
    path.startsWith('/api/v1/auth/') ||
    path.startsWith('/api/v1/profile') ||
    path.startsWith('/api/v1/security') ||
    path.startsWith('/api/v1/tokens') ||
    path.startsWith('/api/v1/shares') ||
    path.startsWith('/api/v1/admin') ||
    path.startsWith('/api/v1/health') ||
    path.startsWith('/api/v1/changelog')
  );
}

function resolveApiUrl(path: string): string {
  return API_BASE_URL ? `${API_BASE_URL}${path}` : path;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json, application/problem+json');
  if (shouldAttachWorkspaceHeader(path) && activeWorkspaceOwnerId) {
    headers.set('X-Workspace-Owner', activeWorkspaceOwnerId);
  }

  const response = await fetch(resolveApiUrl(path), {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  if (!text) {
    return undefined as T;
  }

  return JSON.parse(text) as T;
}

function appendTransactionFilterParams(
  searchParams: URLSearchParams,
  params?: ListTransactionsParams,
): void {
  if (!params) return;
  if (params.account_id) searchParams.set('account_id', params.account_id);
  if (params.status) searchParams.set('status', params.status);
  if (params.kind) searchParams.set('kind', params.kind);
  if (params.category_id) searchParams.set('category_id', params.category_id);
  if (params.uncategorized !== undefined) {
    searchParams.set('uncategorized', String(params.uncategorized));
  }
  if (params.needs_review !== undefined) {
    searchParams.set('needs_review', String(params.needs_review));
  }
  if (params.date_from) searchParams.set('date_from', params.date_from);
  if (params.date_to) searchParams.set('date_to', params.date_to);
  if (params.search) searchParams.set('search', params.search);
}

/**
 * Fetches a file export endpoint and triggers a browser file download.
 */
async function downloadExport(
  path: string,
  fallbackFilename: string,
): Promise<void> {
  const headers = new Headers();
  if (shouldAttachWorkspaceHeader(path) && activeWorkspaceOwnerId) {
    headers.set('X-Workspace-Owner', activeWorkspaceOwnerId);
  }
  const response = await fetch(resolveApiUrl(path), {
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = disposition.match(/filename="?([^";\n]+)"?/i);
  const filename = match?.[1]?.trim() || fallbackFilename;

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export interface SpendingBreakdownItem {
  key: string;
  label: string;
  id: string | null;
  bucket_name: string | null;
  color: string | null;
  spent_minor: number;
  share_bps: number;
  transaction_count: number;
}

export interface SpendingBreakdownResponse {
  base_currency: string;
  date_from: string;
  date_to: string;
  group_by: string;
  total_spent_minor: number;
  transaction_count: number;
  items: SpendingBreakdownItem[];
}

export interface CashflowTrendPoint {
  period_start: string;
  period_end: string;
  label: string;
  income_minor: number;
  expense_minor: number;
  net_cashflow_minor: number;
  savings_rate_bps: number | null;
  transaction_count: number;
}

export interface CashflowTrendsResponse {
  base_currency: string;
  months: number;
  points: CashflowTrendPoint[];
  average_income_minor: number;
  average_expense_minor: number;
  average_net_cashflow_minor: number;
}

export interface AuditLogItem {
  id: string;
  actor_type: string;
  actor_id: string | null;
  actor_label: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  diff: unknown;
  created_at: string;
}

export interface AdminAuditLogItem extends AuditLogItem {
  user_id: string;
  owner_display_name: string | null;
  owner_email: string | null;
}

export interface ListAdminAuditLogsResponse {
  items: AdminAuditLogItem[];
  next_cursor: string | null;
}

export interface WebhookItem {
  id: string;
  name: string;
  url: string;
  events: string[];
  is_active: boolean;
  last_triggered_at: string | null;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface ListWebhooksResponse {
  webhooks: WebhookItem[];
  supported_events: string[];
  allow_private_ips: boolean;
}

export interface CreateWebhookResponse {
  webhook: WebhookItem;
  signing_secret: string;
}

export interface WebhookDeliveryItem {
  id: string;
  webhook_id: string;
  event: string;
  status_code: number | null;
  success: boolean;
  duration_ms: number;
  error_message: string | null;
  created_at: string;
}

export interface ListAuditLogsResponse {
  items: AuditLogItem[];
  next_cursor: string | null;
}

export const api = {
  getHealth: (): Promise<HealthResponse> =>
    request<HealthResponse>('/api/v1/health'),

  register: (payload: RegisterRequest): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: LoginRequest): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: (): Promise<void> =>
    request<void>('/api/v1/auth/logout', {
      method: 'POST',
    }),

  getAuthConfig: (): Promise<AuthConfigResponse> =>
    request<AuthConfigResponse>('/api/v1/auth/config'),

  getLegalDocuments: (): Promise<LegalDocumentsResponse> =>
    request<LegalDocumentsResponse>('/api/v1/legal/documents'),

  verifyEmail: (payload: VerifyEmailRequest): Promise<VerifyEmailResponse> =>
    request<VerifyEmailResponse>('/api/v1/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  confirmEmailChange: (
    payload: VerifyEmailRequest,
  ): Promise<ConfirmEmailChangeResponse> =>
    request<ConfirmEmailChangeResponse>('/api/v1/auth/confirm-email-change', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resendVerification: (payload: EmailActionRequest): Promise<MessageResponse> =>
    request<MessageResponse>('/api/v1/auth/resend-verification', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  forgotPassword: (payload: EmailActionRequest): Promise<MessageResponse> =>
    request<MessageResponse>('/api/v1/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetPassword: (payload: ResetPasswordRequest): Promise<MessageResponse> =>
    request<MessageResponse>('/api/v1/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  validateInvitation: (token: string): Promise<InvitationPreviewResponse> =>
    request<InvitationPreviewResponse>('/api/v1/auth/invitations/validate', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  acceptInvitation: (
    payload: AcceptInvitationRequest,
  ): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/invitations/accept', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listInvitations: (): Promise<InvitationSummary[]> =>
    request<InvitationSummary[]>('/api/v1/admin/invitations'),

  createInvitation: (
    payload: CreateInvitationRequest,
  ): Promise<CreateInvitationResponse> =>
    request<CreateInvitationResponse>('/api/v1/admin/invitations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeInvitation: (id: string): Promise<void> =>
    request<void>(`/api/v1/admin/invitations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getMe: (): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/me'),

  getSecurityStatus: (): Promise<SecurityStatusResponse> =>
    request<SecurityStatusResponse>('/api/v1/security/status'),

  changePassword: (payload: ChangePasswordRequest): Promise<void> =>
    request<void>('/api/v1/security/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listSessions: (): Promise<SessionSummary[]> =>
    request<SessionSummary[]>('/api/v1/security/sessions'),

  revokeSession: (id: string): Promise<void> =>
    request<void>(`/api/v1/security/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  revokeOtherSessions: (): Promise<RevokeSessionsResponse> =>
    request<RevokeSessionsResponse>('/api/v1/security/sessions/revoke-others', {
      method: 'POST',
    }),

  revokeAllSessions: (): Promise<void> =>
    request<void>('/api/v1/security/sessions/revoke-all', {
      method: 'POST',
    }),

  setupTotp: (payload: TotpSetupRequest): Promise<TotpSetupResponse> =>
    request<TotpSetupResponse>('/api/v1/security/totp/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  confirmTotp: (payload: TotpConfirmRequest): Promise<RecoveryCodesResponse> =>
    request<RecoveryCodesResponse>('/api/v1/security/totp/confirm', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  disableTotp: (payload: TotpDisableRequest): Promise<void> =>
    request<void>('/api/v1/security/totp/disable', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  regenerateRecoveryCodes: (
    payload: TotpRegenerateRequest,
  ): Promise<RecoveryCodesResponse> =>
    request<RecoveryCodesResponse>(
      '/api/v1/security/totp/recovery-codes/regenerate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  listTokens: (): Promise<ApiTokenSummary[]> =>
    request<ApiTokenSummary[]>('/api/v1/tokens'),

  createToken: (
    payload: CreateApiTokenRequest,
  ): Promise<CreateApiTokenResponse> =>
    request<CreateApiTokenResponse>('/api/v1/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeToken: (id: string): Promise<void> =>
    request<void>(`/api/v1/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getBankStatus: (): Promise<BankIntegrationStatus> =>
    request<BankIntegrationStatus>('/api/v1/bank-connections/status'),

  saveEnableBankingApp: (payload: SaveEnableBankingAppRequest): Promise<void> =>
    request<void>('/api/v1/bank-connections/enable-banking-app', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  removeEnableBankingApp: (): Promise<void> =>
    request<void>('/api/v1/bank-connections/enable-banking-app', {
      method: 'DELETE',
    }),

  listAspsps: (country: string): Promise<AspspInfo[]> =>
    request<AspspInfo[]>(
      `/api/v1/bank-connections/aspsps?country=${encodeURIComponent(country)}`,
    ),

  listBankConnections: (): Promise<BankConnection[]> =>
    request<BankConnection[]>('/api/v1/bank-connections'),

  authorizeBankConnection: (
    payload: AuthorizeBankRequest,
  ): Promise<AuthorizeBankResponse> =>
    request<AuthorizeBankResponse>('/api/v1/bank-connections/authorize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  completeBankConnection: (
    payload: CompleteBankRequest,
  ): Promise<BankConnection> =>
    request<BankConnection>('/api/v1/bank-connections/complete', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectSimplefin: (
    payload: ConnectSimplefinRequest,
  ): Promise<BankConnection> =>
    request<BankConnection>('/api/v1/bank-connections/simplefin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  connectTeller: (payload: ConnectTellerRequest): Promise<BankConnection> =>
    request<BankConnection>('/api/v1/bank-connections/teller', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  triggerBankSync: (id: string): Promise<SyncRunSummary> =>
    request<SyncRunSummary>(
      `/api/v1/bank-connections/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),

  listSyncRuns: (id: string): Promise<SyncRunSummary[]> =>
    request<SyncRunSummary[]>(
      `/api/v1/bank-connections/${encodeURIComponent(id)}/sync-runs`,
    ),

  deleteBankConnection: (
    id: string,
    deleteTransactions?: boolean,
  ): Promise<void> => {
    const query = deleteTransactions ? '?delete_transactions=true' : '';
    return request<void>(
      `/api/v1/bank-connections/${encodeURIComponent(id)}${query}`,
      { method: 'DELETE' },
    );
  },

  listAccounts: (includeArchived?: boolean): Promise<BankAccount[]> => {
    const query =
      includeArchived !== undefined
        ? `?include_archived=${encodeURIComponent(String(includeArchived))}`
        : '';
    return request<BankAccount[]>(`/api/v1/accounts${query}`);
  },

  updateAccount: (
    id: string,
    payload: UpdateAccountRequest,
  ): Promise<BankAccount> =>
    request<BankAccount>(`/api/v1/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listTransactions: (
    params?: ListTransactionsParams,
  ): Promise<ListTransactionsResponse> => {
    const searchParams = new URLSearchParams();
    if (params) {
      appendTransactionFilterParams(searchParams, params);
      if (params.cursor) searchParams.set('cursor', params.cursor);
      if (params.limit !== undefined) {
        searchParams.set('limit', String(params.limit));
      }
    }
    const qs = searchParams.toString();
    return request<ListTransactionsResponse>(
      `/api/v1/transactions${qs ? `?${qs}` : ''}`,
    );
  },

  exportTransactions: (
    params?: ListTransactionsParams & { format?: 'csv' | 'json' },
  ): Promise<void> => {
    const format = params?.format ?? 'csv';
    const searchParams = new URLSearchParams({ format });
    appendTransactionFilterParams(searchParams, params);
    return downloadExport(
      `/api/v1/export/transactions?${searchParams.toString()}`,
      `openflow-transactions.${format}`,
    );
  },

  getTransaction: (id: string): Promise<TransactionDetail> =>
    request<TransactionDetail>(`/api/v1/transactions/${encodeURIComponent(id)}`),

  updateTransaction: (
    id: string,
    payload: UpdateTransactionRequest,
  ): Promise<UpdateTransactionResponse> =>
    request<UpdateTransactionResponse>(
      `/api/v1/transactions/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  listCategories: (
    includeArchived = false,
  ): Promise<ListCategoriesResponse> =>
    request<ListCategoriesResponse>(
      `/api/v1/categories?include_archived=${encodeURIComponent(String(includeArchived))}`,
    ),

  createCategory: (payload: CreateCategoryRequest): Promise<CategoryItem> =>
    request<CategoryItem>('/api/v1/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCategory: (
    id: string,
    payload: UpdateCategoryRequest,
  ): Promise<CategoryItem> =>
    request<CategoryItem>(`/api/v1/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteCategory: (id: string): Promise<void> =>
    request<void>(`/api/v1/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listRules: (): Promise<CategorizationRule[]> =>
    request<CategorizationRule[]>('/api/v1/categorization-rules'),

  createRule: (payload: CreateRuleRequest): Promise<CreateRuleResponse> =>
    request<CreateRuleResponse>('/api/v1/categorization-rules', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateRule: (
    id: string,
    payload: UpdateRuleRequest,
  ): Promise<CategorizationRule> =>
    request<CategorizationRule>(
      `/api/v1/categorization-rules/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    ),

  deleteRule: (id: string): Promise<void> =>
    request<void>(`/api/v1/categorization-rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  applyCategorization: (): Promise<CategorizationRunSummary> =>
    request<CategorizationRunSummary>('/api/v1/categorization-rules/apply', {
      method: 'POST',
    }),

  getBudgetOverview: (periodDate?: string): Promise<BudgetOverviewResponse> => {
    const query = periodDate
      ? `?period_date=${encodeURIComponent(periodDate)}`
      : '';
    return request<BudgetOverviewResponse>(`/api/v1/budget/overview${query}`);
  },

  getBudgetPlan: (): Promise<BudgetPlanAndBucketsResponse> =>
    request<BudgetPlanAndBucketsResponse>('/api/v1/budget/plan'),

  updateBudgetPlan: (
    body: UpdateBudgetPlanRequest,
  ): Promise<BudgetPlanSummary> =>
    request<BudgetPlanSummary>('/api/v1/budget/plan', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  updateBudgetBuckets: (
    buckets: UpdateBudgetBucketItem[],
  ): Promise<BudgetBucketSummary[]> =>
    request<BudgetBucketSummary[]>('/api/v1/budget/buckets', {
      method: 'PUT',
      body: JSON.stringify({ buckets }),
    }),

  updateCurrentPeriod: (
    body: UpdateCurrentPeriodRequest,
  ): Promise<BudgetPeriodSummary> =>
    request<BudgetPeriodSummary>('/api/v1/budget/periods/current', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  listFxRates: (params?: {
    base_currency?: string;
    quote_currency?: string;
    limit?: number;
  }): Promise<FxRatesListResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.base_currency) {
      searchParams.set('base_currency', params.base_currency);
    }
    if (params?.quote_currency) {
      searchParams.set('quote_currency', params.quote_currency);
    }
    if (params?.limit !== undefined) {
      searchParams.set('limit', String(params.limit));
    }
    const qs = searchParams.toString();
    return request<FxRatesListResponse>(
      `/api/v1/fx/rates${qs ? `?${qs}` : ''}`,
    );
  },

  refreshFxRates: (): Promise<FxRefreshResponse> =>
    request<FxRefreshResponse>('/api/v1/fx/refresh', {
      method: 'POST',
    }),

  listRecurringItems: (params?: {
    include_inactive?: boolean;
    period_date?: string;
  }): Promise<ListRecurringItemsResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.include_inactive !== undefined) {
      searchParams.set('include_inactive', String(params.include_inactive));
    }
    if (params?.period_date) {
      searchParams.set('period_date', params.period_date);
    }
    const qs = searchParams.toString();
    return request<ListRecurringItemsResponse>(
      `/api/v1/recurring-items${qs ? `?${qs}` : ''}`,
    );
  },

  createRecurringItem: (
    body: CreateRecurringItemRequest,
  ): Promise<RecurringItemResponse> =>
    request<RecurringItemResponse>('/api/v1/recurring-items', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateRecurringItem: (
    id: string,
    body: UpdateRecurringItemRequest,
  ): Promise<RecurringItemResponse> =>
    request<RecurringItemResponse>(
      `/api/v1/recurring-items/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    ),

  deleteRecurringItem: (id: string): Promise<void> =>
    request<void>(`/api/v1/recurring-items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getSpendingBreakdown: (params?: {
    period_date?: string;
    date_from?: string;
    date_to?: string;
    group_by?: 'category' | 'bucket' | 'merchant';
    include_pending?: boolean;
  }): Promise<SpendingBreakdownResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.period_date) {
      searchParams.set('period_date', params.period_date);
    }
    if (params?.date_from) {
      searchParams.set('date_from', params.date_from);
    }
    if (params?.date_to) {
      searchParams.set('date_to', params.date_to);
    }
    if (params?.group_by) {
      searchParams.set('group_by', params.group_by);
    }
    if (params?.include_pending !== undefined) {
      searchParams.set('include_pending', String(params.include_pending));
    }
    const qs = searchParams.toString();
    return request<SpendingBreakdownResponse>(
      `/api/v1/analytics/spending-breakdown${qs ? `?${qs}` : ''}`,
    );
  },

  getCashflowTrends: (params?: {
    months?: number;
    period_date?: string;
    include_pending?: boolean;
  }): Promise<CashflowTrendsResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.months !== undefined) {
      searchParams.set('months', String(params.months));
    }
    if (params?.period_date) {
      searchParams.set('period_date', params.period_date);
    }
    if (params?.include_pending !== undefined) {
      searchParams.set('include_pending', String(params.include_pending));
    }
    const qs = searchParams.toString();
    return request<CashflowTrendsResponse>(
      `/api/v1/analytics/cashflow-trends${qs ? `?${qs}` : ''}`,
    );
  },

  listAuditLogs: (params?: {
    actor_type?: string;
    entity_type?: string;
    action?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ListAuditLogsResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.actor_type) {
      searchParams.set('actor_type', params.actor_type);
    }
    if (params?.entity_type) {
      searchParams.set('entity_type', params.entity_type);
    }
    if (params?.action) {
      searchParams.set('action', params.action);
    }
    if (params?.cursor) {
      searchParams.set('cursor', params.cursor);
    }
    if (params?.limit !== undefined) {
      searchParams.set('limit', String(params.limit));
    }
    const qs = searchParams.toString();
    return request<ListAuditLogsResponse>(
      `/api/v1/audit-logs${qs ? `?${qs}` : ''}`,
    );
  },

  exportBudget: (params?: {
    format?: 'csv' | 'json';
    period_date?: string;
  }): Promise<void> => {
    const format = params?.format ?? 'csv';
    const searchParams = new URLSearchParams({ format });
    if (params?.period_date) {
      searchParams.set('period_date', params.period_date);
    }
    return downloadExport(
      `/api/v1/export/budget?${searchParams.toString()}`,
      `openflow-budget.${format}`,
    );
  },

  listRecurringSuggestions: (): Promise<RecurringSuggestion[]> =>
    request<RecurringSuggestion[]>('/api/v1/recurring-items/suggestions'),

  getBalanceHistory: (params?: {
    days?: number;
    account_id?: string;
  }): Promise<BalanceHistoryResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.days !== undefined) {
      searchParams.set('days', String(params.days));
    }
    if (params?.account_id) {
      searchParams.set('account_id', params.account_id);
    }
    const qs = searchParams.toString();
    return request<BalanceHistoryResponse>(
      `/api/v1/analytics/balance-history${qs ? `?${qs}` : ''}`,
    );
  },

  getFinancialHealth: (): Promise<FinancialHealthResponse> =>
    request<FinancialHealthResponse>('/api/v1/analytics/financial-health'),

  getChangelog: (): Promise<ChangelogResponse> =>
    request<ChangelogResponse>('/api/v1/changelog'),

  updateProfile: (body: UpdateProfileRequest): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/profile', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteAccount: (body: DeleteAccountRequest): Promise<void> =>
    request<void>('/api/v1/profile', {
      method: 'DELETE',
      body: JSON.stringify(body),
    }),

  requestDeleteAccountCode: (): Promise<DeleteCodeResponse> =>
    request<DeleteCodeResponse>('/api/v1/profile/delete-code', {
      method: 'POST',
    }),

  requestEmailChange: (
    body: ChangeEmailRequest,
  ): Promise<ChangeEmailResponse> =>
    request<ChangeEmailResponse>('/api/v1/profile/email', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  cancelEmailChange: (): Promise<void> =>
    request<void>('/api/v1/profile/email/pending', {
      method: 'DELETE',
    }),

  uploadAvatar: (blob: Blob): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/profile/avatar', {
      method: 'PUT',
      headers: {
        'Content-Type': blob.type || 'image/webp',
      },
      body: blob,
    }),

  deleteAvatar: (): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/profile/avatar', {
      method: 'DELETE',
    }),

  listAdminUsers: (): Promise<AdminUserSummary[]> =>
    request<AdminUserSummary[]>('/api/v1/admin/users'),

  updateUserRole: (id: string, is_admin: boolean): Promise<AdminUserSummary> =>
    request<AdminUserSummary>(
      `/api/v1/admin/users/${encodeURIComponent(id)}/role`,
      {
        method: 'PATCH',
        body: JSON.stringify({ is_admin }),
      },
    ),

  listAdminAuditLogs: (params?: {
    actor_type?: string;
    entity_type?: string;
    action?: string;
    user_id?: string;
    cursor?: string;
    limit?: number;
  }): Promise<ListAdminAuditLogsResponse> => {
    const searchParams = new URLSearchParams();
    if (params?.actor_type) {
      searchParams.set('actor_type', params.actor_type);
    }
    if (params?.entity_type) {
      searchParams.set('entity_type', params.entity_type);
    }
    if (params?.action) {
      searchParams.set('action', params.action);
    }
    if (params?.user_id) {
      searchParams.set('user_id', params.user_id);
    }
    if (params?.cursor) {
      searchParams.set('cursor', params.cursor);
    }
    if (params?.limit !== undefined) {
      searchParams.set('limit', String(params.limit));
    }
    const qs = searchParams.toString();
    return request<ListAdminAuditLogsResponse>(
      `/api/v1/admin/audit-logs${qs ? `?${qs}` : ''}`,
    );
  },

  listShares: (): Promise<ListSharesResponse> =>
    request<ListSharesResponse>('/api/v1/shares'),

  createShare: (body: {
    email: string;
    permission: SharePermission;
  }): Promise<OwnedShareItem> =>
    request<OwnedShareItem>('/api/v1/shares', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateShare: (
    id: string,
    body: { permission: SharePermission },
  ): Promise<OwnedShareItem> =>
    request<OwnedShareItem>(`/api/v1/shares/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteShare: (id: string): Promise<void> =>
    request<void>(`/api/v1/shares/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  listWebhooks: (): Promise<ListWebhooksResponse> =>
    request<ListWebhooksResponse>('/api/v1/webhooks'),

  createWebhook: (body: {
    name: string;
    url: string;
    events: string[];
  }): Promise<CreateWebhookResponse> =>
    request<CreateWebhookResponse>('/api/v1/webhooks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateWebhook: (
    id: string,
    body: {
      name?: string;
      url?: string;
      events?: string[];
      is_active?: boolean;
    },
  ): Promise<WebhookItem> =>
    request<WebhookItem>(`/api/v1/webhooks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  deleteWebhook: (id: string): Promise<void> =>
    request<void>(`/api/v1/webhooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testWebhook: (id: string): Promise<WebhookDeliveryItem> =>
    request<WebhookDeliveryItem>(
      `/api/v1/webhooks/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    ),

  listWebhookDeliveries: (id: string): Promise<WebhookDeliveryItem[]> =>
    request<WebhookDeliveryItem[]>(
      `/api/v1/webhooks/${encodeURIComponent(id)}/deliveries`,
    ),

  updatePasswordPolicy: (
    body: UpdatePasswordPolicyRequest,
  ): Promise<PasswordPolicy> =>
    request<PasswordPolicy>('/api/v1/admin/settings/password-policy', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
};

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

export interface AuthUserResponse {
  id: string;
  email: string;
  display_name: string;
  base_currency: string;
  auth_method: string;
  scopes: string[];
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
  callback_url: string;
  sync_interval_hours: number;
  consent_valid_days: number;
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

  constructor(status: number, title: string, detail: string) {
    super(detail || title || `Request failed with status ${status}`);
    this.name = 'ApiError';
    this.status = status;
    this.title = title;
    this.detail = detail;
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
      return new ApiError(problem.status ?? status, title, detail);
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json, application/problem+json');

  const response = await fetch(path, {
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

  getMe: (): Promise<AuthUserResponse> =>
    request<AuthUserResponse>('/api/v1/auth/me'),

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

  triggerBankSync: (id: string): Promise<SyncRunSummary> =>
    request<SyncRunSummary>(
      `/api/v1/bank-connections/${encodeURIComponent(id)}/sync`,
      { method: 'POST' },
    ),

  listSyncRuns: (id: string): Promise<SyncRunSummary[]> =>
    request<SyncRunSummary[]>(
      `/api/v1/bank-connections/${encodeURIComponent(id)}/sync-runs`,
    ),

  deleteBankConnection: (id: string): Promise<void> =>
    request<void>(`/api/v1/bank-connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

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
};

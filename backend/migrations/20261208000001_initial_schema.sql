-- OpenFlow Initial PostgreSQL 17 Schema

CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    base_currency CHAR(3) NOT NULL DEFAULT 'NOK',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_sessions_user_id ON sessions (user_id);

CREATE TABLE api_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL,
    expires_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_api_tokens_user_id ON api_tokens (user_id);

CREATE TABLE audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL,
    actor_id UUID,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id UUID,
    diff JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_user_created ON audit_logs (user_id, created_at DESC);

CREATE TABLE bank_connections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL DEFAULT 'enable_banking',
    aspsp_name TEXT NOT NULL,
    aspsp_country CHAR(2) NOT NULL DEFAULT 'NO',
    session_id_encrypted TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    consent_valid_until TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_bank_connections_user_id ON bank_connections (user_id);

CREATE TABLE accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id UUID REFERENCES bank_connections(id) ON DELETE SET NULL,
    external_uid TEXT,
    iban TEXT,
    bban TEXT,
    name TEXT NOT NULL,
    display_name TEXT,
    account_type TEXT NOT NULL DEFAULT 'checking',
    currency CHAR(3) NOT NULL DEFAULT 'NOK',
    booked_balance_minor BIGINT NOT NULL DEFAULT 0,
    available_balance_minor BIGINT NOT NULL DEFAULT 0,
    include_in_budget BOOLEAN NOT NULL DEFAULT true,
    include_in_safe_to_spend BOOLEAN NOT NULL DEFAULT true,
    is_archived BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_accounts_user_id ON accounts (user_id);

CREATE TABLE sync_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    connection_id UUID NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
    trigger TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    status TEXT NOT NULL DEFAULT 'running',
    fetched_count INTEGER NOT NULL DEFAULT 0,
    inserted_count INTEGER NOT NULL DEFAULT 0,
    updated_count INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_message TEXT
);

CREATE INDEX idx_sync_runs_user_started ON sync_runs (user_id, started_at DESC);

CREATE TABLE budget_buckets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    target_percentage_bps INTEGER NOT NULL,
    color TEXT NOT NULL DEFAULT '#64748b',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, slug)
);

CREATE TABLE categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bucket_id UUID REFERENCES budget_buckets(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'expense',
    icon TEXT,
    color TEXT,
    is_system BOOLEAN NOT NULL DEFAULT false,
    is_archived BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_categories_user_id ON categories (user_id);

CREATE TABLE budget_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    cycle_start_day SMALLINT NOT NULL DEFAULT 1,
    income_basis TEXT NOT NULL DEFAULT 'fixed',
    expected_monthly_income_minor BIGINT NOT NULL DEFAULT 0,
    rolling_avg_months SMALLINT NOT NULL DEFAULT 3,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_budget_plans_user_id ON budget_plans (user_id);

CREATE TABLE budget_periods (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_id UUID NOT NULL REFERENCES budget_plans(id) ON DELETE CASCADE,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    income_override_minor BIGINT,
    bucket_targets_snapshot JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_budget_periods_user_plan ON budget_periods (user_id, plan_id, period_start DESC);

CREATE TABLE categorization_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'user',
    priority INTEGER NOT NULL DEFAULT 100,
    is_active BOOLEAN NOT NULL DEFAULT true,
    conditions JSONB NOT NULL,
    target_category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
    target_kind TEXT,
    confidence_score REAL NOT NULL DEFAULT 1.0,
    hit_count INTEGER NOT NULL DEFAULT 0,
    override_count INTEGER NOT NULL DEFAULT 0,
    last_matched_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_categorization_rules_user_priority ON categorization_rules (user_id, priority ASC);

CREATE TABLE recurring_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'bill',
    expected_amount_minor BIGINT NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'NOK',
    frequency TEXT NOT NULL DEFAULT 'monthly',
    due_day SMALLINT,
    next_due_date DATE,
    category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
    match_rule_id UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_recurring_items_user_id ON recurring_items (user_id);

CREATE TABLE transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    external_transaction_id TEXT,
    entry_reference TEXT,
    fingerprint_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked',
    booking_date DATE NOT NULL,
    value_date DATE,
    amount_minor BIGINT NOT NULL,
    currency CHAR(3) NOT NULL,
    original_amount_minor BIGINT,
    original_currency CHAR(3),
    base_amount_minor BIGINT NOT NULL,
    fx_rate_used NUMERIC(18, 8) NOT NULL DEFAULT 1.0,
    merchant_raw TEXT,
    merchant_normalized TEXT,
    counterparty_iban TEXT,
    remittance_info TEXT,
    mcc TEXT,
    raw_payload JSONB,
    kind TEXT NOT NULL DEFAULT 'expense',
    transfer_pair_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
    category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
    categorization_source TEXT NOT NULL DEFAULT 'uncategorized',
    categorization_confidence REAL,
    is_category_locked BOOLEAN NOT NULL DEFAULT false,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_transactions_account_entry_ref
    ON transactions (account_id, entry_reference)
    WHERE entry_reference IS NOT NULL;

CREATE UNIQUE INDEX uq_transactions_account_external_id
    ON transactions (account_id, external_transaction_id)
    WHERE external_transaction_id IS NOT NULL;

CREATE INDEX idx_transactions_user_booking_date
    ON transactions (user_id, booking_date DESC);

CREATE INDEX idx_transactions_user_category_booking
    ON transactions (user_id, category_id, booking_date DESC);

CREATE INDEX idx_transactions_account_status
    ON transactions (account_id, status);

CREATE TABLE categorization_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    previous_category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
    new_category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
    extracted_features JSONB,
    applied_to_similar_count INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_categorization_feedback_user_id ON categorization_feedback (user_id);

CREATE TABLE exchange_rates (
    rate_date DATE NOT NULL,
    base_currency CHAR(3) NOT NULL,
    quote_currency CHAR(3) NOT NULL,
    rate NUMERIC(18, 8) NOT NULL,
    source TEXT NOT NULL,
    PRIMARY KEY (rate_date, base_currency, quote_currency)
);

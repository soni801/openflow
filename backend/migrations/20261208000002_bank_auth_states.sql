-- Phase 2: Enable Banking auth states, connection error tracking, and fingerprint index

CREATE TABLE bank_auth_states (
    state TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    aspsp_name TEXT NOT NULL,
    aspsp_country CHAR(2) NOT NULL,
    reconnect_connection_id UUID REFERENCES bank_connections(id) ON DELETE SET NULL,
    consent_valid_until TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_bank_auth_states_user_expires
    ON bank_auth_states (user_id, expires_at DESC);

ALTER TABLE bank_connections
    ADD COLUMN last_error_code TEXT,
    ADD COLUMN last_error_message TEXT,
    ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX idx_transactions_account_fingerprint
    ON transactions (account_id, fingerprint_hash);

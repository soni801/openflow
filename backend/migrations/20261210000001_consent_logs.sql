-- Dedicated GDPR Art. 7(1) consent log kept independently of general audit log pruning.

CREATE TABLE consent_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bank_connection_id UUID REFERENCES bank_connections(id) ON DELETE SET NULL,
    auth_state TEXT,
    consent_type TEXT NOT NULL,
    legal_basis TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    aspsp_name TEXT,
    aspsp_country CHAR(2),
    granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    withdrawn_at TIMESTAMPTZ,
    withdrawal_outcome TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX idx_consent_logs_user_id ON consent_logs (user_id);
CREATE INDEX idx_consent_logs_bank_connection_id ON consent_logs (bank_connection_id);
CREATE INDEX idx_consent_logs_auth_state ON consent_logs (auth_state) WHERE auth_state IS NOT NULL;
CREATE INDEX idx_consent_logs_withdrawn_at ON consent_logs (withdrawn_at) WHERE withdrawn_at IS NOT NULL;

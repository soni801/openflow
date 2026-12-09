CREATE TABLE workspace_shares (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shared_with_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('read', 'write')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (owner_user_id, shared_with_user_id),
    CHECK (owner_user_id <> shared_with_user_id)
);

CREATE INDEX idx_workspace_shares_owner ON workspace_shares (owner_user_id);
CREATE INDEX idx_workspace_shares_guest ON workspace_shares (shared_with_user_id);

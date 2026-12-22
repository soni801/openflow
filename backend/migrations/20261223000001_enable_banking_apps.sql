-- Each user brings their own Enable Banking application, since a restricted application only gives
-- access to the accounts linked to it.
CREATE TABLE enable_banking_apps (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    app_id TEXT NOT NULL,
    private_key_encrypted TEXT NOT NULL,
    is_sandbox BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS avatar_bytes BYTEA,
    ADD COLUMN IF NOT EXISTS avatar_content_type TEXT,
    ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

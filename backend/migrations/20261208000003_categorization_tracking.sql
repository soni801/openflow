ALTER TABLE transactions
    ADD COLUMN IF NOT EXISTS matched_rule_id UUID REFERENCES categorization_rules(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS suggested_category_id UUID REFERENCES categories(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_user_uncategorized
    ON transactions (user_id, booking_date DESC)
    WHERE category_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_transfer_pair
    ON transactions (transfer_pair_id)
    WHERE transfer_pair_id IS NOT NULL;

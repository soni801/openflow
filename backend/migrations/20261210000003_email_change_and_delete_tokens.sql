DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    SELECT conname INTO constraint_name
    FROM pg_constraint
    WHERE conrelid = 'email_action_tokens'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%purpose%';
    IF constraint_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE email_action_tokens DROP CONSTRAINT %I', constraint_name);
    END IF;
END $$;

ALTER TABLE email_action_tokens
    ADD CONSTRAINT email_action_tokens_purpose_check
    CHECK (purpose IN ('verify_email', 'reset_password', 'change_email', 'delete_account'));

ALTER TABLE email_action_tokens
    ADD COLUMN IF NOT EXISTS payload TEXT;

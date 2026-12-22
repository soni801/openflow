-- Each account tracks its own sync time, so new, restored and previously failing accounts fetch
-- the history they are missing. Archived accounts are not synced, so theirs stays empty.
ALTER TABLE accounts ADD COLUMN last_synced_at TIMESTAMPTZ;

UPDATE accounts a
SET last_synced_at = c.last_synced_at
FROM bank_connections c
WHERE a.connection_id = c.id
  AND a.is_archived = false;

-- Non-secret provider reference for a bank connection (e.g. Teller enrollment id, used to
-- reopen Teller Connect in update mode when an enrollment is disconnected).
ALTER TABLE bank_connections ADD COLUMN provider_ref TEXT;

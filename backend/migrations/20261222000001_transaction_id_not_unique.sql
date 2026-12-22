-- The provider's transaction_id may change between fetches, so it must not identify or constrain rows.
DROP INDEX uq_transactions_account_external_id;

-- Rows without an entry_reference are now matched by fingerprint alone. Recompute theirs in the
-- format used by normalize_transactions, since earlier syncs could update a row but not its hash.
UPDATE transactions t
SET fingerprint_hash = encode(
        sha256(convert_to(
            n.base || CASE WHEN n.occurrence = 0 THEN '' ELSE '#' || n.occurrence END,
            'UTF8'
        )),
        'hex'
    )
FROM (
    SELECT id,
           base,
           row_number() OVER (PARTITION BY base ORDER BY created_at, id) - 1 AS occurrence
    FROM (
        SELECT id,
               created_at,
               concat_ws(
                   '|',
                   account_id::text,
                   to_char(booking_date, 'YYYY-MM-DD'),
                   amount_minor::text,
                   TRIM(currency),
                   COALESCE(merchant_normalized, ''),
                   COALESCE(remittance_info, '')
               ) AS base
        FROM transactions
        WHERE entry_reference IS NULL
          AND external_transaction_id IS NOT NULL
    ) rows_without_reference
) n
WHERE t.id = n.id;

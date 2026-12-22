-- Deleting a category left its rules active without a target, where they still matched
-- transactions and blocked the rules below them.
UPDATE categorization_rules
SET is_active = false
WHERE is_active = true
  AND target_category_id IS NULL
  AND (target_kind IS NULL OR target_kind IN ('expense', 'income'));

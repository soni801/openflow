-- Phase 4: Budget period uniqueness and FX lookup index

CREATE UNIQUE INDEX uq_budget_periods_user_plan_start
    ON budget_periods (user_id, plan_id, period_start);

CREATE INDEX idx_exchange_rates_pair_date
    ON exchange_rates (base_currency, quote_currency, rate_date DESC);

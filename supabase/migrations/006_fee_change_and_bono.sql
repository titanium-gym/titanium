-- =============================================================================
-- 006: 2027 fees and the 20 € bono
-- =============================================================================
-- Fees go from 30/35 to 35/40 for payments made from 2027-01-01 on; the app
-- picks the tier from paid_at, so existing rows are left as they are.
-- A bono is a 20 € payment with no expiry: fee_amount = 20 <=> expires_at NULL.
-- Only loosens constraints: the previous app version keeps working after it.
-- Safe to run more than once.
-- Run manually in the Supabase SQL Editor, after 005_keep_alive_function.sql
-- and BEFORE deploying the code that uses it.

BEGIN;

ALTER TABLE public.members ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE public.members DROP CONSTRAINT IF EXISTS members_fee_amount_check;
ALTER TABLE public.members ADD CONSTRAINT members_fee_amount_check
  CHECK (fee_amount IN (20, 30, 35, 40) AND (fee_amount = 20) = (expires_at IS NULL));

ALTER TABLE public.payments ALTER COLUMN expires_at DROP NOT NULL;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_fee_amount_check;
ALTER TABLE public.payments ADD CONSTRAINT payments_fee_amount_check
  CHECK (fee_amount IN (20, 30, 35, 40) AND (fee_amount = 20) = (expires_at IS NULL));

COMMIT;

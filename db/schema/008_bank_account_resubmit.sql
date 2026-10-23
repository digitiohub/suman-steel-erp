-- Phase 2a — review finding (24 Oct 2026): a bank account rejected for a
-- wrong account-holder name could never be entered again, because the
-- account number + IFSC was unique for the vendor forever.
--
--   A rejected or retired account keeps its record and its history (it is
--   never reopened or edited: vendor_bank_guard). The same number may be
--   entered again as a NEW pending record, which needs a fresh approval by
--   an Owner (V08). At most one pending or approved record per number.

SET search_path = erp, public;

ALTER TABLE vendor_bank_account DROP CONSTRAINT vendor_bank_account_vendor_id_account_number_ifsc_key;
CREATE UNIQUE INDEX vendor_bank_account_live_uq ON vendor_bank_account (vendor_id, account_number, ifsc)
  WHERE status IN ('pending', 'approved');

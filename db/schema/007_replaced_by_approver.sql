-- Phase 2a — the owner's answers of 24 Oct 2026 (second message).
--
--   "Replaced by" is marked only by an Owner or the Accounts head
--   (master.approve), with a reason, logged. The server checks it on every
--   request; the database repeats the check when a person is acting.
--   An unregistered party that later registers is also handled with
--   "Replaced by"; correcting a GSTIN stays for a typing mistake on a
--   registered party (gstin_change_allowed in 006 already refuses the rest).

SET search_path = erp, public;

UPDATE permission
   SET description = 'Approve making a blocked or inactive vendor active again; correct a GSTIN typed wrongly before the party is used; mark a customer or vendor "Replaced by" another'
 WHERE key = 'master.approve';

CREATE OR REPLACE FUNCTION replaced_by_check(p_kind text, old_ref bigint, new_ref bigint, self bigint) RETURNS void LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF old_ref IS NOT NULL AND new_ref IS DISTINCT FROM old_ref THEN
    RAISE EXCEPTION 'The "Replaced by" link is set once and never changed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF old_ref IS NULL AND new_ref IS NOT NULL THEN
    PERFORM erp.require_actor('master.approve', format('mark a %s "Replaced by"', p_kind));
    IF NOT erp.party_usable_for_new_document(p_kind, new_ref) THEN
      RAISE EXCEPTION 'The replacement must be an active % that is not itself replaced', p_kind USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
END $$;

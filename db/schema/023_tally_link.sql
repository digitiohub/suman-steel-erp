-- =============================================================================
-- 023 — The Tally link (Phase 6, first slice): connection, connector keys, the voucher queue, Tally balances
--
-- Rules: docs/blueprint/Tally_Reports.md TL01 (a connector on the office computer, automatic), TL02 (what goes),
-- TL03 (proven on a TEST copy first), TL07 (never sent twice), TL08, TL10, TL11 (ERP against Tally); Purchase.md B14, D04.
-- TallyPrime stays the books of account: the ERP feeds it and mirrors its masters and balances; it keeps no second set
-- of books. Tally has no API key: it is reached on the office computer; the connector uses a key issued HERE.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. The connection (one per company)
-- -----------------------------------------------------------------------------
CREATE TABLE tally_connection (
  company_id                 smallint PRIMARY KEY REFERENCES company,
  tally_company_name         text CONSTRAINT tally_connection_name_check CHECK (btrim(tally_company_name) <> '' AND length(tally_company_name) <= 200),
  enabled                    boolean NOT NULL DEFAULT false,
  mode                       text NOT NULL DEFAULT 'test' CONSTRAINT tally_connection_mode_check CHECK (mode IN ('test', 'live')),
  proven_by                  bigint REFERENCES app_user,                      -- TL03: an Owner says the TEST copy matched
  proven_at                  timestamptz,
  proven_note                text CONSTRAINT tally_connection_proven_note_check CHECK (length(proven_note) <= 300),
  purchase_ledger_id         bigint REFERENCES tally_ledger,                  -- Purchase mapping: where a bill's goods are debited
  purchase_return_ledger_id  bigint REFERENCES tally_ledger,                  -- … and where a debit note credits them
  updated_by                 bigint REFERENCES app_user,
  updated_at                 timestamptz,
  row_version                bigint NOT NULL DEFAULT 1,
  CONSTRAINT tally_connection_proof CHECK ((proven_at IS NULL) = (proven_by IS NULL)),
  CONSTRAINT tally_connection_live_needs_proof CHECK (mode = 'test' OR proven_at IS NOT NULL),             -- TL03
  CONSTRAINT tally_connection_enabled_needs_company CHECK (NOT enabled OR tally_company_name IS NOT NULL)
);
INSERT INTO tally_connection (company_id) SELECT id FROM company;

-- What the connector last said (every minute): kept apart so it does not fill the activity log.
CREATE TABLE tally_connector_status (
  company_id         smallint PRIMARY KEY REFERENCES company,
  last_seen_at       timestamptz NOT NULL,
  connector_version  text CONSTRAINT tally_status_connector_check CHECK (length(connector_version) <= 40),
  tally_version      text CONSTRAINT tally_status_tally_check CHECK (length(tally_version) <= 60),
  tally_company      text CONSTRAINT tally_status_company_check CHECK (length(tally_company) <= 200),
  key_id             bigint
);

CREATE FUNCTION tally_connection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The Tally connection is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN RETURN NEW; END IF;
  PERFORM erp.require_actor('owner', 'change the Tally connection');
  -- A different Tally company is a different set of books: it starts again on TEST, and the proof is cleared (TL03).
  IF OLD.tally_company_name IS NOT NULL AND NEW.tally_company_name IS DISTINCT FROM OLD.tally_company_name THEN
    NEW.mode := 'test'; NEW.proven_by := NULL; NEW.proven_at := NULL; NEW.proven_note := NULL; NEW.enabled := false;
  END IF;
  IF NEW.proven_at IS DISTINCT FROM OLD.proven_at AND NEW.proven_at IS NOT NULL AND NEW.proven_by IS DISTINCT FROM erp.actor_id() AND erp.actor_id() IS NOT NULL THEN
    RAISE EXCEPTION 'The proof is recorded under the Owner''s own name' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.updated_by := coalesce(erp.actor_id(), NEW.updated_by);
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER tally_connection_guard BEFORE INSERT OR UPDATE OR DELETE ON tally_connection FOR EACH ROW EXECUTE FUNCTION tally_connection_guard();
CREATE TRIGGER zz_tally_connection_row_version BEFORE UPDATE ON tally_connection FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 2. Connector keys: shown once, kept only as a hash
-- -----------------------------------------------------------------------------
CREATE TABLE tally_connector_key (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  label          text NOT NULL CONSTRAINT tally_connector_key_label_check CHECK (btrim(label) <> '' AND length(label) <= 60),
  key_prefix     text NOT NULL CONSTRAINT tally_connector_key_prefix_check CHECK (length(key_prefix) BETWEEN 6 AND 12),   -- the first characters, to tell keys apart
  key_hash       text NOT NULL CONSTRAINT tally_connector_key_hash_key UNIQUE CONSTRAINT tally_connector_key_hash_check CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  created_by     bigint NOT NULL REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revoked_by     bigint REFERENCES app_user,
  revoked_at     timestamptz,
  revoke_reason  text CONSTRAINT tally_connector_key_reason_check CHECK (length(revoke_reason) <= 300),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT tally_connector_key_revoked CHECK ((revoked_at IS NULL) = (revoked_by IS NULL) AND (revoked_at IS NULL OR btrim(coalesce(revoke_reason, '')) <> ''))
);

CREATE FUNCTION tally_connector_key_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A connector key is revoked, never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('owner', 'issue or revoke a connector key');
  IF TG_OP = 'UPDATE' AND (OLD.revoked_at IS NOT NULL
      OR (to_jsonb(NEW) - 'revoked_by' - 'revoked_at' - 'revoke_reason' - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_by' - 'revoked_at' - 'revoke_reason' - 'row_version')) THEN
    RAISE EXCEPTION 'A connector key only ever changes by being revoked, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER tally_connector_key_guard BEFORE INSERT OR UPDATE OR DELETE ON tally_connector_key FOR EACH ROW EXECUTE FUNCTION tally_connector_key_guard();
CREATE TRIGGER zz_tally_connector_key_row_version BEFORE UPDATE ON tally_connector_key FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- -----------------------------------------------------------------------------
-- 3. The voucher queue (TL02, TL07): one row per document, never two
-- -----------------------------------------------------------------------------
CREATE TABLE tally_voucher (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      smallint NOT NULL REFERENCES company,
  source_type     text NOT NULL CONSTRAINT tally_voucher_source_check CHECK (source_type IN ('purchase_bill', 'purchase_debit_note')),
  source_id       bigint NOT NULL,
  voucher_type    text NOT NULL CONSTRAINT tally_voucher_type_check CHECK (voucher_type IN ('Purchase', 'Debit Note')),
  voucher_number  text NOT NULL,
  voucher_date    date NOT NULL,
  party           text NOT NULL,
  amount          numeric(14,2) NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CONSTRAINT tally_voucher_status_check CHECK (status IN ('pending', 'claimed', 'sent', 'failed')),
  attempts        smallint NOT NULL DEFAULT 0,
  sent_mode       text CONSTRAINT tally_voucher_mode_check CHECK (sent_mode IN ('test', 'live')),   -- which kind of Tally company took it
  xml             text,                                                       -- exactly what was handed to the connector
  tally_ref       text CONSTRAINT tally_voucher_ref_check CHECK (length(tally_ref) <= 100),
  last_error      text CONSTRAINT tally_voucher_error_check CHECK (length(last_error) <= 1000),
  queued_at       timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  sent_at         timestamptz,
  resolved_by     bigint REFERENCES app_user,                                 -- a person settled a voucher the connector never answered for
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT tally_voucher_once UNIQUE (source_type, source_id),              -- TL07
  CONSTRAINT tally_voucher_sent CHECK ((status = 'sent') = (sent_at IS NOT NULL) AND (status <> 'sent' OR sent_mode IS NOT NULL))
);
CREATE INDEX tally_voucher_status_ix ON tally_voucher (status, id DESC);

CREATE FUNCTION tally_queueing() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('erp.tally_queueing', true), '') = 'on' $$;

CREATE FUNCTION tally_voucher_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A Tally voucher is never deleted' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.tally_queueing() OR NEW.status <> 'pending' THEN
      RAISE EXCEPTION 'A voucher is queued only by posting its bill or debit note' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.company_id, NEW.source_type, NEW.source_id, NEW.voucher_type, NEW.voucher_number, NEW.voucher_date, NEW.party, NEW.amount, NEW.queued_at)
     IS DISTINCT FROM (OLD.company_id, OLD.source_type, OLD.source_id, OLD.voucher_type, OLD.voucher_number, OLD.voucher_date, OLD.party, OLD.amount, OLD.queued_at) THEN
    RAISE EXCEPTION 'A queued voucher says what the document said when it was posted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status = 'sent' THEN RAISE EXCEPTION 'A voucher Tally has taken never changes (TL07)' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status = 'pending' AND NEW.status = 'claimed')
      OR (OLD.status = 'claimed' AND NEW.status IN ('sent', 'failed', 'pending')) OR (OLD.status = 'failed' AND NEW.status = 'pending')) THEN
    RAISE EXCEPTION 'A % voucher cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
  END IF;
  -- People settle or retry; the connector's own steps carry no person. Retrying and settling need tally.export.
  IF erp.actor_id() IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM erp.require_actor('tally.export', 'retry or settle a Tally voucher');
    IF OLD.status = 'claimed' THEN NEW.resolved_by := erp.actor_id(); END IF;
  END IF;
  IF NEW.status = 'pending' AND OLD.status IN ('failed', 'claimed') THEN NEW.xml := NULL; NEW.last_error := NULL; NEW.claimed_at := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tally_voucher_guard BEFORE INSERT OR UPDATE OR DELETE ON tally_voucher FOR EACH ROW EXECUTE FUNCTION tally_voucher_guard();
CREATE TRIGGER zz_tally_voucher_row_version BEFORE UPDATE ON tally_voucher FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- Posting a bill or a debit note queues its voucher in the same transaction: nothing is posted and forgotten.
CREATE FUNCTION tally_queue_on_post() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'posted' AND OLD.status IS DISTINCT FROM 'posted' THEN
    PERFORM set_config('erp.tally_queueing', 'on', true);
    IF TG_TABLE_NAME = 'purchase_bill' THEN
      INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
      SELECT NEW.company_id, 'purchase_bill', NEW.id, 'Purchase', NEW.number, NEW.bill_date, v.legal_name, (SELECT grand_total FROM erp.bill_totals(NEW.id))
        FROM erp.vendor v WHERE v.id = NEW.vendor_id ON CONFLICT DO NOTHING;
    ELSE
      INSERT INTO erp.tally_voucher (company_id, source_type, source_id, voucher_type, voucher_number, voucher_date, party, amount)
      SELECT NEW.company_id, 'purchase_debit_note', NEW.id, 'Debit Note', NEW.number, NEW.dn_date, v.legal_name, (SELECT grand_total FROM erp.debit_note_totals(NEW.id))
        FROM erp.vendor v WHERE v.id = NEW.vendor_id ON CONFLICT DO NOTHING;
    END IF;
    PERFORM set_config('erp.tally_queueing', '', true);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER tally_queue_bill AFTER UPDATE ON purchase_bill FOR EACH ROW EXECUTE FUNCTION tally_queue_on_post();
CREATE TRIGGER tally_queue_debit_note AFTER UPDATE ON purchase_debit_note FOR EACH ROW EXECUTE FUNCTION tally_queue_on_post();

-- -----------------------------------------------------------------------------
-- 4. Balances as Tally reports them (TL11): the ERP's own figures are compared with these, never merged into them
-- -----------------------------------------------------------------------------
CREATE TABLE tally_balance (
  company_id   smallint NOT NULL REFERENCES company,
  ledger_name  text NOT NULL CONSTRAINT tally_balance_name_check CHECK (btrim(ledger_name) <> '' AND length(ledger_name) <= 200),
  balance      numeric(16,2) NOT NULL,                                        -- credit is positive: what we owe a vendor
  as_of        timestamptz NOT NULL,
  PRIMARY KEY (company_id, ledger_name)
);

-- -----------------------------------------------------------------------------
-- 5. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('tally_connection');
SELECT erp.enable_audit('tally_connector_key', ARRAY['key_hash']);
SELECT erp.enable_audit('tally_voucher', ARRAY['xml']);

GRANT SELECT, UPDATE ON tally_connection, tally_voucher TO erp_app;
GRANT SELECT, INSERT, UPDATE ON tally_connector_key TO erp_app;
GRANT SELECT, INSERT, UPDATE ON tally_connector_status, tally_balance TO erp_app;
GRANT INSERT ON tally_voucher TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE tally_connector_key_id_seq, tally_voucher_id_seq TO erp_app;

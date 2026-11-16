-- =============================================================================
-- SUMAN STEELS ERP — Phase 3b1: goods receipt (GRN), stock pieces, weights, racks and opening stock
-- 15 Nov 2026 · rules N01–N07, N09, N11, Q01, Q03–Q06, Q11, O09, O12, O13, O14 (docs/blueprint/Purchase.md);
-- P01, P06, P08, P09 (Masters); owner's answers of 12 Nov 2026 (GRN against a draft PO, sent or not) and of
-- 13 Nov 2026 (bar numbers YYMMDD + daily serial given at "Add bar"; actual sizes, three weights and two checks;
-- weight-difference levels; closing the balance of one order line; opening stock: physical by Stores, value by the
-- Accounts head). Edited in place while the pull request is open; the 019 → 020 upgrade test covers it.
--
-- What the database itself guarantees (the server checks first and says it in plain words):
--   * who may receive, post, post a weight difference, review it, accept an over-receipt, keep racks,
--     approve the opening count and its value
--   * a bar number only from the day's counter, never changed, deleted or given twice (void stays void) P01
--   * GRN/26-27/0001 only when a GRN is posted; a posted GRN never changes (corrections: reversal, 3b2)
--   * the same vendor + challan number once per financial year (spaces and capitals ignored)            N02
--   * a GRN is posted only when its checks pass and its approvals still cover the weight level and the
--     cumulative extra at that moment (an approval counts only for its level)                       Q05, O14
--   * stock pieces and stock movements come only from a posted GRN or an approved opening-stock batch;
--     movements are never changed or deleted, and no piece's stock goes below zero                       RP04
--   * received quantities on the order only by a GRN (O09, 015's guard)
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 0. Five new permissions (docs/security/role_permissions.md; owner's answers of 13 Nov 2026)
-- -----------------------------------------------------------------------------
-- The owner's names (grn.weight.post_with_difference, opening_stock.approve …) have underscores in every part, so the
-- key format allows them in the first part too (002 allowed them only after the first dot).
ALTER TABLE permission DROP CONSTRAINT permission_key_check;
ALTER TABLE permission ADD CONSTRAINT permission_key_check CHECK (key ~ '^[a-z_]+(\.[a-z_]+)+$');
UPDATE permission SET sort_order = sort_order + 2 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'purchase.grn.reverse');
INSERT INTO permission (key, description, "group", sort_order)
SELECT x.k, x.d, 'Purchase', p.sort_order + x.n
  FROM permission p, (VALUES
    (1, 'grn.weight.post_with_difference', 'Post a GRN whose weight is above the tolerance (up to the upper limit), with a reason and the weighbridge photo'),
    (2, 'grn.weight.review', 'Mark a weight difference Accepted or Claim from vendor; approve a GRN above the upper limit')) AS x(n, k, d)
 WHERE p.key = 'purchase.grn.reverse';
UPDATE permission SET sort_order = sort_order + 3 WHERE sort_order > (SELECT sort_order FROM permission WHERE key = 'stock.adjust.approve');
INSERT INTO permission (key, description, "group", sort_order)
SELECT x.k, x.d, 'Stock and cutting', p.sort_order + x.n
  FROM permission p, (VALUES
    (1, 'opening_stock.approve', 'Enter, import and approve the physical opening stock: pieces, sizes, weights, racks, old marking'),
    (2, 'opening_stock.value.approve', 'Enter and approve the value of opening stock (rate per kg of each item)'),
    (3, 'stock.rack.manage', 'Add racks to the rack list, rename or deactivate them')) AS x(n, k, d)
 WHERE p.key = 'stock.adjust.approve';
INSERT INTO role_permission (role_id, permission_key)
SELECT r.id, x.k FROM role r JOIN (VALUES ('owner', 'grn.weight.post_with_difference'), ('accounts_head', 'grn.weight.post_with_difference'),
                                          ('stores_dispatch', 'grn.weight.post_with_difference'), ('owner', 'grn.weight.review'),
                                          ('owner', 'opening_stock.approve'), ('stores_dispatch', 'opening_stock.approve'),
                                          ('owner', 'opening_stock.value.approve'), ('accounts_head', 'opening_stock.value.approve'),
                                          ('owner', 'stock.rack.manage'), ('accounts_head', 'stock.rack.manage'), ('stores_dispatch', 'stock.rack.manage')) x(role, k)
    ON x.role = r.key;

-- -----------------------------------------------------------------------------
-- 1. Racks (Q11) and stock locations (N07, Q10)
-- -----------------------------------------------------------------------------
CREATE TABLE rack (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id     smallint NOT NULL REFERENCES company,
  code           text NOT NULL CONSTRAINT rack_code_format CHECK (code ~ '^[A-Z0-9][A-Z0-9/.\-]{0,29}$'),   -- W-A/R12/C3
  name           text NOT NULL CONSTRAINT rack_name_check CHECK (btrim(name) <> '' AND length(name) <= 80),
  area           text NOT NULL CONSTRAINT rack_area_check CHECK (btrim(area) <> '' AND length(area) <= 60),   -- warehouse / area
  is_active      boolean NOT NULL DEFAULT true,
  status_reason  text CONSTRAINT rack_reason_length CHECK (length(status_reason) <= 300),
  created_by     bigint REFERENCES app_user,
  created_at     timestamptz NOT NULL DEFAULT now(),
  row_version    bigint NOT NULL DEFAULT 1,
  CONSTRAINT rack_reason CHECK (is_active OR btrim(coalesce(status_reason, '')) <> '')
);
CREATE UNIQUE INDEX rack_code_uq ON rack (company_id, code);

CREATE FUNCTION rack_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('stock.rack.manage', 'keep the rack list');
  IF TG_OP = 'UPDATE' AND (NEW.company_id, NEW.code, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.code, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A rack''s code never changes: deactivate it and add the right one (Q11)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rack_guard BEFORE INSERT OR UPDATE ON rack FOR EACH ROW EXECUTE FUNCTION rack_guard();
CREATE TRIGGER rack_no_delete BEFORE DELETE ON rack FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_rack_row_version BEFORE UPDATE ON rack FOR EACH ROW EXECUTE FUNCTION bump_row_version();

-- The four stock locations. Only Main stock is ever sellable (N06, N07, Q10).
CREATE FUNCTION stock_location_label(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p WHEN 'main' THEN 'Main stock' WHEN 'qc_hold' THEN 'QC hold' WHEN 'samples' THEN 'Samples'
                WHEN 'rejected' THEN 'Rejected — return to vendor' END
$$;

-- Q05 (owner, 13 Nov 2026): three weights, two checks, set by an Owner (company.settings, 015's guard).
--   Check A (money): weighed here vs the vendor's weight — weight_tolerance_pct.
--   Check B (measurement): weighed here vs the calculated weight — calc_tolerance_pct.
--   Above a tolerance up to the upper limit (weight_limit_pct): posted with a reason and the photo, the Owner alerted;
--   above the upper limit: an Owner approves before posting. Defaults 2%, 2% and 5% (confirmed by the owner, 18 Nov 2026).
ALTER TABLE purchase_settings
  ADD COLUMN weight_tolerance_pct numeric(5,2) NOT NULL DEFAULT 2.00
      CONSTRAINT purchase_settings_tolerance_check CHECK (weight_tolerance_pct BETWEEN 0 AND 100),
  ADD COLUMN calc_tolerance_pct numeric(5,2) NOT NULL DEFAULT 2.00
      CONSTRAINT purchase_settings_calc_tolerance_check CHECK (calc_tolerance_pct BETWEEN 0 AND 100),
  ADD COLUMN weight_limit_pct numeric(5,2) NOT NULL DEFAULT 5.00
      CONSTRAINT purchase_settings_weight_limit_check CHECK (weight_limit_pct BETWEEN 0 AND 100),
  ADD CONSTRAINT purchase_settings_limit_above_tolerances CHECK (weight_limit_pct >= weight_tolerance_pct AND weight_limit_pct >= calc_tolerance_pct);

-- -----------------------------------------------------------------------------
-- 1b. Bar numbers (P01, Q01 — owner, 13 Nov 2026): YYMMDD + a serial per day across all vendors and GRNs
-- -----------------------------------------------------------------------------
-- 261113001, 261113002 … the date is the day the goods are received. The serial has at least 3 digits and grows
-- (…999, …1000): never cut. A number is given the moment Stores adds a bar to an open GRN (in its own transaction, so
-- a posting refused later never takes it back); it is never given again. A bar removed from a draft, or every bar of
-- a cancelled draft, keeps its number as "void" (gaps are allowed: not a tax document).
CREATE TABLE bar_number_day (
  day          date PRIMARY KEY,
  last_serial  integer NOT NULL CONSTRAINT bar_number_day_serial_check CHECK (last_serial >= 0)
);
CREATE TABLE bar_number (
  number            text PRIMARY KEY CONSTRAINT bar_number_format CHECK (number ~ '^[0-9]{9,}$'),
  day               date NOT NULL,
  serial            integer NOT NULL CONSTRAINT bar_number_serial_check CHECK (serial > 0),
  status            text NOT NULL DEFAULT 'open' CONSTRAINT bar_number_status_check CHECK (status IN ('open', 'stock', 'void')),
  grn_id            bigint,                                              -- the GRN it was given on (FK below)
  opening_batch_id  bigint,                                              -- or the opening-stock batch (FK below)
  issued_by         bigint REFERENCES app_user,
  issued_at         timestamptz NOT NULL DEFAULT now(),
  void_reason       text CONSTRAINT bar_number_void_length CHECK (length(void_reason) <= 300),
  voided_by         bigint REFERENCES app_user,
  voided_at         timestamptz,
  CONSTRAINT bar_number_day_serial_uq UNIQUE (day, serial),
  CONSTRAINT bar_number_text CHECK (number = to_char(day, 'YYMMDD') || lpad(serial::text, greatest(3, length(serial::text)), '0')),
  CONSTRAINT bar_number_void CHECK ((status = 'void') = (void_reason IS NOT NULL) AND (void_reason IS NULL) = (voided_at IS NULL)),
  CONSTRAINT bar_number_source CHECK ((grn_id IS NULL) <> (opening_batch_id IS NULL))
);
CREATE INDEX bar_number_grn_ix ON bar_number (grn_id) WHERE grn_id IS NOT NULL;

-- The text of a bar number: YYMMDD and the serial, at least 3 digits, never cut.
CREATE FUNCTION bar_number_text(p_day date, p_serial integer) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT to_char(p_day, 'YYMMDD') || lpad(p_serial::text, greatest(3, length(p_serial::text)), '0')
$$;

-- Gives the next number of the day (one counter per day, for every vendor and GRN). The day's row is locked while
-- the number is taken, so two people adding bars at the same moment never get the same number.
CREATE FUNCTION issue_bar_number(p_day date, p_user bigint, p_grn bigint, p_batch bigint) RETURNS text LANGUAGE plpgsql AS $$
DECLARE s integer; n text;
BEGIN
  INSERT INTO erp.bar_number_day (day, last_serial) VALUES (p_day, 1)
  ON CONFLICT (day) DO UPDATE SET last_serial = erp.bar_number_day.last_serial + 1
  RETURNING last_serial INTO s;
  n := erp.bar_number_text(p_day, s);
  INSERT INTO erp.bar_number (number, day, serial, grn_id, opening_batch_id, issued_by) VALUES (n, p_day, s, p_grn, p_batch, p_user);
  RETURN n;
END $$;

CREATE FUNCTION bar_number_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.grn_id IS NOT NULL THEN
      PERFORM erp.require_actor('purchase.receive', 'add a bar to a GRN');
      IF (SELECT status FROM erp.grn WHERE id = NEW.grn_id) IS DISTINCT FROM 'draft' THEN
        RAISE EXCEPTION 'Bars are added only to an open (draft) GRN' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSIF NOT erp.po_marked('opening_approve', NEW.opening_batch_id) THEN
      RAISE EXCEPTION 'Opening stock gets its bar numbers when it is approved' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status <> 'open' THEN
      RAISE EXCEPTION 'A bar number starts open' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.bar_number_day WHERE day = NEW.day AND last_serial >= NEW.serial) THEN
      RAISE EXCEPTION 'A bar number comes only from the day''s counter (issue_bar_number)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.number, NEW.day, NEW.serial, NEW.grn_id, NEW.opening_batch_id, NEW.issued_by, NEW.issued_at)
     IS DISTINCT FROM (OLD.number, OLD.day, OLD.serial, OLD.grn_id, OLD.opening_batch_id, OLD.issued_by, OLD.issued_at) THEN
    RAISE EXCEPTION 'A bar number never changes and is never given again (P01)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'open' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'A bar number that is % stays %', OLD.status, OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.status = 'stock' AND OLD.status = 'open' AND NOT (erp.po_marked('grn_post', OLD.grn_id) OR erp.po_marked('opening_approve', OLD.opening_batch_id)) THEN
    RAISE EXCEPTION 'A bar number goes into stock only when its GRN is posted (or its opening stock approved)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bar_number_guard BEFORE INSERT OR UPDATE ON bar_number FOR EACH ROW EXECUTE FUNCTION bar_number_guard();
CREATE TRIGGER bar_number_no_delete BEFORE DELETE ON bar_number FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE FUNCTION bar_number_day_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.last_serial < OLD.last_serial THEN
    RAISE EXCEPTION 'The day''s bar counter never goes back (a number is never given twice)' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bar_number_day_guard BEFORE UPDATE ON bar_number_day FOR EACH ROW EXECUTE FUNCTION bar_number_day_guard();
CREATE TRIGGER bar_number_day_no_delete BEFORE DELETE ON bar_number_day FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- -----------------------------------------------------------------------------
-- 2. GRN (N01–N06, N09, Q03–Q06)
-- -----------------------------------------------------------------------------
-- draft → (waiting: an approval is needed) → posted. A draft or waiting GRN that is not wanted is cancelled with a
-- reason; a posted GRN is corrected by a reversal (step 3b2). Never deleted.
CREATE TABLE grn (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           smallint NOT NULL REFERENCES company,
  number               text CONSTRAINT grn_number_key UNIQUE,                    -- GRN/26-27/0001, at post
  document_number_id   bigint REFERENCES document_number,
  grn_date             date NOT NULL,                                            -- the day it was posted (a draft: made)
  vendor_id            bigint NOT NULL REFERENCES vendor,
  challan_no           text NOT NULL CONSTRAINT grn_challan_no_check CHECK (btrim(challan_no) <> '' AND length(challan_no) <= 40),
  challan_key          text GENERATED ALWAYS AS (upper(regexp_replace(challan_no, '\s', '', 'g'))) STORED,   -- N02
  challan_date         date NOT NULL,
  challan_fy           text GENERATED ALWAYS AS (financial_year_label(challan_date)) STORED,
  status               text NOT NULL DEFAULT 'draft' CONSTRAINT grn_status_check CHECK (status IN ('draft', 'waiting', 'posted', 'cancelled')),
  without_po           boolean NOT NULL DEFAULT false,                           -- N03
  no_po_reason         text CONSTRAINT grn_no_po_reason_length CHECK (length(no_po_reason) <= 300),
  no_po_approved_by    bigint REFERENCES app_user,
  no_po_approved_at    timestamptz,
  -- Codex P1 (15 Nov 2026): every approval stores the content it was given on (grn_content_version); a change to what
  -- was reviewed makes it stale, and posting refuses a stale approval.
  no_po_approved_version text,
  -- Q05 (owner, 13 Nov 2026): a weight difference above the tolerance is posted with a reason and the photo by someone
  -- with grn.weight.post_with_difference (level 'difference'); above the upper limit an Owner approves it (level 'limit').
  weight_approval      text NOT NULL DEFAULT 'not_needed' CONSTRAINT grn_weight_approval_check CHECK (weight_approval IN ('not_needed', 'pending', 'approved')),
  weight_level         text CONSTRAINT grn_weight_level_check CHECK (weight_level IN ('difference', 'limit')),   -- the level the approval covers
  weight_approved_by   bigint REFERENCES app_user,
  weight_approved_at   timestamptz,
  weight_approved_version text,
  weight_note          text CONSTRAINT grn_weight_note_length CHECK (length(weight_note) <= 300),            -- the reason given
  -- Above the upper limit the Owner approves and decides at once: Accepted or Claim from vendor (with a note). Kept here
  -- and applied to the lines when the GRN is posted, whichever approval posts it (Codex P2, 15 Nov 2026).
  weight_decision      text CONSTRAINT grn_weight_decision_check CHECK (weight_decision IN ('accepted', 'claim')),
  weight_decision_note text CONSTRAINT grn_weight_decision_note_length CHECK (length(weight_decision_note) <= 300),
  over_approval        text NOT NULL DEFAULT 'not_needed' CONSTRAINT grn_over_approval_check CHECK (over_approval IN ('not_needed', 'pending', 'approved')),
  over_approved_by     bigint REFERENCES app_user,
  over_approved_at     timestamptz,
  over_approved_version text,
  submitted_by         bigint REFERENCES app_user,                               -- who asked to post it
  submitted_at         timestamptz,
  posted_by            bigint REFERENCES app_user,
  posted_at            timestamptz,
  po_note              text CONSTRAINT grn_po_note_length CHECK (length(po_note) <= 1000),   -- what posting did to a draft order (N04)
  note                 text CONSTRAINT grn_note_length CHECK (length(note) <= 500),
  status_reason        text CONSTRAINT grn_status_reason_length CHECK (length(status_reason) <= 300),
  created_by           bigint NOT NULL REFERENCES app_user,
  created_at           timestamptz NOT NULL DEFAULT now(),
  row_version          bigint NOT NULL DEFAULT 1,
  CONSTRAINT grn_numbered CHECK ((status = 'posted') = (number IS NOT NULL) AND (number IS NULL) = (document_number_id IS NULL)
                                 AND (number IS NULL) = (posted_at IS NULL) AND (posted_at IS NULL) = (posted_by IS NULL)),
  CONSTRAINT grn_no_po CHECK (without_po OR (no_po_reason IS NULL AND no_po_approved_by IS NULL)),
  CONSTRAINT grn_no_po_reason_given CHECK (NOT without_po OR btrim(coalesce(no_po_reason, '')) <> ''),
  CONSTRAINT grn_no_po_approved CHECK ((no_po_approved_by IS NULL) = (no_po_approved_at IS NULL) AND (no_po_approved_at IS NULL) = (no_po_approved_version IS NULL)),
  CONSTRAINT grn_weight_approved CHECK ((weight_approval = 'approved') = (weight_approved_by IS NOT NULL) AND (weight_approved_by IS NULL) = (weight_approved_at IS NULL)
                                        AND (weight_approved_by IS NULL) = (weight_level IS NULL) AND (weight_approved_by IS NULL) = (weight_approved_version IS NULL)),
  CONSTRAINT grn_weight_reason CHECK (weight_approval <> 'approved' OR btrim(coalesce(weight_note, '')) <> ''),
  CONSTRAINT grn_weight_decided CHECK ((weight_decision IS NULL OR (weight_approval = 'approved' AND weight_level = 'limit'))
                                       AND (weight_decision IS DISTINCT FROM 'claim' OR btrim(coalesce(weight_decision_note, '')) <> '')),
  CONSTRAINT grn_over_approved CHECK ((over_approval = 'approved') = (over_approved_by IS NOT NULL) AND (over_approved_by IS NULL) = (over_approved_at IS NULL)
                                      AND (over_approved_by IS NULL) = (over_approved_version IS NULL)),
  CONSTRAINT grn_cancel_reason CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT grn_challan_not_after CHECK (challan_date <= grn_date)
);
-- N02: the same vendor + challan number once per financial year of the challan date (a cancelled draft frees it).
CREATE UNIQUE INDEX grn_challan_fy_uq ON grn (vendor_id, challan_fy, challan_key) WHERE status <> 'cancelled';
CREATE INDEX grn_vendor_ix ON grn (vendor_id, id DESC);
CREATE INDEX grn_status_ix ON grn (status, id DESC);

-- A GRN line: one product, from one open order line of the vendor (or without an order, N03). Received quantity,
-- weights and value are set when it is posted; until then the pieces below hold what was counted and measured.
CREATE TABLE grn_line (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grn_id             bigint NOT NULL REFERENCES grn,
  line_no            smallint NOT NULL CONSTRAINT grn_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  po_line_id         bigint REFERENCES purchase_order_line,
  product_id         bigint NOT NULL REFERENCES product,
  unit               text NOT NULL CONSTRAINT grn_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  rate_basis         text CONSTRAINT grn_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre', 'per_lot', 'per_service')),
  rate               numeric(14,2) CONSTRAINT grn_line_rate_check CHECK (rate > 0),   -- NULL: rate pending (a draft order without its rate)
  rate_reason        text CONSTRAINT grn_line_rate_reason_length CHECK (length(rate_reason) <= 300),   -- N09: a rate other than the order's
  location           text NOT NULL DEFAULT 'main' CONSTRAINT grn_line_location_check CHECK (location IN ('main', 'qc_hold', 'samples', 'rejected')),
  split_mode         text NOT NULL DEFAULT 'length' CONSTRAINT grn_line_split_check CHECK (split_mode IN ('length', 'weighed')),   -- Q04
  bundle             boolean NOT NULL DEFAULT false,                           -- Q01: small sizes under one number
  vendor_weight_kg   numeric(14,3) CONSTRAINT grn_line_vendor_weight_check CHECK (vendor_weight_kg > 0),   -- Q03: the vendor's
  actual_weight_kg   numeric(14,3) CONSTRAINT grn_line_actual_weight_check CHECK (actual_weight_kg > 0),   -- Q03: weighed here
  calc_weight_kg     numeric(14,3),                                            -- Q03: worked out, frozen at post
  received_qty       numeric(14,3),                                            -- in the order's unit, set at post
  value              numeric(14,2),                                            -- N09: stock value, set at post (or when the rate comes)
  heat_no            text CONSTRAINT grn_line_heat_length CHECK (length(heat_no) <= 40),
  -- O08 (Codex P2, 15 Nov 2026): the order line's "MTC required", copied by the database; its pieces are "MTC pending".
  mtc_required       boolean NOT NULL DEFAULT false,
  note               text CONSTRAINT grn_line_note_length CHECK (length(note) <= 300),
  -- Q05 (owner, 13 Nov 2026): a line posted with a weight difference waits for the Owner's review: Accepted, or Claim
  -- from vendor (listed for the purchase bill / debit note in step 3c, D03 short weight).
  weight_review      text NOT NULL DEFAULT 'not_needed' CONSTRAINT grn_line_weight_review_check CHECK (weight_review IN ('not_needed', 'pending', 'accepted', 'claim')),
  weight_review_note text CONSTRAINT grn_line_weight_review_note_length CHECK (length(weight_review_note) <= 300),
  weight_reviewed_by bigint REFERENCES app_user,
  weight_reviewed_at timestamptz,
  row_version        bigint NOT NULL DEFAULT 1,
  CONSTRAINT grn_line_no_uq UNIQUE (grn_id, line_no) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT grn_line_weight_reviewed CHECK ((weight_review IN ('accepted', 'claim')) = (weight_reviewed_by IS NOT NULL)
                                             AND (weight_reviewed_by IS NULL) = (weight_reviewed_at IS NULL)),
  CONSTRAINT grn_line_claim_note CHECK (weight_review <> 'claim' OR btrim(coalesce(weight_review_note, '')) <> '')
);
CREATE INDEX grn_line_grn_ix ON grn_line (grn_id);
CREATE INDEX grn_line_po_line_ix ON grn_line (po_line_id) WHERE po_line_id IS NOT NULL;

-- The bars of a line as measured at the unloading bay (Q01, Q03, Q04 — owner, 13 Nov 2026): each gets its bar number
-- the moment Stores adds it (written on the bar end), and becomes a stock piece with that number at post.
-- Bars, pipes and blocks carry their ACTUAL measured length; plates width × length; rings and circles none. The actual
-- cross-section is kept when it differs from the ordered size (Ø50 ordered, Ø51 received): the product stays the
-- ordered one, the calculated weight uses the actual size.
CREATE TABLE grn_piece (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grn_line_id     bigint NOT NULL REFERENCES grn_line,
  seq             smallint NOT NULL CONSTRAINT grn_piece_seq_check CHECK (seq BETWEEN 1 AND 999),
  bar_number      text NOT NULL CONSTRAINT grn_piece_bar_number_key UNIQUE REFERENCES bar_number,
  pieces          integer NOT NULL DEFAULT 1 CONSTRAINT grn_piece_pieces_check CHECK (pieces BETWEEN 1 AND 100000),   -- > 1: a bundle
  length_mm       numeric(10,2) CONSTRAINT grn_piece_length_check CHECK (length_mm > 0),
  width_mm        numeric(10,2) CONSTRAINT grn_piece_width_check CHECK (width_mm > 0),
  section         jsonb CONSTRAINT grn_piece_section_check CHECK (section IS NULL OR jsonb_typeof(section) = 'object'),   -- actual cross-section, mm
  weighed_kg      numeric(14,3) CONSTRAINT grn_piece_weighed_check CHECK (weighed_kg > 0),   -- Q04: weighed piece by piece
  rack_id         bigint REFERENCES rack,                                      -- Q11: chosen, never prefilled
  heat_no         text CONSTRAINT grn_piece_heat_length CHECK (length(heat_no) <= 40),
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT grn_piece_seq_uq UNIQUE (grn_line_id, seq) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX grn_piece_line_ix ON grn_piece (grn_line_id);

-- Q05: the weighbridge photo (or slip) of a GRN, kept in the database like a cheque copy (010).
CREATE TABLE grn_document (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grn_id        bigint NOT NULL REFERENCES grn,
  file_name     text NOT NULL CONSTRAINT grn_document_name_check CHECK (btrim(file_name) <> '' AND length(file_name) <= 255),
  content_type  text NOT NULL CONSTRAINT grn_document_type_check CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  content       bytea NOT NULL,
  size_bytes    integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  uploaded_by   bigint NOT NULL REFERENCES app_user,
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT grn_document_size CHECK (octet_length(content) BETWEEN 1 AND 5242880),
  -- The type is read from the file's first bytes, never from its name.
  CONSTRAINT grn_document_content CHECK (
       (content_type = 'application/pdf' AND substring(content FROM 1 FOR 5) = '\x255044462d'::bytea)
    OR (content_type = 'image/png'       AND substring(content FROM 1 FOR 8) = '\x89504e470d0a1a0a'::bytea)
    OR (content_type = 'image/jpeg'      AND substring(content FROM 1 FOR 3) = '\xffd8ff'::bytea))
);
CREATE INDEX grn_document_grn_ix ON grn_document (grn_id);
CREATE TRIGGER grn_document_no_delete BEFORE DELETE ON grn_document FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER grn_document_no_change BEFORE UPDATE ON grn_document FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- -----------------------------------------------------------------------------
-- 3. Weights and quantities of a GRN (P06, P08, Q03, Q04)
-- -----------------------------------------------------------------------------
-- The calculated weight of one piece row (all its pieces), 3 decimals, from its ACTUAL measured sizes (owner, 13 Nov
-- 2026): bars, pipes and blocks over their measured length; plates from width × length; rings and circles from their
-- size. An actual cross-section given for the piece (Ø51 for an ordered Ø50) replaces the product's own size.
CREATE FUNCTION piece_calc_weight_kg(p_product bigint, p_pieces integer, p_length numeric, p_width numeric, p_section jsonb DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT round(erp.shape_volume_mm3(p.shape_code,
                 erp.product_dims(p) || coalesce(p_section, '{}'::jsonb)
                   || CASE WHEN p.shape_code = 'PLATE' THEN jsonb_build_object('width', p_width, 'length', p_length) ELSE '{}'::jsonb END,
                 CASE WHEN s.per = 'length' THEN p_length END)
               * erp.product_density(p.id) / 1000000 * p_pieces, 3)
    FROM erp.product p JOIN erp.shape s ON s.code = p.shape_code WHERE p.id = p_product
$$;

-- What is wrong with an actual cross-section given for a piece of this product (NULL: nothing). Only the shape's own
-- cross-section sizes (Ø for a round, W and T for a flat …), each above 0 and possible together (erp.size_problem).
CREATE FUNCTION section_problem(p_product bigint, p_section jsonb) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE p erp.product; s erp.shape; k text; prob jsonb;
BEGIN
  IF p_section IS NULL OR p_section = '{}'::jsonb THEN RETURN NULL; END IF;
  SELECT * INTO p FROM erp.product WHERE id = p_product;
  SELECT * INTO s FROM erp.shape WHERE code = p.shape_code;
  FOR k IN SELECT jsonb_object_keys(p_section) LOOP
    IF NOT k = ANY (s.dims) THEN RETURN format('A %s has no %s.', lower(s.name), erp.dim_label(k)); END IF;
    IF jsonb_typeof(p_section->k) <> 'string' OR (p_section->>k) !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$' OR (p_section->>k)::numeric <= 0 THEN
      RETURN format('The actual %s is a size in mm above 0, at most 2 decimals.', erp.dim_label(k));
    END IF;
  END LOOP;
  prob := erp.size_problem(p.shape_code, erp.product_dims(p) || p_section);
  RETURN prob->>'message';
END $$;

-- Each piece row's weight from the line's actual weight (Q04): weighed piece by piece, or split in proportion to each
-- row's calculated weight (that is, its length or size). Rounded to 3 decimals; the last row takes the remainder, so
-- the pieces always add up to the weighed total exactly.
CREATE FUNCTION grn_piece_weights(p_line bigint) RETURNS TABLE (piece_id bigint, calc_kg numeric, weight_kg numeric) LANGUAGE sql STABLE AS $$
  WITH l AS (SELECT * FROM erp.grn_line WHERE id = p_line),
  p AS (
    SELECT g.id, g.seq, g.weighed_kg, erp.piece_calc_weight_kg(l.product_id, g.pieces, g.length_mm, g.width_mm, g.section) AS calc,
           l.actual_weight_kg AS actual, l.split_mode
      FROM erp.grn_piece g, l WHERE g.grn_line_id = l.id
  ),
  t AS (SELECT sum(calc) AS total, max(seq) AS last FROM p)
  SELECT p.id, p.calc,
         CASE WHEN p.split_mode = 'weighed' THEN p.weighed_kg
              WHEN p.seq < t.last THEN round(p.actual * p.calc / t.total, 3)
              ELSE p.actual - coalesce((SELECT sum(round(q.actual * q.calc / t.total, 3)) FROM p q WHERE q.seq < t.last), 0) END
    FROM p, t
$$;

-- What a line received in its order's unit (kg: the actual weight; pieces or bars: the count; m: the length).
-- A line put to "Rejected" counts as nothing received (N06).
CREATE FUNCTION grn_line_received(p_line bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN l.location = 'rejected' THEN 0.000
              WHEN l.unit = 'kg' THEN coalesce(l.actual_weight_kg, (SELECT sum(weighed_kg) FROM erp.grn_piece WHERE grn_line_id = l.id))
              WHEN l.unit IN ('pcs', 'bar') THEN (SELECT sum(pieces) FROM erp.grn_piece WHERE grn_line_id = l.id)
              ELSE (SELECT round(sum(pieces * length_mm) / 1000, 3) FROM erp.grn_piece WHERE grn_line_id = l.id) END
    FROM erp.grn_line l WHERE l.id = p_line
$$;

-- -----------------------------------------------------------------------------
-- 4. One set of checks before posting (N01–N06, N09, Q03–Q06, Q11) and the approvals it needs (Q05, O14)
-- -----------------------------------------------------------------------------
-- Codex P1 (15 Nov 2026): what an approval of a GRN covers — the vendor, the challan, receiving without an order and
-- its reason, every line (order line, product, unit, rate and basis typed on the GRN, reason, location, weights, heat)
-- and every bar (number, pieces, sizes, weight, rack). A line that takes its order's rate is "the order's rate": the
-- order itself is covered by review_version('grn') and by the recheck at posting. Each approval stores this version;
-- posting refuses an approval whose version is no longer the GRN's.
CREATE FUNCTION grn_content_version(p_grn bigint) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT md5(concat_ws('|',
    (SELECT concat_ws(';', g.vendor_id, g.challan_no, g.challan_date, g.without_po, g.no_po_reason) FROM erp.grn g WHERE g.id = p_grn),
    (SELECT string_agg(concat_ws(';', l.id, l.line_no, l.po_line_id, l.product_id, l.unit,
                                 CASE WHEN l.po_line_id IS NOT NULL AND btrim(coalesce(l.rate_reason, '')) = '' THEN 'order rate' ELSE concat_ws('/', l.rate, l.rate_basis, l.rate_reason) END,
                                 l.location, l.split_mode, l.bundle, l.vendor_weight_kg, coalesce(l.actual_weight_kg::text, '-'), l.heat_no), ',' ORDER BY l.line_no)
       FROM erp.grn_line l WHERE l.grn_id = p_grn),
    (SELECT string_agg(concat_ws(';', p.id, p.bar_number, p.pieces, p.length_mm, p.width_mm, p.section::text, p.weighed_kg, p.rack_id, p.heat_no), ',' ORDER BY p.id)
       FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id WHERE l.grn_id = p_grn)))
$$;

CREATE FUNCTION grn_problems(p_grn bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE
  g erp.grn; l record; out text[] := '{}'; s erp.shape; earlier text; o record; n integer;
BEGIN
  SELECT * INTO g FROM erp.grn WHERE id = p_grn;
  IF g.id IS NULL THEN RETURN ARRAY['No such GRN.']; END IF;
  IF EXISTS (SELECT 1 FROM erp.grn x WHERE x.vendor_id = g.vendor_id AND x.challan_fy = g.challan_fy AND x.challan_key = g.challan_key
              AND x.id <> g.id AND x.status <> 'cancelled') THEN
    out := out || format('Challan %s of this vendor is already on another GRN in %s (N02).', g.challan_no, g.challan_fy);
  END IF;
  IF g.without_po AND g.no_po_approved_at IS NULL THEN
    out := out || 'Receiving without a purchase order needs an Owner''s approval first (N03).'::text;
  ELSIF g.without_po AND g.no_po_approved_version IS DISTINCT FROM erp.grn_content_version(p_grn) THEN
    out := out || 'The GRN was changed after the Owner approved receiving without an order: the Owner approves it again (N03).'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.grn_line WHERE grn_id = p_grn) THEN out := out || 'Add at least one line.'::text; END IF;
  FOR l IN SELECT x.*, erp.product_label(x.product_id) AS label, pr.shape_code, pr.is_active AS product_active,
                  pol.rate AS po_rate, pol.quantity AS ordered, po.status AS po_status, po.number AS po_number, po.vendor_id AS po_vendor,
                  pol.closed_at IS NOT NULL AS po_closed, pol.line_no AS po_line_no, pol.product_id AS po_product, pol.unit AS po_unit,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id) AS rows_,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND rack_id IS NULL) AS no_rack,
                  (SELECT count(*) FROM erp.grn_piece gp JOIN erp.rack r ON r.id = gp.rack_id WHERE gp.grn_line_id = x.id AND NOT r.is_active) AS old_rack,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND weighed_kg IS NULL) AS not_weighed,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND length_mm IS NULL) AS no_length,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND width_mm IS NULL) AS no_width,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND (length_mm IS NOT NULL OR width_mm IS NOT NULL)) AS sized,
                  (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = x.id AND pieces > 1) AS bundles
             FROM erp.grn_line x JOIN erp.product pr ON pr.id = x.product_id
             LEFT JOIN erp.purchase_order_line pol ON pol.id = x.po_line_id LEFT JOIN erp.purchase_order po ON po.id = pol.po_id
            WHERE x.grn_id = p_grn ORDER BY x.line_no LOOP
    SELECT * INTO s FROM erp.shape WHERE code = l.shape_code;
    IF NOT l.product_active THEN out := out || format('Line %s (%s): the product is deactivated (P12).', l.line_no, l.label); END IF;
    IF l.po_line_id IS NULL AND NOT g.without_po THEN out := out || format('Line %s (%s): choose the order line it comes from.', l.line_no, l.label); END IF;
    IF l.po_line_id IS NOT NULL THEN
      IF l.po_vendor <> g.vendor_id THEN out := out || format('Line %s (%s): order %s is another vendor''s (N01).', l.line_no, l.label, coalesce(l.po_number, 'draft')); END IF;
      -- Q03 / N01: the order line still asks for this product in this unit (it may have been changed since).
      IF l.po_product <> l.product_id OR l.po_unit <> l.unit THEN
        out := out || format('Line %s (%s): Order line changed after this GRN was made — refresh the GRN.', l.line_no, l.label);
      END IF;
      IF l.po_closed THEN
        out := out || format('Line %s (%s): the balance of order %s line %s was closed (O12): nothing more is received against it.', l.line_no, l.label, coalesce(l.po_number, 'draft'), l.po_line_no);
      END IF;
      IF l.po_status NOT IN ('draft', 'confirmed', 'sent', 'partially_received', 'received') THEN
        out := out || format('Line %s (%s): order %s is %s: nothing more is received against it.', l.line_no, l.label, coalesce(l.po_number, 'draft'), replace(l.po_status, '_', '-'));
      END IF;
    END IF;
    IF l.rows_ = 0 THEN out := out || format('Line %s (%s): add the bars received.', l.line_no, l.label); END IF;
    IF l.no_rack > 0 THEN out := out || format('Line %s (%s): choose the rack of every piece (Q11).', l.line_no, l.label); END IF;
    IF l.old_rack > 0 THEN out := out || format('Line %s (%s): a rack chosen is deactivated: choose another (Q11).', l.line_no, l.label); END IF;
    IF l.bundles > 0 AND NOT l.bundle THEN out := out || format('Line %s (%s): several pieces under one number is a bundle: tick Bundle (Q01).', l.line_no, l.label); END IF;
    IF s.per = 'length' AND l.no_length > 0 THEN out := out || format('Line %s (%s): enter the measured length of every bar (Q03).', l.line_no, l.label); END IF;
    IF l.shape_code = 'PLATE' AND (l.no_length > 0 OR l.no_width > 0) THEN out := out || format('Line %s (%s): enter the width and length of every plate.', l.line_no, l.label); END IF;
    IF s.per = 'piece' AND l.shape_code <> 'PLATE' AND l.sized > 0 THEN out := out || format('Line %s (%s): a %s has a fixed size: no length or width per piece.', l.line_no, l.label, lower(s.name)); END IF;
    IF l.split_mode = 'weighed' AND l.not_weighed > 0 THEN out := out || format('Line %s (%s): weighed piece by piece — enter every piece''s weight (Q04).', l.line_no, l.label); END IF;
    IF l.split_mode = 'length' AND l.actual_weight_kg IS NULL THEN out := out || format('Line %s (%s): enter the actual weight weighed here (Q03).', l.line_no, l.label); END IF;
    IF g.without_po AND (l.rate IS NULL OR l.rate_basis IS NULL) THEN out := out || format('Line %s (%s): without an order, enter the rate and its basis (N09).', l.line_no, l.label); END IF;
    IF l.po_line_id IS NOT NULL AND l.rate IS DISTINCT FROM l.po_rate AND l.rate IS NOT NULL AND btrim(coalesce(l.rate_reason, '')) = '' THEN
      out := out || format('Line %s (%s): the rate differs from the order''s — give the reason (N09).', l.line_no, l.label);
    END IF;
  END LOOP;
  -- O14, N05: above the Owner-only limit nobody accepts the extra.
  FOR o IN SELECT * FROM erp.grn_over_receipt(p_grn) WHERE over_pct > 0 LOOP
    IF o.owner_pct IS NOT NULL AND o.over_pct > o.owner_pct THEN
      out := out || format('%s: %s%% more than ordered is above the limit of %s%% — it cannot be accepted (O14).', o.label, trim_scale(round(o.over_pct, 2)), trim_scale(o.owner_pct));
    END IF;
  END LOOP;
  RETURN out;
END $$;

-- How many percent `part` is of `whole`, in exact numeric (never floating point), rounded to `places`.
CREATE FUNCTION percent_of(p_part numeric, p_whole numeric, p_places integer) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT round(100 * p_part / p_whole, p_places)
$$;

-- O14, N05: each order line this GRN receives against, with what it would come to and how far over the order.
CREATE FUNCTION grn_over_receipt(p_grn bigint) RETURNS TABLE (po_line_id bigint, label text, ordered numeric, before numeric, now_ numeric,
                                                              over_pct numeric, staff_pct numeric, owner_pct numeric) LANGUAGE sql STABLE AS $$
  SELECT pol.id, format('Order %s line %s (%s)', coalesce(po.number, po.draft_number, 'draft'), pol.line_no, erp.product_label(pol.product_id)),
         pol.quantity, pol.received_qty, sum(erp.grn_line_received(l.id)),
         erp.percent_of(pol.received_qty + sum(erp.grn_line_received(l.id)) - pol.quantity, pol.quantity, 4),
         s.over_receipt_staff_pct, s.over_receipt_owner_pct
    FROM erp.grn_line l JOIN erp.purchase_order_line pol ON pol.id = l.po_line_id JOIN erp.purchase_order po ON po.id = pol.po_id
    JOIN erp.grn g ON g.id = l.grn_id JOIN erp.purchase_settings s ON s.company_id = g.company_id
   WHERE l.grn_id = p_grn
   GROUP BY pol.id, po.number, po.draft_number, pol.line_no, pol.product_id, pol.quantity, pol.received_qty, s.over_receipt_staff_pct, s.over_receipt_owner_pct
$$;

-- Q05 (owner, 13 Nov 2026): three weights, two checks, for each line. Check A (money): weighed here vs the vendor's
-- weight; check B (measurement): weighed here vs the weight calculated from the actual sizes. Each difference against
-- its tolerance and the upper limit gives the line's level: 'ok', 'difference' (above a tolerance, up to the limit),
-- 'limit' (above the upper limit).
CREATE FUNCTION grn_weight_check(p_grn bigint) RETURNS TABLE (line_id bigint, line_no smallint, label text, actual numeric, vendor numeric, calc numeric,
                                                              vendor_diff_pct numeric, calc_diff_pct numeric, vendor_tolerance numeric,
                                                              calc_tolerance numeric, limit_pct numeric, level text)
LANGUAGE sql STABLE AS $$
  SELECT x.id, x.line_no, erp.product_label(x.product_id), x.actual, x.vendor, x.calc,
         CASE WHEN x.vendor > 0 THEN erp.percent_of(x.actual - x.vendor, x.vendor, 2) END,
         CASE WHEN x.calc > 0 THEN erp.percent_of(x.actual - x.calc, x.calc, 2) END,
         s.weight_tolerance_pct, s.calc_tolerance_pct, s.weight_limit_pct,
         CASE WHEN greatest(coalesce(erp.percent_of(abs(x.actual - x.vendor), x.vendor, 6), 0), coalesce(erp.percent_of(abs(x.actual - x.calc), x.calc, 6), 0)) > s.weight_limit_pct THEN 'limit'
              WHEN coalesce(erp.percent_of(abs(x.actual - x.vendor), x.vendor, 6), 0) > s.weight_tolerance_pct
                OR coalesce(erp.percent_of(abs(x.actual - x.calc), x.calc, 6), 0) > s.calc_tolerance_pct THEN 'difference'
              ELSE 'ok' END
    FROM (SELECT l.id, l.line_no, l.product_id, g.company_id,
                 coalesce(l.actual_weight_kg, (SELECT sum(weighed_kg) FROM erp.grn_piece WHERE grn_line_id = l.id)) AS actual,
                 l.vendor_weight_kg AS vendor,
                 (SELECT sum(calc_kg) FROM erp.grn_piece_weights(l.id)) AS calc
            FROM erp.grn_line l JOIN erp.grn g ON g.id = l.grn_id WHERE l.grn_id = p_grn) x
    JOIN erp.purchase_settings s ON s.company_id = x.company_id
   WHERE x.actual IS NOT NULL AND (nullif(x.vendor, 0) IS NOT NULL OR nullif(x.calc, 0) IS NOT NULL)
$$;

-- What posting needs: the weight level ('difference', 'limit', Q05) and the over-receipt level ('staff', 'owner', O14);
-- NULL when none.
CREATE FUNCTION grn_needs(p_grn bigint, OUT weight text, OUT over text) LANGUAGE sql STABLE AS $$
  SELECT (SELECT CASE WHEN bool_or(c.level = 'limit') THEN 'limit' WHEN bool_or(c.level = 'difference') THEN 'difference' END
            FROM erp.grn_weight_check(p_grn) c),
         (SELECT CASE WHEN bool_or(o.over_pct > o.staff_pct) THEN 'owner' WHEN bool_or(o.over_pct > 0) THEN 'staff' END
            FROM erp.grn_over_receipt(p_grn) o)
$$;

-- Who may cover a weight level (Q05): a difference up to the limit, with a reason and the photo — Stores, Owners,
-- Accounts head (grn.weight.post_with_difference); above the upper limit — an Owner (grn.weight.review).
CREATE FUNCTION may_cover_weight(p_user bigint, p_level text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE p_level WHEN 'difference' THEN erp.user_may(p_user, 'grn.weight.post_with_difference') OR erp.user_may(p_user, 'grn.weight.review')
                      WHEN 'limit' THEN erp.user_may(p_user, 'grn.weight.review') ELSE true END
$$;
-- 'limit' covers 'difference'; an approval given for 'difference' does not cover 'limit'.
CREATE FUNCTION weight_level_rank(p_level text) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_level WHEN 'limit' THEN 2 WHEN 'difference' THEN 1 ELSE 0 END
$$;

-- Who may accept an over-receipt at that level (O14): up to the first limit Purchase or an Owner; above, an Owner.
CREATE FUNCTION may_accept_over(p_user bigint, p_level text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE p_level WHEN 'staff' THEN erp.user_may(p_user, 'purchase.order.create') OR erp.user_is_owner(p_user)
                      WHEN 'owner' THEN erp.user_is_owner(p_user) ELSE true END
$$;

-- -----------------------------------------------------------------------------
-- 5. Guards (second line of defence)
-- -----------------------------------------------------------------------------
-- The server marks the one transaction that posts GRN n ('erp.grn_post' = n) and the one that approves opening
-- stock batch n ('erp.opening_approve' = n); stock pieces and movements are written only then.
CREATE FUNCTION grn_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE needs record; problems text[]; a bigint := erp.actor_id();
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.receive', 'record goods received');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.weight_approval <> 'not_needed' OR NEW.over_approval <> 'not_needed' OR NEW.no_po_approved_by IS NOT NULL THEN
      RAISE EXCEPTION 'A GRN starts as a draft; it gets its number when it is posted (N01)' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  PERFORM erp.require_actor('purchase.receive', 'change a GRN');
  -- N04: inside its own posting transaction, a posted GRN records what happened to its draft orders (po_note) — nothing else.
  -- (challan_key and challan_fy are generated: a BEFORE trigger sees them empty in NEW, so they are left out.)
  IF OLD.status = 'posted' AND erp.po_marked('grn_post', OLD.id)
     AND (to_jsonb(NEW) - 'po_note' - 'row_version' - 'challan_key' - 'challan_fy') = (to_jsonb(OLD) - 'po_note' - 'row_version' - 'challan_key' - 'challan_fy') THEN
    RETURN NEW;
  END IF;
  IF OLD.status IN ('posted', 'cancelled')
     AND (to_jsonb(NEW) - 'row_version' - 'challan_key' - 'challan_fy') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version' - 'challan_key' - 'challan_fy') THEN
    RAISE EXCEPTION 'A % GRN never changes (corrections by a reversal, N08)', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'A GRN''s maker never changes' USING ERRCODE = 'restrict_violation';
  END IF;
  -- N03: an Owner approves receiving without an order (purchase.order.approve; a Purchase-head role comes later).
  -- Codex P1: the approval covers exactly the content reviewed (its version); a change clears it (anyone who may change
  -- the GRN), and a stale approval is refused at posting (grn_problems).
  IF NEW.no_po_approved_at IS NOT NULL AND (NEW.no_po_approved_at IS DISTINCT FROM OLD.no_po_approved_at OR NEW.no_po_approved_version IS DISTINCT FROM OLD.no_po_approved_version) THEN
    PERFORM erp.require_actor('purchase.order.approve', 'approve receiving without a purchase order');
    IF NEW.no_po_approved_by IS DISTINCT FROM a AND a IS NOT NULL THEN
      RAISE EXCEPTION 'The approval is recorded under the name of the person approving' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.no_po_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
      RAISE EXCEPTION 'The approval must be given on the GRN as it is now: open it again, review it, then approve (N03)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- Q05 (owner, 13 Nov 2026): a weight difference is covered by someone allowed at its level, with a reason and the
  -- weighbridge photo — up to the upper limit Stores, Owners, Accounts head; above it an Owner.
  IF NEW.weight_approval = 'approved' AND (OLD.weight_approval <> 'approved' OR NEW.weight_level IS DISTINCT FROM OLD.weight_level) THEN
    PERFORM erp.require_actor(CASE NEW.weight_level WHEN 'limit' THEN 'grn.weight.review' ELSE 'grn.weight.post_with_difference' END,
                              'accept a weight difference');
    IF a IS NOT NULL AND (NEW.weight_approved_by IS DISTINCT FROM a OR NOT erp.may_cover_weight(a, NEW.weight_level)) THEN
      RAISE EXCEPTION 'A weight above the upper limit is approved only by an Owner (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.grn_document WHERE grn_id = OLD.id) THEN
      RAISE EXCEPTION 'Attach the weighbridge photo first (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.weight_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
      RAISE EXCEPTION 'The weight is approved on the GRN as it is now: open it again, review it, then approve (Q05)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- Q05: the decision above the upper limit (Accepted / Claim from vendor) is an Owner's.
  IF NEW.weight_decision IS NOT NULL AND (NEW.weight_decision, NEW.weight_decision_note) IS DISTINCT FROM (OLD.weight_decision, OLD.weight_decision_note) THEN
    PERFORM erp.require_actor('grn.weight.review', 'decide on a weight difference');
  END IF;
  -- O14: the over-receipt accepted by someone allowed at its level.
  IF NEW.over_approval = 'approved' AND OLD.over_approval <> 'approved' AND a IS NOT NULL THEN
    PERFORM erp.require_actor('purchase.receive', 'accept goods received above the order');
    SELECT * INTO needs FROM erp.grn_needs(OLD.id);
    IF NOT erp.may_accept_over(a, needs.over) OR NEW.over_approved_by IS DISTINCT FROM a THEN
      RAISE EXCEPTION '%', CASE needs.over WHEN 'owner' THEN 'More than the first over-receipt limit is accepted only by an Owner (O14)'
                                           ELSE 'An over-receipt is accepted by Purchase or an Owner (O14)' END USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.over_approval = 'approved' AND OLD.over_approval <> 'approved' AND NEW.over_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id) THEN
    RAISE EXCEPTION 'The extra is accepted on the GRN as it is now: open it again, review it, then accept (O14)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.weight_approval IS DISTINCT FROM OLD.weight_approval AND NEW.weight_approval <> 'approved' THEN
    PERFORM erp.require_actor('purchase.receive', 'post a GRN');
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status = 'draft' AND NEW.status IN ('waiting', 'posted', 'cancelled')) OR (OLD.status = 'waiting' AND NEW.status IN ('posted', 'draft', 'cancelled'))) THEN
      RAISE EXCEPTION 'A % GRN cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'posted' THEN
      IF NOT erp.po_marked('grn_post', OLD.id) THEN
        RAISE EXCEPTION 'A GRN is posted only by posting it' USING ERRCODE = 'restrict_violation';
      END IF;
      problems := erp.grn_problems(OLD.id);
      IF cardinality(problems) > 0 THEN
        RAISE EXCEPTION 'The GRN cannot be posted yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      SELECT * INTO needs FROM erp.grn_needs(OLD.id);
      -- An approval counts only for the level it was given at (Codex P1): recalculated now, at posting.
      IF needs.weight IS NOT NULL AND (NEW.weight_approval <> 'approved' OR erp.weight_level_rank(NEW.weight_level) < erp.weight_level_rank(needs.weight)
                                       OR NOT erp.may_cover_weight(NEW.weight_approved_by, needs.weight)) THEN
        RAISE EXCEPTION '%', CASE needs.weight WHEN 'limit' THEN 'The weight difference is above the upper limit: an Owner approves it before posting (Q05)'
                                                ELSE 'The weight difference is above the tolerance: post it with a reason and the weighbridge photo (Q05)' END
          USING ERRCODE = 'restrict_violation';
      END IF;
      IF needs.over IS NOT NULL AND NEW.over_approval <> 'approved' THEN
        RAISE EXCEPTION 'More than ordered was received: it waits to be accepted (O14)' USING ERRCODE = 'restrict_violation';
      END IF;
      -- O14: the acceptance must still cover the level now (another receipt may have raised it since).
      IF needs.over IS NOT NULL AND NOT erp.may_accept_over(NEW.over_approved_by, needs.over) THEN
        RAISE EXCEPTION 'The over-receipt is now above the limit its acceptance covered: only an Owner accepts it (O14)' USING ERRCODE = 'restrict_violation';
      END IF;
      -- Codex P1 (15 Nov 2026): an approval counts only for the content it was given on.
      IF (NEW.weight_approval = 'approved' AND NEW.weight_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id))
         OR (NEW.over_approval = 'approved' AND NEW.over_approved_version IS DISTINCT FROM erp.grn_content_version(OLD.id)) THEN
        RAISE EXCEPTION 'The GRN was changed after its approval: it is approved again on what it says now' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
  END IF;
  -- What the GRN says changes only while it is a draft (the lines too: grn_line_guard).
  IF (NEW.vendor_id, NEW.challan_no, NEW.challan_date, NEW.without_po, NEW.no_po_reason, NEW.note)
     IS DISTINCT FROM (OLD.vendor_id, OLD.challan_no, OLD.challan_date, OLD.without_po, OLD.no_po_reason, OLD.note) THEN
    PERFORM erp.require_actor('purchase.receive', 'change a GRN');
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'A GRN waiting for approval is changed only after it is taken back to draft' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grn_guard BEFORE INSERT OR UPDATE ON grn FOR EACH ROW EXECUTE FUNCTION grn_guard();
CREATE TRIGGER grn_no_delete BEFORE DELETE ON grn FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();

-- Lines and pieces change only while their GRN is a draft; at post the frozen figures are written once (and a pending
-- rate is filled once when its order is confirmed, N04).
CREATE FUNCTION grn_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g erp.grn; r erp.grn_line := coalesce(NEW, OLD); pol record;
BEGIN
  SELECT * INTO g FROM erp.grn WHERE id = r.grn_id;
  IF TG_OP = 'UPDATE' AND NEW.grn_id IS DISTINCT FROM OLD.grn_id THEN RAISE EXCEPTION 'A line stays on its GRN' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'UPDATE' AND erp.po_marked('grn_post', g.id) AND g.status = 'posted'
        AND (to_jsonb(NEW) - 'calc_weight_kg' - 'received_qty' - 'value' - 'actual_weight_kg' - 'weight_review' - 'weight_review_note'
                           - 'weight_reviewed_by' - 'weight_reviewed_at' - 'mtc_required' - 'row_version')
            = (to_jsonb(OLD) - 'calc_weight_kg' - 'received_qty' - 'value' - 'actual_weight_kg' - 'weight_review' - 'weight_review_note'
                             - 'weight_reviewed_by' - 'weight_reviewed_at' - 'mtc_required' - 'row_version') THEN
    NULL;   -- posting writes the frozen figures (and marks a line with a weight difference for the Owner's review)
  ELSIF TG_OP = 'UPDATE' AND g.status = 'posted' AND OLD.weight_review = 'pending' AND NEW.weight_review IN ('accepted', 'claim')
        AND (to_jsonb(NEW) - 'weight_review' - 'weight_review_note' - 'weight_reviewed_by' - 'weight_reviewed_at' - 'row_version')
            = (to_jsonb(OLD) - 'weight_review' - 'weight_review_note' - 'weight_reviewed_by' - 'weight_reviewed_at' - 'row_version') THEN
    -- Q05 (owner, 13 Nov 2026): the Owner marks a weight difference Accepted or Claim from vendor, once.
    PERFORM erp.require_actor('grn.weight.review', 'review a weight difference');
    IF erp.actor_id() IS NOT NULL AND NEW.weight_reviewed_by IS DISTINCT FROM erp.actor_id() THEN
      RAISE EXCEPTION 'The review is recorded under the name of the person reviewing' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF g.status = 'draft' THEN
    PERFORM erp.require_actor('purchase.receive', 'change a GRN');
    IF TG_OP <> 'DELETE' AND (NEW.calc_weight_kg IS NOT NULL OR NEW.received_qty IS NOT NULL OR NEW.value IS NOT NULL) THEN
      RAISE EXCEPTION 'Received quantity, calculated weight and value are set when the GRN is posted' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND erp.po_marked('rate_fill', g.id) AND OLD.rate IS NULL AND OLD.value IS NULL
        AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'value' - 'row_version') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'value' - 'row_version') THEN
    NULL;   -- N04: the rate of a draft order filled in when it is confirmed
  ELSIF TG_OP = 'UPDATE' AND g.status = 'waiting' AND NEW.po_line_id IS NOT NULL AND btrim(coalesce(NEW.rate_reason, '')) = ''
        AND EXISTS (SELECT 1 FROM erp.purchase_order_line l WHERE l.id = NEW.po_line_id AND l.rate IS NOT DISTINCT FROM NEW.rate AND l.rate_basis IS NOT DISTINCT FROM NEW.rate_basis)
        AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'row_version') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'row_version') THEN
    PERFORM erp.require_actor('purchase.receive', 'change a GRN');
    NULL;   -- N09: a waiting line that takes its order's rate follows the order's current rate (the order was revised)
  ELSE
    RAISE EXCEPTION 'A GRN''s lines change only while it is a draft' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  -- O08: "MTC required" always comes from the order line (no order: not required), never typed.
  IF g.status = 'draft' THEN
    NEW.mtc_required := coalesce((SELECT o.mtc_required FROM erp.purchase_order_line x JOIN erp.purchase_order o ON o.id = x.po_id WHERE x.id = NEW.po_line_id), false);
  END IF;
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.po_line_id IS DISTINCT FROM OLD.po_line_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.product WHERE id = NEW.product_id AND is_active) THEN
      RAISE EXCEPTION 'Product % is deactivated: pick an active product (P12)', erp.product_label(NEW.product_id) USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.po_line_id IS NOT NULL THEN
      SELECT l.product_id, l.unit, o.vendor_id INTO pol FROM erp.purchase_order_line l JOIN erp.purchase_order o ON o.id = l.po_id WHERE l.id = NEW.po_line_id;
      IF pol.product_id <> NEW.product_id OR pol.unit <> NEW.unit THEN
        RAISE EXCEPTION 'A GRN line keeps its order line''s product and unit (N01)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF pol.vendor_id <> g.vendor_id THEN
        RAISE EXCEPTION 'A GRN receives only its own vendor''s orders (N01)' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSIF NOT g.without_po THEN
      RAISE EXCEPTION 'A line comes from an order line, unless receiving without an order was asked for (N03)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grn_line_guard BEFORE INSERT OR UPDATE OR DELETE ON grn_line FOR EACH ROW EXECUTE FUNCTION grn_line_guard();

CREATE FUNCTION grn_piece_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; gid bigint; prob text; pid bigint;
BEGIN
  SELECT g.status, g.id, l.product_id INTO st, gid, pid FROM erp.grn_line l JOIN erp.grn g ON g.id = l.grn_id WHERE l.id = (coalesce(NEW, OLD)).grn_line_id;
  IF st <> 'draft' THEN RAISE EXCEPTION 'A GRN''s bars change only while it is a draft' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('purchase.receive', 'change a GRN');
  IF TG_OP = 'UPDATE' AND NEW.grn_line_id IS DISTINCT FROM OLD.grn_line_id THEN RAISE EXCEPTION 'A bar stays on its line' USING ERRCODE = 'restrict_violation'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.bar_number IS DISTINCT FROM OLD.bar_number THEN
    RAISE EXCEPTION 'A bar keeps its number (P01): remove it and add a new bar instead' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM erp.bar_number WHERE number = NEW.bar_number AND grn_id = gid AND status = 'open') THEN
    RAISE EXCEPTION 'Bar % was not given on this GRN, or is no longer open (P01)', NEW.bar_number USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.rack_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.rack_id IS DISTINCT FROM OLD.rack_id)
     AND NOT EXISTS (SELECT 1 FROM erp.rack WHERE id = NEW.rack_id AND is_active) THEN
    RAISE EXCEPTION 'This rack is deactivated: choose another (Q11)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP <> 'DELETE' AND (TG_OP = 'INSERT' OR NEW.section IS DISTINCT FROM OLD.section) THEN
    prob := erp.section_problem(pid, NEW.section);
    IF prob IS NOT NULL THEN RAISE EXCEPTION 'Bar %: %', NEW.bar_number, prob USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER grn_piece_guard BEFORE INSERT OR UPDATE OR DELETE ON grn_piece FOR EACH ROW EXECUTE FUNCTION grn_piece_guard();

-- P01: a bar removed from a draft keeps its number as void (never given again); so does every bar of a cancelled draft.
CREATE FUNCTION grn_piece_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE erp.bar_number SET status = 'void', void_reason = coalesce(nullif(current_setting('erp.reason', true), ''), 'Removed from the draft GRN'),
         voided_by = erp.actor_id(), voided_at = now()
   WHERE number = OLD.bar_number AND status = 'open';
  RETURN OLD;
END $$;
CREATE TRIGGER grn_piece_removed AFTER DELETE ON grn_piece FOR EACH ROW EXECUTE FUNCTION grn_piece_removed();

CREATE FUNCTION grn_cancelled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    UPDATE erp.bar_number SET status = 'void', void_reason = 'GRN cancelled: ' || NEW.status_reason, voided_by = erp.actor_id(), voided_at = now()
     WHERE grn_id = NEW.id AND status = 'open';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER grn_cancelled AFTER UPDATE OF status ON grn FOR EACH ROW EXECUTE FUNCTION grn_cancelled();

CREATE FUNCTION grn_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM erp.require_actor('purchase.receive', 'attach a weighbridge photo');
  IF (SELECT status FROM erp.grn WHERE id = NEW.grn_id) NOT IN ('draft', 'waiting') THEN
    RAISE EXCEPTION 'A weighbridge photo is attached before the GRN is posted' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER grn_document_guard BEFORE INSERT ON grn_document FOR EACH ROW EXECUTE FUNCTION grn_document_guard();

-- -----------------------------------------------------------------------------
-- 6. Opening stock (N11 — owner, 13 Nov 2026): the physical part by Stores, the value part by Accounts
-- -----------------------------------------------------------------------------
CREATE TABLE opening_stock_batch (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      smallint NOT NULL REFERENCES company,
  status          text NOT NULL DEFAULT 'draft' CONSTRAINT opening_stock_batch_status_check CHECK (status IN ('draft', 'approved', 'cancelled')),
  source          text NOT NULL DEFAULT 'screen' CONSTRAINT opening_stock_batch_source_check CHECK (source IN ('screen', 'import')),
  file_name       text CONSTRAINT opening_stock_batch_file_length CHECK (length(file_name) <= 255),
  note            text CONSTRAINT opening_stock_batch_note_length CHECK (length(note) <= 500),
  status_reason   text CONSTRAINT opening_stock_batch_reason_length CHECK (length(status_reason) <= 300),
  created_by      bigint NOT NULL REFERENCES app_user,
  created_at      timestamptz NOT NULL DEFAULT now(),
  approved_by     bigint REFERENCES app_user,                                -- the physical part (opening_stock.approve)
  approved_at     timestamptz,
  value_status    text NOT NULL DEFAULT 'pending' CONSTRAINT opening_stock_batch_value_status_check CHECK (value_status IN ('pending', 'approved')),
  value_approved_by bigint REFERENCES app_user,                              -- the value part (opening_stock.value.approve)
  value_approved_at timestamptz,
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT opening_stock_batch_approved CHECK ((status = 'approved') = (approved_at IS NOT NULL) AND (approved_at IS NULL) = (approved_by IS NULL)),
  CONSTRAINT opening_stock_batch_valued CHECK ((value_status = 'approved') = (value_approved_at IS NOT NULL) AND (value_approved_at IS NULL) = (value_approved_by IS NULL)
                                               AND (value_status = 'pending' OR status = 'approved')),
  CONSTRAINT opening_stock_batch_cancel_reason CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> '')
);

-- One row: a product, its pieces (a bundle when more than one under one number), size, weight, rack and the marking
-- already painted on the bar. Its value comes from the rate of its product (opening_stock_rate), approved separately.
CREATE TABLE opening_stock_line (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id        bigint NOT NULL REFERENCES opening_stock_batch,
  line_no         integer NOT NULL CONSTRAINT opening_stock_line_no_check CHECK (line_no BETWEEN 1 AND 100000),
  product_id      bigint NOT NULL REFERENCES product,
  pieces          integer NOT NULL DEFAULT 1 CONSTRAINT opening_stock_line_pieces_check CHECK (pieces BETWEEN 1 AND 100000),
  length_mm       numeric(10,2) CONSTRAINT opening_stock_line_length_check CHECK (length_mm > 0),
  width_mm        numeric(10,2) CONSTRAINT opening_stock_line_width_check CHECK (width_mm > 0),
  weight_kg       numeric(14,3) NOT NULL CONSTRAINT opening_stock_line_weight_check CHECK (weight_kg > 0),
  old_marking     text CONSTRAINT opening_stock_line_old_marking_length CHECK (length(old_marking) <= 40),   -- what is already painted on the bar
  location        text NOT NULL DEFAULT 'main' CONSTRAINT opening_stock_line_location_check CHECK (location IN ('main', 'qc_hold', 'samples', 'rejected')),
  rack_id         bigint NOT NULL REFERENCES rack,
  heat_no         text CONSTRAINT opening_stock_line_heat_length CHECK (length(heat_no) <= 40),
  mtc_ref         text CONSTRAINT opening_stock_line_mtc_length CHECK (length(mtc_ref) <= 80),
  mtc_required    boolean NOT NULL DEFAULT false,                           -- O08: only when ticked; its piece is "MTC pending"
  row_version     bigint NOT NULL DEFAULT 1,
  CONSTRAINT opening_stock_line_no_uq UNIQUE (batch_id, line_no)
);
CREATE INDEX opening_stock_line_batch_ix ON opening_stock_line (batch_id);

-- The value part: the rate (₹ per kg) of each item (product) of the batch, entered and approved by the Accounts head
-- or an Owner. Until approved the batch's pieces are in stock as "Rate pending".
CREATE TABLE opening_stock_rate (
  batch_id     bigint NOT NULL REFERENCES opening_stock_batch,
  product_id   bigint NOT NULL REFERENCES product,
  rate         numeric(14,2) NOT NULL CONSTRAINT opening_stock_rate_rate_check CHECK (rate > 0),   -- N11: above 0, ₹ per kg
  entered_by   bigint REFERENCES app_user,
  row_version  bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (batch_id, product_id)
);

-- Owner, 18 Nov 2026: an optional rate on one row that overrides its item's rate (older stock, another make). Entered
-- and approved with the value part, by the Accounts head or an Owner — never by Stores, who keeps the physical part.
CREATE TABLE opening_stock_line_rate (
  line_id      bigint PRIMARY KEY REFERENCES opening_stock_line ON DELETE CASCADE,
  batch_id     bigint NOT NULL REFERENCES opening_stock_batch,
  rate         numeric(14,2) NOT NULL CONSTRAINT opening_stock_line_rate_rate_check CHECK (rate > 0),   -- ₹ per kg
  entered_by   bigint REFERENCES app_user,
  row_version  bigint NOT NULL DEFAULT 1
);
CREATE INDEX opening_stock_line_rate_batch_ix ON opening_stock_line_rate (batch_id);

-- The size problems of an opening-stock row (the form, the import and this guard ask the same function).
CREATE FUNCTION opening_line_problem(p_product bigint, p_pieces integer, p_length numeric, p_width numeric) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE p erp.product; s erp.shape;
BEGIN
  SELECT * INTO p FROM erp.product WHERE id = p_product;
  IF p.id IS NULL OR NOT p.is_active THEN RETURN 'Choose an active product (P12).'; END IF;
  SELECT * INTO s FROM erp.shape WHERE code = p.shape_code;
  IF s.per = 'length' AND p_length IS NULL THEN RETURN 'Enter the length in mm.'; END IF;
  IF p.shape_code = 'PLATE' AND (p_length IS NULL OR p_width IS NULL) THEN RETURN 'Enter the plate''s width and length in mm.'; END IF;
  IF s.per = 'length' AND p_width IS NOT NULL THEN RETURN format('A %s has no width per piece.', lower(s.name)); END IF;
  IF s.per = 'piece' AND p.shape_code <> 'PLATE' AND (p_length IS NOT NULL OR p_width IS NOT NULL) THEN
    RETURN format('A %s has a fixed size: no length or width.', lower(s.name));
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION opening_stock_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; vs text; prob text;
BEGIN
  IF TG_TABLE_NAME = 'opening_stock_batch' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM erp.require_actor('opening_stock.approve', 'enter opening stock');
      IF NEW.status <> 'draft' OR NEW.value_status <> 'pending' THEN RAISE EXCEPTION 'An opening-stock batch starts as a draft (N11)' USING ERRCODE = 'restrict_violation'; END IF;
      RETURN NEW;
    END IF;
    -- The value part, once the physical part is approved (owner, 13 Nov 2026).
    IF OLD.status = 'approved' AND OLD.value_status = 'pending' AND NEW.value_status = 'approved'
       AND (to_jsonb(NEW) - 'value_status' - 'value_approved_by' - 'value_approved_at' - 'row_version')
           = (to_jsonb(OLD) - 'value_status' - 'value_approved_by' - 'value_approved_at' - 'row_version') THEN
      PERFORM erp.require_actor('opening_stock.value.approve', 'approve the value of opening stock');
      IF NOT erp.po_marked('opening_value', OLD.id) THEN RAISE EXCEPTION 'Opening stock is valued only by approving its value' USING ERRCODE = 'restrict_violation'; END IF;
      IF EXISTS (SELECT 1 FROM erp.opening_stock_line l WHERE l.batch_id = OLD.id
                  AND NOT EXISTS (SELECT 1 FROM erp.opening_stock_rate r WHERE r.batch_id = OLD.id AND r.product_id = l.product_id)
                  AND NOT EXISTS (SELECT 1 FROM erp.opening_stock_line_rate lr WHERE lr.line_id = l.id)) THEN
        RAISE EXCEPTION 'Enter the rate of every item (or of each of its rows) before approving the value (N11)' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status <> 'draft' AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'An % opening-stock batch never changes', OLD.status USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.value_status <> OLD.value_status THEN RAISE EXCEPTION 'The value is approved after the physical stock' USING ERRCODE = 'restrict_violation'; END IF;
    IF NEW.status = 'approved' AND OLD.status = 'draft' THEN
      PERFORM erp.require_actor('opening_stock.approve', 'approve opening stock');
      IF NOT erp.po_marked('opening_approve', OLD.id) THEN RAISE EXCEPTION 'Opening stock is approved only by approving it' USING ERRCODE = 'restrict_violation'; END IF;
      IF NOT EXISTS (SELECT 1 FROM erp.opening_stock_line WHERE batch_id = OLD.id) THEN RAISE EXCEPTION 'The batch has no rows' USING ERRCODE = 'restrict_violation'; END IF;
    ELSE
      PERFORM erp.require_actor('opening_stock.approve', 'change opening stock');
    END IF;
    RETURN NEW;
  END IF;
  SELECT status, value_status INTO st, vs FROM erp.opening_stock_batch WHERE id = (coalesce(NEW, OLD)).batch_id;
  IF TG_TABLE_NAME = 'opening_stock_line_rate' THEN
    -- A row Stores removes from a draft batch takes its own rate with it (the batch's version changes, so a value
    -- approval given on the earlier version is refused).
    IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM erp.opening_stock_line WHERE id = OLD.line_id) THEN RETURN OLD; END IF;
    PERFORM erp.require_actor('opening_stock.value.approve', 'enter the value of opening stock');
    IF st = 'cancelled' OR vs <> 'pending' THEN RAISE EXCEPTION 'Rates change only until the value is approved' USING ERRCODE = 'restrict_violation'; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.opening_stock_line WHERE id = NEW.line_id AND batch_id = NEW.batch_id) THEN
      RAISE EXCEPTION 'This row is not in the batch' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'opening_stock_rate' THEN
    PERFORM erp.require_actor('opening_stock.value.approve', 'enter the value of opening stock');
    IF st = 'cancelled' OR vs <> 'pending' THEN RAISE EXCEPTION 'Rates change only until the value is approved' USING ERRCODE = 'restrict_violation'; END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NOT EXISTS (SELECT 1 FROM erp.opening_stock_line WHERE batch_id = NEW.batch_id AND product_id = NEW.product_id) THEN
      RAISE EXCEPTION 'This item is not in the batch' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF st <> 'draft' THEN RAISE EXCEPTION 'Rows change only while the opening-stock batch is a draft' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('opening_stock.approve', 'change opening stock');
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  prob := erp.opening_line_problem(NEW.product_id, NEW.pieces, NEW.length_mm, NEW.width_mm);
  IF prob IS NOT NULL THEN RAISE EXCEPTION 'Row %: %', NEW.line_no, prob USING ERRCODE = 'check_violation'; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.rack WHERE id = NEW.rack_id AND is_active) THEN
    RAISE EXCEPTION 'Row %: the rack is deactivated: choose another (Q11)', NEW.line_no USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER opening_stock_batch_guard BEFORE INSERT OR UPDATE ON opening_stock_batch FOR EACH ROW EXECUTE FUNCTION opening_stock_guard();
CREATE TRIGGER opening_stock_batch_no_delete BEFORE DELETE ON opening_stock_batch FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER opening_stock_line_guard BEFORE INSERT OR UPDATE OR DELETE ON opening_stock_line FOR EACH ROW EXECUTE FUNCTION opening_stock_guard();
CREATE TRIGGER opening_stock_rate_guard BEFORE INSERT OR UPDATE OR DELETE ON opening_stock_rate FOR EACH ROW EXECUTE FUNCTION opening_stock_guard();
CREATE TRIGGER opening_stock_line_rate_guard BEFORE INSERT OR UPDATE OR DELETE ON opening_stock_line_rate FOR EACH ROW EXECUTE FUNCTION opening_stock_guard();

-- Bar numbers belong to the GRN (or the batch) they were given on (1b).
ALTER TABLE bar_number ADD CONSTRAINT bar_number_grn_fk FOREIGN KEY (grn_id) REFERENCES grn,
                       ADD CONSTRAINT bar_number_batch_fk FOREIGN KEY (opening_batch_id) REFERENCES opening_stock_batch;

-- -----------------------------------------------------------------------------
-- 7. Stock pieces and the stock register (Q01, Q06, RP04)
-- -----------------------------------------------------------------------------
-- Q01, P01 (owner, 13 Nov 2026): a stock piece's number is its bar number (YYMMDD + the day's serial, 1b).

CREATE TABLE stock_piece (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id       smallint NOT NULL REFERENCES company,
  product_id       bigint NOT NULL REFERENCES product,
  number           text NOT NULL CONSTRAINT stock_piece_number_key UNIQUE REFERENCES bar_number,
  pieces           integer NOT NULL CONSTRAINT stock_piece_pieces_check CHECK (pieces >= 1),       -- > 1: a bundle (Q01)
  length_mm        numeric(10,2) CONSTRAINT stock_piece_length_check CHECK (length_mm > 0),
  width_mm         numeric(10,2) CONSTRAINT stock_piece_width_check CHECK (width_mm > 0),
  section          jsonb,                                                    -- the actual cross-section, when not the ordered size
  length_status    text CONSTRAINT stock_piece_length_status_check CHECK (length_status IN ('nominal', 'measured')),   -- Q06
  weight_kg        numeric(14,3) NOT NULL CONSTRAINT stock_piece_weight_check CHECK (weight_kg > 0),
  calc_weight_kg   numeric(14,3),
  rate             numeric(14,2) CONSTRAINT stock_piece_rate_check CHECK (rate > 0),
  rate_basis       text,
  value            numeric(14,2),                                            -- NULL: rate pending (N04)
  heat_no          text,
  mtc_ref          text,
  -- O08: received against an order that required an MTC (or opening stock ticked "MTC required"), and the MTC is not
  -- on file yet. Uploading the MTC and clearing the mark come in step 3b2.
  mtc_pending      boolean NOT NULL DEFAULT false,
  old_marking      text,                                                     -- opening stock: what was painted on it before
  source           text NOT NULL CONSTRAINT stock_piece_source_check CHECK (source IN ('grn', 'opening')),
  grn_line_id      bigint REFERENCES grn_line,
  grn_piece_id     bigint REFERENCES grn_piece,
  opening_line_id  bigint REFERENCES opening_stock_line,
  received_on      date NOT NULL,
  created_by       bigint REFERENCES app_user,
  created_at       timestamptz NOT NULL DEFAULT now(),
  row_version      bigint NOT NULL DEFAULT 1,
  CONSTRAINT stock_piece_from CHECK ((source = 'grn') = (grn_line_id IS NOT NULL) AND (source = 'opening') = (opening_line_id IS NOT NULL)),
  CONSTRAINT stock_piece_length_known CHECK ((length_mm IS NULL) = (length_status IS NULL))
);
CREATE INDEX stock_piece_product_ix ON stock_piece (product_id);
CREATE INDEX stock_piece_grn_line_ix ON stock_piece (grn_line_id) WHERE grn_line_id IS NOT NULL;

-- Every movement is a permanent row; balances always come from these rows. Step 3b1 writes receipts and opening
-- stock; sales, cuts, transfers and adjustments come with their own steps.
CREATE TABLE stock_movement (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  piece_id          bigint NOT NULL REFERENCES stock_piece,
  kind              text NOT NULL CONSTRAINT stock_movement_kind_check CHECK (kind IN ('receipt', 'opening')),
  on_date           date NOT NULL,
  pieces            integer NOT NULL,
  weight_kg         numeric(14,3) NOT NULL,
  location          text NOT NULL CONSTRAINT stock_movement_location_check CHECK (location IN ('main', 'qc_hold', 'samples', 'rejected')),
  rack_id           bigint NOT NULL REFERENCES rack,
  grn_id            bigint REFERENCES grn,
  opening_batch_id  bigint REFERENCES opening_stock_batch,
  recorded_by       bigint REFERENCES app_user,
  recorded_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movement_source CHECK ((kind = 'receipt') = (grn_id IS NOT NULL) AND (kind = 'opening') = (opening_batch_id IS NOT NULL)),
  CONSTRAINT stock_movement_in CHECK (kind NOT IN ('receipt', 'opening') OR (pieces > 0 AND weight_kg > 0))
);
CREATE INDEX stock_movement_piece_ix ON stock_movement (piece_id);
CREATE INDEX stock_movement_date_ix ON stock_movement (on_date DESC, id DESC);

CREATE FUNCTION stock_piece_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT ((NEW.source = 'grn' AND erp.po_marked('grn_post', (SELECT grn_id FROM erp.grn_line WHERE id = NEW.grn_line_id)))
         OR (NEW.source = 'opening' AND erp.po_marked('opening_approve', (SELECT batch_id FROM erp.opening_stock_line WHERE id = NEW.opening_line_id)))) THEN
      RAISE EXCEPTION 'Stock pieces come only from a posted GRN or approved opening stock' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- N04: a piece received at "rate pending" gets its rate and value once, when its order is confirmed; N11: an opening
  -- piece when the batch's value is approved.
  IF OLD.value IS NULL AND (erp.po_marked('rate_fill', (SELECT grn_id FROM erp.grn_line WHERE id = OLD.grn_line_id))
                            OR erp.po_marked('opening_value', (SELECT batch_id FROM erp.opening_stock_line WHERE id = OLD.opening_line_id)))
     AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'value' - 'row_version') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'value' - 'row_version') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A stock piece''s record never changes: its movements say where it is and how much is left' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER stock_piece_guard BEFORE INSERT OR UPDATE ON stock_piece FOR EACH ROW EXECUTE FUNCTION stock_piece_guard();
CREATE TRIGGER stock_piece_no_delete BEFORE DELETE ON stock_piece FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER zz_stock_piece_row_version BEFORE UPDATE ON stock_piece FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION stock_movement_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'A stock movement is permanent: it is never changed or deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NOT ((NEW.kind = 'receipt' AND erp.po_marked('grn_post', NEW.grn_id)) OR (NEW.kind = 'opening' AND erp.po_marked('opening_approve', NEW.opening_batch_id))) THEN
    RAISE EXCEPTION 'A stock movement is written only by the document that causes it' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_movement FOR EACH ROW EXECUTE FUNCTION stock_movement_guard();

-- RP04: no piece's stock goes below zero in any location (pieces or kg), checked when the transaction ends.
CREATE FUNCTION stock_never_negative() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM erp.stock_movement WHERE piece_id = NEW.piece_id GROUP BY location HAVING sum(pieces) < 0 OR sum(weight_kg) < 0) THEN
    RAISE EXCEPTION 'Stock of piece % cannot go below zero (RP04)', (SELECT number FROM erp.stock_piece WHERE id = NEW.piece_id) USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER stock_never_negative AFTER INSERT ON stock_movement DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION stock_never_negative();

-- What is in stock now, per piece and location, from the movements only (with the piece's last rack).
CREATE VIEW stock_balance AS
SELECT m.piece_id, m.location,
       sum(m.pieces)::integer AS pieces, sum(m.weight_kg) AS weight_kg,
       (array_agg(m.rack_id ORDER BY m.id DESC))[1] AS rack_id
  FROM erp.stock_movement m
 GROUP BY m.piece_id, m.location
HAVING sum(m.pieces) <> 0 OR sum(m.weight_kg) <> 0;

-- N09: the value of `p_kg` of a line at its rate on its basis. per_kg: the weight × rate; per piece or bar: pieces × rate;
-- per metre: length in m × rate; per lot or service: the lot's amount shared by weight (the caller shares it).
CREATE FUNCTION stock_value(p_basis text, p_rate numeric, p_pieces integer, p_length numeric, p_kg numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_rate IS NULL OR p_basis IS NULL THEN NULL
              WHEN p_basis = 'per_kg' THEN round(p_kg * p_rate, 2)
              WHEN p_basis IN ('per_piece', 'per_bar') THEN round(p_pieces * p_rate, 2)
              WHEN p_basis = 'per_metre' THEN round(p_pieces * coalesce(p_length, 0) / 1000 * p_rate, 2)
              ELSE round(p_pieces * p_rate, 2) END   -- per service: like per piece
$$;

-- -----------------------------------------------------------------------------
-- 8. Posting a GRN (N01, N04, N06, N09, O09, Q01, Q04, Q06): one function, called inside the server's transaction
-- -----------------------------------------------------------------------------
-- Freezes each line's weights, received quantity and value; makes the stock pieces with their numbers and their
-- receipt movements; adds the received quantity to the order lines and sets the order's receipt status (Received,
-- Partially received), under the GRN mark that 015's guards ask for. The GRN row itself is set posted by the server
-- (number from the numbering service), which the guard checks again.
-- N09: the share of a per-lot order line's amount that one GRN line takes: the amount × what it received ÷ what was
-- ordered, never more than what the earlier receipts left of the lot; the receipt that completes the line takes the rest.
-- A line received without an order is its own lot.
CREATE FUNCTION grn_lot_value(p_line bigint, p_rate numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN gl.po_line_id IS NULL THEN p_rate
    ELSE greatest(0, CASE WHEN earlier.qty + coalesce(gl.received_qty, 0) >= pol.quantity THEN p_rate - earlier.v
                          ELSE least(round(p_rate * coalesce(gl.received_qty, 0) / pol.quantity, 2), p_rate - earlier.v) END) END
    FROM erp.grn_line gl
    LEFT JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id
    -- Every other receipt of this order line already valued — whatever the order the GRNs were made or posted in
    -- (Codex, 15 Nov 2026). While pending rates are filled, the lines are valued one by one in a fixed order.
    CROSS JOIN LATERAL (SELECT coalesce(sum(x.value), 0) AS v, coalesce(sum(x.received_qty), 0) AS qty FROM erp.grn_line x JOIN erp.grn g ON g.id = x.grn_id
                         WHERE x.po_line_id = gl.po_line_id AND x.id <> gl.id AND g.status = 'posted' AND x.value IS NOT NULL) earlier
   WHERE gl.id = p_line
$$;

CREATE FUNCTION grn_write_stock(p_grn bigint, p_user bigint, p_on date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l record; pc record; pid bigint; g erp.grn; total_value numeric; lot_value numeric; share numeric; acc numeric; n integer; i integer;
BEGIN
  SELECT * INTO g FROM erp.grn WHERE id = p_grn;
  IF NOT erp.po_marked('grn_post', p_grn) THEN RAISE EXCEPTION 'Stock is written only while the GRN is posted' USING ERRCODE = 'restrict_violation'; END IF;
  FOR l IN SELECT x.*, s.per FROM erp.grn_line x JOIN erp.product p ON p.id = x.product_id JOIN erp.shape s ON s.code = p.shape_code
            WHERE x.grn_id = p_grn ORDER BY x.line_no LOOP
    UPDATE erp.grn_line SET actual_weight_kg = coalesce(l.actual_weight_kg, (SELECT sum(weighed_kg) FROM erp.grn_piece WHERE grn_line_id = l.id)),
           calc_weight_kg = (SELECT sum(calc_kg) FROM erp.grn_piece_weights(l.id)),
           received_qty = erp.grn_line_received(l.id),
           -- O08: the order's "MTC required" as it is at posting.
           mtc_required = coalesce((SELECT o.mtc_required FROM erp.purchase_order_line x JOIN erp.purchase_order o ON o.id = x.po_id WHERE x.id = l.po_line_id), false),
           -- Q05: a line posted with a weight difference waits for the Owner's review (Accepted / Claim from vendor).
           weight_review = CASE WHEN NOT EXISTS (SELECT 1 FROM erp.grn_weight_check(p_grn) c WHERE c.line_id = l.id AND c.level <> 'ok') THEN 'not_needed'
                                ELSE coalesce(g.weight_decision, 'pending') END,
           -- the Owner's decision given when approving above the upper limit (Codex P2): recorded on the line at posting
           weight_review_note = CASE WHEN g.weight_decision IS NOT NULL AND EXISTS (SELECT 1 FROM erp.grn_weight_check(p_grn) c WHERE c.line_id = l.id AND c.level <> 'ok') THEN g.weight_decision_note END,
           weight_reviewed_by = CASE WHEN g.weight_decision IS NOT NULL AND EXISTS (SELECT 1 FROM erp.grn_weight_check(p_grn) c WHERE c.line_id = l.id AND c.level <> 'ok') THEN g.weight_approved_by END,
           weight_reviewed_at = CASE WHEN g.weight_decision IS NOT NULL AND EXISTS (SELECT 1 FROM erp.grn_weight_check(p_grn) c WHERE c.line_id = l.id AND c.level <> 'ok') THEN g.weight_approved_at END
     WHERE id = l.id;
    -- per lot: the lot's amount; otherwise each piece's own value. Shared by weight; the last piece takes the remainder.
    lot_value := CASE WHEN l.rate_basis = 'per_lot' AND l.rate IS NOT NULL THEN erp.grn_lot_value(l.id, l.rate) END;
    n := (SELECT count(*) FROM erp.grn_piece WHERE grn_line_id = l.id); i := 0; acc := 0; total_value := 0;
    FOR pc IN SELECT gp.*, w.calc_kg, w.weight_kg FROM erp.grn_piece gp JOIN erp.grn_piece_weights(l.id) w ON w.piece_id = gp.id
               WHERE gp.grn_line_id = l.id ORDER BY gp.seq LOOP
      i := i + 1;
      share := CASE WHEN l.rate IS NULL THEN NULL
                    WHEN lot_value IS NOT NULL THEN CASE WHEN i < n THEN round(lot_value * pc.weight_kg / (SELECT actual_weight_kg FROM erp.grn_line WHERE id = l.id), 2) ELSE lot_value - acc END
                    ELSE erp.stock_value(l.rate_basis, l.rate, pc.pieces, pc.length_mm, pc.weight_kg) END;
      acc := acc + coalesce(share, 0);
      UPDATE erp.bar_number SET status = 'stock' WHERE number = pc.bar_number;
      INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, section, length_status, weight_kg, calc_weight_kg,
                                   rate, rate_basis, value, heat_no, mtc_pending, source, grn_line_id, grn_piece_id, received_on, created_by)
      VALUES (g.company_id, l.product_id, pc.bar_number, pc.pieces, pc.length_mm, pc.width_mm, pc.section,
              CASE WHEN pc.length_mm IS NULL THEN NULL ELSE 'measured' END,   -- Q03 (owner, 13 Nov 2026): measured at receipt
              pc.weight_kg, pc.calc_kg, l.rate, l.rate_basis, share, coalesce(pc.heat_no, l.heat_no),
              (SELECT mtc_required FROM erp.grn_line WHERE id = l.id), 'grn', l.id, pc.id, p_on, p_user)
      RETURNING id INTO pid;
      INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, grn_id, recorded_by)
      VALUES (pid, 'receipt', p_on, pc.pieces, pc.weight_kg, l.location, pc.rack_id, p_grn, p_user);
      total_value := total_value + coalesce(share, 0);
    END LOOP;
    UPDATE erp.grn_line SET value = CASE WHEN l.rate IS NULL THEN NULL ELSE total_value END WHERE id = l.id;
  END LOOP;
  PERFORM set_config('erp.grn_posting', 'on', true);
  UPDATE erp.purchase_order_line pol SET received_qty = pol.received_qty + x.qty
    FROM (SELECT po_line_id, sum(received_qty) AS qty FROM erp.grn_line WHERE grn_id = p_grn AND po_line_id IS NOT NULL GROUP BY po_line_id) x
   WHERE pol.id = x.po_line_id;
  UPDATE erp.purchase_order po SET status = CASE WHEN NOT EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = po.id AND received_qty + closed_qty < quantity) THEN 'received' ELSE 'partially_received' END
   WHERE po.id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = p_grn)
     AND po.status IN ('confirmed', 'sent', 'partially_received');
  PERFORM set_config('erp.grn_posting', '', true);
END $$;

-- N04: when a draft order with goods received is confirmed, its pending stock values fill in and its receipt status
-- follows what has been received — in the same transaction, whoever confirms it.
CREATE FUNCTION po_confirmed_after_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record; pc record; acc numeric; n integer; i integer; share numeric; total numeric; lot numeric;
BEGIN
  IF NOT (OLD.status = 'draft' AND NEW.status = 'confirmed') THEN RETURN NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = NEW.id AND received_qty > 0) THEN RETURN NULL; END IF;
  FOR l IN SELECT gl.id, gl.grn_id, gl.actual_weight_kg, pol.rate, pol.rate_basis
             FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id JOIN erp.grn g ON g.id = gl.grn_id
            WHERE pol.po_id = NEW.id AND g.status = 'posted' AND gl.rate IS NULL AND pol.rate IS NOT NULL ORDER BY gl.id LOOP
    PERFORM set_config('erp.rate_fill', l.grn_id::text, true);
    lot := CASE WHEN l.rate_basis = 'per_lot' THEN erp.grn_lot_value(l.id, l.rate) END;
    n := (SELECT count(*) FROM erp.stock_piece WHERE grn_line_id = l.id); i := 0; acc := 0; total := 0;
    FOR pc IN SELECT * FROM erp.stock_piece WHERE grn_line_id = l.id ORDER BY id LOOP
      i := i + 1;
      share := CASE WHEN l.rate_basis = 'per_lot' THEN CASE WHEN i < n THEN round(lot * pc.weight_kg / l.actual_weight_kg, 2) ELSE lot - acc END
                    ELSE erp.stock_value(l.rate_basis, l.rate, pc.pieces, pc.length_mm, pc.weight_kg) END;
      acc := acc + coalesce(share, 0);
      UPDATE erp.stock_piece SET rate = l.rate, rate_basis = l.rate_basis, value = share WHERE id = pc.id;
      total := total + coalesce(share, 0);
    END LOOP;
    UPDATE erp.grn_line SET rate = l.rate, rate_basis = l.rate_basis, value = total WHERE id = l.id;
    PERFORM set_config('erp.rate_fill', '', true);
  END LOOP;
  PERFORM set_config('erp.grn_posting', 'on', true);
  UPDATE erp.purchase_order po SET status = CASE WHEN NOT EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = po.id AND received_qty + closed_qty < quantity) THEN 'received' ELSE 'partially_received' END
   WHERE po.id = NEW.id;
  PERFORM set_config('erp.grn_posting', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER po_confirmed_after_receipt AFTER UPDATE OF status ON purchase_order FOR EACH ROW EXECUTE FUNCTION po_confirmed_after_receipt();

-- Opening stock: the approved batch's pieces and their movements (N11). Each row gets its bar number in the same
-- format, on the day the batch was entered or imported; its value waits for the value part ("Rate pending").
CREATE FUNCTION opening_write_stock(p_batch bigint, p_user bigint, p_on date) RETURNS void LANGUAGE plpgsql AS $$
DECLARE l record; pid bigint; b erp.opening_stock_batch; n text;
BEGIN
  SELECT * INTO b FROM erp.opening_stock_batch WHERE id = p_batch;
  IF NOT erp.po_marked('opening_approve', p_batch) THEN RAISE EXCEPTION 'Opening stock is written only while it is approved' USING ERRCODE = 'restrict_violation'; END IF;
  FOR l IN SELECT * FROM erp.opening_stock_line WHERE batch_id = p_batch ORDER BY line_no LOOP
    n := erp.issue_bar_number((b.created_at AT TIME ZONE 'Asia/Kolkata')::date, p_user, NULL, p_batch);
    UPDATE erp.bar_number SET status = 'stock' WHERE number = n;
    INSERT INTO erp.stock_piece (company_id, product_id, number, pieces, length_mm, width_mm, length_status, weight_kg, calc_weight_kg,
                                 rate, rate_basis, value, heat_no, mtc_ref, mtc_pending, old_marking, source, opening_line_id, received_on, created_by)
    VALUES (b.company_id, l.product_id, n, l.pieces, l.length_mm, l.width_mm, CASE WHEN l.length_mm IS NULL THEN NULL ELSE 'measured' END,
            l.weight_kg, erp.piece_calc_weight_kg(l.product_id, l.pieces, l.length_mm, l.width_mm),
            NULL, NULL, NULL, l.heat_no, l.mtc_ref, l.mtc_required, l.old_marking, 'opening', l.id, p_on, p_user)
    RETURNING id INTO pid;
    INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, opening_batch_id, recorded_by)
    VALUES (pid, 'opening', p_on, l.pieces, l.weight_kg, l.location, l.rack_id, p_batch, p_user);
  END LOOP;
END $$;

-- The value part of opening stock (owner, 13 Nov 2026): each piece valued at its approved rate per kg — the row's own
-- rate when one was entered (owner, 18 Nov 2026), otherwise its item's.
CREATE FUNCTION opening_line_rate(p_line bigint) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT lr.rate FROM erp.opening_stock_line_rate lr WHERE lr.line_id = l.id),
                  (SELECT r.rate FROM erp.opening_stock_rate r WHERE r.batch_id = l.batch_id AND r.product_id = l.product_id))
    FROM erp.opening_stock_line l WHERE l.id = p_line
$$;
CREATE FUNCTION opening_write_value(p_batch bigint) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT erp.po_marked('opening_value', p_batch) THEN RAISE EXCEPTION 'Opening stock is valued only while its value is approved' USING ERRCODE = 'restrict_violation'; END IF;
  UPDATE erp.stock_piece sp SET rate = x.rate, rate_basis = 'per_kg', value = round(sp.weight_kg * x.rate, 2)
    FROM (SELECT l.id, erp.opening_line_rate(l.id) AS rate FROM erp.opening_stock_line l WHERE l.batch_id = p_batch) x
   WHERE sp.opening_line_id = x.id AND sp.value IS NULL AND x.rate IS NOT NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 9. The order guards (015, 017) allow exactly what a GRN does to an order (O09, N04), and closing the balance of
--    one order line when less arrived (owner, 13 Nov 2026)
-- -----------------------------------------------------------------------------
-- N05 / O12 per line: Purchase or an Owner closes what is still to come on one line, with a reason, choosing to send it
-- back to the requisition ('return') or to close it ('close'). The line is then no longer open for receipt.
ALTER TABLE purchase_order_line
  ADD COLUMN closed_qty    numeric(14,3) NOT NULL DEFAULT 0 CONSTRAINT purchase_order_line_closed_check CHECK (closed_qty >= 0),
  ADD COLUMN close_choice  text CONSTRAINT purchase_order_line_close_choice_check CHECK (close_choice IN ('return', 'close')),
  ADD COLUMN close_reason  text CONSTRAINT purchase_order_line_close_reason_length CHECK (length(close_reason) <= 300),
  ADD COLUMN closed_by     bigint REFERENCES app_user,
  ADD COLUMN closed_at     timestamptz,
  ADD CONSTRAINT purchase_order_line_closed CHECK ((closed_at IS NULL) = (close_choice IS NULL) AND (closed_at IS NULL) = (closed_by IS NULL)
                                                   AND (closed_at IS NULL OR btrim(coalesce(close_reason, '')) <> '')
                                                   AND (closed_at IS NOT NULL OR closed_qty = 0));

CREATE OR REPLACE FUNCTION purchase_order_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prob text;
  problems text[];
  t record;
  lim numeric;
  ours char(2);
  theirs char(2);
  approving boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM erp.require_actor('purchase.order.create', 'make a purchase order');
    IF NEW.status <> 'draft' OR NEW.number IS NOT NULL OR NEW.approval <> 'not_needed' OR NEW.revision <> 0 OR NEW.draft_number IS NOT NULL THEN
      RAISE EXCEPTION 'A purchase order starts as a draft; it gets its number when it is confirmed (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
  ELSE
    -- 3b1 (O09): a GRN sets the receipt status of the orders it receives against, whoever posts it (Stores too).
    IF erp.grn_posting() AND NEW.status IN ('partially_received', 'received')
       AND (to_jsonb(NEW) - 'status' - 'row_version') = (to_jsonb(OLD) - 'status' - 'row_version')
       AND OLD.status IN ('confirmed', 'sent', 'partially_received') THEN
      RETURN NEW;
    END IF;
    -- Closing the last open line's balance makes a partly received order Received (owner, 13 Nov 2026).
    IF erp.po_marked('po_line_close', OLD.id) AND OLD.status = 'partially_received' AND NEW.status = 'received'
       AND (to_jsonb(NEW) - 'status' - 'row_version') = (to_jsonb(OLD) - 'status' - 'row_version') THEN
      PERFORM erp.require_actor('purchase.order.create', 'close the balance of an order line');
      RETURN NEW;
    END IF;
    approving := OLD.approval = 'pending' AND NEW.approval = 'approved' AND NEW.revision = OLD.revision AND NEW.status = OLD.status;
    IF approving THEN
      PERFORM erp.require_actor('purchase.order.approve', 'approve a purchase order above the value limit');
      IF (to_jsonb(NEW) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version')
         IS DISTINCT FROM (to_jsonb(OLD) - 'approval' - 'approved_by' - 'approved_at' - 'approval_note' - 'row_version') THEN
        RAISE EXCEPTION 'An approval changes nothing else on the order' USING ERRCODE = 'restrict_violation';
      END IF;
    ELSE
      -- 3b1 (N04): posting a GRN against a draft order confirms it, whoever posts it; the GRN's own approvals apply.
      IF NOT erp.po_marked('grn_confirm', OLD.id) THEN
        PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
      END IF;
      -- 2r1 (owner, 12 Nov 2026): an Owner who confirms or revises an order above the limit approves it in the
      -- same step; nobody else does (O04).
      IF NEW.approval = 'approved' AND OLD.approval <> 'approved' AND NOT erp.po_owner_confirms(NEW, OLD) THEN
        RAISE EXCEPTION 'Only an Owner''s approval of a pending order makes it approved (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF OLD.status IN ('cancelled', 'short_closed', 'closed') AND (to_jsonb(NEW) - 'row_version') IS DISTINCT FROM (to_jsonb(OLD) - 'row_version') THEN
      RAISE EXCEPTION 'A % order never changes', replace(OLD.status, '_', '-') USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
      RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.company_id, NEW.created_by, NEW.created_at, NEW.repeat_of) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at, OLD.repeat_of)
       OR (OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id, NEW.po_date, NEW.confirmed_by, NEW.confirmed_at)
                                      IS DISTINCT FROM (OLD.number, OLD.document_number_id, OLD.po_date, OLD.confirmed_by, OLD.confirmed_at)) THEN
      RAISE EXCEPTION 'A purchase order''s number, date and maker never change (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- 2r1: a draft already sent to its vendor keeps that vendor (its DPO reference went to them).
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND OLD.status = 'draft' AND OLD.draft_number IS NOT NULL THEN
      RAISE EXCEPTION 'This draft (%) was already sent to its vendor: the vendor cannot be changed — cancel it and raise a new order', OLD.draft_number
        USING ERRCODE = 'restrict_violation';
    END IF;
    -- 2r1: the draft reference is given once, at the first draft send, and never changes or goes.
    IF (NEW.draft_number, NEW.draft_document_number_id) IS DISTINCT FROM (OLD.draft_number, OLD.draft_document_number_id)
       AND (OLD.draft_number IS NOT NULL OR OLD.status <> 'draft' OR NEW.draft_number IS NULL) THEN
      RAISE EXCEPTION 'A draft reference (DPO) is given once, to a draft, and never changes (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.draft_rate_wording IS DISTINCT FROM OLD.draft_rate_wording AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'The wording of the draft''s rate column changes only while the order is a draft' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id AND OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'The vendor cannot be changed once the order is confirmed — cancel it and raise a new order (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- What the order says (delivery, terms, revision) changes only in a draft or in its revision (O13).
    IF (NEW.delivery_date, NEW.delivery_late_reason, NEW.payment_days, NEW.freight_terms, NEW.mtc_required, NEW.note, NEW.revision, NEW.revision_reason)
       IS DISTINCT FROM (OLD.delivery_date, OLD.delivery_late_reason, OLD.payment_days, OLD.freight_terms, OLD.mtc_required, OLD.note, OLD.revision, OLD.revision_reason)
       AND OLD.status <> 'draft' AND NOT erp.po_marked('po_revision', OLD.id) THEN
      RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.revision <> OLD.revision THEN
      IF NEW.revision <> OLD.revision + 1 OR OLD.status NOT IN ('confirmed', 'sent', 'partially_received') THEN
        RAISE EXCEPTION 'Only a confirmed, sent or partly received order is revised, one revision at a time (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM erp.purchase_order_revision WHERE po_id = OLD.id AND revision = OLD.revision) THEN
        RAISE EXCEPTION 'A revision keeps the earlier version first (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    -- Status steps (O09, O11, O12). Receipt statuses only ever by a GRN.
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NEW.status IN ('partially_received', 'received') AND NOT erp.grn_posting() THEN
        RAISE EXCEPTION 'Receipt statuses are set only by a GRN, never by hand (O09)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT ((OLD.status = 'draft' AND NEW.status IN ('confirmed', 'cancelled'))
           OR (OLD.status = 'confirmed' AND NEW.status IN ('sent', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'sent' AND NEW.status IN ('confirmed', 'cancelled', 'partially_received', 'received'))
           OR (OLD.status = 'partially_received' AND NEW.status IN ('received', 'short_closed'))) THEN
        RAISE EXCEPTION 'A % purchase order cannot become %', replace(OLD.status, '_', ' '), replace(NEW.status, '_', ' ') USING ERRCODE = 'restrict_violation';
      END IF;
      IF OLD.status = 'sent' AND NEW.status = 'confirmed' AND NEW.revision = OLD.revision THEN
        RAISE EXCEPTION 'A sent order goes back to Confirmed only when it is revised (O13)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'sent' AND NEW.approval = 'pending' THEN
        RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'cancelled' AND EXISTS (SELECT 1 FROM erp.purchase_order_line WHERE po_id = OLD.id AND received_qty > 0) THEN
        RAISE EXCEPTION 'Something has already been received against this order: it cannot be cancelled (O11)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status = 'confirmed' AND OLD.status = 'draft' THEN
        IF NEW.number IS NULL THEN
          RAISE EXCEPTION 'A confirmed order has its number' USING ERRCODE = 'restrict_violation';
        END IF;
        problems := erp.po_confirm_problems(NEW.id);
        -- The vendor and dates of NEW (this row) are what the checks must see.
        IF NEW.vendor_id IS DISTINCT FROM OLD.vendor_id OR NEW.po_date IS DISTINCT FROM OLD.po_date OR NEW.delivery_date IS DISTINCT FROM OLD.delivery_date
           OR NEW.delivery_late_reason IS DISTINCT FROM OLD.delivery_late_reason THEN
          RAISE EXCEPTION 'Save the order before confirming it' USING ERRCODE = 'restrict_violation';
        END IF;
        IF cardinality(problems) > 0 THEN
          RAISE EXCEPTION 'The order cannot be confirmed yet: %', array_to_string(problems, ' ') USING ERRCODE = 'restrict_violation';
        END IF;
        SELECT * INTO t FROM erp.po_totals(NEW.id);
        SELECT po_approval_limit INTO lim FROM erp.purchase_settings WHERE company_id = NEW.company_id;
        IF t.grand_total > lim AND NEW.approval <> 'pending' AND NOT (NEW.approval = 'approved' AND erp.po_owner_confirms(NEW, OLD)) THEN
          RAISE EXCEPTION 'This order is above the Owner''s limit: it needs an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
        IF t.grand_total <= lim AND NEW.approval <> 'not_needed' THEN
          RAISE EXCEPTION 'This order is within the limit and needs no approval (O04)' USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
    IF NEW.approval = 'pending' AND OLD.approval <> 'pending' AND NOT (OLD.status = 'draft' AND NEW.status = 'confirmed') AND NEW.revision = OLD.revision THEN
      RAISE EXCEPTION 'An order waits for approval only when it is confirmed or revised (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.sent_at, NEW.sent_by, NEW.sent_via) IS DISTINCT FROM (OLD.sent_at, OLD.sent_by, OLD.sent_via) AND NEW.sent_at IS NOT NULL AND NEW.approval = 'pending' THEN
      RAISE EXCEPTION 'This order waits for an Owner''s approval before it can be sent (O04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.short_close_choice IS DISTINCT FROM OLD.short_close_choice AND NEW.status <> 'short_closed' THEN
      RAISE EXCEPTION 'The short-close choice is made when the order is short-closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- The vendor: usable for a new order (V05, V06, V09, O03) whenever it is chosen; the GST split from its state (O05).
  IF TG_OP = 'INSERT' OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id THEN
    prob := erp.vendor_po_problem(NEW.vendor_id);
    IF prob IS NOT NULL THEN RAISE EXCEPTION '%', prob USING ERRCODE = 'restrict_violation'; END IF;
  END IF;
  SELECT state_code INTO ours FROM erp.company WHERE id = NEW.company_id;
  SELECT state_code INTO theirs FROM erp.vendor WHERE id = NEW.vendor_id;
  NEW.inter_state := ours IS DISTINCT FROM theirs;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION purchase_order_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o erp.purchase_order;
  row_ erp.purchase_order_line := coalesce(NEW, OLD);
  rl record;
  others jsonb;
BEGIN
  SELECT * INTO o FROM erp.purchase_order WHERE id = row_.po_id;
  IF TG_OP = 'UPDATE' AND NEW.po_id IS DISTINCT FROM OLD.po_id THEN
    RAISE EXCEPTION 'A line stays on its order' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    others := to_jsonb(NEW) - 'received_qty' - 'returned_qty' - 'closed_qty' - 'close_choice' - 'close_reason' - 'closed_by' - 'closed_at' - 'row_version';
    IF NEW.received_qty IS DISTINCT FROM OLD.received_qty AND NOT erp.grn_posting() THEN
      RAISE EXCEPTION 'Received quantities are set only by a GRN (O09)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty AND NOT (erp.po_marked('po_short_close', o.id) OR erp.po_marked('po_line_close', o.id)) THEN
      RAISE EXCEPTION 'A balance goes back to the requisition only when the order is short-closed, or the balance of its line is closed (O12)' USING ERRCODE = 'restrict_violation';
    END IF;
    -- Codex (16 Nov 2026): a line whose balance was closed keeps the choice made for it (back to the requisition, or
    -- closed); short-closing the whole order later never changes it.
    IF OLD.closed_at IS NOT NULL AND NEW.returned_qty IS DISTINCT FROM OLD.returned_qty THEN
      RAISE EXCEPTION 'The balance of this line was already closed (%): it stays as it was decided (O12)',
        CASE OLD.close_choice WHEN 'return' THEN 'back to the requisition' ELSE 'closed' END USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.closed_qty, NEW.close_choice, NEW.close_reason, NEW.closed_by, NEW.closed_at)
       IS DISTINCT FROM (OLD.closed_qty, OLD.close_choice, OLD.close_reason, OLD.closed_by, OLD.closed_at) THEN
      IF NOT erp.po_marked('po_line_close', o.id) OR OLD.closed_at IS NOT NULL THEN
        RAISE EXCEPTION 'The balance of an order line is closed once, by closing it, with a reason' USING ERRCODE = 'restrict_violation';
      END IF;
      IF o.status NOT IN ('partially_received', 'received') OR NEW.closed_qty <> greatest(OLD.quantity - OLD.received_qty, 0) THEN
        RAISE EXCEPTION 'Only the balance still to come on a partly received order is closed' USING ERRCODE = 'restrict_violation';
      END IF;
    END IF;
    IF others = to_jsonb(OLD) - 'received_qty' - 'returned_qty' - 'closed_qty' - 'close_choice' - 'close_reason' - 'closed_by' - 'closed_at' - 'row_version' THEN
      IF NEW.returned_qty IS DISTINCT FROM OLD.returned_qty OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
        PERFORM erp.require_actor('purchase.order.create', 'short-close a purchase order');
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  IF NOT erp.po_marked('grn_confirm', o.id) THEN   -- 3b1 (N04): the GST refreshed when a GRN confirms the draft
    PERFORM erp.require_actor('purchase.order.create', 'change a purchase order');
  END IF;
  IF NOT (o.status = 'draft' OR (erp.po_marked('po_revision', o.id) AND o.status IN ('confirmed', 'sent', 'partially_received'))) THEN
    RAISE EXCEPTION 'A confirmed order changes only by a revision, with a reason (O13)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.received_qty > 0 THEN
      RAISE EXCEPTION 'Line % has goods received against it: it stays on the order (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.received_qty > 0 AND (NEW.product_id, NEW.unit, NEW.requisition_line_id) IS DISTINCT FROM (OLD.product_id, OLD.unit, OLD.requisition_line_id) THEN
    RAISE EXCEPTION 'Line % has goods received against it: its product and unit stay (O13)', OLD.line_no USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.quantity < NEW.received_qty AND (TG_OP = 'INSERT' OR NEW.quantity IS DISTINCT FROM OLD.quantity) THEN
    RAISE EXCEPTION 'Line %: the quantity cannot be less than what has already been received (%)', NEW.line_no, trim_scale(NEW.received_qty) USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.received_qty <> 0 OR NEW.returned_qty <> 0 THEN
      RAISE EXCEPTION 'A new line has nothing received' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    IF NOT EXISTS (SELECT 1 FROM erp.product WHERE id = NEW.product_id AND is_active) THEN
      RAISE EXCEPTION 'Product % is deactivated: pick an active product (P12)', erp.product_label(NEW.product_id) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.hsn_id IS DISTINCT FROM (SELECT hsn_id FROM erp.product WHERE id = NEW.product_id) AND (TG_OP = 'INSERT' OR NEW.hsn_id IS DISTINCT FROM OLD.hsn_id OR NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    RAISE EXCEPTION 'A line''s HSN is its product''s HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.hsn_rate_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.hsn_rate WHERE id = NEW.hsn_rate_id AND hsn_id = NEW.hsn_id AND gst_rate = NEW.gst_rate) THEN
    RAISE EXCEPTION 'A line''s GST rate is a rate line of its own HSN (G05)' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.requisition_line_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.requisition_line_id IS DISTINCT FROM OLD.requisition_line_id
                                              OR NEW.product_id IS DISTINCT FROM OLD.product_id OR NEW.unit IS DISTINCT FROM OLD.unit) THEN
    SELECT l.product_id, l.unit, q.status, q.number INTO rl
      FROM erp.purchase_requisition_line l JOIN erp.purchase_requisition q ON q.id = l.requisition_id WHERE l.id = NEW.requisition_line_id;
    IF rl.status IS DISTINCT FROM 'submitted' THEN
      RAISE EXCEPTION 'Only a submitted requisition''s lines are ordered (R05)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF rl.product_id <> NEW.product_id OR rl.unit <> NEW.unit THEN
      RAISE EXCEPTION 'A line from requisition % keeps its product and unit (R05)', rl.number USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- -----------------------------------------------------------------------------
-- 10. Reviewed versions (013): posting and each approval say which version was reviewed
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION review_version(p_kind text, p_id bigint) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v text;
BEGIN
  CASE p_kind
  WHEN 'gst_ledger' THEN
    SELECT m.ledger_id || '.' || m.row_version INTO v FROM erp.tax_ledger_map m WHERE m.id = p_id;
  WHEN 'bank_account' THEN
    SELECT b.row_version || '.' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.vendor_bank_document d WHERE d.bank_account_id = b.id), '')
      INTO v FROM erp.vendor_bank_account b WHERE b.id = p_id;
  WHEN 'change_request' THEN
    SELECT cr.row_version || '.' || coalesce(CASE cr.entity
             WHEN 'customer' THEN (SELECT c.row_version FROM erp.customer c WHERE c.id = cr.entity_id)
             WHEN 'customer_site' THEN (SELECT s.row_version FROM erp.customer_site s WHERE s.id = cr.entity_id)
             WHEN 'vendor' THEN (SELECT x.row_version FROM erp.vendor x WHERE x.id = cr.entity_id)
             WHEN 'freight_contract' THEN (SELECT f.row_version FROM erp.freight_contract f WHERE f.id = cr.entity_id)
           END::text, '-')
      INTO v FROM erp.change_request cr WHERE cr.id = p_id;
  WHEN 'charge' THEN
    SELECT c.row_version::text INTO v FROM erp.charge c WHERE c.id = p_id;
  WHEN 'hsn_code' THEN
    SELECT md5(h.row_version || ':' || coalesce(
             (SELECT string_agg(r.id || '.' || r.row_version, ',' ORDER BY r.id) FROM erp.hsn_rate r WHERE r.hsn_id = h.id), ''))
      INTO v FROM erp.hsn_code h WHERE h.id = p_id;
  WHEN 'freight_contract' THEN
    SELECT f.row_version::text INTO v FROM erp.freight_contract f WHERE f.id = p_id;
  WHEN 'grade_equivalent' THEN
    SELECT e.row_version || '.' || ga.row_version || '.' || gb.row_version INTO v
      FROM erp.grade_equivalent e JOIN erp.grade ga ON ga.id = e.grade_a JOIN erp.grade gb ON gb.id = e.grade_b WHERE e.id = p_id;
  WHEN 'purchase_order' THEN
    -- Phase 3a (O03, O04): the order and every one of its lines, exactly as the screen showed them.
    SELECT md5(o.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id)
                                                   FROM erp.purchase_order_line l WHERE l.po_id = o.id), ''))
      INTO v FROM erp.purchase_order o WHERE o.id = p_id;
  WHEN 'grn' THEN
    -- Phase 3b1 (N01, Q05, O14, N03): the GRN, its lines, pieces and weighbridge photos, and the order lines it
    -- receives against, exactly as the screen showed them.
    SELECT md5(g.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id) FROM erp.grn_line l WHERE l.grn_id = g.id), '')
               || ':' || coalesce((SELECT string_agg(p.id || '.' || p.row_version, ',' ORDER BY p.id) FROM erp.grn_piece p JOIN erp.grn_line l ON l.id = p.grn_line_id WHERE l.grn_id = g.id), '')
               || ':' || coalesce((SELECT string_agg(d.id::text, ',' ORDER BY d.id) FROM erp.grn_document d WHERE d.grn_id = g.id), '')
               -- the whole of every linked order (header and all its lines): posting may confirm a draft order (N04)
               || ':' || coalesce((SELECT string_agg(o.id || '.' || erp.review_version('purchase_order', o.id), ',' ORDER BY o.id) FROM erp.purchase_order o
                                    WHERE o.id IN (SELECT pol.po_id FROM erp.grn_line gl JOIN erp.purchase_order_line pol ON pol.id = gl.po_line_id WHERE gl.grn_id = g.id)), ''))
      INTO v FROM erp.grn g WHERE g.id = p_id;
  WHEN 'opening_stock' THEN
    SELECT md5(b.row_version || ':' || coalesce((SELECT string_agg(l.id || '.' || l.row_version, ',' ORDER BY l.id) FROM erp.opening_stock_line l WHERE l.batch_id = b.id), '')
               || ':' || coalesce((SELECT string_agg(r.product_id || '=' || r.rate, ',' ORDER BY r.product_id) FROM erp.opening_stock_rate r WHERE r.batch_id = b.id), '')
               || ':' || coalesce((SELECT string_agg(lr.line_id || '=' || lr.rate, ',' ORDER BY lr.line_id) FROM erp.opening_stock_line_rate lr WHERE lr.batch_id = b.id), ''))
      INTO v FROM erp.opening_stock_batch b WHERE b.id = p_id;
  WHEN 'import_batch' THEN
    SELECT md5(b.row_version || ':' || coalesce((
             SELECT string_agg(x.t || '.' || x.id || '.' || x.v, ',' ORDER BY x.t, x.id) FROM (
               SELECT 'customer' AS t, c.id, c.row_version AS v FROM erp.customer c WHERE c.import_batch_id = b.id
               UNION ALL SELECT 'site', s.id, s.row_version FROM erp.customer_site s WHERE s.import_batch_id = b.id
               UNION ALL SELECT 'vendor', x.id, x.row_version FROM erp.vendor x WHERE x.import_batch_id = b.id
               UNION ALL SELECT 'address', a.id, a.row_version FROM erp.address a
                          WHERE a.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR a.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'contact', k.id, k.row_version FROM erp.contact k
                          WHERE k.customer_site_id IN (SELECT id FROM erp.customer_site WHERE import_batch_id = b.id)
                             OR k.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'customer_ledger', cl.id, cl.row_version FROM erp.customer_ledger cl
                          WHERE cl.customer_id IN (SELECT id FROM erp.customer WHERE import_batch_id = b.id)
               UNION ALL SELECT 'vendor_ledger', vl.ledger_id, vl.vendor_id FROM erp.vendor_ledger vl
                          WHERE vl.vendor_id IN (SELECT id FROM erp.vendor WHERE import_batch_id = b.id)
               UNION ALL SELECT 'ledger', l.id, l.row_version FROM erp.tally_ledger l WHERE l.import_batch_id = b.id
               UNION ALL SELECT 'hsn', h.id, h.row_version FROM erp.hsn_code h WHERE h.import_batch_id = b.id
               UNION ALL SELECT 'rate', r.id, r.row_version FROM erp.hsn_rate r
                          WHERE r.import_batch_id = b.id OR r.hsn_id IN (SELECT id FROM erp.hsn_code WHERE import_batch_id = b.id)
               UNION ALL SELECT 'charge', ch.id, ch.row_version FROM erp.charge ch WHERE ch.import_batch_id = b.id
               UNION ALL SELECT 'item', i.id, i.row_version FROM erp.tally_stock_item i WHERE i.import_batch_id = b.id
               UNION ALL SELECT 'grade', g.id, g.row_version FROM erp.grade g WHERE g.import_batch_id = b.id
               UNION ALL SELECT 'spelling:' || ga.alias_key, ga.grade_id, 0 FROM erp.grade_alias ga
                          WHERE ga.grade_id IN (SELECT id FROM erp.grade WHERE import_batch_id = b.id)
               UNION ALL SELECT 'product', p.id, p.row_version FROM erp.product p WHERE p.import_batch_id = b.id
               UNION ALL SELECT 'mill:' || ml.seq || ':' || ml.length_mm, ml.product_id, 0 FROM erp.product_mill_length ml
                          WHERE ml.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
               UNION ALL SELECT 'tally:' || pt.company_id || ':' || pt.stock_item_id, pt.product_id, 0 FROM erp.product_tally_item pt
                          WHERE pt.product_id IN (SELECT id FROM erp.product WHERE import_batch_id = b.id)
             ) x), ''))
      INTO v FROM erp.import_batch b WHERE b.id = p_id;
  ELSE
    RAISE EXCEPTION 'review_version: unknown kind %', p_kind;
  END CASE;
  RETURN v;
END $$;

CREATE OR REPLACE FUNCTION review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  k text;
  rid bigint := (n->>'id')::bigint;
BEGIN
  IF erp.actor_id() IS NULL THEN RETURN NEW; END IF;
  CASE TG_TABLE_NAME
  WHEN 'tax_ledger_map' THEN
    IF o->>'confirmed_at' IS NULL AND n->>'confirmed_at' IS NOT NULL THEN k := 'gst_ledger'; END IF;
  WHEN 'vendor_bank_account' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'bank_account'; END IF;
  WHEN 'change_request' THEN
    IF o->>'status' = 'pending' AND n->>'status' IN ('approved', 'rejected') THEN k := 'change_request'; END IF;
  WHEN 'charge' THEN
    IF (o->>'confirmed_at' IS NULL) <> (n->>'confirmed_at' IS NULL) THEN k := 'charge'; END IF;
  WHEN 'hsn_code' THEN
    IF o->>'status' = 'provisional' AND n->>'status' = 'verified' THEN k := 'hsn_code'; END IF;
  WHEN 'hsn_rate' THEN
    IF (o->>'approved_at' IS NULL AND n->>'approved_at' IS NOT NULL) OR (o->>'withdrawn_at' IS NULL AND n->>'withdrawn_at' IS NOT NULL) THEN
      k := 'hsn_code'; rid := (n->>'hsn_id')::bigint;
    END IF;
  WHEN 'freight_contract' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'freight_contract'; END IF;
  WHEN 'import_batch' THEN
    IF o->>'undone_at' IS NULL AND n->>'undone_at' IS NOT NULL THEN k := 'import_batch'; END IF;
  WHEN 'grade_equivalent' THEN
    IF o->>'status' IS DISTINCT FROM n->>'status' THEN k := 'grade_equivalent'; END IF;
  WHEN 'purchase_order' THEN
    -- Confirm (O03) and the Owner's approval of an order above the limit (O04).
    IF (o->>'status' = 'draft' AND n->>'status' = 'confirmed') OR (o->>'approval' = 'pending' AND n->>'approval' = 'approved') THEN
      k := 'purchase_order';
    END IF;
  WHEN 'grn' THEN
    -- Phase 3b1: posting (N01), the weight approval (Q05), accepting an over-receipt (O14), receiving without an order (N03),
    -- and taking a waiting GRN back to draft (it clears approvals: only on the version the person saw).
    IF (o->>'status' IN ('draft', 'waiting') AND n->>'status' = 'posted') OR (o->>'status' = 'waiting' AND n->>'status' = 'draft')
       OR (o->>'weight_approval' <> 'approved' AND n->>'weight_approval' = 'approved')
       OR (o->>'over_approval' <> 'approved' AND n->>'over_approval' = 'approved') OR (o->>'no_po_approved_at' IS NULL AND n->>'no_po_approved_at' IS NOT NULL) THEN
      k := 'grn';
    END IF;
  WHEN 'grn_line' THEN
    -- Q05: the Owner's review of a weight difference (Accepted / Claim from vendor) is given on the GRN reviewed.
    IF o->>'weight_review' = 'pending' AND n->>'weight_review' IN ('accepted', 'claim') THEN k := 'grn'; rid := (n->>'grn_id')::bigint; END IF;
  WHEN 'opening_stock_batch' THEN
    -- The physical part, then the value part (owner, 13 Nov 2026): each approved on the version reviewed.
    IF (o->>'status' = 'draft' AND n->>'status' = 'approved') OR (o->>'value_status' = 'pending' AND n->>'value_status' = 'approved') THEN k := 'opening_stock'; END IF;
  END CASE;
  IF k IS NOT NULL AND NOT erp.was_reviewed(k, rid) THEN
    RAISE EXCEPTION 'An approval must say which version was reviewed: open it again, review it, then approve.' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['grn', 'grn_line', 'grn_piece', 'opening_stock_batch', 'opening_stock_line'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON erp.%I FOR EACH ROW EXECUTE FUNCTION erp.bump_row_version()', 'zz_' || t || '_row_version', t);
  END LOOP;
END $$;
CREATE TRIGGER zz_grn_review_guard BEFORE UPDATE ON grn FOR EACH ROW EXECUTE FUNCTION review_guard();
CREATE TRIGGER zz_grn_line_review_guard BEFORE UPDATE ON grn_line FOR EACH ROW EXECUTE FUNCTION review_guard();
CREATE TRIGGER zz_opening_stock_batch_review_guard BEFORE UPDATE ON opening_stock_batch FOR EACH ROW EXECUTE FUNCTION review_guard();

-- -----------------------------------------------------------------------------
-- 11. Activity log and privileges
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('rack');
SELECT erp.enable_audit('grn');
SELECT erp.enable_audit('grn_line');
SELECT erp.enable_audit('grn_piece');
SELECT erp.enable_audit('grn_document', ARRAY['content']);   -- the photo itself never goes into the log
SELECT erp.enable_audit('opening_stock_batch');
SELECT erp.enable_audit('opening_stock_line');
SELECT erp.enable_audit('opening_stock_rate');
SELECT erp.enable_audit('opening_stock_line_rate');
SELECT erp.enable_audit('stock_piece');
SELECT erp.enable_audit('bar_number');

CREATE TRIGGER zz_opening_stock_rate_row_version BEFORE UPDATE ON opening_stock_rate FOR EACH ROW EXECUTE FUNCTION bump_row_version();
CREATE TRIGGER zz_opening_stock_line_rate_row_version BEFORE UPDATE ON opening_stock_line_rate FOR EACH ROW EXECUTE FUNCTION bump_row_version();

GRANT SELECT, INSERT, UPDATE ON rack, grn, grn_line, grn_piece, opening_stock_batch, opening_stock_line, opening_stock_rate, opening_stock_line_rate, stock_piece,
  bar_number, bar_number_day TO erp_app;
GRANT SELECT, INSERT ON grn_document, stock_movement TO erp_app;
GRANT DELETE ON grn_line, grn_piece, opening_stock_line, opening_stock_rate, opening_stock_line_rate TO erp_app;   -- rows of a draft only (guards); logged
GRANT SELECT ON stock_balance TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE rack_id_seq, grn_id_seq, grn_line_id_seq, grn_piece_id_seq, grn_document_id_seq, opening_stock_batch_id_seq,
  opening_stock_line_id_seq, stock_piece_id_seq, stock_movement_id_seq TO erp_app;

-- -----------------------------------------------------------------------------
-- 12. The demo lock also looks at racks (a real server never holds DEMO racks)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION demo_rows() RETURNS TABLE (kind text, name text) LANGUAGE sql STABLE AS $$
  SELECT 'customer', legal_name FROM erp.customer WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'plant', plant_name FROM erp.customer_site WHERE upper(plant_name) LIKE 'DEMO %'
  UNION ALL SELECT 'vendor', legal_name FROM erp.vendor WHERE upper(legal_name) LIKE 'DEMO %'
  UNION ALL SELECT 'product grade', code FROM erp.grade WHERE upper(code) LIKE 'DEMO %' OR upper(coalesce(description, '')) LIKE 'DEMO %'
  UNION ALL SELECT 'material', name FROM erp.material WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'HSN/SAC code', code || ' ' || description FROM erp.hsn_code WHERE upper(description) LIKE 'DEMO %'
  UNION ALL SELECT 'charge', name FROM erp.charge WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally ledger', name FROM erp.tally_ledger WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'Tally stock item', name FROM erp.tally_stock_item WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'rack', code || ' ' || name FROM erp.rack WHERE upper(name) LIKE 'DEMO %' OR upper(area) LIKE 'DEMO %'
$$;

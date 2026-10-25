-- =============================================================================
-- SUMAN STEELS ERP — Phase 2a2: the owner's answers of 25 Oct 2026 and a review fix
--
--   1. Review (Codex P2): the country is part of "the same overseas party".
--      Two overseas customers called "ABC Tools" in London (UK) and London
--      (Canada) are two parties. erp.unregistered_twin() now compares the
--      country too (the server and the import do the same).
--   2. Overseas (import) vendors, exactly like overseas customers: no GSTIN,
--      no PAN, a country other than India, GST state code 96, addresses abroad
--      with a country and a free postal code. Customs, Bill of Entry, IGST on
--      import and currency come in Phase 3 (open questions, not built).
--   3. An overseas customer may have delivery addresses in India ("Consignee
--      in India": an Indian state and a 6-digit PIN). Its billing addresses
--      stay abroad. The GST treatment of such supplies is a Phase 4 question
--      for the CA (not built).
--   4. International phone numbers (E.164, e.g. +971501234567) for contacts of
--      overseas customers and vendors; Indian contacts keep the 10-digit rule.
--   5. Vehicle types become an editable list (Lists screen), seeded with
--      407 tempo, Tata Ace, Pickup, Truck, Trailer, Container. Typed values
--      already recorded are mapped to the list by name; any other value is
--      added to the list under its own name, so nothing is lost.
--
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. Overseas vendors
-- -----------------------------------------------------------------------------
ALTER TABLE vendor
  ADD COLUMN is_overseas  boolean NOT NULL DEFAULT false,
  ADD COLUMN country_code char(2) REFERENCES country,
  DROP CONSTRAINT vendor_gstin_or_unregistered,
  DROP CONSTRAINT vendor_in_india,
  -- Exactly one of: a GSTIN, Unregistered, Overseas.
  ADD CONSTRAINT vendor_registration CHECK (num_nonnulls(gstin) + is_unregistered::int + is_overseas::int = 1),
  -- Overseas: no PAN, GST state code 96, a foreign country. Others: an Indian state, no country.
  ADD CONSTRAINT vendor_overseas CHECK (CASE WHEN is_overseas THEN pan IS NULL AND state_code = '96' AND country_code IS NOT NULL AND country_code <> 'IN'
                                             ELSE country_code IS NULL AND state_code <> '96' END);

-- A vendor's country never changes (like its GSTIN): add the vendor again and mark this one "Replaced by".
CREATE FUNCTION vendor_country_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF NEW.is_overseas IS DISTINCT FROM OLD.is_overseas OR NEW.country_code IS DISTINCT FROM OLD.country_code THEN
    RAISE EXCEPTION 'An overseas vendor''s country is not changed: add the vendor again and mark this one "Replaced by"'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER vendor_country_guard BEFORE UPDATE ON vendor FOR EACH ROW EXECUTE FUNCTION vendor_country_guard();

-- -----------------------------------------------------------------------------
-- 2. Addresses: an overseas party's addresses are abroad — except an overseas
--    customer's delivery address, which may be in India ("Consignee in India").
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION address_country_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE abroad boolean;
BEGIN
  IF NEW.customer_site_id IS NOT NULL THEN
    SELECT c.is_overseas INTO abroad FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = NEW.customer_site_id;
  ELSE
    SELECT v.is_overseas INTO abroad FROM erp.vendor v WHERE v.id = NEW.vendor_id;
  END IF;
  abroad := coalesce(abroad, false);
  IF NOT abroad AND NEW.country_code IS NOT NULL THEN
    RAISE EXCEPTION 'This address is in India: give its state and PIN code' USING ERRCODE = 'check_violation';
  END IF;
  IF abroad AND NEW.country_code IS NULL AND NOT (NEW.customer_site_id IS NOT NULL AND NEW.kind = 'delivery') THEN
    RAISE EXCEPTION '%', CASE WHEN NEW.customer_site_id IS NOT NULL
                              THEN 'An overseas customer''s billing address is abroad: choose its country (only a delivery address may be in India)'
                              ELSE 'An overseas vendor''s address is abroad: choose its country' END
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER address_country_guard ON address;
CREATE TRIGGER address_country_guard BEFORE INSERT OR UPDATE OF country_code, customer_site_id, vendor_id, kind ON address
  FOR EACH ROW EXECUTE FUNCTION address_country_guard();

-- -----------------------------------------------------------------------------
-- 3. The same unregistered or overseas party: name + state + country + city or PIN (review fix)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION unregistered_twin(p_kind text, p_id bigint) RETURNS text LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT o.code || ' ' || o.legal_name
    FROM customer me JOIN customer o
      ON o.id <> me.id AND o.gstin IS NULL AND o.state_code = me.state_code AND o.country_code IS NOT DISTINCT FROM me.country_code
     AND name_key(o.legal_name) = name_key(me.legal_name)
   WHERE p_kind = 'customer' AND me.id = p_id AND me.gstin IS NULL
     AND EXISTS (SELECT 1
                   FROM customer_site s1 JOIN address a1 ON a1.customer_site_id = s1.id,
                        customer_site s2 JOIN address a2 ON a2.customer_site_id = s2.id
                  WHERE s1.customer_id = me.id AND s2.customer_id = o.id
                    AND ((btrim(a1.city) <> '' AND lower(btrim(a1.city)) = lower(btrim(a2.city))) OR a1.pincode = a2.pincode))
  UNION ALL
  SELECT o.code || ' ' || o.legal_name
    FROM vendor me JOIN vendor o
      ON o.id <> me.id AND o.gstin IS NULL AND o.state_code = me.state_code AND o.country_code IS NOT DISTINCT FROM me.country_code
     AND name_key(o.legal_name) = name_key(me.legal_name)
   WHERE p_kind = 'vendor' AND me.id = p_id AND me.gstin IS NULL
     AND (EXISTS (SELECT 1 FROM address a1, address a2
                   WHERE a1.vendor_id = me.id AND a2.vendor_id = o.id
                     AND ((btrim(a1.city) <> '' AND lower(btrim(a1.city)) = lower(btrim(a2.city))) OR a1.pincode = a2.pincode))
          OR (NOT EXISTS (SELECT 1 FROM address WHERE vendor_id = me.id) AND NOT EXISTS (SELECT 1 FROM address WHERE vendor_id = o.id)))
  LIMIT 1
$$;

-- The guard's words name the country too.
CREATE OR REPLACE FUNCTION unregistered_twin_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE
  k text;
  i bigint;
  twin text;
BEGIN
  IF TG_TABLE_NAME = 'address' THEN
    IF NEW.vendor_id IS NOT NULL THEN
      k := 'vendor'; i := NEW.vendor_id;
    ELSE
      k := 'customer'; SELECT customer_id INTO i FROM customer_site WHERE id = NEW.customer_site_id;
    END IF;
  ELSE
    k := TG_TABLE_NAME; i := NEW.id;
  END IF;
  twin := unregistered_twin(k, i);
  IF twin IS NOT NULL THEN
    -- Our own RAISE (P0001): its words reach the person as they are.
    RAISE EXCEPTION 'This would make it the same party as %: an unregistered or overseas % with the same name, state and country in the same city or PIN.', twin, k;
  END IF;
  RETURN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Phone numbers: 10-digit Indian mobile, or E.164 (+ country code) for an overseas party's contact
-- -----------------------------------------------------------------------------
ALTER TABLE contact
  DROP CONSTRAINT contact_mobile_check,
  DROP CONSTRAINT contact_whatsapp_check,
  ADD CONSTRAINT contact_mobile_format CHECK (mobile ~ '^([6-9][0-9]{9}|\+[1-9][0-9]{6,14})$'),
  ADD CONSTRAINT contact_whatsapp_format CHECK (whatsapp ~ '^([6-9][0-9]{9}|\+[1-9][0-9]{6,14})$');

CREATE FUNCTION contact_phone_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
DECLARE abroad boolean;
BEGIN
  IF coalesce(left(NEW.mobile, 1), '') <> '+' AND coalesce(left(NEW.whatsapp, 1), '') <> '+' THEN RETURN NEW; END IF;
  IF NEW.customer_site_id IS NOT NULL THEN
    SELECT c.is_overseas INTO abroad FROM erp.customer_site s JOIN erp.customer c ON c.id = s.customer_id WHERE s.id = NEW.customer_site_id;
  ELSE
    SELECT v.is_overseas INTO abroad FROM erp.vendor v WHERE v.id = NEW.vendor_id;
  END IF;
  IF NOT coalesce(abroad, false) THEN
    RAISE EXCEPTION 'An international number (+ country code) is only for a contact of an overseas customer or vendor'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contact_phone_guard BEFORE INSERT OR UPDATE OF mobile, whatsapp, customer_site_id, vendor_id ON contact
  FOR EACH ROW EXECUTE FUNCTION contact_phone_guard();

-- -----------------------------------------------------------------------------
-- 5. Vehicle types: an editable list
-- -----------------------------------------------------------------------------
ALTER TABLE list_entry DROP CONSTRAINT list_entry_list_check,
  ADD CONSTRAINT list_entry_list_check CHECK (list IN ('customer_category', 'contact_designation', 'vendor_type', 'vehicle_type'));

INSERT INTO list_entry (list, name, sort_order) VALUES
  ('vehicle_type', '407 tempo', 1), ('vehicle_type', 'Tata Ace', 2), ('vehicle_type', 'Pickup', 3),
  ('vehicle_type', 'Truck', 4), ('vehicle_type', 'Trailer', 5), ('vehicle_type', 'Container', 6);
-- A value typed before 25 Oct 2026 that is not in the list is kept: it becomes an entry of its own.
INSERT INTO list_entry (list, name, sort_order)
SELECT 'vehicle_type', t.name, 6 + row_number() OVER (ORDER BY lower(t.name))
  FROM (SELECT DISTINCT ON (lower(btrim(vehicle_type))) btrim(vehicle_type) AS name FROM vendor_vehicle ORDER BY lower(btrim(vehicle_type))) t
 WHERE list_entry_id('vehicle_type', t.name) IS NULL;

ALTER TABLE vendor_vehicle ADD COLUMN vehicle_type_id bigint REFERENCES list_entry;
UPDATE vendor_vehicle SET vehicle_type_id = list_entry_id('vehicle_type', vehicle_type);
ALTER TABLE vendor_vehicle ALTER COLUMN vehicle_type_id SET NOT NULL;

CREATE OR REPLACE FUNCTION vendor_vehicle_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.vendor_id, NEW.vehicle_no, NEW.vehicle_type_id) IS DISTINCT FROM (OLD.vendor_id, OLD.vehicle_no, OLD.vehicle_type_id) THEN
    RAISE EXCEPTION 'A vehicle is not edited: deactivate it and add it again' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NOT OLD.is_active AND NEW.is_active THEN
    RAISE EXCEPTION 'A deactivated vehicle is added again as a new vehicle' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT erp.vendor_is_transporter(NEW.vendor_id) THEN
      RAISE EXCEPTION 'Vehicles are only for a vendor with the Transporter type' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM erp.list_entry_choice(NEW.vehicle_type_id, NULL, 'vehicle_type', 'vehicle type');
  END IF;
  RETURN NEW;
END $$;

ALTER TABLE vendor_vehicle DROP COLUMN vehicle_type;   -- its check goes with it

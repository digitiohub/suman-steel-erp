-- Phase 2a — review of 24 Oct 2026: editing must never make two masters of one
-- unregistered party. The server checks every rename, new plant and new address
-- (unregisteredTwinAfterChange() in server/src/parties/identity.ts); the database
-- repeats the check as a second line of defence.
--
--   Two unregistered parties of one kind are the same party when the name
--   (erp.name_key) and the state match and they share a city or a PIN (C04, V04);
--   two unregistered vendors with no address at all and the same name and state
--   are the same too. The check runs at the end of the transaction, after the
--   party and its addresses are all written.

SET search_path = erp, public;

CREATE FUNCTION unregistered_twin(p_kind text, p_id bigint) RETURNS text LANGUAGE sql STABLE SET search_path = erp, public AS $$
  SELECT o.code || ' ' || o.legal_name
    FROM customer me JOIN customer o
      ON o.id <> me.id AND o.gstin IS NULL AND o.state_code = me.state_code AND name_key(o.legal_name) = name_key(me.legal_name)
   WHERE p_kind = 'customer' AND me.id = p_id AND me.gstin IS NULL
     AND EXISTS (SELECT 1
                   FROM customer_site s1 JOIN address a1 ON a1.customer_site_id = s1.id,
                        customer_site s2 JOIN address a2 ON a2.customer_site_id = s2.id
                  WHERE s1.customer_id = me.id AND s2.customer_id = o.id
                    AND ((btrim(a1.city) <> '' AND lower(btrim(a1.city)) = lower(btrim(a2.city))) OR a1.pincode = a2.pincode))
  UNION ALL
  SELECT o.code || ' ' || o.legal_name
    FROM vendor me JOIN vendor o
      ON o.id <> me.id AND o.gstin IS NULL AND o.state_code = me.state_code AND name_key(o.legal_name) = name_key(me.legal_name)
   WHERE p_kind = 'vendor' AND me.id = p_id AND me.gstin IS NULL
     AND (EXISTS (SELECT 1 FROM address a1, address a2
                   WHERE a1.vendor_id = me.id AND a2.vendor_id = o.id
                     AND ((btrim(a1.city) <> '' AND lower(btrim(a1.city)) = lower(btrim(a2.city))) OR a1.pincode = a2.pincode))
          OR (NOT EXISTS (SELECT 1 FROM address WHERE vendor_id = me.id) AND NOT EXISTS (SELECT 1 FROM address WHERE vendor_id = o.id)))
  LIMIT 1
$$;

CREATE FUNCTION unregistered_twin_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = erp, public AS $$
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
    RAISE EXCEPTION 'This would make it the same party as %: an unregistered % with the same name and state in the same city or PIN.', twin, k;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER customer_unregistered_twin AFTER INSERT OR UPDATE OF legal_name, state_code, gstin ON customer
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION unregistered_twin_guard();
CREATE CONSTRAINT TRIGGER vendor_unregistered_twin AFTER INSERT OR UPDATE OF legal_name, state_code, gstin ON vendor
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION unregistered_twin_guard();
CREATE CONSTRAINT TRIGGER address_unregistered_twin AFTER INSERT OR UPDATE OF city, pincode, customer_site_id, vendor_id ON address
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION unregistered_twin_guard();

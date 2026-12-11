-- =============================================================================
-- 035 — Converting a bar to the product it really is (Phase 5b)
--
-- Rule: docs/blueprint/Operations.md SK07 case 2 — a bar entered as EN31 Ø50 is really Ø52: it is converted to EN31 Ø52
-- and the weight difference is recorded; any loss in the conversion is recorded as scrap. It is an adjustment like the
-- others: with a reason, up to the Owner's limit at once (the Owner hears), above it the Owner approves.
-- Changes to merged objects: stock_adjustment takes the kind 'convert' with the old and new product (every earlier row
-- still passes); stock_adjust_write converts the bar; stock_piece_guard lets the conversion change its product only.
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

ALTER TABLE stock_adjustment ADD COLUMN old_product_id bigint REFERENCES product, ADD COLUMN new_product_id bigint REFERENCES product;
ALTER TABLE stock_adjustment DROP CONSTRAINT stock_adjustment_kind_check, DROP CONSTRAINT stock_adjustment_change, DROP CONSTRAINT stock_adjustment_sign;
ALTER TABLE stock_adjustment
  ADD CONSTRAINT stock_adjustment_kind_check CHECK (kind IN ('write_off', 'loss', 'gain', 'correction', 'convert')),
  ADD CONSTRAINT stock_adjustment_change CHECK (weight_kg <> 0 OR pieces <> 0 OR new_length_mm IS NOT NULL OR kind = 'convert'),
  ADD CONSTRAINT stock_adjustment_sign CHECK ((kind IN ('write_off', 'loss') AND weight_kg <= 0 AND pieces <= 0) OR (kind = 'gain' AND weight_kg >= 0 AND pieces >= 0) OR kind = 'correction' OR (kind = 'convert' AND pieces = 0)),
  ADD CONSTRAINT stock_adjustment_convert CHECK ((kind = 'convert') = (new_product_id IS NOT NULL) AND (new_product_id IS NULL OR (old_product_id IS NOT NULL AND new_product_id <> old_product_id)));

CREATE OR REPLACE FUNCTION stock_adjust_write(p_adj bigint, p_user bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a erp.stock_adjustment; rack bigint;
BEGIN
  SELECT * INTO a FROM erp.stock_adjustment WHERE id = p_adj;
  IF a.kind = 'convert' THEN
    -- SK07: the bar becomes the product it really is; a loss in the conversion goes to scrap (RM05).
    PERFORM set_config('erp.stock_convert', p_adj::text, true);
    UPDATE erp.stock_piece SET product_id = a.new_product_id WHERE id = a.piece_id;
    PERFORM set_config('erp.stock_convert', '', true);
    IF a.weight_kg < 0 THEN
      INSERT INTO erp.scrap_movement (family, kg, on_date, note, recorded_by)
      VALUES (erp.scrap_family_of(a.new_product_id), -a.weight_kg, erp.today_ist(), format('Conversion of bar %s', (SELECT number FROM erp.stock_piece WHERE id = a.piece_id)), p_user);
    END IF;
  END IF;
  IF a.pieces = 0 AND a.weight_kg = 0 THEN RETURN; END IF;   -- a length correction alone moves no stock
  SELECT b.rack_id INTO rack FROM erp.stock_balance b WHERE b.piece_id = a.piece_id AND b.location = a.location;
  rack := coalesce(rack, (SELECT m.rack_id FROM erp.stock_movement m WHERE m.piece_id = a.piece_id ORDER BY m.id DESC LIMIT 1));
  PERFORM set_config('erp.stock_adjust', p_adj::text, true);
  INSERT INTO erp.stock_movement (piece_id, kind, on_date, pieces, weight_kg, location, rack_id, stock_adjustment_id, recorded_by)
  VALUES (a.piece_id, 'adjust', erp.today_ist(), a.pieces, a.weight_kg, a.location, rack, p_adj, p_user);
  PERFORM set_config('erp.stock_adjust', '', true);
END $$;

CREATE OR REPLACE FUNCTION stock_piece_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT ((NEW.source = 'grn' AND erp.po_marked('grn_post', (SELECT grn_id FROM erp.grn_line WHERE id = NEW.grn_line_id)))
         OR (NEW.source = 'opening' AND erp.po_marked('opening_approve', (SELECT batch_id FROM erp.opening_stock_line WHERE id = NEW.opening_line_id)))
         OR (NEW.source IN ('cut', 'remnant') AND erp.po_marked('cutting_weigh', NEW.cutting_job_id))) THEN
      RAISE EXCEPTION 'Stock pieces come only from a posted GRN, approved opening stock or a weighed cut' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.value IS NULL AND (erp.po_marked('rate_fill', (SELECT grn_id FROM erp.grn_line WHERE id = OLD.grn_line_id))
                            OR erp.po_marked('opening_value', (SELECT batch_id FROM erp.opening_stock_line WHERE id = OLD.opening_line_id)))
     AND (to_jsonb(NEW) - 'rate' - 'rate_basis' - 'value' - 'row_version' - 'bar_ref') = (to_jsonb(OLD) - 'rate' - 'rate_basis' - 'value' - 'row_version' - 'bar_ref') THEN
    RETURN NEW;
  END IF;
  IF coalesce(current_setting('erp.mtc_attach', true), '') <> ''
     AND (to_jsonb(NEW) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version' - 'bar_ref') = (to_jsonb(OLD) - 'mtc_pending' - 'mtc_ref' - 'heat_no' - 'row_version' - 'bar_ref')
     AND NOT NEW.mtc_pending AND (OLD.heat_no IS NULL OR erp.heat_key(OLD.heat_no) = erp.heat_key(NEW.heat_no))
     AND EXISTS (SELECT 1 FROM erp.mtc_document d WHERE d.id = nullif(current_setting('erp.mtc_attach', true), '')::bigint AND d.heat_key = erp.heat_key(NEW.heat_no)) THEN
    PERFORM erp.require_actor('mtc.attach', 'attach an MTC');
    RETURN NEW;
  END IF;
  -- SK07: a bar converted to the product it really is, by its posted adjustment.
  IF erp.po_marked('stock_convert', (SELECT a.id FROM erp.stock_adjustment a WHERE a.piece_id = OLD.id AND a.kind = 'convert' AND a.status = 'posted' AND a.new_product_id = NEW.product_id ORDER BY a.id DESC LIMIT 1))
     AND (to_jsonb(NEW) - 'product_id' - 'row_version' - 'bar_ref') = (to_jsonb(OLD) - 'product_id' - 'row_version' - 'bar_ref') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A stock piece''s record never changes: its movements say where it is and how much is left' USING ERRCODE = 'restrict_violation';
END $$;

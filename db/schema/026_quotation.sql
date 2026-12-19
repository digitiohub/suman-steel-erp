-- =============================================================================
-- 026 — The quotation (Phase 4a1)
--
-- Rules: docs/blueprint/Sales.md E01–E09, E11–E13, E15, S03 (light cut), S06; the owner's answers of 13, 24 and
-- 30 Nov 2026. E12 as the owner changed it on 12 Oct 2026: a low margin is never blocked, the Owners get an alert.
--   * Draft → Prepared (gets its number, E04) → Sent → Accepted or Lost. "Expired" is worked out from the validity
--     date every time it is read, never stored. A draft that is not wanted is cancelled, with a reason.
--   * a sent quotation never changes: a revision with a reason keeps the earlier version first (E06)
--   * a line is a grade, a shape and its sizes, not a product: a customer may ask for a size that is not in Products
--     yet. When the same size is in Products, the line finds it by itself and uses its HSN's GST rate and its cost.
--   * every figure of a line (rough size, kg, M&G per piece, amounts) is worked out here, by one function that the
--     screen's live preview asks too, so the screen and the saved quotation never differ
--   * figures are exact numeric; areas use 645.16 mm² to the square inch
-- No BEGIN/COMMIT here: the migration runner wraps the file in a transaction.
-- =============================================================================

SET search_path = erp, public;

-- -----------------------------------------------------------------------------
-- 1. The quotation and its lines
-- -----------------------------------------------------------------------------
CREATE TABLE quotation (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id          smallint NOT NULL REFERENCES company,
  number              text CONSTRAINT quotation_number_key UNIQUE,                  -- QT/26-27/0001, at first Prepared (E04)
  document_number_id  bigint REFERENCES document_number,
  revision            smallint NOT NULL DEFAULT 0 CONSTRAINT quotation_revision_check CHECK (revision >= 0),
  status              text NOT NULL DEFAULT 'draft' CONSTRAINT quotation_status_check CHECK (status IN ('draft', 'prepared', 'sent', 'accepted', 'lost', 'cancelled')),
  enquiry_id          bigint REFERENCES enquiry,
  customer_id         bigint REFERENCES customer,
  prospect_id         bigint REFERENCES prospect,
  salesperson_id      bigint NOT NULL REFERENCES app_user,
  quote_date          date NOT NULL DEFAULT today_ist(),
  valid_until         date NOT NULL,                                                -- E05: one place only
  inter_state         boolean,                                                      -- E09: NULL while the state is not known
  -- [PENDING CA-8] exports: zero-rated under LUT, or IGST paid and refunded. Until the CA answers: no GST on the figures.
  is_export           boolean NOT NULL DEFAULT false,
  allow_width_mm      numeric(6,2) CONSTRAINT quotation_allow_w_check CHECK (allow_width_mm BETWEEN 0 AND 100),
  allow_length_mm     numeric(6,2) CONSTRAINT quotation_allow_l_check CHECK (allow_length_mm BETWEEN 0 AND 100),
  allow_thick_mm      numeric(6,2) CONSTRAINT quotation_allow_t_check CHECK (allow_thick_mm BETWEEN 0 AND 100),
  payment_terms       text CONSTRAINT quotation_payment_check CHECK (length(payment_terms) <= 300),
  delivery_terms      text CONSTRAINT quotation_delivery_check CHECK (length(delivery_terms) <= 300),
  freight_terms       text CONSTRAINT quotation_freight_check CHECK (length(freight_terms) <= 300),
  other_terms         text CONSTRAINT quotation_other_check CHECK (length(other_terms) <= 1000),
  print_rough_size    boolean NOT NULL DEFAULT false,                               -- only when the customer asked for it
  internal_note       text CONSTRAINT quotation_note_check CHECK (length(internal_note) <= 1000),   -- never printed
  prepared_at         timestamptz,
  sent_at             timestamptz,
  sent_by             bigint REFERENCES app_user,
  sent_via            text CONSTRAINT quotation_sent_via_check CHECK (sent_via IN ('email', 'whatsapp', 'hand', 'other')),
  sent_to             text CONSTRAINT quotation_sent_to_check CHECK (length(sent_to) <= 200),
  -- E13: an Owner may let a confidential word through, with the reason. Cleared by any change.
  words_allowed_by    bigint REFERENCES app_user,
  words_allowed_reason text CONSTRAINT quotation_words_reason_check CHECK (length(words_allowed_reason) <= 500),
  accepted_on         date,
  accepted_by_name    text CONSTRAINT quotation_accepted_name_check CHECK (length(accepted_by_name) <= 200),
  customer_po_ref     text CONSTRAINT quotation_po_ref_check CHECK (length(customer_po_ref) <= 100),
  lost_reason_id      bigint REFERENCES list_entry,
  competitor_rate     numeric(14,2) CONSTRAINT quotation_competitor_check CHECK (competitor_rate > 0),
  status_reason       text CONSTRAINT quotation_status_reason_check CHECK (length(status_reason) <= 500),
  created_by          bigint NOT NULL REFERENCES app_user,
  created_at          timestamptz NOT NULL DEFAULT now(),
  row_version         bigint NOT NULL DEFAULT 1,
  CONSTRAINT quotation_one_party CHECK (num_nonnulls(customer_id, prospect_id) = 1),
  CONSTRAINT quotation_numbered CHECK ((status IN ('draft', 'cancelled')) = (number IS NULL) AND (number IS NULL) = (document_number_id IS NULL)),
  CONSTRAINT quotation_sent CHECK (status <> 'sent' OR (sent_at IS NOT NULL AND sent_by IS NOT NULL AND sent_via IS NOT NULL AND btrim(coalesce(sent_to, '')) <> '')),
  CONSTRAINT quotation_accepted CHECK ((status = 'accepted') = (accepted_on IS NOT NULL) AND (status <> 'accepted' OR btrim(coalesce(accepted_by_name, '')) <> '')),
  CONSTRAINT quotation_lost CHECK ((status = 'lost') = (lost_reason_id IS NOT NULL)),
  CONSTRAINT quotation_cancelled CHECK (status <> 'cancelled' OR btrim(coalesce(status_reason, '')) <> ''),
  CONSTRAINT quotation_words CHECK ((words_allowed_by IS NULL) = (btrim(coalesce(words_allowed_reason, '')) = ''))
);
CREATE INDEX quotation_customer_ix ON quotation (customer_id, id DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX quotation_prospect_ix ON quotation (prospect_id) WHERE prospect_id IS NOT NULL;
CREATE INDEX quotation_enquiry_ix ON quotation (enquiry_id) WHERE enquiry_id IS NOT NULL;
CREATE INDEX quotation_status_ix ON quotation (status, id DESC);

CREATE TABLE quotation_line (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quotation_id      bigint NOT NULL REFERENCES quotation,
  line_no           smallint NOT NULL CONSTRAINT quotation_line_no_check CHECK (line_no BETWEEN 1 AND 200),
  grade_id          bigint NOT NULL REFERENCES grade,
  shape_code        text NOT NULL REFERENCES shape,
  dims              jsonb NOT NULL,                       -- the size sold, in mm; the length too where the shape has one
  product_id        bigint REFERENCES product,            -- found by the database when the same size is in Products
  make              text CONSTRAINT quotation_line_make_check CHECK (length(make) <= 80),
  unit              text NOT NULL DEFAULT 'pcs' CONSTRAINT quotation_line_unit_check CHECK (unit IN ('kg', 'pcs', 'bar', 'm')),
  quantity          numeric(14,3) NOT NULL CONSTRAINT quotation_line_qty_check CHECK (quantity > 0),
  weight_typed      numeric(14,3) CONSTRAINT quotation_line_typed_check CHECK (weight_typed > 0),          -- S06
  weight_kg         numeric(14,3),
  piece_weight_kg   numeric(14,3),
  rate              numeric(14,2) CONSTRAINT quotation_line_rate_check CHECK (rate > 0),
  rate_basis        text NOT NULL DEFAULT 'per_kg' CONSTRAINT quotation_line_basis_check CHECK (rate_basis IN ('per_kg', 'per_piece', 'per_bar', 'per_metre')),  -- E08
  material_amount   numeric(14,2),
  mg                boolean NOT NULL DEFAULT false,       -- E15
  light_cut         boolean NOT NULL DEFAULT false,       -- S03: rough size = finish size, on purpose
  allow_width_mm    numeric(6,2) CONSTRAINT quotation_line_allow_w_check CHECK (allow_width_mm BETWEEN 0 AND 100),
  allow_length_mm   numeric(6,2) CONSTRAINT quotation_line_allow_l_check CHECK (allow_length_mm BETWEEN 0 AND 100),
  allow_thick_mm    numeric(6,2) CONSTRAINT quotation_line_allow_t_check CHECK (allow_thick_mm BETWEEN 0 AND 100),
  rough_dims        jsonb,
  mg_process_id     bigint REFERENCES mg_process,
  mg_basis          text,
  mg_face_rule      text,
  mg_rate           numeric(12,2) CONSTRAINT quotation_line_mg_rate_check CHECK (mg_rate > 0),
  mg_own_rate       boolean NOT NULL DEFAULT false,       -- "Own M&G rate": a bulk rate never replaces it
  mg_per_piece      numeric(14,2),
  mg_amount         numeric(14,2),
  cut_basis         text CONSTRAINT quotation_line_cut_basis_check CHECK (cut_basis IN ('per_cut', 'per_piece', 'lump_sum')),
  cut_rate          numeric(12,2) CONSTRAINT quotation_line_cut_rate_check CHECK (cut_rate > 0),
  cut_count         integer CONSTRAINT quotation_line_cut_count_check CHECK (cut_count BETWEEN 1 AND 100000),
  cut_amount        numeric(14,2),
  gst_rate          numeric(5,2),
  note              text CONSTRAINT quotation_line_note_check CHECK (length(note) <= 300),                  -- printed
  CONSTRAINT quotation_line_uq UNIQUE (quotation_id, line_no)
);

-- E06: each earlier version as the customer had it, with the reason for the change. Never changed, never removed.
CREATE TABLE quotation_revision (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  quotation_id  bigint NOT NULL REFERENCES quotation,
  revision      smallint NOT NULL,
  snapshot      jsonb NOT NULL,
  reason        text NOT NULL CONSTRAINT quotation_revision_reason_check CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  created_by    bigint REFERENCES app_user,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quotation_revision_uq UNIQUE (quotation_id, revision)
);

ALTER TABLE crm_activity ADD COLUMN quotation_id bigint REFERENCES quotation;
CREATE INDEX crm_activity_quotation_ix ON crm_activity (quotation_id) WHERE quotation_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Every figure of a line (S03, S06, E08, E09, E15)
-- -----------------------------------------------------------------------------
-- One machining or grinding rate as ₹ per piece: per piece as it is; per kg × the weight of one piece; per square
-- inch × the area of the FINISH size, on the faces the process counts. NULL while the face rule is not chosen.
CREATE FUNCTION mg_rate_per_piece(p_basis text, p_face text, p_rate numeric, p_dims jsonb, p_piece_kg numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT round(CASE p_basis
    WHEN 'per_piece' THEN p_rate
    WHEN 'per_kg' THEN p_rate * p_piece_kg
    WHEN 'per_sq_inch' THEN p_rate * CASE p_face WHEN 'top' THEN d.w * d.l WHEN 'top_bottom' THEN 2 * d.w * d.l
                                                 WHEN 'all_six' THEN 2 * (d.w * d.l + d.w * d.t + d.l * d.t) END / 645.16 END, 2)
    FROM (SELECT coalesce(p_dims->>'width', p_dims->>'side')::numeric AS w, coalesce(p_dims->>'thickness', p_dims->>'side')::numeric AS t, (p_dims->>'length')::numeric AS l) d
$$;

-- The line with everything worked out. Saving a line and the screen's live preview both ask this function.
CREATE FUNCTION quotation_line_fill(l erp.quotation_line, q erp.quotation) RETURNS erp.quotation_line LANGUAGE plpgsql STABLE AS $$
DECLARE
  s erp.shape; st erp.sales_settings; ct erp.customer_sales_terms; pr erp.mg_process; p erp.product;
  d jsonb; cut jsonb; len numeric; dens numeric; aw numeric; al numeric; th numeric;
BEGIN
  SELECT * INTO s FROM erp.shape WHERE code = l.shape_code;
  SELECT * INTO st FROM erp.sales_settings WHERE company_id = q.company_id;
  SELECT jsonb_object_agg(k, v::numeric) INTO d FROM jsonb_each_text(coalesce(l.dims, '{}')) x(k, v) WHERE btrim(coalesce(v, '')) <> '' AND k <> 'kgm';
  l.dims := coalesce(d, '{}');
  l.light_cut := l.light_cut AND l.mg;
  l.rough_dims := NULL;
  IF l.mg THEN
    SELECT * INTO ct FROM erp.customer_sales_terms WHERE customer_id = q.customer_id;
    -- QM-ALLOW: the line's own allowance, then the quotation's, the customer's, the company's.
    aw := CASE WHEN l.light_cut THEN 0 ELSE coalesce(l.allow_width_mm, q.allow_width_mm, ct.allow_width_mm, st.allow_width_mm) END;
    al := CASE WHEN l.light_cut THEN 0 ELSE coalesce(l.allow_length_mm, q.allow_length_mm, ct.allow_length_mm, st.allow_length_mm) END;
    th := CASE WHEN l.light_cut THEN 0 ELSE coalesce(l.allow_thick_mm, q.allow_thick_mm, ct.allow_thick_mm, st.allow_thick_mm) END;
    l.rough_dims := l.dims || jsonb_strip_nulls(jsonb_build_object('width', (l.dims->>'width')::numeric + aw, 'thickness', (l.dims->>'thickness')::numeric + th,
                                                                   'length', (l.dims->>'length')::numeric + al, 'side', (l.dims->>'side')::numeric + greatest(aw, th)));
  END IF;
  cut := coalesce(l.rough_dims, l.dims);                 -- the material is cut to the rough size
  len := (cut->>'length')::numeric;
  SELECT x.* INTO p FROM erp.product x
   WHERE x.grade_id = l.grade_id AND x.shape_code = l.shape_code AND x.is_active
     AND erp.product_dims(x) - 'kgm' = cut - s.piece_dims - CASE WHEN s.per = 'length' THEN 'length' ELSE '' END;
  l.product_id := p.id;
  SELECT coalesce(p.density, m.default_density) INTO dens FROM erp.grade g JOIN erp.material m ON m.code = g.material_code WHERE g.id = l.grade_id;
  l.piece_weight_kg := CASE WHEN l.shape_code IN ('CHANNEL', 'ANGLE', 'BEAM') THEN round(p.kg_per_m * len / 1000, 3)
                            ELSE erp.shape_weight_kg(l.shape_code, cut, len, dens) END;
  l.weight_kg := coalesce(l.weight_typed, round(CASE
      WHEN l.unit = 'kg' THEN l.quantity
      WHEN l.unit = 'm' AND s.per <> 'length' THEN NULL
      WHEN p.kg_per_m IS NOT NULL THEN p.kg_per_m * CASE l.unit WHEN 'm' THEN l.quantity ELSE len * l.quantity / 1000 END
      WHEN l.unit = 'm' THEN erp.shape_volume_mm3(l.shape_code, cut, 1000 * l.quantity) * dens / 1000000
      ELSE erp.shape_volume_mm3(l.shape_code, cut, len) * dens / 1000000 * l.quantity END, 3));
  IF l.weight_typed IS NOT NULL AND l.unit IN ('pcs', 'bar') THEN l.piece_weight_kg := round(l.weight_typed / l.quantity, 3); END IF;
  l.material_amount := erp.po_line_amount(l.rate_basis, l.unit, l.quantity, l.weight_kg, len, l.rate);

  IF l.mg THEN
    SELECT * INTO pr FROM erp.mg_process WHERE id = l.mg_process_id;
    l.mg_basis := pr.rate_basis;
    l.mg_face_rule := pr.face_rule;
    l.mg_rate := coalesce(l.mg_rate, (SELECT r.rate FROM erp.customer_mg_rate r WHERE r.customer_id = q.customer_id AND r.process_id = pr.id), pr.sell_rate);
    l.mg_per_piece := erp.mg_rate_per_piece(l.mg_basis, l.mg_face_rule, l.mg_rate, l.dims, l.piece_weight_kg);
    l.mg_amount := CASE WHEN l.unit IN ('pcs', 'bar') THEN round(l.mg_per_piece * l.quantity, 2) END;
  ELSE
    l.mg_process_id := NULL; l.mg_basis := NULL; l.mg_face_rule := NULL; l.mg_rate := NULL; l.mg_own_rate := false; l.mg_per_piece := NULL; l.mg_amount := NULL;
    l.allow_width_mm := NULL; l.allow_length_mm := NULL; l.allow_thick_mm := NULL;
  END IF;
  IF l.cut_basis IS NULL THEN l.cut_rate := NULL; END IF;
  IF l.cut_basis IS DISTINCT FROM 'per_cut' THEN l.cut_count := NULL; END IF;
  l.cut_amount := round(CASE l.cut_basis WHEN 'per_cut' THEN l.cut_rate * l.cut_count WHEN 'per_piece' THEN l.cut_rate * l.quantity WHEN 'lump_sum' THEN l.cut_rate END, 2);
  l.gst_rate := CASE WHEN q.is_export THEN 0 ELSE coalesce(erp.gst_rate_on(p.hsn_id, q.quote_date), st.gst_rate) END;
  RETURN l;
END $$;

-- What stops a worked-out line from being sent, in plain words, with the box it belongs to. NULL: nothing.
CREATE FUNCTION quotation_line_problem(l erp.quotation_line, q erp.quotation) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE s erp.shape; st erp.sales_settings; prob jsonb; pieces boolean := l.unit IN ('pcs', 'bar'); pr text;
BEGIN
  SELECT * INTO s FROM erp.shape WHERE code = l.shape_code;
  SELECT * INTO st FROM erp.sales_settings WHERE company_id = q.company_id;
  IF NOT EXISTS (SELECT 1 FROM erp.grade WHERE id = l.grade_id AND is_active) THEN
    RETURN jsonb_build_object('field', 'grade', 'message', 'Choose an active grade.');
  END IF;
  IF l.shape_code IN ('CHANNEL', 'ANGLE', 'BEAM') AND l.product_id IS NULL AND erp.size_problem(l.shape_code, l.dims - 'length' || '{"kgm": 1}') IS NULL THEN
    RETURN jsonb_build_object('field', 'dims', 'message', 'This section is not in Products yet: add it there once, with its weight per metre.');
  END IF;
  prob := erp.size_problem(l.shape_code, l.dims - CASE WHEN s.per = 'length' THEN 'length' ELSE '' END
                             || CASE WHEN 'kgm' = ANY (s.dims) THEN '{"kgm": 1}'::jsonb ELSE '{}'::jsonb END, pieces AND s.per = 'piece');
  IF prob IS NOT NULL THEN
    RETURN jsonb_build_object('field', 'dims.' || (prob->>'dim'), 'message', prob->>'message');
  END IF;
  IF s.per = 'length' AND pieces AND coalesce((l.dims->>'length')::numeric, 0) <= 0 THEN
    RETURN jsonb_build_object('field', 'dims.length', 'message', 'Enter the length in mm.');
  END IF;
  IF pieces AND l.quantity <> trunc(l.quantity) THEN RETURN jsonb_build_object('field', 'quantity', 'message', 'The quantity in pieces is a whole number.'); END IF;
  IF l.weight_kg IS NULL THEN RETURN jsonb_build_object('field', 'weightTyped', 'message', 'The weight cannot be worked out: type the kg.'); END IF;
  IF l.rate IS NULL THEN RETURN jsonb_build_object('field', 'rate', 'message', 'Enter the rate.'); END IF;
  IF l.material_amount IS NULL THEN
    RETURN jsonb_build_object('field', 'rateBasis', 'message', 'This rate basis does not fit the unit: per piece or bar needs a quantity in pieces; per metre needs a length.');
  END IF;
  IF l.mg THEN
    IF NOT l.shape_code = ANY (st.mg_shapes) THEN
      RETURN jsonb_build_object('field', 'mg', 'message', CASE WHEN l.shape_code IN ('CHANNEL', 'ANGLE', 'BEAM') THEN 'No machining on structural sections.'
                                                               ELSE 'No machining for a ' || lower(s.name) || '.' END);
    END IF;
    IF NOT pieces THEN RETURN jsonb_build_object('field', 'unit', 'message', 'Machining or grinding needs the quantity in pieces.'); END IF;
    IF l.mg_process_id IS NULL THEN RETURN jsonb_build_object('field', 'mgProcessId', 'message', 'Choose the machining or grinding process.'); END IF;
    SELECT name INTO pr FROM erp.mg_process WHERE id = l.mg_process_id;
    IF l.mg_basis = 'per_sq_inch' AND l.mg_face_rule IS NULL THEN
      RETURN jsonb_build_object('field', 'mgProcessId', 'message', format('Face rule not set for %s: an Owner chooses which faces count on the Sales settings page.', pr));
    END IF;
    IF l.mg_rate IS NULL THEN RETURN jsonb_build_object('field', 'mgRate', 'message', 'Enter the machining or grinding rate.'); END IF;
    IF NOT l.light_cut AND l.rough_dims = l.dims THEN
      RETURN jsonb_build_object('field', 'lightCut', 'message', 'The rough size is the same as the finish size: enter an allowance, or tick Light cut (S03).');
    END IF;
  END IF;
  IF l.cut_basis IS NOT NULL AND l.cut_amount IS NULL THEN
    RETURN jsonb_build_object('field', 'cutRate', 'message', CASE WHEN l.cut_rate IS NULL THEN 'Enter the cutting rate.' ELSE 'Enter the number of cuts.' END);
  END IF;
  RETURN NULL;
END $$;

-- E08, E09: GST on material + M&G + cutting, as one figure; the split only when the customer's state is known.
CREATE FUNCTION quotation_totals(p_lines erp.quotation_line[], p_inter boolean, OUT weight_kg numeric, OUT material numeric, OUT mg numeric, OUT cutting numeric,
                                 OUT sub_total numeric, OUT gst numeric, OUT cgst numeric, OUT sgst numeric, OUT igst numeric, OUT round_off numeric, OUT grand_total numeric)
LANGUAGE sql STABLE AS $$
  WITH x AS (
    SELECT coalesce(l.weight_kg, 0) AS kg, coalesce(l.material_amount, 0) AS m, coalesce(l.mg_amount, 0) AS g, coalesce(l.cut_amount, 0) AS c, t.cgst, t.sgst, t.igst
      FROM unnest(p_lines) l
     CROSS JOIN LATERAL erp.gst_split(coalesce(l.material_amount, 0) + coalesce(l.mg_amount, 0) + coalesce(l.cut_amount, 0), coalesce(l.gst_rate, 0), coalesce(p_inter, true)) t),
  s AS (SELECT coalesce(sum(kg), 0.000) AS kg, coalesce(sum(m), 0.00) AS m, coalesce(sum(g), 0.00) AS g, coalesce(sum(c), 0.00) AS c,
               coalesce(sum(cgst), 0.00) AS cg, coalesce(sum(sgst), 0.00) AS sg, coalesce(sum(igst), 0.00) AS ig FROM x)
  SELECT kg, m, g, c, m + g + c, cg + sg + ig, CASE WHEN p_inter IS NOT NULL THEN cg END, CASE WHEN p_inter IS NOT NULL THEN sg END, CASE WHEN p_inter IS NOT NULL THEN ig END,
         round(m + g + c + cg + sg + ig, 0) - (m + g + c + cg + sg + ig), round(m + g + c + cg + sg + ig, 0) FROM s
$$;

-- -----------------------------------------------------------------------------
-- 3. Cost and margin (E12). Cost figures: cost.view. Margins: margin.view, Owners only. The server checks both.
-- -----------------------------------------------------------------------------
-- What one kg of the product costs us: the average of its bars in Main stock (landed cost once the bill is posted,
-- else the value at receipt); none in stock: the last confirmed purchase order; none: no cost.
CREATE FUNCTION product_cost_per_kg(p_product bigint, OUT cost numeric, OUT source text) LANGUAGE plpgsql STABLE AS $$
BEGIN
  SELECT round(sum(b.weight_kg * coalesce(ld.per_kg, sp.value / sp.weight_kg)) / nullif(sum(b.weight_kg), 0), 2) INTO cost
    FROM erp.stock_piece sp JOIN erp.stock_balance b ON b.piece_id = sp.id AND b.location = 'main' AND b.pieces > 0
    LEFT JOIN LATERAL (SELECT max(x.landed_per_kg) AS per_kg FROM erp.bill_line_landed x JOIN erp.purchase_bill pb ON pb.id = x.bill_id
                        WHERE x.grn_line_id = sp.grn_line_id AND pb.status = 'posted') ld ON true
   WHERE sp.product_id = p_product AND coalesce(ld.per_kg, sp.value) IS NOT NULL;
  IF cost IS NOT NULL THEN source := 'stock'; RETURN; END IF;
  SELECT round(c.amount / nullif(c.weight_kg, 0), 2) INTO cost
    FROM erp.purchase_order_line_calc c JOIN erp.purchase_order o ON o.id = c.po_id
   WHERE c.product_id = p_product AND o.number IS NOT NULL AND o.status <> 'cancelled' AND c.amount IS NOT NULL AND c.weight_kg > 0
   ORDER BY o.confirmed_at DESC, c.id DESC LIMIT 1;
  source := CASE WHEN cost IS NULL THEN 'none' ELSE 'last_po' END;
END $$;

-- The cost of a quotation line's material, and its words in an alert. Later phases add sources here.
CREATE FUNCTION quotation_line_cost(l erp.quotation_line, OUT cost numeric, OUT source text) LANGUAGE sql STABLE AS $$ SELECT * FROM erp.product_cost_per_kg(l.product_id) $$;
CREATE FUNCTION cost_source_words(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT CASE p WHEN 'stock' THEN 'stock' ELSE 'the last purchase order' END $$;

-- Each line's margin. The M&G part counts only when the process has our cost rate. "low" also when there is no cost.
CREATE FUNCTION quotation_margins(p_lines erp.quotation_line[], p_company smallint)
RETURNS TABLE (line_no smallint, cost_per_kg numeric, cost_source text, cost_amount numeric, sell_amount numeric, margin_pct numeric, low boolean) LANGUAGE sql STABLE AS $$
  SELECT l.line_no, k.cost, k.source, z.cost, z.sell, z.pct, coalesce(z.pct < st.margin_limit_pct, true)
    FROM unnest(p_lines) l JOIN erp.sales_settings st ON st.company_id = p_company
    LEFT JOIN erp.mg_process pr ON pr.id = l.mg_process_id AND l.mg
   CROSS JOIN LATERAL erp.quotation_line_cost(l) k
   CROSS JOIN LATERAL (SELECT round(erp.mg_rate_per_piece(l.mg_basis, l.mg_face_rule, pr.cost_rate, l.dims, l.piece_weight_kg) * l.quantity, 2) AS cost) g
   CROSS JOIN LATERAL (SELECT round(k.cost * l.weight_kg, 2) + coalesce(g.cost, 0) AS cost, l.material_amount + CASE WHEN g.cost IS NULL THEN 0 ELSE coalesce(l.mg_amount, 0) END AS sell) y
   CROSS JOIN LATERAL (SELECT y.cost, y.sell, round(100 * (y.sell - y.cost) / nullif(y.sell, 0), 2) AS pct) z
$$;

-- -----------------------------------------------------------------------------
-- 4. What stops a quotation (E03, E05, S03, E15) and confidential words (E13)
-- -----------------------------------------------------------------------------
CREATE FUNCTION quotation_lines_of(p_quotation bigint) RETURNS erp.quotation_line[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(l ORDER BY l.line_no), '{}') FROM erp.quotation_line l WHERE l.quotation_id = p_quotation
$$;

CREATE FUNCTION quotation_problems(p_quotation bigint) RETURNS text[] LANGUAGE plpgsql STABLE AS $$
DECLARE q erp.quotation; out_ text[] := '{}'; c erp.customer;
BEGIN
  SELECT * INTO q FROM erp.quotation WHERE id = p_quotation;
  IF q.customer_id IS NOT NULL THEN
    SELECT * INTO c FROM erp.customer WHERE id = q.customer_id;
    IF c.status <> 'active' THEN out_ := out_ || format('Customer %s is %s.', c.legal_name, c.status); END IF;
  END IF;
  IF q.valid_until < erp.today_ist() THEN out_ := out_ || 'The validity date has passed: choose a later date (E05).'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM erp.quotation_line WHERE quotation_id = q.id) THEN out_ := out_ || 'Add at least one line (E03).'::text; END IF;
  RETURN out_ || coalesce((SELECT array_agg(format('Line %s: %s', l.line_no, p.j->>'message') ORDER BY l.line_no)
                             FROM erp.quotation_line l CROSS JOIN LATERAL (SELECT erp.quotation_line_problem(l, q) AS j) p WHERE l.quotation_id = q.id AND p.j IS NOT NULL), '{}');
END $$;

-- The confidential words in what the customer would read.
CREATE FUNCTION quotation_confidential(p_quotation bigint) RETURNS text[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(w ORDER BY w), '{}')
    FROM erp.quotation q JOIN erp.sales_settings st ON st.company_id = q.company_id
   CROSS JOIN LATERAL unnest(st.confidential_words) w
   CROSS JOIN LATERAL (SELECT concat_ws(' | ', q.payment_terms, q.delivery_terms, q.freight_terms, q.other_terms,
                                        (SELECT string_agg(concat_ws(' | ', l.make, l.note), ' | ') FROM erp.quotation_line l WHERE l.quotation_id = q.id)) AS t) x
   WHERE q.id = p_quotation AND btrim(w) <> ''
     AND x.t ~* ('(^|[^[:alnum:]])' || regexp_replace(btrim(w), '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || '([^[:alnum:]]|$)')
$$;

-- One worked-out line, and the totals, as text so that every amount stays exact on its way to the screen. No cost, no margin.
CREATE FUNCTION quotation_dims_json(p jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(k, trim_scale(v::numeric)::text) FROM jsonb_each_text(p) x(k, v)
$$;
CREATE FUNCTION quotation_line_json(l erp.quotation_line) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('id', l.id, 'lineNo', l.line_no, 'gradeId', l.grade_id, 'grade', g.code, 'shapeCode', l.shape_code, 'shape', s.name, 'per', s.per,
      'dims', erp.quotation_dims_json(l.dims), 'roughDims', erp.quotation_dims_json(l.rough_dims), 'productId', l.product_id,
      'size', erp.size_label(l.shape_code, l.dims) || CASE WHEN s.code NOT IN ('PLATE', 'BLOCK', 'RING', 'CIRCLE') AND l.dims ? 'length' THEN ' × ' || trim_scale((l.dims->>'length')::numeric) || ' long' ELSE '' END,
      'roughSize', erp.size_label(l.shape_code, l.rough_dims) || CASE WHEN s.code NOT IN ('PLATE', 'BLOCK', 'RING', 'CIRCLE') AND l.rough_dims ? 'length' THEN ' × ' || trim_scale((l.rough_dims->>'length')::numeric) || ' long' ELSE '' END,
      'make', l.make, 'unit', l.unit, 'quantity', trim_scale(l.quantity)::text, 'weightTyped', l.weight_typed::text, 'weightKg', l.weight_kg::text, 'pieceWeightKg', l.piece_weight_kg::text,
      'rate', l.rate::text, 'rateBasis', l.rate_basis, 'materialAmount', l.material_amount::text)
    || jsonb_build_object('mg', l.mg, 'lightCut', l.light_cut, 'allowWidthMm', trim_scale(l.allow_width_mm)::text, 'allowLengthMm', trim_scale(l.allow_length_mm)::text, 'allowThickMm', trim_scale(l.allow_thick_mm)::text,
      'mgProcessId', l.mg_process_id, 'mgProcess', mp.name, 'mgBasis', l.mg_basis, 'mgFaceRule', l.mg_face_rule, 'mgRate', l.mg_rate::text, 'mgOwnRate', l.mg_own_rate,
      'mgPerPiece', l.mg_per_piece::text, 'mgAmount', l.mg_amount::text, 'cutBasis', l.cut_basis, 'cutRate', l.cut_rate::text, 'cutCount', l.cut_count, 'cutAmount', l.cut_amount::text,
      'gstRate', trim_scale(l.gst_rate)::text, 'note', l.note)
    FROM erp.shape s LEFT JOIN erp.grade g ON g.id = l.grade_id LEFT JOIN erp.mg_process mp ON mp.id = l.mg_process_id WHERE s.code = l.shape_code
$$;
CREATE FUNCTION quotation_totals_json(p_lines erp.quotation_line[], p_inter boolean) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('weightKg', t.weight_kg::text, 'material', t.material::text, 'mg', t.mg::text, 'cutting', t.cutting::text, 'subTotal', t.sub_total::text, 'gst', t.gst::text,
         'cgst', t.cgst::text, 'sgst', t.sgst::text, 'igst', t.igst::text, 'roundOff', t.round_off::text, 'grandTotal', t.grand_total::text)
    FROM erp.quotation_totals(p_lines, p_inter) t
$$;

-- The whole quotation as the screens, the PDF and a kept version read it.
CREATE FUNCTION quotation_document(p_quotation bigint) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'quotation', jsonb_build_object('id', q.id, 'number', q.number, 'revision', q.revision, 'status', q.status, 'quoteDate', to_char(q.quote_date, 'YYYY-MM-DD'),
       'validUntil', to_char(q.valid_until, 'YYYY-MM-DD'), 'interState', q.inter_state, 'isExport', q.is_export, 'paymentTerms', q.payment_terms, 'deliveryTerms', q.delivery_terms,
       'freightTerms', q.freight_terms, 'otherTerms', q.other_terms, 'printRoughSize', q.print_rough_size, 'salesperson', u.full_name, 'sentAt', q.sent_at, 'sentVia', q.sent_via, 'sentTo', q.sent_to),
    'company', (SELECT jsonb_build_object('name', c.name, 'gstin', c.gstin, 'state', s.name) FROM erp.company c JOIN erp.gst_state s ON s.code = c.state_code WHERE c.id = q.company_id),
    'party', CASE WHEN q.customer_id IS NOT NULL THEN
        (SELECT jsonb_build_object('name', c.legal_name, 'code', c.code, 'gstin', c.gstin, 'state', s.name, 'address',
                  (SELECT a.line1 || coalesce(', ' || a.line2, '') || ', ' || a.city || coalesce(' ' || a.pincode, '') FROM erp.address a JOIN erp.customer_site cs ON cs.id = a.customer_site_id
                    WHERE cs.customer_id = c.id AND a.is_active AND a.kind = 'billing' ORDER BY cs.site_no, a.is_default DESC, a.id LIMIT 1))
           FROM erp.customer c JOIN erp.gst_state s ON s.code = c.state_code WHERE c.id = q.customer_id)
      ELSE (SELECT jsonb_build_object('name', p.name, 'code', NULL, 'gstin', NULL, 'state', s.name, 'address', p.city, 'contact', p.contact_name)
              FROM erp.prospect p LEFT JOIN erp.gst_state s ON s.code = p.state_code WHERE p.id = q.prospect_id) END,
    'lines', (SELECT coalesce(jsonb_agg(erp.quotation_line_json(l) ORDER BY l.line_no), '[]') FROM erp.quotation_line l WHERE l.quotation_id = q.id),
    'totals', erp.quotation_totals_json(erp.quotation_lines_of(q.id), q.inter_state))
    FROM erp.quotation q JOIN erp.app_user u ON u.id = q.salesperson_id WHERE q.id = p_quotation
$$;

-- -----------------------------------------------------------------------------
-- 5. Guards: who, and which step may follow which
-- -----------------------------------------------------------------------------
-- What a step writes; everything else of a sent quotation never changes (E06).
CREATE FUNCTION quotation_step_columns() RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['status', 'number', 'document_number_id', 'prepared_at', 'sent_at', 'sent_by', 'sent_via', 'sent_to', 'accepted_on', 'accepted_by_name', 'customer_po_ref',
               'lost_reason_id', 'competitor_rate', 'status_reason', 'revision', 'row_version', 'words_allowed_by', 'words_allowed_reason']
$$;
CREATE FUNCTION quotation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a bigint := erp.actor_id(); probs text[]; words text[]; st char(2); home char(2); steps text[] := erp.quotation_step_columns();
BEGIN
  PERFORM erp.require_actor('sales.quotation.create', 'make or change a quotation');
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 0 THEN RAISE EXCEPTION 'A quotation starts as a draft' USING ERRCODE = 'restrict_violation'; END IF;
    IF a IS NOT NULL AND NEW.created_by <> a THEN RAISE EXCEPTION 'A quotation is made under your own name' USING ERRCODE = 'restrict_violation'; END IF;
  ELSE
    IF (NEW.company_id, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.company_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'Who made a quotation, and when, never changes' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.number IS NOT NULL AND (NEW.number, NEW.document_number_id) IS DISTINCT FROM (OLD.number, OLD.document_number_id) THEN
      RAISE EXCEPTION 'A quotation keeps its number (E04)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('accepted', 'lost', 'cancelled') THEN RAISE EXCEPTION 'This quotation is %: it never changes', OLD.status USING ERRCODE = 'restrict_violation'; END IF;
    -- E06: after sending, only its next step; what the customer has never changes.
    IF OLD.status = 'sent' AND NOT (NEW.status = 'prepared') AND (to_jsonb(NEW) - steps) IS DISTINCT FROM (to_jsonb(OLD) - steps) THEN
      RAISE EXCEPTION 'A sent quotation never changes: make a revision (E06)' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT ((OLD.status = 'draft' AND NEW.status IN ('prepared', 'cancelled')) OR (OLD.status = 'prepared' AND NEW.status IN ('sent', 'lost'))
           OR (OLD.status = 'sent' AND NEW.status IN ('accepted', 'lost', 'prepared'))) THEN
        RAISE EXCEPTION 'A % quotation cannot become %', OLD.status, NEW.status USING ERRCODE = 'restrict_violation';
      END IF;
      IF NEW.status IN ('prepared', 'sent') AND OLD.status IN ('draft', 'prepared') THEN
        probs := erp.quotation_problems(NEW.id);
        IF cardinality(probs) > 0 THEN RAISE EXCEPTION '%', array_to_string(probs, ' ') USING ERRCODE = 'restrict_violation'; END IF;
      END IF;
      IF NEW.status = 'sent' THEN
        words := erp.quotation_confidential(NEW.id);
        IF cardinality(words) > 0 AND NEW.words_allowed_by IS NULL THEN
          RAISE EXCEPTION 'The quotation contains confidential words (%): take them out, or an Owner allows them with a reason (E13)', array_to_string(words, ', ') USING ERRCODE = 'restrict_violation';
        END IF;
      END IF;
    END IF;
    IF NEW.revision IS DISTINCT FROM OLD.revision OR (OLD.status = 'sent' AND NEW.status = 'prepared') THEN
      IF NOT (OLD.status = 'sent' AND NEW.status = 'prepared' AND NEW.revision = OLD.revision + 1) THEN
        RAISE EXCEPTION 'A revision is made from a sent quotation, one at a time (E06)' USING ERRCODE = 'restrict_violation';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM erp.quotation_revision WHERE quotation_id = OLD.id AND revision = OLD.revision) THEN
        RAISE EXCEPTION 'A revision keeps the earlier version first (E06)' USING ERRCODE = 'restrict_violation';
      END IF;
      NEW.words_allowed_by := NULL; NEW.words_allowed_reason := NULL;
    END IF;
    IF OLD.words_allowed_by IS NOT NULL AND (to_jsonb(NEW) - steps) IS DISTINCT FROM (to_jsonb(OLD) - steps) THEN
      NEW.words_allowed_by := NULL; NEW.words_allowed_reason := NULL;                                          -- changed since: asked again
    END IF;
    IF NEW.words_allowed_by IS DISTINCT FROM OLD.words_allowed_by AND NEW.words_allowed_by IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM erp.user_role ur JOIN erp.role r ON r.id = ur.role_id WHERE ur.user_id = NEW.words_allowed_by AND r.is_owner AND (a IS NULL OR a = ur.user_id)) THEN
      RAISE EXCEPTION 'Only an Owner may let a confidential word through (E13)' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.lost_reason_id IS NOT NULL THEN PERFORM erp.list_entry_choice(NEW.lost_reason_id, NULL, 'lost_reason', 'lost reason'); END IF;
  IF NEW.enquiry_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM erp.enquiry e WHERE e.id = NEW.enquiry_id
        AND (e.customer_id IS NOT DISTINCT FROM NEW.customer_id AND e.prospect_id IS NOT DISTINCT FROM NEW.prospect_id)) THEN
    RAISE EXCEPTION 'The enquiry belongs to another customer (E01)' USING ERRCODE = 'restrict_violation';
  END IF;
  -- E09: the customer's state decides the split; not known for many prospects.
  SELECT coalesce(c.state_code, p.state_code), coalesce(c.is_overseas, false) INTO st, NEW.is_export
    FROM (SELECT 1) o LEFT JOIN erp.customer c ON c.id = NEW.customer_id LEFT JOIN erp.prospect p ON p.id = NEW.prospect_id;
  SELECT state_code INTO home FROM erp.company WHERE id = NEW.company_id;
  NEW.inter_state := st <> home;
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_guard BEFORE INSERT OR UPDATE ON quotation FOR EACH ROW EXECUTE FUNCTION quotation_guard();
CREATE TRIGGER quotation_no_delete BEFORE DELETE ON quotation FOR EACH ROW EXECUTE FUNCTION forbid_document_delete();
CREATE TRIGGER zz_quotation_row_version BEFORE UPDATE ON quotation FOR EACH ROW EXECUTE FUNCTION bump_row_version();

CREATE FUNCTION quotation_line_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q erp.quotation; st erp.sales_settings;
BEGIN
  PERFORM erp.require_actor('sales.quotation.create', 'change a quotation');
  SELECT * INTO q FROM erp.quotation WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.quotation_id ELSE NEW.quotation_id END;
  IF q.status NOT IN ('draft', 'prepared') THEN
    RAISE EXCEPTION 'The lines of a % quotation never change: make a revision (E06)', q.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND NEW.quotation_id <> OLD.quotation_id THEN RAISE EXCEPTION 'A line stays on its quotation' USING ERRCODE = 'restrict_violation'; END IF;
  IF NEW.mg THEN
    SELECT * INTO st FROM erp.sales_settings WHERE company_id = q.company_id;
    IF NOT NEW.shape_code = ANY (st.mg_shapes) THEN
      RAISE EXCEPTION 'No machining or grinding on a % (E15)', (SELECT lower(name) FROM erp.shape WHERE code = NEW.shape_code) USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  -- E13: an Owner allowed the words as they were; any change asks again.
  UPDATE erp.quotation SET words_allowed_by = NULL, words_allowed_reason = NULL WHERE id = q.id AND words_allowed_by IS NOT NULL;
  RETURN erp.quotation_line_fill(NEW, q);
END $$;
CREATE TRIGGER quotation_line_guard BEFORE INSERT OR UPDATE OR DELETE ON quotation_line FOR EACH ROW EXECUTE FUNCTION quotation_line_guard();

CREATE FUNCTION quotation_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'An earlier version of a quotation is never changed or removed (E06)' USING ERRCODE = 'restrict_violation'; END IF;
  PERFORM erp.require_actor('sales.quotation.create', 'revise a quotation');
  IF NOT EXISTS (SELECT 1 FROM erp.quotation WHERE id = NEW.quotation_id AND status = 'sent' AND revision = NEW.revision) THEN
    RAISE EXCEPTION 'Only a sent quotation is revised (E06)' USING ERRCODE = 'restrict_violation';
  END IF;
  NEW.snapshot := erp.quotation_document(NEW.quotation_id);      -- always what the customer was sent, never what a caller says
  RETURN NEW;
END $$;
CREATE TRIGGER quotation_revision_guard BEFORE INSERT OR UPDATE OR DELETE ON quotation_revision FOR EACH ROW EXECUTE FUNCTION quotation_revision_guard();

-- What follows each step: the Owners' low-margin alert (E12), the follow-ups, and the enquiry's status (E01).
CREATE FUNCTION quotation_after_step() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE low text; who text; today date := erp.today_ist();
BEGIN
  IF NEW.status = OLD.status THEN RETURN NULL; END IF;
  who := coalesce((SELECT legal_name FROM erp.customer WHERE id = NEW.customer_id), (SELECT name FROM erp.prospect WHERE id = NEW.prospect_id));
  -- The follow-ups of the version that is no longer open are closed.
  IF OLD.status = 'sent' THEN
    UPDATE erp.crm_activity SET follow_up_done_at = now(), follow_up_done_by = coalesce(erp.actor_id(), NEW.created_by)
     WHERE quotation_id = NEW.id AND kind = 'system' AND follow_up_on IS NOT NULL AND follow_up_done_at IS NULL;
  END IF;
  IF NEW.status = 'sent' THEN
    SELECT string_agg(format('line %s: %s', m.line_no, CASE WHEN m.margin_pct IS NULL THEN 'no cost' ELSE m.margin_pct || ' % (cost from ' || erp.cost_source_words(m.cost_source) || ')' END), '; ' ORDER BY m.line_no)
      INTO low FROM erp.quotation_margins(erp.quotation_lines_of(NEW.id), NEW.company_id) m WHERE m.low;
    IF low IS NOT NULL THEN
      INSERT INTO erp.owner_alert (kind, ref_table, ref_id, message)
      VALUES ('low_margin', 'quotation', NEW.id, format('Quotation %s%s to %s was sent with a low margin — %s.', NEW.number, CASE WHEN NEW.revision > 0 THEN '-R' || NEW.revision ELSE '' END, who, left(low, 1500)));
    END IF;
    INSERT INTO erp.crm_activity (customer_id, prospect_id, enquiry_id, quotation_id, kind, note, follow_up_on, follow_up_by, created_by)
    SELECT NEW.customer_id, NEW.prospect_id, NEW.enquiry_id, NEW.id, 'system', x.note, x.d, NEW.salesperson_id, coalesce(erp.actor_id(), NEW.sent_by)
      FROM (VALUES (format('Follow up on quotation %s', NEW.number), erp.add_working_days(today, 2)),
                   (format('Quotation %s expires on %s', NEW.number, to_char(NEW.valid_until, 'DD Mon YYYY')), greatest(NEW.valid_until - 1, today))) x(note, d);
  END IF;
  IF NEW.enquiry_id IS NOT NULL THEN
    UPDATE erp.enquiry e SET
        status = CASE NEW.status WHEN 'sent' THEN CASE WHEN NEW.revision > 0 THEN 'negotiation' ELSE 'quoted' END WHEN 'prepared' THEN 'negotiation' WHEN 'accepted' THEN 'won' ELSE 'lost' END,
        closed_at = CASE WHEN NEW.status IN ('accepted', 'lost') THEN now() END,
        lost_reason_id = NEW.lost_reason_id, competitor_rate = NEW.competitor_rate, lost_note = CASE WHEN NEW.status = 'lost' THEN NEW.status_reason END
     WHERE e.id = NEW.enquiry_id AND e.status NOT IN ('won', 'lost')
       AND (NEW.status IN ('sent', 'accepted') OR (NEW.status = 'prepared' AND OLD.status = 'sent')
            OR (NEW.status = 'lost' AND NOT EXISTS (SELECT 1 FROM erp.quotation o WHERE o.enquiry_id = e.id AND o.id <> NEW.id AND o.status IN ('draft', 'prepared', 'sent'))));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER quotation_after_step AFTER UPDATE OF status ON quotation FOR EACH ROW EXECUTE FUNCTION quotation_after_step();

-- A real server refuses to start with demo rows in it: a prospect is one of them now.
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
  UNION ALL SELECT 'prospect', name FROM erp.prospect WHERE upper(name) LIKE 'DEMO %'
  UNION ALL SELECT 'M&G process', name FROM erp.mg_process WHERE upper(name) LIKE 'DEMO %'
$$;

-- -----------------------------------------------------------------------------
-- 6. Audit and access
-- -----------------------------------------------------------------------------
SELECT erp.enable_audit('quotation');
SELECT erp.enable_audit('quotation_line');
SELECT erp.enable_audit('quotation_revision', ARRAY['snapshot']);

GRANT SELECT, INSERT, UPDATE ON quotation TO erp_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON quotation_line TO erp_app;
GRANT SELECT, INSERT ON quotation_revision TO erp_app;
GRANT USAGE, SELECT ON SEQUENCE quotation_id_seq, quotation_line_id_seq, quotation_revision_id_seq TO erp_app;

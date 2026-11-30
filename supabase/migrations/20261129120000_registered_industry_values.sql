-- Migration: Industry values are codes on the Moody's industry list
-- Description: A borrower's industry is its issuer's MOODYS_INDUSTRY_CODE (list MOODYS_INDUSTRY), the one
-- classification reports, surfaces and the assistant group by (packages/graphql/src/lib/industry.ts). Every
-- value stored there was text, and none was a list code: labels, near-miss spellings of labels, and on the
-- sample CLO plain words that are no Moody's category at all ("Healthcare", "Software", "Industrials").
--
-- 1. The older Moody's names and "and"/"&" spellings become synonyms of their category, so a filed report
--    that uses them (a schedule of investments says "High Tech", "Cargo Transport", "Ecological") maps onto
--    the list instead of being stored as typed. Each is the same category under another name. A wording that
--    names more than one category ("Healthcare, Education and Childcare") is not added: it stays unclassified
--    until a person decides.
-- 2. Every stored value becomes its list code, matched by code, label or synonym, through
--    golden_master.write_value so the old value stays in history.
-- 3. The sample CLO's obligors (20261106130000_clo_sample_fund.sql) were given words, not categories. They are
--    sample records, so each word is given the Moody's category its obligors are sampled as, named below. These
--    words are not synonyms: a real file that says "Energy" or "Media" names no single category.
--
-- scripts/guard/registered-industry.sql (npm run guard:db) fails on an industry value that is not a code on
-- the list.
-- guard: data-migration industry values on issuers are corrected onto the registered list, keeping their history

WITH words(code, synonyms) AS (
    VALUES
        ('AEROSPACE_DEFENSE', ARRAY['Aerospace and Defense', 'Aerospace & Defence']),
        ('AUTOMOTIVE', ARRAY['Automobile']),
        ('BEVERAGE_FOOD_TOBACCO', ARRAY['Beverage, Food & Tobacco', 'Beverage, Food and Tobacco']),
        ('CHEMICALS_PLASTICS_RUBBER', ARRAY['Chemicals, Plastics & Rubber', 'Chemicals, Plastics and Rubber']),
        ('CONSTRUCTION_BUILDING', ARRAY['Construction and Building']),
        ('CONSUMER_GOODS_NON_DURABLE', ARRAY['Consumer Goods: Non-Durable', 'Consumer Goods: Non Durable']),
        ('CONTAINERS_PACKAGING_GLASS', ARRAY['Containers, Packaging & Glass', 'Containers, Packaging and Glass']),
        ('ENVIRONMENTAL', ARRAY['Ecological']),
        ('FIRE_FINANCE', ARRAY['Finance']),
        ('FIRE_INSURANCE', ARRAY['Insurance']),
        ('FIRE_REAL_ESTATE', ARRAY['Buildings and Real Estate']),
        ('FOREST_PRODUCTS_PAPER', ARRAY['Forest Products and Paper']),
        ('HEALTHCARE_PHARMACEUTICALS', ARRAY['Healthcare and Pharmaceuticals']),
        ('HIGH_TECH', ARRAY['High Tech']),
        ('HOTEL_GAMING_LEISURE', ARRAY['Hotel, Gaming & Leisure', 'Hotel, Gaming and Leisure']),
        ('MEDIA_ADVERTISING', ARRAY['Printing and Publishing', 'Media: Advertising, Printing and Publishing']),
        ('MEDIA_BROADCASTING', ARRAY['Media: Broadcasting and Subscription']),
        ('MEDIA_DIVERSIFIED', ARRAY['Media: Diversified and Production']),
        ('METALS_MINING', ARRAY['Metals and Mining', 'Mining, Steel, Iron and Non-Precious Metals']),
        ('RETAIL', ARRAY['Retail Stores']),
        ('TRANSPORTATION_CARGO', ARRAY['Cargo Transport']),
        ('TRANSPORTATION_CONSUMER', ARRAY['Personal Transportation'])
)
UPDATE metadata_register.reference_list_values v
SET synonyms = (
    SELECT coalesce(jsonb_agg(DISTINCT word ORDER BY word), '[]'::jsonb)
    FROM (
        SELECT jsonb_array_elements_text(coalesce(v.synonyms, '[]'::jsonb)) AS word
        UNION
        SELECT unnest(w.synonyms)
    ) all_words
)
FROM words w, metadata_register.reference_lists l
WHERE l.id = v.list_id
  AND l.list_code = 'MOODYS_INDUSTRY'
  AND v.value_code = w.code;

DO $$
DECLARE
    v_row RECORD;
    v_code TEXT;
    v_fixed INTEGER := 0;
    v_left INTEGER := 0;
BEGIN
    FOR v_row IN
        SELECT v.entity_id, v.attribute_id, v.source_id, v.valid_from, v.valid_to, v.golden_value
        FROM golden_master.entity_attribute_values v
        JOIN metadata_register.attribute_register a ON a.id = v.attribute_id
        WHERE a.attribute_code = 'MOODYS_INDUSTRY_CODE'
          AND v.system_to > now()
          AND coalesce(v.golden_value, '') <> ''
    LOOP
        -- The list's own code, label or synonym, ignoring case.
        SELECT rv.value_code INTO v_code
        FROM metadata_register.reference_list_values rv
        JOIN metadata_register.reference_lists l ON l.id = rv.list_id AND l.list_code = 'MOODYS_INDUSTRY'
        WHERE lower(btrim(v_row.golden_value)) IN (lower(rv.value_code), lower(rv.value_label))
           OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(coalesce(rv.synonyms, '[]'::jsonb)) s(word)
                      WHERE lower(s.word) = lower(btrim(v_row.golden_value)))
        LIMIT 1;

        -- The sample CLO's obligors: each word gets the category its obligors are sampled as.
        IF v_code IS NULL THEN
            v_code := CASE btrim(v_row.golden_value)
                WHEN 'Healthcare' THEN 'HEALTHCARE_PHARMACEUTICALS'
                WHEN 'Business Services' THEN 'SERVICES_BUSINESS'
                WHEN 'Software' THEN 'HIGH_TECH'
                WHEN 'Chemicals' THEN 'CHEMICALS_PLASTICS_RUBBER'
                WHEN 'Energy' THEN 'ENERGY_OIL_GAS'
                WHEN 'Industrials' THEN 'CAPITAL_EQUIPMENT'
                WHEN 'Media' THEN 'MEDIA_DIVERSIFIED'
                WHEN 'Transportation' THEN 'TRANSPORTATION_CARGO'
                WHEN 'Consumer Goods' THEN 'CONSUMER_GOODS_DURABLE'
                WHEN 'Banking, Finance, Insurance & Real Estate' THEN 'FIRE_FINANCE'
                ELSE NULL
            END;
        END IF;

        IF v_code IS NULL THEN
            v_left := v_left + 1;
            RAISE NOTICE 'Industry value "%" on % is on no list and was left as it is', v_row.golden_value, v_row.entity_id;
        ELSIF v_code <> v_row.golden_value THEN
            PERFORM golden_master.write_value(
                v_row.entity_id, v_row.attribute_id, v_row.source_id, v_row.valid_from,
                jsonb_build_object('golden_value', v_code),
                CASE WHEN v_row.valid_to < DATE '9999-12-31' THEN v_row.valid_to END
            );
            v_fixed := v_fixed + 1;
        END IF;
    END LOOP;
    RAISE NOTICE 'Industry values written as list codes: %; left for a person: %', v_fixed, v_left;
END $$;

-- ============================================================================
-- Example position views and record-scoped dashboards across product types.
--
--   * Adds POSITION_PRODUCT_TYPE (Direct Lending, ABF, Real Estate, Private Equity)
--     and classifies existing positions from their fund, deal, security and strategy.
--   * Seeds a POSITION_DETAIL dashboard family:
--       POSITION_DETAIL_DIRECT_LENDING   POSITION_PRODUCT_TYPE = DIRECT_LENDING
--       POSITION_DETAIL_ABF              POSITION_PRODUCT_TYPE = ASSET_BASED_FINANCE
--       POSITION_DETAIL_REAL_ESTATE      POSITION_PRODUCT_TYPE = REAL_ESTATE
--       POSITION_DETAIL_PRIVATE_EQUITY   POSITION_PRODUCT_TYPE = PRIVATE_EQUITY
--       POSITION_DETAIL_GENERIC          fallback, no conditions, priority 100
--     A view detail section references the family; the dashboard is resolved
--     from the clicked position's facts at the user's As Of and Known dates and
--     runs only that dashboard, only when the row is expanded.
--   * Seeds five saved views per client that holds positions:
--       All positions by fund            (all funds, grouped by fund, expand -> POSITION_DETAIL)
--       Direct lending positions
--       ABF positions
--       Real estate positions
--       Private equity positions
--
-- Safe to run again: metadata upserts, missing position values only, dashboards
-- update by code, filters and views are inserted when missing.
-- ============================================================================

-- 1. Controlled list and attribute for a position's product type.
INSERT INTO metadata_register.reference_lists (list_code, list_name, domain_code, description)
VALUES ('POSITION_PRODUCT_TYPE', 'Position Product Type', 'POSITION', 'Product family of a position for dashboards and views')
ON CONFLICT (list_code) DO NOTHING;

INSERT INTO metadata_register.reference_list_values (list_id, value_code, value_label, display_order)
SELECT rl.id, v.code, v.label, v.ord
FROM metadata_register.reference_lists rl
JOIN (VALUES
    ('POSITION_PRODUCT_TYPE', 'DIRECT_LENDING', 'Direct Lending', 1),
    ('POSITION_PRODUCT_TYPE', 'ASSET_BASED_FINANCE', 'Asset-Based Finance (ABF)', 2),
    ('POSITION_PRODUCT_TYPE', 'REAL_ESTATE', 'Real Estate', 3),
    ('POSITION_PRODUCT_TYPE', 'PRIVATE_EQUITY', 'Private Equity', 4)
) AS v(list_code, code, label, ord) ON v.list_code = rl.list_code
ON CONFLICT (list_id, value_code) DO NOTHING;

DO $$
DECLARE
    v_template uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'POSITION_PRODUCT_TYPE') THEN
        INSERT INTO metadata_register.attribute_register (
            attribute_code, attribute_name, data_type, description, domain_code,
            reference_list_code, is_multi_valued, is_required, default_precedence_rank,
            display_section, display_group, is_editable, is_visible, is_time_varying, time_dimension
        ) VALUES (
            'POSITION_PRODUCT_TYPE', 'Product Type', 'REFERENCE_LIST',
            'Product family of the position: Direct Lending, Asset-Based Finance, Real Estate or Private Equity.',
            'POSITION', 'POSITION_PRODUCT_TYPE', FALSE, FALSE, 100,
            'Holding', 0, TRUE, TRUE, FALSE, 'NONE'
        );
    END IF;
    SELECT id INTO v_template FROM metadata_register.domain_templates WHERE template_code = 'POSITION_STANDARD';
    IF v_template IS NOT NULL THEN
        INSERT INTO metadata_register.template_attribute_assignments (template_id, attribute_id, is_required, precedence_rank, display_order)
        SELECT v_template, id, FALSE, 100, 0 FROM metadata_register.attribute_register WHERE attribute_code = 'POSITION_PRODUCT_TYPE'
        ON CONFLICT (template_id, attribute_id) DO NOTHING;
    END IF;
END $$;

-- 2. Classify existing positions that do not yet have a product type.
DO $$
DECLARE
    v_attr uuid;
    v_src uuid;
BEGIN
    SELECT id INTO v_attr FROM metadata_register.attribute_register WHERE attribute_code = 'POSITION_PRODUCT_TYPE' AND client_id IS NULL LIMIT 1;
    IF v_attr IS NULL THEN v_attr := (SELECT id FROM metadata_register.attribute_register WHERE attribute_code = 'POSITION_PRODUCT_TYPE' LIMIT 1); END IF;
    SELECT id INTO v_src FROM entity_instances.source_registry
    WHERE source_code IN ('MANUAL', 'TEST', 'INTERNAL')
    ORDER BY CASE source_code WHEN 'MANUAL' THEN 0 WHEN 'TEST' THEN 1 ELSE 2 END LIMIT 1;
    IF v_attr IS NULL OR v_src IS NULL THEN
        RAISE NOTICE 'Skipping position product classification: attribute or source missing';
        RETURN;
    END IF;

    WITH positions AS (
        SELECT me.id, me.entity_code, me.client_id
        FROM entity_instances.master_entities me
        WHERE me.domain_code = 'POSITION' AND me.is_active
    ),
    rel AS (
        SELECT p.id AS pos_id, er.relationship_code,
               CASE WHEN er.parent_entity_id = p.id THEN er.child_entity_id ELSE er.parent_entity_id END AS other_id
        FROM positions p
        JOIN entity_instances.entity_relationships er
          ON (er.parent_entity_id = p.id OR er.child_entity_id = p.id)
         AND er.relationship_code IN ('POSITION_FUND', 'POSITION_SECURITY', 'POSITION_TRANCHE')
         AND er.valid_to = DATE '9999-12-31' AND er.system_to = TIMESTAMPTZ '9999-12-31 23:59:59'
    ),
    fund_link AS (
        SELECT r.pos_id, r.other_id AS fund_id
        FROM rel r JOIN entity_instances.master_entities m ON m.id = r.other_id
        WHERE r.relationship_code = 'POSITION_FUND' AND m.domain_code = 'FUND'
    ),
    security_link AS (
        SELECT r.pos_id, r.other_id AS security_id
        FROM rel r JOIN entity_instances.master_entities m ON m.id = r.other_id
        WHERE r.relationship_code = 'POSITION_SECURITY' AND m.domain_code = 'SECURITY'
    ),
    tranche_link AS (
        SELECT r.pos_id, r.other_id AS tranche_id
        FROM rel r JOIN entity_instances.master_entities m ON m.id = r.other_id
        WHERE r.relationship_code = 'POSITION_TRANCHE' AND m.domain_code = 'DEAL_TRANCHE'
    ),
    deal_link AS (
        SELECT tl.pos_id, d.id AS deal_id
        FROM tranche_link tl
        JOIN entity_instances.entity_relationships er
          ON (er.parent_entity_id = tl.tranche_id OR er.child_entity_id = tl.tranche_id)
         AND er.relationship_code = 'TRANCHE_DEAL'
         AND er.valid_to = DATE '9999-12-31' AND er.system_to = TIMESTAMPTZ '9999-12-31 23:59:59'
        JOIN entity_instances.master_entities d
          ON d.id = CASE WHEN er.parent_entity_id = tl.tranche_id THEN er.child_entity_id ELSE er.parent_entity_id END
         AND d.domain_code = 'DEAL'
    ),
    facts AS (
        SELECT DISTINCT ON (eav.entity_id, ar.attribute_code)
               eav.entity_id, ar.attribute_code, eav.golden_value
        FROM golden_master.entity_attribute_values eav
        JOIN metadata_register.attribute_register ar ON ar.id = eav.attribute_id
        WHERE ar.attribute_code IN ('FUND_STRATEGY', 'DEAL_STRATEGY', 'POSITION_STRATEGY', 'PE_CLASS_KIND', 'POSITION_PRODUCT_TYPE')
          AND eav.valid_to = DATE '9999-12-31'
          AND eav.system_to = TIMESTAMPTZ '9999-12-31 23:59:59'
          AND eav.golden_value IS NOT NULL
        ORDER BY eav.entity_id, ar.attribute_code, eav.system_from DESC
    ),
    classified AS (
        SELECT p.id AS entity_id, p.client_id,
            CASE
                WHEN df.golden_value = 'REAL_ESTATE_CREDIT' OR ff.golden_value = 'REAL_ESTATE_CREDIT' THEN 'REAL_ESTATE'
                WHEN df.golden_value = 'PRIVATE_EQUITY' OR ff.golden_value = 'PRIVATE_EQUITY' OR pef.golden_value IS NOT NULL THEN 'PRIVATE_EQUITY'
                WHEN df.golden_value = 'ASSET_BASED_FINANCE' OR pf.golden_value = 'ASSET_BASED' THEN 'ASSET_BASED_FINANCE'
                ELSE 'DIRECT_LENDING'
            END AS product_type
        FROM positions p
        LEFT JOIN fund_link fl ON fl.pos_id = p.id
        LEFT JOIN security_link sl ON sl.pos_id = p.id
        LEFT JOIN deal_link dl ON dl.pos_id = p.id
        LEFT JOIN facts ff ON ff.entity_id = fl.fund_id AND ff.attribute_code = 'FUND_STRATEGY'
        LEFT JOIN facts pf ON pf.entity_id = p.id AND pf.attribute_code = 'POSITION_STRATEGY'
        LEFT JOIN facts df ON df.entity_id = dl.deal_id AND df.attribute_code = 'DEAL_STRATEGY'
        LEFT JOIN facts pef ON pef.entity_id = sl.security_id AND pef.attribute_code = 'PE_CLASS_KIND'
        WHERE NOT EXISTS (
            SELECT 1 FROM golden_master.entity_attribute_values existing
            WHERE existing.entity_id = p.id AND existing.attribute_id = v_attr
              AND existing.valid_to = DATE '9999-12-31'
              AND existing.system_to = TIMESTAMPTZ '9999-12-31 23:59:59'
        )
    )
    INSERT INTO golden_master.entity_attribute_values (
        entity_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean,
        valid_from, valid_to, system_from, system_to, precedence_rank, metadata, client_id
    )
    SELECT c.entity_id, v_attr, v_src, c.product_type,
           NULL, NULL, NULL, DATE '2020-01-01', DATE '9999-12-31',
           TIMESTAMPTZ '2020-01-01 00:00:00+00', TIMESTAMPTZ '9999-12-31 23:59:59+00', 100,
           '{"positionDashboardSeed":true}'::jsonb, c.client_id
    FROM classified c;
END $$;

-- 3. The record-scoped position dashboards. Cards adapt to the product type.
DO $$
DECLARE
    v_html text := $html$
<div id="pd-root" class="pd-root"></div>
<style>
.pd-root{color:var(--ink);font-size:13px}
.pd-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:12px;align-items:start}
.pd-card{background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:12px 14px;min-width:0;box-shadow:0 1px 2px rgba(15,23,42,.04)}
.pd-card h3{margin:0 0 8px;font-size:14px;font-weight:700;line-height:1.25;display:flex;justify-content:space-between;gap:10px;align-items:baseline}
.pd-card h3 span{font-size:12px;font-weight:500;color:var(--ink-3);text-align:right}
.pd-card table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}
.pd-card th{font-size:11.5px;font-weight:600;color:var(--ink-3);text-align:right;padding:4px 6px;border-bottom:1px solid var(--line-strong);white-space:nowrap}
.pd-card th.t{text-align:left}
.pd-card td{text-align:right;padding:5px 6px;border-bottom:1px solid var(--line);white-space:nowrap}
.pd-card td.t{text-align:left;white-space:normal}
.pd-card tr:last-child td{border-bottom:0}
.pd-kv{display:grid;grid-template-columns:minmax(105px,auto) 1fr;gap:5px 14px;margin:0;font-size:12.5px}
.pd-kv dt{color:var(--ink-3)}
.pd-kv dd{margin:0;font-weight:500;overflow-wrap:anywhere}
.pd-facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid var(--line)}
.pd-fact span{display:block;font-size:11.5px;color:var(--ink-3)}
.pd-fact b{font-size:13px;font-weight:600;color:var(--ink);font-variant-numeric:tabular-nums}
.pd-bars{display:flex;flex-direction:column;gap:7px;margin-top:2px}
.pd-bar{display:grid;grid-template-columns:96px minmax(0,1fr) auto;gap:8px;align-items:center;font-size:12.5px}
.pd-bar .lbl{color:var(--ink-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pd-track{display:block;height:14px;border-radius:4px;background:var(--bg-alt);overflow:hidden}
.pd-fill{display:block;height:100%;border-radius:4px;background:var(--accent-2)}
.pd-fill.is-muted{background:var(--line-strong)}
.pd-fill.is-accent{background:var(--accent)}
.pd-fill.is-equity{background:#be185d}
.pd-bar .val{text-align:right;font-variant-numeric:tabular-nums;font-weight:500;white-space:nowrap}
.pd-up{color:var(--green)}.pd-dn{color:var(--red)}.pd-na{color:var(--ink-4)}
.pd-note{margin:8px 0 0;font-size:12px;color:var(--ink-3);line-height:1.4}
.pd-other{grid-column:1/-1;border-top:1px solid var(--line);padding-top:9px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:baseline;font-size:12.5px;color:var(--ink-2)}
.pd-other b{color:var(--ink)}
.pd-other .item{white-space:nowrap}
.pd-empty{font-size:12.5px;color:var(--ink-3);margin:0}
.pd-card .t-frame{border:0;border-radius:0;max-height:240px}
.pd-card .t-table th{background:transparent;font-size:11.5px;padding:4px 6px}
.pd-card .t-table td{font-size:12.5px;padding:5px 6px}
</style>
<script>
(function(){
  var esc=function(v){return window.tapestr.esc(v);};
  function num(v){if(v==null||v==='')return null;var n=Number(v);return isFinite(n)?n:null;}
  function has(row,code){return !!row&&row[code]!==undefined&&row[code]!==null&&row[code]!=='';}
  function raw(row,code){return has(row,code)?row[code]:null;}
  function fmtMoney(v){
    var n=num(v);if(n==null)return null;var a=Math.abs(n),sign=n<0?'-':'';
    if(a>=1e9)return sign+'$'+(a/1e9).toLocaleString('en-US',{maximumFractionDigits:2})+'b';
    if(a>=1e6)return sign+'$'+(a/1e6).toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:1})+'m';
    if(a>=1e3)return sign+'$'+(a/1e3).toLocaleString('en-US',{maximumFractionDigits:0})+'k';
    return sign+'$'+a.toLocaleString('en-US',{maximumFractionDigits:0});
  }
  function fmtNum(v,d){var n=num(v);return n==null?null:n.toLocaleString('en-US',{minimumFractionDigits:d==null?0:d,maximumFractionDigits:d==null?2:d});}
  function fmtPct(v,d){var n=num(v);return n==null?null:n.toLocaleString('en-US',{minimumFractionDigits:d==null?1:d,maximumFractionDigits:d==null?1:d})+'%';}
  function fmtMult(v,d){var n=num(v);return n==null?null:n.toLocaleString('en-US',{minimumFractionDigits:d==null?1:d,maximumFractionDigits:d==null?1:d})+'x';}
  function fmtDate(v){
    if(v==null||v==='')return null;var s=String(v);
    if(/^\d{4}-\d{2}-\d{2}/.test(s)){var p=s.slice(0,10).split('-');return p[2]+' '+['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(p[1])-1]+' '+p[0];}
    return s;
  }
  function attr(row,code,text,name){
    if(text==null||text==='')return '<span class="pd-na">—</span>';
    return '<span'+window.tapestr.bind.attr(code,row||{},name||code.replace(/_/g,' ')) + '>'+esc(text)+'</span>';
  }
  function derived(text,how,query,column){
    if(text==null||text==='')return '<span class="pd-na">—</span>';
    return '<span'+window.tapestr.bind.derived(how,query,column) + '>'+esc(text)+'</span>';
  }
  function signedPct(delta,base){if(delta==null||base==null||base===0)return null;var p=delta/Math.abs(base)*100;return (p>0?'+':'')+p.toLocaleString('en-US',{minimumFractionDigits:1,maximumFractionDigits:1})+'%';}
  function signed(v,suffix,d){if(v==null)return null;var sign=v>0?'+':v<0?'-':'';return sign+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:d==null?1:d,maximumFractionDigits:d==null?1:d})+(suffix||'');}
  function varianceTone(v,dir){if(v==null||Math.abs(v)<1e-9||!dir)return '';return (v*dir>0)?' pd-up':' pd-dn';}
  function classWord(v){var s=String(v||'').replace(/_/g,' ').toLowerCase();return s?s.charAt(0).toUpperCase()+s.slice(1):null;}
  function card(title,aside,body){return '<section class="pd-card"><h3>'+esc(title)+(aside?'<span>'+esc(aside)+'</span>':'')+'</h3>'+body+'</section>';}
  function kv(rows){
    var h='';
    for(var i=0;i<rows.length;i++){
      var r=rows[i];if(!r||r[1]==null||r[1]===''||r[1]==='<span class="pd-na">—</span>')continue;
      h+='<dt>'+esc(r[0])+'</dt><dd>'+r[1]+'</dd>';
    }
    return h?'<dl class="pd-kv">'+h+'</dl>':'';
  }
  function compareTable(rows){
    if(!rows.length)return '';
    var h='<table><thead><tr><th class="t">Metric</th><th>Entry</th><th>Current</th><th>Variance</th></tr></thead><tbody>';
    for(var i=0;i<rows.length;i++){
      var r=rows[i];
      h+='<tr><td class="t">'+esc(r.label)+'</td><td>'+r.from+'</td><td><b>'+r.to+'</b></td><td class="'+varianceTone(r.v,r.dir)+'">'+(r.variance||'<span class="pd-na">—</span>')+'</td></tr>';
    }
    return h+'</tbody></table>';
  }
  function metricTable(rows){
    if(!rows.length)return '';
    var h='<table><thead><tr><th class="t">Metric</th><th>Value</th></tr></thead><tbody>';
    for(var i=0;i<rows.length;i++)h+='<tr><td class="t">'+esc(rows[i].label)+'</td><td><b>'+rows[i].value+'</b></td></tr>';
    return h+'</tbody></table>';
  }
  function fact(label,html){if(html==null||html===''||html==='<span class="pd-na">—</span>')return '';return '<div class="pd-fact"><span>'+esc(label)+'</span><b>'+html+'</b></div>';}
  function bar(label,pct,html,cls){
    var w=Math.max(0,Math.min(100,pct==null?0:pct));
    return '<div class="pd-bar"><span class="lbl" title="'+esc(label)+'">'+esc(label)+'</span><span class="pd-track"><span class="pd-fill '+(cls||'')+'" style="width:'+w.toFixed(1)+'%"></span></span><span class="val">'+html+'</span></div>';
  }
  function parseEntryMultiple(deal){
    var s=String(raw(deal,'DEAL_PRICING_SUMMARY')||'');
    var m=s.match(/([0-9]+(?:\.[0-9]+)?)\s*x\b/i);
    return m?Number(m[1]):null;
  }
  window.tapestr.onData(function(payload){
    var root=document.getElementById('pd-root');if(!root)return;
    var data=(payload&&payload.data)||{};
    var params=(payload&&payload.params)||{};
    var rows=function(k){return (data[k]&&data[k].rows)||[];};
    var pos=rows('position')[0]||{},sec=rows('security')[0]||{},issuer=rows('issuer')[0]||{},deal=rows('deal')[0]||{},tranche=rows('tranche')[0]||{};
    var props=rows('properties'),capTable=rows('capTable'),classPositions=rows('classPositions'),issuerPositions=rows('issuerPositions');
    var product=String(raw(pos,'POSITION_PRODUCT_TYPE')||'');
    var kind=product==='PRIVATE_EQUITY'?'eq':product==='REAL_ESTATE'?'re':'cr';
    var asOf=params.asOfDate?String(params.asOfDate).slice(0,10):null;
    var cost=num(raw(pos,'POSITION_COST'));if(cost==null)cost=num(raw(pos,'COST_BASIS'));
    var costCode=has(pos,'POSITION_COST')?'POSITION_COST':has(pos,'COST_BASIS')?'COST_BASIS':null;
    var fv=num(raw(pos,'MARKET_VALUE'));
    var mark=num(raw(pos,'POSITION_MARK')),markCode=has(pos,'POSITION_MARK')?'POSITION_MARK':has(pos,'FAIR_MARKET_PRICE')?'FAIR_MARKET_PRICE':null;
    if(mark==null)mark=num(raw(pos,'FAIR_MARKET_PRICE'));
    var irr=num(raw(pos,'POSITION_GROSS_IRR'));
    var income=num(raw(pos,'POSITION_INCOME'));
    var unfunded=num(raw(pos,'UNFUNDED_COMMITMENT_AMOUNT'));
    var unrealized=cost!=null&&fv!=null?fv-cost:null;
    var moic=cost&&fv!=null?fv/cost:null;
    var ebitda=num(raw(issuer,'PE_LTM_EBITDA'));
    var multiple=num(raw(issuer,'PE_EV_MULTIPLE'));
    var entryEV=num(raw(issuer,'PE_ENTRY_ENTERPRISE_VALUE'));
    var directEV=num(raw(issuer,'PE_ENTERPRISE_VALUE'));
    var curEV=directEV;if(curEV==null&&ebitda!=null&&multiple!=null)curEV=ebitda*multiple;
    var entryMultiple=parseEntryMultiple(deal);
    var entryEbitda=entryEV!=null&&entryMultiple?entryEV/entryMultiple:null;
    var cards=[];

    if(kind==='eq'){
      var eqRows=[];
      var evVar=entryEV!=null&&curEV!=null?curEV-entryEV:null;
      if(entryEV!=null||curEV!=null)eqRows.push({
        label:'Enterprise value',
        from:attr(issuer,'PE_ENTRY_ENTERPRISE_VALUE',fmtMoney(entryEV),'Entry enterprise value'),
        to:directEV!=null?attr(issuer,'PE_ENTERPRISE_VALUE',fmtMoney(directEV),'Enterprise value'):derived(fmtMoney(curEV),'Current enterprise value: PE_LTM_EBITDA × PE_EV_MULTIPLE.','issuer','PE_LTM_EBITDA'),
        v:evVar,variance:derived(signedPct(evVar,entryEV),'Current enterprise value less entry enterprise value, over entry enterprise value.'),dir:1
      });
      var multVar=entryMultiple!=null&&multiple!=null?multiple-entryMultiple:null;
      if(entryMultiple!=null||multiple!=null)eqRows.push({
        label:'EV / EBITDA',
        from:derived(fmtMult(entryMultiple),'Entry multiple read from the deal pricing summary.','deal','DEAL_PRICING_SUMMARY'),
        to:attr(issuer,'PE_EV_MULTIPLE',fmtMult(multiple),'EV / EBITDA multiple'),
        v:multVar,variance:derived(signed(multVar,'x',1),'Current EV / EBITDA multiple less entry multiple.'),dir:1
      });
      var ebitdaVar=entryEbitda!=null&&ebitda!=null?ebitda-entryEbitda:null;
      if(entryEbitda!=null||ebitda!=null)eqRows.push({
        label:'LTM EBITDA',
        from:derived(fmtMoney(entryEbitda),'Entry EBITDA: entry enterprise value divided by entry EV / EBITDA multiple.'),
        to:attr(issuer,'PE_LTM_EBITDA',fmtMoney(ebitda),'LTM EBITDA'),
        v:ebitdaVar,variance:derived(signedPct(ebitdaVar,entryEbitda),'Current LTM EBITDA less entry EBITDA, over entry EBITDA.'),dir:1
      });
      if(eqRows.length)cards.push(card('Entry vs current','Underwritten at entry vs latest',compareTable(eqRows)));
    } else {
      var metricRows=[];
      function addMetric(label,row,code,fmt,name){
        var val=raw(row,code);if(val==null)return;
        metricRows.push({label:label,value:attr(row,code,fmt(val),name||label)});
      }
      if(kind==='re'){
        addMetric('LTV',deal,'DEAL_LTV',function(v){return fmtPct(v,1);});
        addMetric('DSCR',deal,'DEAL_DSCR',function(v){return fmtMult(v,2);});
        addMetric('Facility size',deal,'DEAL_FACILITY_SIZE',fmtMoney);
        if(props.length)addMetric('Appraised cap rate',props[0],'RE_APPRAISAL_CAP_RATE',function(v){return fmtPct(v,1);});
        addMetric('Sector',deal,'DEAL_SECTOR',function(v){return String(v);});
        if(!metricRows.length){addMetric('Net leverage',pos,'POSITION_LEVERAGE',function(v){return fmtMult(v,1);});addMetric('Coupon',pos,'POSITION_COUPON',function(v){return String(v);});}
      } else {
        addMetric('Net leverage',deal,'DEAL_LEVERAGE_TOTAL',function(v){return fmtMult(v,1);});
        if(!metricRows.length)addMetric('Position leverage',pos,'POSITION_LEVERAGE',function(v){return fmtMult(v,1);});
        addMetric('Interest cover',deal,'DEAL_INTEREST_COVERAGE',function(v){return fmtMult(v,1);});
        addMetric('LTV',deal,'DEAL_LTV',function(v){return fmtPct(v,1);});
        addMetric('DSCR',deal,'DEAL_DSCR',function(v){return fmtMult(v,2);});
        addMetric('Advance rate',deal,'DEAL_ADVANCE_RATE',function(v){return fmtPct(v,1);});
        addMetric('EBITDA',deal,'DEAL_EBITDA',fmtMoney);
        addMetric('Facility size',deal,'DEAL_FACILITY_SIZE',fmtMoney);
      }
      if(metricRows.length)cards.push(card(kind==='re'?'Deal metrics':'Credit metrics',kind==='re'?'Latest on file':'Deal and position',metricTable(metricRows)));
    }

    var terms=[];
    var instrument=raw(sec,'INSTRUMENT_TYPE')||raw(sec,'ASSET_CLASS');
    if(instrument)terms.push(['Instrument',attr(sec,raw(sec,'INSTRUMENT_TYPE')?'INSTRUMENT_TYPE':'ASSET_CLASS',classWord(instrument),'Instrument')]);
    if(has(sec,'PE_CLASS_KIND')){
      var ck=classWord(sec.PE_CLASS_KIND);
      if(has(sec,'PE_CLASS_RANK'))ck+=' · rank '+sec.PE_CLASS_RANK;
      terms.push(['Class',attr(sec,'PE_CLASS_KIND',ck,'PE class')]);
    }
    if(has(sec,'LIEN_PRIORITY'))terms.push(['Lien / ranking',attr(sec,'LIEN_PRIORITY',classWord(sec.LIEN_PRIORITY),'Lien priority')]);
    else if(has(tranche,'TRANCHE_SENIORITY'))terms.push(['Lien / ranking',attr(tranche,'TRANCHE_SENIORITY',tranche.TRANCHE_SENIORITY,'Tranche seniority')]);
    if(has(sec,'COUPON_RATE')){
      var cp=fmtPct(sec.COUPON_RATE,3);
      if(has(sec,'COUPON_TYPE'))cp+=' '+String(sec.COUPON_TYPE).toLowerCase();
      terms.push(['Coupon',attr(sec,'COUPON_RATE',cp,'Coupon rate')]);
    } else if(has(pos,'POSITION_COUPON'))terms.push(['Coupon',attr(pos,'POSITION_COUPON',pos.POSITION_COUPON,'Coupon')]);
    else if(has(tranche,'TRANCHE_PRICING'))terms.push(['Pricing',attr(tranche,'TRANCHE_PRICING',tranche.TRANCHE_PRICING,'Tranche pricing')]);
    if(has(sec,'SPREAD_BPS'))terms.push(['Spread',attr(sec,'SPREAD_BPS',fmtNum(sec.SPREAD_BPS,0)+' bps','Spread (bps)')]);
    if(has(sec,'MATURITY_DATE'))terms.push(['Maturity',attr(sec,'MATURITY_DATE',fmtDate(sec.MATURITY_DATE),'Maturity')]);
    else if(has(deal,'DEAL_MATURITY_DATE'))terms.push(['Maturity',attr(deal,'DEAL_MATURITY_DATE',fmtDate(deal.DEAL_MATURITY_DATE),'Deal maturity')]);
    if(has(issuer,'PE_ENTRY_DATE'))terms.push(['Entry date',attr(issuer,'PE_ENTRY_DATE',fmtDate(issuer.PE_ENTRY_DATE),'Entry date')]);
    if(has(issuer,'PE_ENTRY_ENTERPRISE_VALUE'))terms.push(['Entry EV',attr(issuer,'PE_ENTRY_ENTERPRISE_VALUE',fmtMoney(issuer.PE_ENTRY_ENTERPRISE_VALUE),'Entry enterprise value')]);
    if(curEV!=null)terms.push(['Current EV',directEV!=null?attr(issuer,'PE_ENTERPRISE_VALUE',fmtMoney(directEV),'Enterprise value'):derived(fmtMoney(curEV),'Current enterprise value: PE_LTM_EBITDA × PE_EV_MULTIPLE.','issuer','PE_LTM_EBITDA')]);
    if(ebitda!=null)terms.push(['LTM EBITDA',attr(issuer,'PE_LTM_EBITDA',fmtMoney(ebitda),'LTM EBITDA')]);
    if(multiple!=null)terms.push(['EV / EBITDA',attr(issuer,'PE_EV_MULTIPLE',fmtMult(multiple),'EV / EBITDA multiple')]);
    if(has(issuer,'PE_CASH_BALANCE'))terms.push(['Cash',attr(issuer,'PE_CASH_BALANCE',fmtMoney(issuer.PE_CASH_BALANCE),'Cash')]);
    if(has(tranche,'TRANCHE_HOLD_PCT'))terms.push(['Our hold of tranche',attr(tranche,'TRANCHE_HOLD_PCT',fmtPct(tranche.TRANCHE_HOLD_PCT,1),'Our hold')]);
    if(has(deal,'DEAL_PRICING_SUMMARY'))terms.push(['Deal pricing',attr(deal,'DEAL_PRICING_SUMMARY',deal.DEAL_PRICING_SUMMARY,'Deal pricing')]);
    if(unfunded!=null)terms.push(['Unfunded commitment',attr(pos,'UNFUNDED_COMMITMENT_AMOUNT',fmtMoney(unfunded),'Unfunded commitment')]);
    if(has(issuer,'entity_name'))terms.push(['Issuer',attr(issuer,'ENTITY_NAME',issuer.entity_name,'Issuer name')]);
    var termsBody=kv(terms);
    if(termsBody){
      if(has(deal,'DEAL_DESCRIPTION'))termsBody+='<p class="pd-note">'+attr(deal,'DEAL_DESCRIPTION',deal.DEAL_DESCRIPTION,'Deal description')+'</p>';
      cards.push(card('Terms',null,termsBody));
    }

    if(kind==='eq'){
      var unitsOut=num(raw(sec,'PE_UNITS_OUTSTANDING'));
      var ourPositions=classPositions.length?classPositions:(has(pos,'SHARES_HELD')?[pos]:[]);
      var ourUnits=0;
      for(var i=0;i<ourPositions.length;i++)ourUnits+=num(raw(ourPositions[i],'SHARES_HELD'))||0;
      if(unitsOut&&unitsOut>0){
        var bars='',capSum=0;
        if(ourUnits>0){
          var ourPct=ourUnits/unitsOut*100;
          bars+=bar('Our funds',ourPct,derived(fmtPct(ourPct,1),'Shares held by our funds in this class divided by the class units outstanding.'),'is-equity');
        }
        for(var j=0;j<capTable.length&&j<5;j++){
          var u=num(raw(capTable[j],'CAPSTACK_HOLDER_UNITS'));if(!u)continue;capSum+=u;
          var hp=u/unitsOut*100;if(hp<0.05)continue;
          bars+=bar(capTable[j].CAPSTACK_HOLDER_NAME||'Holder',hp,derived(fmtPct(hp,1),'Holder units divided by the class units outstanding.','capTable','CAPSTACK_HOLDER_UNITS'),'is-muted');
        }
        var rest=unitsOut-ourUnits-capSum;
        if(rest>unitsOut*0.005){
          var rp=rest/unitsOut*100;
          bars+=bar('Other / unlisted',rp,derived(fmtPct(rp,1),'Class units outstanding not held by our funds or listed cap table holders.'),'');
        }
        if(bars){
          var ownNote='Class units outstanding: '+fmtNum(unitsOut,0)+'. Our funds hold '+fmtNum(ourUnits,0)+' units.'+(asOf?' As of '+asOf+'.':'');
          cards.push(card('Class ownership',classWord(sec.PE_CLASS_KIND),'<div class="pd-bars">'+bars+'</div><p class="pd-note">'+esc(ownNote)+'</p>'));
        }
      }
    } else if(kind==='re'){
      if(props.length){
        var propCols=[
          {key:'entity_name',label:'Property'},
          {key:'RE_PROPERTY_TYPE',label:'Type',format:function(v){return classWord(v);}},
          {key:'RE_CITY',label:'City'},
          {key:'RE_STATE',label:'State'},
          {key:'RE_RENTABLE_SF',label:'Rentable sf',format:function(v){return fmtNum(v,0);}},
          {key:'RE_UNITS',label:'Units',format:function(v){return fmtNum(v,0);}},
          {key:'RE_APPRAISAL_CAP_RATE',label:'Cap rate',format:function(v){return fmtPct(v,1);}},
          {key:'RE_APPRAISED_VALUE',label:'Appraised',format:fmtMoney}
        ];
        var tbl=window.tapestr.table(null,props,propCols);
        cards.push(card('Properties',props.length+' asset'+(props.length===1?'':'s'),'<div style="overflow-x:auto">'+tbl+'</div>'));
      } else {
        var dealRows=[];
        if(has(deal,'DEAL_DESCRIPTION'))dealRows.push(['Description',attr(deal,'DEAL_DESCRIPTION',deal.DEAL_DESCRIPTION,'Deal description')]);
        if(has(deal,'DEAL_SECTOR'))dealRows.push(['Sector',attr(deal,'DEAL_SECTOR',deal.DEAL_SECTOR,'Sector')]);
        if(has(deal,'DEAL_FACILITY_SIZE'))dealRows.push(['Facility',attr(deal,'DEAL_FACILITY_SIZE',fmtMoney(deal.DEAL_FACILITY_SIZE),'Facility size')]);
        if(has(deal,'DEAL_LTV'))dealRows.push(['LTV',attr(deal,'DEAL_LTV',fmtPct(deal.DEAL_LTV,1),'LTV')]);
        if(has(deal,'DEAL_DSCR'))dealRows.push(['DSCR',attr(deal,'DEAL_DSCR',fmtMult(deal.DEAL_DSCR,2),'DSCR')]);
        if(has(deal,'DEAL_PRICING_SUMMARY'))dealRows.push(['Pricing',attr(deal,'DEAL_PRICING_SUMMARY',deal.DEAL_PRICING_SUMMARY,'Pricing')]);
        var dealBody=kv(dealRows);
        if(dealBody)cards.push(card('Deal',null,dealBody));
      }
    } else {
      var coll=[];
      if(has(sec,'ASSET_CLASS'))coll.push(['Security',attr(sec,'ASSET_CLASS',classWord(sec.ASSET_CLASS),'Asset class')]);
      if(has(deal,'DEAL_COLLATERAL_TYPE'))coll.push(['Collateral',attr(deal,'DEAL_COLLATERAL_TYPE',classWord(deal.DEAL_COLLATERAL_TYPE),'Collateral type')]);
      if(has(deal,'DEAL_ADVANCE_RATE'))coll.push(['Advance rate',attr(deal,'DEAL_ADVANCE_RATE',fmtPct(deal.DEAL_ADVANCE_RATE,1),'Advance rate')]);
      if(has(deal,'DEAL_LOANS_OUTSTANDING'))coll.push(['Loans outstanding',attr(deal,'DEAL_LOANS_OUTSTANDING',fmtMoney(deal.DEAL_LOANS_OUTSTANDING),'Loans outstanding')]);
      if(has(deal,'DEAL_FACILITY_SIZE'))coll.push(['Facility size',attr(deal,'DEAL_FACILITY_SIZE',fmtMoney(deal.DEAL_FACILITY_SIZE),'Facility size')]);
      if(has(tranche,'TRANCHE_HOLD_PCT'))coll.push(['Our hold of tranche',attr(tranche,'TRANCHE_HOLD_PCT',fmtPct(tranche.TRANCHE_HOLD_PCT,1),'Our hold')]);
      if(has(deal,'DEAL_ABF_SUBTYPE'))coll.push(['ABF subtype',attr(deal,'DEAL_ABF_SUBTYPE',classWord(deal.DEAL_ABF_SUBTYPE),'ABF subtype')]);
      if(has(deal,'DEAL_PRICING_SUMMARY'))coll.push(['Pricing',attr(deal,'DEAL_PRICING_SUMMARY',deal.DEAL_PRICING_SUMMARY,'Deal pricing')]);
      if(has(tranche,'TRANCHE_CALL_PROTECTION'))coll.push(['Call protection',attr(tranche,'TRANCHE_CALL_PROTECTION',tranche.TRANCHE_CALL_PROTECTION,'Call protection')]);
      if(has(deal,'DEAL_DESCRIPTION'))coll.push(['Summary',attr(deal,'DEAL_DESCRIPTION',deal.DEAL_DESCRIPTION,'Deal description')]);
      var collBody=kv(coll);
      if(collBody)cards.push(card('Collateral',null,collBody));
    }

    var valBars='';
    var maxAmt=Math.max(cost||0,fv||0,unfunded||0,1);
    if(cost!=null&&costCode)valBars+=bar('Cost',cost/maxAmt*100,attr(pos,costCode,fmtMoney(cost),'Cost'),'is-muted');
    if(fv!=null)valBars+=bar('Fair value',fv/maxAmt*100,attr(pos,'MARKET_VALUE',fmtMoney(fv),'Market value'),'is-accent');
    if(unfunded!=null&&unfunded>0)valBars+=bar('Unfunded',unfunded/maxAmt*100,attr(pos,'UNFUNDED_COMMITMENT_AMOUNT',fmtMoney(unfunded),'Unfunded commitment'),'');
    var facts='';
    facts+=fact('MOIC',derived(moic!=null?fmtMult(moic,2):null,'Fair value divided by cost.','position','MARKET_VALUE'));
    facts+=fact('Unrealized',derived(unrealized!=null?(unrealized>0?'+':'')+fmtMoney(unrealized):null,'Fair value less cost.','position','MARKET_VALUE'));
    facts+=fact('Gross IRR',attr(pos,'POSITION_GROSS_IRR',fmtPct(irr,1),'Gross IRR'));
    facts+=fact('Mark',markCode?attr(pos,markCode,fmtNum(mark,markCode==='POSITION_MARK'?1:2),'Mark'):null);
    facts+=fact('Income',attr(pos,'POSITION_INCOME',fmtMoney(income),'Income'));
    if(valBars||facts){
      var valBody=(valBars?'<div class="pd-bars">'+valBars+'</div>':'')+(facts?'<div class="pd-facts">'+facts+'</div>':'');
      cards.push(card('Valuation','Cost vs fair value'+(asOf?' · '+asOf:''),valBody));
    }

    var other='';
    var otherPositions=[];
    for(var k=0;k<issuerPositions.length;k++){
      if(issuerPositions[k].entity_id!==pos.entity_id)otherPositions.push(issuerPositions[k]);
    }
    if(otherPositions.length){
      var total=0;for(var m=0;m<issuerPositions.length;m++)total+=num(issuerPositions[m].MARKET_VALUE)||0;
      var items='';
      for(var n=0;n<otherPositions.length&&n<6;n++){
        items+='<span class="item">'+attr(otherPositions[n],'ENTITY_NAME',otherPositions[n].entity_name,'Position')+' · '+attr(otherPositions[n],'MARKET_VALUE',fmtMoney(otherPositions[n].MARKET_VALUE),'Market value')+'</span>';
      }
      if(otherPositions.length>6)items+='<span class="pd-na">+'+(otherPositions.length-6)+' more</span>';
      other='<div class="pd-other"><b>Other exposure to '+esc(issuer.entity_name||'this issuer')+':</b>'+items+'<span class="pd-na">Total issuer fair value '+derived(fmtMoney(total),'Sum of fair value across every position in this issuer at the As Of date.','issuerPositions','MARKET_VALUE')+'</span></div>';
    }

    if(!cards.length&&!other){root.innerHTML='<p class="pd-empty">No detail is on file for this position at the As Of date.</p>';return;}
    root.innerHTML='<div class="pd-grid">'+cards.join('')+other+'</div>';
  });
})();
</script>

$html$;

    v_position jsonb := $q${"key":"position","label":"Position","start":"CONTEXT","includeAnchor":true,"path":[],"lookups":[{"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"}],"select":["entity_code","entity_name","POSITION_PRODUCT_TYPE","POSITION_STRATEGY","POSITION_TYPE","POSITION_COST","COST_BASIS","MARKET_VALUE","POSITION_INCOME","POSITION_MARK","FAIR_MARKET_PRICE","POSITION_GROSS_IRR","POSITION_LEVERAGE","POSITION_COUPON","POSITION_IS_FLOATING","FUNDED_PAR_AMOUNT","UNFUNDED_COMMITMENT_AMOUNT","SHARES_HELD","TRADE_DATE","POSITION_CURRENCY","fund.entity_name"],"limit":1}$q$::jsonb;

    v_security jsonb := $q${"key":"security","label":"Security","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY"}],"select":["entity_code","entity_name","ASSET_CLASS","INSTRUMENT_TYPE","LIEN_PRIORITY","MATURITY_DATE","COUPON_TYPE","COUPON_RATE","SPREAD_BPS","ABS_CLASS_PRIORITY","ABS_IS_RESIDUAL","PE_CLASS_KIND","PE_CLASS_RANK","PE_UNITS_OUTSTANDING","PE_ISSUE_PRICE","PE_PREF_RATE_PCT","PE_LIQ_PREF_MULTIPLE","PE_PARTICIPATING","PE_CONVERSION_RATIO","PE_STRIKE_PRICE","PE_VESTED_PCT","CURRENT_OUTSTANDING_AMOUNT","ORIGINAL_PRINCIPAL_AMOUNT","ISSUANCE_DATE","PIK_TOGGLE_FLAG","IS_FIXED_RATE","PRICE","SECURITY_DESCRIPTION"],"limit":5}$q$::jsonb;

    v_issuer jsonb := $q${"key":"issuer","label":"Issuer","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY"},{"direction":"DOWN","relationshipCode":"SECURITY_ISSUER","domainCode":"ISSUER"}],"select":["entity_code","entity_name","SECTOR","COUNTRY","INDUSTRY","PE_ENTRY_DATE","PE_ENTRY_ENTERPRISE_VALUE","PE_LTM_EBITDA","PE_EV_MULTIPLE","PE_ENTERPRISE_VALUE","PE_CASH_BALANCE"],"limit":1}$q$::jsonb;

    v_deal jsonb := $q${"key":"deal","label":"Deal","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_TRANCHE","domainCode":"DEAL_TRANCHE"},{"direction":"DOWN","relationshipCode":"TRANCHE_DEAL","domainCode":"DEAL"}],"select":["entity_code","entity_name","DEAL_STRATEGY","DEAL_ABF_SUBTYPE","DEAL_TYPE","DEAL_SECTOR","DEAL_STAGE","DEAL_FACILITY_SIZE","DEAL_VALUE","DEAL_PRICING_SUMMARY","DEAL_LEVERAGE_TOTAL","DEAL_LEVERAGE_SENIOR","DEAL_INTEREST_COVERAGE","DEAL_ADVANCE_RATE","DEAL_LTV","DEAL_DSCR","DEAL_EBITDA","DEAL_MATURITY_DATE","DEAL_TARGET_CLOSE_DATE","DEAL_DESCRIPTION","DEAL_COLLATERAL_TYPE","DEAL_LOANS_OUTSTANDING"],"limit":5}$q$::jsonb;

    v_tranche jsonb := $q${"key":"tranche","label":"Tranche","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_TRANCHE","domainCode":"DEAL_TRANCHE"}],"select":["entity_code","entity_name","TRANCHE_PRICING","TRANCHE_RANK","TRANCHE_SENIORITY","TRANCHE_HOLD_PCT","TRANCHE_SIZE","TRANCHE_HOLD_AMOUNT","TRANCHE_CALL_PROTECTION","TRANCHE_CASH_COUPON","TRANCHE_DRAW_PERIOD_MONTHS","TRANCHE_COMMITMENT_FEE_PCT"],"limit":5}$q$::jsonb;

    v_properties jsonb := $q${"key":"properties","label":"Properties","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_TRANCHE","domainCode":"DEAL_TRANCHE"},{"direction":"DOWN","relationshipCode":"TRANCHE_DEAL","domainCode":"DEAL"},{"direction":"UP","relationshipCode":"RE_PROPERTY_DEAL","domainCode":"RE_PROPERTY"}],"select":["entity_code","entity_name","RE_PROPERTY_TYPE","RE_CITY","RE_STATE","RE_RENTABLE_SF","RE_UNITS","RE_APPRAISAL_CAP_RATE","RE_APPRAISAL_DATE","RE_APPRAISED_VALUE","RE_LIEN_POSITION","RE_BUSINESS_PLAN"],"limit":20}$q$::jsonb;

    v_cap_table jsonb := $q${"key":"capTable","label":"Cap table","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY"},{"direction":"UP","relationshipCode":"CAPSTACK_HOLDER_SECURITY","domainCode":"CAPITAL_STACK_HOLDER"}],"select":["entity_code","entity_name","CAPSTACK_HOLDER_NAME","CAPSTACK_HOLDER_KIND","CAPSTACK_HOLDER_UNITS","CAPSTACK_HOLDER_COST","CAPSTACK_HOLDER_NOTE"],"limit":50}$q$::jsonb;

    v_class_positions jsonb := $q${"key":"classPositions","label":"Positions in this class","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY"},{"direction":"UP","relationshipCode":"POSITION_SECURITY","domainCode":"POSITION"}],"lookups":[{"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"}],"select":["entity_code","entity_name","SHARES_HELD","MARKET_VALUE","POSITION_COST","fund.entity_name"],"limit":30}$q$::jsonb;

    v_issuer_positions jsonb := $q${"key":"issuerPositions","label":"Other positions in this issuer","start":"CONTEXT","path":[{"direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY"},{"direction":"DOWN","relationshipCode":"SECURITY_ISSUER","domainCode":"ISSUER"},{"direction":"UP","relationshipCode":"SECURITY_ISSUER","domainCode":"SECURITY"},{"direction":"UP","relationshipCode":"POSITION_SECURITY","domainCode":"POSITION"}],"lookups":[{"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"}],"select":["entity_code","entity_name","MARKET_VALUE","POSITION_PRODUCT_TYPE","SHARES_HELD","fund.entity_name"],"limit":30}$q$::jsonb;

    v_parameters jsonb := '[]'::jsonb;

    v_rules_dl jsonb := $q${"logic":"AND","conditions":[{"attributeCode":"POSITION_PRODUCT_TYPE","operator":"equals","value":"DIRECT_LENDING"}]}$q$::jsonb;
    v_rules_abf jsonb := $q${"logic":"AND","conditions":[{"attributeCode":"POSITION_PRODUCT_TYPE","operator":"equals","value":"ASSET_BASED_FINANCE"}]}$q$::jsonb;
    v_rules_re jsonb := $q${"logic":"AND","conditions":[{"attributeCode":"POSITION_PRODUCT_TYPE","operator":"equals","value":"REAL_ESTATE"}]}$q$::jsonb;
    v_rules_pe jsonb := $q${"logic":"AND","conditions":[{"attributeCode":"POSITION_PRODUCT_TYPE","operator":"equals","value":"PRIVATE_EQUITY"}]}$q$::jsonb;
BEGIN
    INSERT INTO public.dashboard_templates (
        dashboard_code, dashboard_name, description, domain_code, family_code,
        applicability_rules, qualification_priority, html_template, data_queries, parameters, is_active, metadata
    ) VALUES
    ('POSITION_DETAIL_DIRECT_LENDING', 'Direct lending position detail',
     'Credit metrics, terms, collateral and valuation for a direct lending position.',
     'POSITION', 'POSITION_DETAIL', v_rules_dl, 10, v_html,
     jsonb_build_array(v_position, v_security, v_issuer, v_deal, v_tranche, v_issuer_positions), v_parameters, TRUE, '{"seed":"positionViewsDashboards"}'::jsonb),
    ('POSITION_DETAIL_ABF', 'Asset-based finance position detail',
     'Credit metrics, collateral, terms and valuation for an asset-based finance position.',
     'POSITION', 'POSITION_DETAIL', v_rules_abf, 10, v_html,
     jsonb_build_array(v_position, v_security, v_issuer, v_deal, v_tranche, v_issuer_positions), v_parameters, TRUE, '{"seed":"positionViewsDashboards"}'::jsonb),
    ('POSITION_DETAIL_REAL_ESTATE', 'Real estate position detail',
     'Deal metrics, terms, properties or deal details, and valuation for a real estate position.',
     'POSITION', 'POSITION_DETAIL', v_rules_re, 10, v_html,
     jsonb_build_array(v_position, v_security, v_issuer, v_deal, v_tranche, v_properties, v_issuer_positions), v_parameters, TRUE, '{"seed":"positionViewsDashboards"}'::jsonb),
    ('POSITION_DETAIL_PRIVATE_EQUITY', 'Private equity position detail',
     'Entry vs current metrics, terms, class ownership and valuation for a private equity position.',
     'POSITION', 'POSITION_DETAIL', v_rules_pe, 10, v_html,
     jsonb_build_array(v_position, v_security, v_issuer, v_deal, v_tranche, v_cap_table, v_class_positions, v_issuer_positions), v_parameters, TRUE, '{"seed":"positionViewsDashboards"}'::jsonb),
    ('POSITION_DETAIL_GENERIC', 'Position detail',
     'Fallback position detail for any position without a product-specific dashboard.',
     'POSITION', 'POSITION_DETAIL', '{"logic":"AND","conditions":[]}'::jsonb, 100, v_html,
     jsonb_build_array(v_position, v_security, v_issuer, v_deal, v_tranche, v_issuer_positions), v_parameters, TRUE, '{"seed":"positionViewsDashboards"}'::jsonb)
    ON CONFLICT (dashboard_code) DO UPDATE SET
        dashboard_name = EXCLUDED.dashboard_name,
        description = EXCLUDED.description,
        domain_code = EXCLUDED.domain_code,
        family_code = EXCLUDED.family_code,
        applicability_rules = EXCLUDED.applicability_rules,
        qualification_priority = EXCLUDED.qualification_priority,
        html_template = EXCLUDED.html_template,
        data_queries = EXCLUDED.data_queries,
        parameters = EXCLUDED.parameters,
        is_active = EXCLUDED.is_active,
        metadata = EXCLUDED.metadata,
        updated_at = NOW();
END $$;

-- 4. The example saved views, for every client that holds positions.
DO $$
DECLARE
    v_lookups jsonb := $j$[
      {"alias":"fund","direction":"DOWN","relationshipCode":"POSITION_FUND","domainCode":"FUND","label":"Fund"},
      {"alias":"sec","direction":"DOWN","relationshipCode":"POSITION_SECURITY","domainCode":"SECURITY","label":"Security"},
      {"alias":"iss","from":"sec","direction":"DOWN","relationshipCode":"SECURITY_ISSUER","domainCode":"ISSUER","label":"Issuer"}
    ]$j$::jsonb;
    v_columns jsonb := $j$[
      {"field":"entity_name","label":"Position","pinned":true,"section":"Position Details"},
      {"field":"fund.entity_name","label":"Fund","section":"Position Details"},
      {"field":"POSITION_PRODUCT_TYPE","label":"Product type","section":"Position Details"},
      {"field":"POSITION_STRATEGY","label":"Strategy","section":"Position Details"},
      {"field":"MARKET_VALUE","label":"Fair value","section":"Position Details"},
      {"field":"POSITION_COST","label":"Cost","section":"Position Details"},
      {"field":"sec.entity_name","label":"Security","section":"Security Details"},
      {"field":"iss.entity_name","label":"Issuer","section":"Security Details"},
      {"field":"iss.SECTOR","label":"Sector","section":"Security Details"},
      {"field":"sec.MATURITY_DATE","label":"Maturity","section":"Security Details"},
      {"field":"POSITION_MARK","label":"Mark","section":"Performance"},
      {"field":"POSITION_GROSS_IRR","label":"Gross IRR","section":"Performance"},
      {"field":"POSITION_INCOME","label":"Income","section":"Performance"},
      {"field":"POSITION_COUPON","label":"Coupon","section":"Underwriting","set":"Direct Lending","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"DIRECT_LENDING"}]},
      {"field":"POSITION_LEVERAGE","label":"Leverage","section":"Underwriting","set":"Direct Lending","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"DIRECT_LENDING"}]},
      {"field":"sec.ABS_CLASS_PRIORITY","label":"Class priority","section":"Current","set":"ABF","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"ASSET_BASED_FINANCE"}]},
      {"field":"sec.SPREAD_BPS","label":"Spread (bps)","section":"Current","set":"ABF","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"ASSET_BASED_FINANCE"}]},
      {"field":"sec.LIEN_PRIORITY","label":"Lien","section":"Current","set":"Real estate","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"REAL_ESTATE"}]},
      {"field":"sec.ASSET_CLASS","label":"Security asset class","section":"Current","set":"Private equity","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"PRIVATE_EQUITY"}]},
      {"field":"sec.PE_CLASS_KIND","label":"PE class","section":"Current","set":"Private equity","when":[{"field":"POSITION_PRODUCT_TYPE","operator":"equals","value":"PRIVATE_EQUITY"}]}
    ]$j$::jsonb;
    v_facets jsonb := $j$[
      {"field":"POSITION_PRODUCT_TYPE","label":"Product type"},
      {"field":"fund.entity_name","label":"Fund"}
    ]$j$::jsonb;
    v_kpis jsonb := $j$[
      {"label":"Positions","aggregate":"count"},
      {"label":"Fair value","field":"MARKET_VALUE","aggregate":"sum","format":"money"},
      {"label":"Cost","field":"POSITION_COST","aggregate":"sum","format":"money"},
      {"label":"Average mark","field":"POSITION_MARK","aggregate":"avg","format":"number"},
      {"label":"Gross IRR (weighted)","field":"POSITION_GROSS_IRR","aggregate":"weighted_avg","weightField":"MARKET_VALUE","format":"percent"}
    ]$j$::jsonb;
    v_highlights jsonb := $j$[
      {"field":"POSITION_GROSS_IRR","tone":"negative","when":[{"field":"POSITION_GROSS_IRR","operator":"lt","value":0}]},
      {"field":"POSITION_MARK","tone":"warning","badge":true,"when":[{"field":"POSITION_MARK","operator":"lt","value":95}]},
      {"field":"POSITION_PRODUCT_TYPE","tone":"info","badge":true,"when":[{"field":"POSITION_PRODUCT_TYPE","operator":"is_not_null"}]}
    ]$j$::jsonb;
    v_detail jsonb := $j$[
      {"title":"Position detail","kind":"dashboard","dashboardFamily":"POSITION_DETAIL"}
    ]$j$::jsonb;
    v_row_group jsonb := '["fund.entity_name"]'::jsonb;
    v_sort jsonb := '[{"field":"MARKET_VALUE","dir":"desc"}]'::jsonb;

    v_filters jsonb := $j$[
      {"code":"POSITION_DIRECT_LENDING","name":"Direct lending positions","product":"DIRECT_LENDING"},
      {"code":"POSITION_ASSET_BASED_FINANCE","name":"ABF positions","product":"ASSET_BASED_FINANCE"},
      {"code":"POSITION_REAL_ESTATE","name":"Real estate positions","product":"REAL_ESTATE"},
      {"code":"POSITION_PRIVATE_EQUITY","name":"Private equity positions","product":"PRIVATE_EQUITY"}
    ]$j$::jsonb;
    v_views jsonb := $j$[
      {"name":"All positions by fund","order":0,"filter":null},
      {"name":"Direct lending positions","order":1,"filter":"POSITION_DIRECT_LENDING"},
      {"name":"ABF positions","order":2,"filter":"POSITION_ASSET_BASED_FINANCE"},
      {"name":"Real estate positions","order":3,"filter":"POSITION_REAL_ESTATE"},
      {"name":"Private equity positions","order":4,"filter":"POSITION_PRIVATE_EQUITY"}
    ]$j$::jsonb;

    v_client uuid;
    v_filter jsonb;
    v_view jsonb;
    v_filter_id uuid;
    v_view_id uuid;
BEGIN
    FOR v_client IN
        SELECT DISTINCT me.client_id
        FROM entity_instances.master_entities me
        WHERE me.domain_code = 'POSITION' AND me.is_active AND me.client_id IS NOT NULL
    LOOP
        -- Population filters narrow the product views to one product family.
        FOR v_filter IN SELECT value FROM jsonb_array_elements(v_filters) LOOP
            INSERT INTO public.population_filters (client_id, domain_code, filter_name, description, conditions, population_code)
            VALUES (
                v_client, 'POSITION',
                v_filter->>'name',
                'Positions in the ' || replace(v_filter->>'name', ' positions', '') || ' product family.',
                jsonb_build_array(jsonb_build_object(
                    'appliesTo', 'BASE',
                    'conditionGroup', 1,
                    'conditionOrder', 1,
                    'attributeCode', 'POSITION_PRODUCT_TYPE',
                    'operator', 'equals',
                    'value', v_filter->>'product',
                    'logicOperator', 'AND'
                )),
                v_filter->>'code'
            )
            ON CONFLICT (client_id, population_code) WHERE population_code IS NOT NULL DO UPDATE SET
                filter_name = EXCLUDED.filter_name,
                description = EXCLUDED.description,
                conditions = EXCLUDED.conditions,
                updated_at = NOW();
        END LOOP;

        -- Saved views.
        FOR v_view IN SELECT value FROM jsonb_array_elements(v_views) LOOP
            v_filter_id := NULL;
            IF v_view->>'filter' IS NOT NULL THEN
                SELECT id INTO v_filter_id FROM public.population_filters
                WHERE client_id = v_client AND domain_code = 'POSITION' AND population_code = v_view->>'filter' LIMIT 1;
            END IF;
            SELECT id INTO v_view_id FROM public.entity_views
            WHERE client_id = v_client AND domain_code = 'POSITION'
              AND lower(view_name) = lower(v_view->>'name') LIMIT 1;
            IF v_view_id IS NULL THEN
                INSERT INTO public.entity_views (
                    client_id, domain_code, view_name, description, columns, lookups, sort, filter_id,
                    facets, kpis, highlights, detail, row_group, display_order
                ) VALUES (
                    v_client, 'POSITION', v_view->>'name',
                    'Example position view: grouped by fund, with row detail resolved from the position''s product dashboard.',
                    v_columns, v_lookups, v_sort, v_filter_id,
                    v_facets, v_kpis, v_highlights, v_detail, v_row_group, (v_view->>'order')::int
                );
            ELSE
                UPDATE public.entity_views SET
                    columns = v_columns, lookups = v_lookups, sort = v_sort, filter_id = v_filter_id,
                    facets = v_facets, kpis = v_kpis, highlights = v_highlights, detail = v_detail,
                    row_group = v_row_group, display_order = (v_view->>'order')::int, updated_at = NOW()
                WHERE id = v_view_id;
            END IF;
        END LOOP;
    END LOOP;
END $$;

/**
 * Writes supabase/seed/abs_structured_sample.sql: four structured vehicles held live in Halcyon
 * Multi-Strategy Credit Fund I, for the asset-backed security surface (security-abs).
 *
 *   npx tsx scripts/seed-gen/abs-structured-sample.ts
 *
 *   Merrow Residential Mortgage Trust 2025-1     non-QM RMBS, fixed classes A-1 to B-2 + residual; we hold M-1
 *   Harrow Point CRE CLO 2026-FL1                floating bridge loans, SOFR notes, OC test; we hold C and D
 *   Bayside Commercial Mortgage Trust 2024-C5    fixed-rate conduit CMBS, IO and balloons, lockout; we hold B
 *   Wrenfield Residential Whole Loan SPV         re-performing and second-lien loans, no notes; we own the equity
 *
 * Every vehicle is run from its cut-off to the As Of date by the same engine the surface projects
 * with (packages/graphql/src/lib/abs), at the assumptions on its pool lines and a stepped SOFR, so
 * the balances on file after each payment date, and the interest and principal we were paid, are
 * what the vehicle's own waterfall paid, not a second calculation. Balances, factors, remaining
 * terms and marks are dated: each holds from its payment date (or quarter end) to the day before
 * the next, so the surface reads the vehicle as it stood at any As Of date.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays } from '../../packages/graphql/src/lib/cashflow-engine/dates';
import { AS_OF, lineAfter, OPEN, PREFIX, r2, runVehicle, VEHICLES } from './abs-sample-vehicles';

// ---------- run each vehicle from its cut-off ----------

type Val = [code: string, attr: string, value: string, from: string, to: string];
const recs: Array<[code: string, domain: string, template: string, name: string, description: string]> = [];
const vals: Val[] = [];
const rels: Array<[parent: string, child: string, rel: string, from: string]> = [];
const notes: string[] = [];
const dayBefore = (d: string) => addDays(d, -1);
/** Value rows that hold from each date to the day before the next. */
function dated(code: string, attr: string, points: Array<[string, string]>) {
  points.forEach(([from, v], i) => vals.push([code, attr, v, from, i + 1 < points.length ? dayBefore(points[i + 1][0]) : OPEN]));
}
const fixedAt = (code: string, attr: string, v: string | number | boolean, from: string) => vals.push([code, attr, String(v), from, OPEN]);

let cashflowNo = 0;
for (const v of VEHICLES) {
  const vehicleCode = `${PREFIX}-VEH-${v.key}`;
  const { poolOriginal, projections, past } = runVehicle(v);
  recs.push([vehicleCode, 'ISSUER', 'ISSUER_STANDARD', v.name, v.description]);
  const vehicleValues: Array<[string, string | number]> = [
    ['ABS_VEHICLE_TYPE', v.kind], ['ABS_CLOSING_DATE', v.closing], ['ABS_PAYMENT_FREQUENCY', v.frequency], ['ABS_PAYMENT_DAY', v.paymentDay], ['ABS_PRINCIPAL_PAY', v.principalPay],
    ['ABS_SERVICING_FEE_BPS', v.servicingBps], ['ABS_TRUSTEE_FEE_BPS', v.trusteeBps], ['ABS_ORIGINAL_POOL_BALANCE', poolOriginal], ['ABS_SERVICER', v.servicer], ['ABS_TRUSTEE', v.trustee],
    ['CURRENCY', 'USD'], ['COUNTRY', 'United States'],
  ];
  if (v.ocTrigger != null) vehicleValues.push(['ABS_OC_TRIGGER_PCT', v.ocTrigger]);
  if (v.cleanup != null) vehicleValues.push(['ABS_CLEANUP_CALL_PCT', v.cleanup]);
  for (const [a, x] of vehicleValues) fixedAt(vehicleCode, a, x, v.closing);

  const last = past[past.length - 1];
  notes.push(`${v.name}: ${past.length} payments to ${last?.date ?? 'none'}; pool ${Math.round(last ? last.pool.end : poolOriginal).toLocaleString('en-US')} of ${poolOriginal.toLocaleString('en-US')}.`);

  // ---------- pool lines: balance and terms after each collection period, from its payment date ----------
  for (const [i, l] of v.lines.entries()) {
    const code = `${PREFIX}-ACP-${v.key}-${l.key}`;
    recs.push([code, 'ABS_COLLATERAL_POOL', 'ABS_COLLATERAL_POOL_STANDARD', `${v.name}: ${l.name}`, `${l.loans} ${l.type === 'COMMERCIAL_MORTGAGE' ? 'commercial' : 'residential'} mortgage loans in ${v.name} (sample).`]);
    rels.push([code, vehicleCode, 'ACP_ISSUER', v.closing]);
    const fixed: Array<[string, string | number | boolean]> = [
      ['ACP_COLLATERAL_TYPE', l.type], ['ACP_LOAN_COUNT', l.loans], ['ACP_ORIGINAL_BALANCE', l.balance], ['ACP_IS_FLOATING', l.margin != null], ['ACP_WA_LTV_PCT', l.ltv], ['ACP_DELINQUENT_60_PCT', l.dq60],
      ['ACP_CPR_PCT', l.cpr], ['ACP_CDR_PCT', l.cdr], ['ACP_SEVERITY_PCT', l.severity], ['ACP_RECOVERY_LAG_MONTHS', l.lag],
    ];
    if (l.property) fixed.push(['ACP_PROPERTY_TYPE', l.property]);
    if (l.coupon != null) fixed.push(['ACP_GROSS_COUPON_PCT', l.coupon]);
    if (l.margin != null) fixed.push(['ACP_MARGIN_BPS', l.margin]);
    if (l.floor != null) fixed.push(['ACP_INDEX_FLOOR_PCT', l.floor]);
    if (l.fico != null) fixed.push(['ACP_WA_FICO', l.fico]);
    if (l.dscr != null) fixed.push(['ACP_WA_DSCR', l.dscr]);
    for (const [a, x] of fixed) fixedAt(code, a, x, v.closing);
    const proj = projections[i];
    const at: Array<{ from: string; balance: number; balanceDate: string; term: number; io: number; lockout: number; amort: number | null }> = [
      { from: v.closing, balance: l.balance, balanceDate: v.cutoff, term: l.term, io: l.io ?? 0, lockout: l.lockout ?? 0, amort: l.amort ?? null },
    ];
    for (const p of past) at.push({ from: p.date, balanceDate: p.collectionEnd, ...lineAfter(l, proj, p.collectionEnd) });
    dated(code, 'ACP_CURRENT_BALANCE', at.map((x) => [x.from, String(r2(x.balance))]));
    dated(code, 'ACP_BALANCE_DATE', at.map((x) => [x.from, x.balanceDate]));
    dated(code, 'ACP_REMAINING_TERM_MONTHS', at.map((x) => [x.from, String(x.term)]));
    if (l.io != null) dated(code, 'ACP_IO_MONTHS_REMAINING', at.map((x) => [x.from, String(x.io)]));
    if (l.lockout != null) dated(code, 'ACP_LOCKOUT_MONTHS_REMAINING', at.map((x) => [x.from, String(x.lockout)]));
    if (l.amort != null) dated(code, 'ACP_AMORT_TERM_MONTHS', at.map((x) => [x.from, String(x.amort)]));
  }

  // ---------- each class: a security of the vehicle, balance after each payment date ----------
  for (const c of v.classes) {
    const code = `${PREFIX}-SEC-${v.key}-${c.key}`;
    const name = `${v.name} ${c.label}`;
    recs.push([code, 'SECURITY', 'SECURITY_STANDARD', name, c.residual ? `The residual of ${v.name}: takes what the collateral pays after fees and every note (sample).` : `${c.spread != null ? `SOFR + ${c.spread}` : `${c.coupon?.toFixed(2)}% fixed`} ${c.label} notes of ${v.name} (sample).`]);
    rels.push([code, vehicleCode, 'SECURITY_ISSUER', v.closing]);
    const fixed: Array<[string, string | number | boolean]> = [
      ['ASSET_CLASS', 'ABS'], ['INSTRUMENT_TYPE', c.residual ? 'ABS_RESIDUAL' : v.instrument], ['CURRENCY', 'USD'], ['ISSUANCE_DATE', v.closing], ['MATURITY_DATE', v.legalFinal],
      ['ORIGINAL_PRINCIPAL_AMOUNT', c.amount], ['ABS_IS_RESIDUAL', c.residual === true], ['INTEREST_PAYMENT_FREQUENCY', 'MONTHLY'],
    ];
    if (!c.residual) {
      fixed.push(['ABS_CLASS_PRIORITY', c.priority as number], ['ABS_INTEREST_DEFERRABLE', c.deferrable === true], ['IS_FIXED_RATE', c.spread == null], ['COUPON_TYPE', c.spread == null ? 'FIXED' : 'FLOATING'], ['DAY_COUNT_CONVENTION', c.spread == null ? '30_360' : 'ACT_360']);
      if (c.coupon != null) fixed.push(['COUPON_RATE', c.coupon]);
      if (c.spread != null) fixed.push(['SPREAD_BPS', c.spread], ['ABS_INDEX_FLOOR_PCT', 0]);
      if (c.rating) fixed.push(['CLO_SP_FACILITY_RATING', c.rating]);
    }
    for (const [a, x] of fixed) fixedAt(code, a, x, v.closing);
    const balances: Array<[string, string]> = [[v.closing, String(c.amount)]];
    const dates: Array<[string, string]> = [[v.closing, v.closing]];
    if (!c.residual) {
      for (const p of past) {
        const np = p.notes.find((n) => n.id === c.key);
        balances.push([p.date, String(r2(np ? np.end : 0))]);
        dates.push([p.date, p.date]);
      }
    }
    dated(code, 'CURRENT_OUTSTANDING_AMOUNT', balances);
    dated(code, 'ABS_BALANCE_DATE', c.residual ? [[v.closing, v.closing]] : dates);
  }

  // ---------- our positions: par after each payment, marks at quarter ends, every payment received ----------
  for (const h of v.holdings) {
    const c = v.classes.find((x) => x.key === h.cls)!;
    const secCode = `${PREFIX}-SEC-${v.key}-${c.key}`;
    const posCode = `${PREFIX}-POS-${v.key}-${c.key}`;
    const short = v.name.replace(/ (Residential Mortgage Trust|Commercial Mortgage Trust)/, (m) => (m.includes('Residential') ? ' RMBS' : ' CMBS'));
    recs.push([posCode, 'POSITION', 'POSITION_STANDARD', `${short}: ${c.residual ? c.label : `${c.label} notes`}`, `Halcyon Multi-Strategy Credit Fund I position in ${v.name} ${c.label} (sample).`]);
    rels.push([posCode, 'HOME-FUND-MSC1', 'POSITION_FUND', h.tradeDate], [posCode, secCode, 'POSITION_SECURITY', h.tradeDate]);
    const share = h.par / c.amount;
    const cost = r2(h.par * h.price / 100);
    const rate = c.spread != null ? `SOFR + ${c.spread}` : c.coupon != null ? `${c.coupon.toFixed(2)}%` : 'Residual';
    for (const [a, x] of [['POSITION_CURRENCY', 'USD'], ['POSITION_TYPE', c.residual ? 'EQUITY' : 'DEBT'], ['POSITION_STRATEGY', 'ASSET_BASED'], ['TRADE_DATE', h.tradeDate], ['COST_BASIS', cost], ['POSITION_COST', cost], ['POSITION_COUPON', rate]] as Array<[string, string | number]>) {
      fixedAt(posCode, a, x, h.tradeDate);
    }

    // The purchase, then what the class paid on each payment date times our share.
    const flow = (kind: string, date: string, amount: number, face: number | null, label: string) => {
      cashflowNo += 1;
      const cf = `${PREFIX}-CF-${v.key}-${c.key}-${String(cashflowNo).padStart(4, '0')}`;
      recs.push([cf, 'CASH_FLOW', 'STANDARD_CASHFLOW', `${v.name} ${c.label} ${label} ${date}`, `Sample cash flow on ${v.name} ${c.label}.`]);
      rels.push([posCode, cf, 'POSITION_CASHFLOW', date]);
      for (const [a, x] of [['CASHFLOW_TYPE', kind], ['CASHFLOW_DATE', date], ['CASHFLOW_SETTLE_DATE', date], ['AMOUNT', String(r2(amount))], ['PAYMENT_STATUS', kind === 'PURCHASE' ? 'PAID' : 'RECEIVED'], ['CURRENCY', 'USD']] as Array<[string, string]>) vals.push([cf, a, x, date, OPEN]);
      if (face != null) vals.push([cf, 'CASHFLOW_FACE_AMOUNT', String(r2(face)), date, OPEN]);
    };
    flow('PURCHASE', h.tradeDate, cost, h.par, 'purchase');
    const parPoints: Array<[string, number]> = [[h.tradeDate, h.par]];
    for (const p of past.filter((x) => x.date > h.tradeDate)) {
      let interest: number;
      let principal: number;
      if (c.residual) {
        interest = p.equity.interest * share;
        principal = (p.equity.principal + p.equity.callProceeds) * share;
      } else {
        const np = p.notes.find((n) => n.id === c.key)!;
        interest = np.interestPaid * share;
        principal = np.principal * share;
        parPoints.push([p.date, np.end * share]);
      }
      if (interest >= 0.005) flow('INTEREST', p.date, interest, null, c.residual ? 'interest distribution' : 'interest');
      if (principal >= 0.005) flow('PAYDOWN', p.date, principal, principal, c.residual ? 'principal distribution' : 'principal');
    }
    dated(posCode, 'FUNDED_PAR_AMOUNT', parPoints.map(([d, x]) => [d, String(r2(x))]));

    // Marks: a note's price per 100 of par; the SPV's equity at a share of the pool balance, over its notional.
    const parAt = (d: string) => { let p = parPoints[0][1]; for (const [x, y] of parPoints) if (x <= d) p = y; return p; };
    const poolAt = (d: string) => { let b = poolOriginal; for (const p of past) if (p.date <= d) b = p.pool.end; return b; };
    const markPoints: Array<[string, number]> = v.equityMarkOfPool
      ? v.equityMarkOfPool.map(([d, pct]) => [d, (poolAt(d) * pct / 100) / h.par * 100])
      : [[h.tradeDate, h.price], ...h.marks.filter(([d]) => d > h.tradeDate)];
    const priceRows = markPoints.map(([d, x]) => [d, String(Math.round(x * 1000) / 1000)] as [string, string]);
    dated(posCode, 'FAIR_MARKET_PRICE', priceRows);
    dated(posCode, 'POSITION_MARK', priceRows);
    dated(secCode, 'PRICE', priceRows);
    // Fair value at each mark, and again after each payment that moves the par.
    const mvDates = [...new Set([...markPoints.map(([d]) => d), ...parPoints.map(([d]) => d)])].sort();
    const priceAt = (d: string) => { let p = markPoints[0][1]; for (const [x, y] of markPoints) if (x <= d) p = y; return p; };
    dated(posCode, 'MARKET_VALUE', mvDates.map((d) => [d, String(r2(parAt(d) * priceAt(d) / 100))]));
    notes.push(`  ${c.label}: par ${Math.round(parAt(AS_OF)).toLocaleString('en-US')}, price ${priceAt(AS_OF).toFixed(3)}, ${cashflowNo} cash flows so far.`);
  }

  // ---------- the deal: Asset-Based Finance, by sub type, one tranche per class, our positions on theirs ----------
  const dealCode = `${PREFIX}-DEAL-${v.key}`;
  const stack = v.classes.reduce((t, c) => t + c.amount, 0);
  const ours = v.holdings.reduce((t, h) => t + h.par, 0);
  const heldLabels = v.holdings.map((h) => v.classes.find((c) => c.key === h.cls)!.label).join(' and ');
  const dealDescription = `${v.description} We bought ${heldLabels} (${(ours / 1e6).toFixed(1)}m) for Halcyon Multi-Strategy Credit Fund I.`;
  recs.push([dealCode, 'DEAL', 'DEAL_STANDARD', v.name, dealDescription]);
  rels.push([dealCode, vehicleCode, 'DEAL_ISSUER', v.deal.opened]);
  const dealValues: Array<[string, string | number]> = [
    ['DEAL_STRATEGY', 'ASSET_BASED_FINANCE'], ['DEAL_ABF_SUBTYPE', v.deal.subtype], ['DEAL_STAGE', 'CLOSED'], ['DEAL_TYPE', v.deal.type], ['STATUS', 'Closed'],
    ['DEAL_VALUE', stack], ['DEAL_FACILITY_SIZE', stack], ['DEAL_TARGET_HOLD', ours], ['DEAL_ALLOCATED_AMOUNT', ours],
    ['DEAL_DATE', v.deal.opened], ['DEAL_TARGET_CLOSE_DATE', v.closing], ['DEAL_DESCRIPTION', dealDescription], ['DEAL_TEAM', v.deal.team], ['DEAL_PRICING_SUMMARY', v.deal.pricing],
  ];
  for (const [a, x] of dealValues) fixedAt(dealCode, a, x, v.deal.opened);
  const lastRank = Math.max(0, ...v.classes.map((c) => c.priority ?? 0)) + 1;
  for (const c of v.classes) {
    const trCode = `${PREFIX}-TR-${v.key}-${c.key}`;
    const secCode = `${PREFIX}-SEC-${v.key}-${c.key}`;
    const held = v.holdings.filter((h) => h.cls === c.key).reduce((t, h) => t + h.par, 0);
    const seniority = c.residual ? 'Residual' : c.priority === 1 || c.rating === 'AAA' ? 'Senior' : /^(A|BBB)/.test(c.rating ?? '') ? 'Mezzanine' : 'Subordinate';
    const pricing = c.residual ? 'Residual' : c.spread != null ? `S+${c.spread}` : `${c.coupon?.toFixed(2)}% fixed`;
    recs.push([trCode, 'DEAL_TRANCHE', 'DEAL_TRANCHE_STANDARD', `${v.name}: ${c.label}`, `The ${c.label} tranche of ${v.name} (sample).`]);
    rels.push([trCode, dealCode, 'TRANCHE_DEAL', v.deal.opened], [trCode, secCode, 'TRANCHE_SECURITY', v.deal.opened], [dealCode, secCode, 'DEAL_SECURITY', v.deal.opened]);
    const trancheValues: Array<[string, string | number | boolean]> = [
      ['TRANCHE_SIZE', c.amount], ['TRANCHE_RANK', c.residual ? lastRank : (c.priority as number)], ['TRANCHE_HOLD_AMOUNT', held], ['TRANCHE_HOLD_PCT', r2(held / c.amount * 100)],
      ['TRANCHE_IS_UNFUNDED', false], ['TRANCHE_IS_EQUITY_LINKED', c.residual === true], ['TRANCHE_SENIORITY', seniority], ['TRANCHE_PRICING', pricing],
    ];
    for (const [a, x] of trancheValues) fixedAt(trCode, a, x, v.deal.opened);
  }
  for (const h of v.holdings) rels.push([`${PREFIX}-POS-${v.key}-${h.cls}`, `${PREFIX}-TR-${v.key}-${h.cls}`, 'POSITION_TRANCHE', h.tradeDate]);
}

// ---------- SQL ----------
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const recordRows = recs.map(([code, domain, template, name, desc]) => `        (${q(code)}, ${q(domain)}, ${q(template)}, ${q(name)}, ${q(desc)})`).join(',\n');
const valueRows = vals.map(([code, a, x, from, to]) => `        (${q(code)}, ${q(a)}, ${q(x)}, DATE ${q(from)}, DATE ${q(to)})`).join(',\n');
const relRows = rels.map(([p, c, rel, from]) => `        (${q(p)}, ${q(c)}, ${q(rel)}, DATE ${q(from)})`).join(',\n');

const sql = `-- ============================================================================
-- Asset-backed sample: four structured vehicles held live in Halcyon Multi-Strategy Credit Fund I,
-- for the asset-backed security surface (security-abs).
--
--   Merrow Residential Mortgage Trust 2025-1     non-QM RMBS, fixed classes A-1 to B-2 + residual; we hold M-1
--   Harrow Point CRE CLO 2026-FL1                floating bridge loans, SOFR notes, OC test; we hold C and D
--   Bayside Commercial Mortgage Trust 2024-C5    fixed-rate conduit CMBS, IO and balloons, lockout; we hold B
--   Wrenfield Residential Whole Loan SPV         re-performing and second-lien loans, no notes; we own the equity
--
-- Each vehicle is an ISSUER with its deal terms (ABS_*), each class a SECURITY linked to it by
-- SECURITY_ISSUER (ASSET_CLASS ABS, ABS_CLASS_PRIORITY or ABS_IS_RESIDUAL), and its collateral
-- ABS_COLLATERAL_POOL lines linked by ACP_ISSUER. Balances, remaining terms, par and marks are dated
-- from each payment date (or quarter end) to the day before the next. Our interest and principal
-- received are what each vehicle's own waterfall paid the class, times our share.
-- Each vehicle also has the DEAL we bought into it through (Asset-Based Finance, with its
-- DEAL_ABF_SUBTYPE, stage Funded), one DEAL_TRANCHE per class linked to the class's security,
-- and our positions linked to their tranche (POSITION_TRANCHE), so it shows in the Deal pipeline.
${notes.map((n) => `--   ${n}`).join('\n')}
--
-- Generated by scripts/seed-gen/abs-structured-sample.ts (the engine in packages/graphql/src/lib/abs);
-- change the figures there and run it again: npx tsx scripts/seed-gen/abs-structured-sample.ts
-- Needs migrations 20270540100000_abs_structured_vehicles and 20270610100000_abf_sub_types, and seed security_handoff.sql.
-- Run: psql "$DATABASE_URL" -f supabase/seed/abs_structured_sample.sql
-- Safe to run again: records are added once by code and this sample's values replaced.
-- ============================================================================

DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"absStructuredSample": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HOME-FUND-MSC1' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE NOTICE 'Skipping the asset-backed sample: Halcyon Multi-Strategy Credit Fund I (%) or the MANUAL source (%) missing', v_client, v_src;
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'ABS_COLLATERAL_POOL') THEN
        RAISE EXCEPTION 'Apply migration 20270540100000_abs_structured_vehicles first';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.attribute_register WHERE attribute_code = 'DEAL_ABF_SUBTYPE') THEN
        RAISE EXCEPTION 'Apply migration 20270610100000_abf_sub_types first';
    END IF;

    CREATE TEMP TABLE t_rec (entity_code text, domain_code text, template_code text, entity_name text, description text) ON COMMIT DROP;
    CREATE TEMP TABLE t_val (entity_code text, attribute_code text, val text, vfrom date, vto date) ON COMMIT DROP;
    CREATE TEMP TABLE t_link (parent_code text, child_code text, rel_code text, vfrom date) ON COMMIT DROP;

    INSERT INTO t_rec VALUES
${recordRows};

    INSERT INTO t_val VALUES
${valueRows};

    INSERT INTO t_link VALUES
${relRows};

    INSERT INTO entity_instances.master_entities (entity_code, domain_code, template_id, entity_name, description, client_id, is_active, metadata)
    SELECT r.entity_code, r.domain_code, t.id, r.entity_name, r.description, v_client, TRUE, v_mark
    FROM t_rec r JOIN metadata_register.domain_templates t ON t.template_code = r.template_code
    WHERE NOT EXISTS (SELECT 1 FROM entity_instances.master_entities x WHERE x.entity_code = r.entity_code AND x.client_id = v_client);

    UPDATE entity_instances.master_entities me
    SET entity_name = r.entity_name, description = r.description, is_active = TRUE
    FROM t_rec r
    WHERE me.entity_code = r.entity_code AND me.client_id = v_client;

    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'absStructuredSample' = 'true';

    INSERT INTO golden_master.entity_attribute_values (
        entity_id, client_id, attribute_id, source_id, golden_value,
        golden_value_numeric, golden_value_date, golden_value_boolean, golden_value_jsonb,
        valid_from, valid_to, precedence_rank, metadata
    )
    SELECT me.id, me.client_id, ar.id, v_src, v.val,
           CASE WHEN ar.data_type IN ('NUMBER', 'CURRENCY', 'PERCENTAGE', 'INTEGER', 'DECIMAL') AND v.val ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN v.val::numeric END,
           CASE WHEN ar.data_type = 'DATE' AND v.val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN v.val::date END,
           CASE WHEN ar.data_type = 'BOOLEAN' THEN v.val::boolean END,
           NULL,
           v.vfrom, v.vto, v_rank, v_mark
    FROM t_val v
    JOIN entity_instances.master_entities me ON me.entity_code = v.entity_code AND me.client_id = v_client
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code;

    INSERT INTO entity_instances.entity_relationships (parent_entity_id, child_entity_id, relationship_type, relationship_code, is_primary, valid_from, metadata)
    SELECT p.id, c.id, rt.relationship_name, l.rel_code, TRUE, l.vfrom, v_mark
    FROM t_link l
    JOIN entity_instances.master_entities p ON p.entity_code = l.parent_code AND p.client_id = v_client
    JOIN entity_instances.master_entities c ON c.entity_code = l.child_code AND c.client_id = v_client
    JOIN metadata_register.relationship_types rt ON rt.relationship_code = l.rel_code
    WHERE NOT EXISTS (
        SELECT 1 FROM entity_instances.entity_relationships x
        WHERE x.parent_entity_id = p.id AND x.child_entity_id = c.id AND x.relationship_code = l.rel_code
    );

    RAISE NOTICE 'Asset-backed sample: % records, % values, % links', (SELECT count(*) FROM t_rec), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_link);
END $$;
`;

const out = join(__dirname, '../../supabase/seed/abs_structured_sample.sql');
writeFileSync(out, sql);
console.log(notes.join('\n'));
console.log(`${recs.length} records, ${vals.length} values, ${rels.length} links -> ${out}`);

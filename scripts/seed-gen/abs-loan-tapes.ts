/**
 * Writes supabase/seed/abs_loan_tapes.sql: the loan tape under each sample structured vehicle's
 * deal, one record per loan, linked to the deal and to its rep line.
 *
 *   npx tsx scripts/seed-gen/abs-loan-tapes.ts
 *
 * Each rep line in abs-sample-vehicles.ts is cut into its loan count. The loans tie to the line:
 * their cut-off balances add up to the line's balance, and their note rate (or margin), LTV, FICO
 * and DSCR, weighted by balance, are the line's. Each loan's current balance after a payment date
 * is its share of the line's balance then, as the vehicle's own run left it, so the tape and the
 * rep lines agree at every date. Loans 60+ days down make up the line's 60+ delinquent share.
 * Current balance, remaining term and pay status are dated at each quarter's last payment date and
 * the latest one; the rest hold from the cut-off.
 *
 * Needs migration 20270620100000_abs_loan_tapes, seed abs_structured_sample.sql (the deals and
 * rep lines) and seed abs_loan_tape_tabs.sql (the Collateral tab).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays } from '../../packages/graphql/src/lib/cashflow-engine/dates';
import { lineAfter, OPEN, PREFIX, r2, runVehicle, VEHICLES, type LineDef, type VehicleDef } from './abs-sample-vehicles';

type Val = [code: string, attr: string, value: string, from: string, to: string];
type Rec = [code: string, domain: string, template: string, name: string, description: string];
type Rel = [parent: string, child: string, rel: string, from: string];
/** One DO block per rep line (or 200 of its loans): each applies as its own transaction, so no one statement runs long. */
interface Block { label: string; recs: Rec[]; vals: Val[]; rels: Rel[] }
const blocks: Block[] = [];
let recs: Rec[] = [];
let vals: Val[] = [];
let rels: Rel[] = [];
const notes: string[] = [];

/** A seeded generator, so the tape is the same every run. */
function rng(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r());
function pick<T>(r: () => number, weighted: Array<[T, number]>): T {
  const total = weighted.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of weighted) { x -= w; if (x <= 0) return v; }
  return weighted[weighted.length - 1][0];
}
/** Shift values so their balance-weighted mean is the target, within bounds. */
function tie(xs: number[], weights: number[], target: number, lo: number, hi: number): number[] {
  let out = xs.slice();
  for (let i = 0; i < 6; i += 1) {
    const w = weights.reduce((s, x) => s + x, 0);
    const mean = out.reduce((s, x, k) => s + x * weights[k], 0) / w;
    out = out.map((x) => Math.min(hi, Math.max(lo, x + target - mean)));
  }
  return out;
}
const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
const addMonthsIso = (d: string, n: number) => {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7)) - 1 + n;
  return `${y + Math.floor(m / 12)}-${String((m % 12 + 12) % 12 + 1).padStart(2, '0')}-01`;
};
const dayBefore = (d: string) => addDays(d, -1);
function dated(code: string, attr: string, points: Array<[string, string]>) {
  points.forEach(([from, v], i) => vals.push([code, attr, v, from, i + 1 < points.length ? dayBefore(points[i + 1][0]) : OPEN]));
}

const RESI_STATES: Array<[string, number]> = [['CA', 30], ['FL', 12], ['TX', 10], ['NY', 7], ['NJ', 5], ['GA', 4], ['AZ', 4], ['NC', 4], ['WA', 4], ['CO', 4], ['IL', 3], ['Other', 13]];
const CRE_STATES: Array<[string, number]> = [['TX', 16], ['FL', 14], ['CA', 12], ['NY', 9], ['GA', 8], ['AZ', 7], ['NC', 7], ['IL', 5], ['CO', 5], ['TN', 5], ['WA', 4], ['Other', 8]];
const CITY: Record<string, string[]> = {
  TX: ['Dallas', 'Austin', 'Houston', 'San Antonio'], FL: ['Tampa', 'Orlando', 'Miami', 'Jacksonville'], CA: ['San Diego', 'Sacramento', 'Ontario', 'Oakland'], NY: ['Brooklyn', 'White Plains', 'Queens'],
  GA: ['Atlanta', 'Savannah'], AZ: ['Phoenix', 'Scottsdale', 'Tempe'], NC: ['Charlotte', 'Raleigh'], IL: ['Chicago', 'Naperville'], CO: ['Denver', 'Aurora'], TN: ['Nashville', 'Memphis'], WA: ['Seattle', 'Tacoma'], Other: ['Columbus', 'Indianapolis', 'Kansas City', 'Salt Lake City'],
};
const NAME_A = ['Parkview', 'Riverside', 'Cedar', 'Summit', 'Harbor', 'Lakeshore', 'Meridian', 'Oakmont', 'Stonebridge', 'Westgate', 'Willow', 'Northpointe', 'Crescent', 'Magnolia', 'Ironwood', 'Falcon', 'Brookhaven', 'Sterling', 'Copper', 'Aspen'];
const NAME_B: Record<string, string[]> = {
  Multifamily: ['Commons', 'Apartments', 'Flats', 'Residences', 'Lofts'], Industrial: ['Logistics Center', 'Distribution Park', 'Commerce Center', 'Industrial Portfolio'],
  Office: ['Tower', 'Corporate Center', 'Office Park', 'Plaza'], Retail: ['Shopping Center', 'Marketplace', 'Town Center', 'Crossing'], Hospitality: ['Hotel', 'Suites', 'Resort'],
};
const SPONSORS: Record<string, string[]> = {
  Multifamily: ['Brightline Residential', 'Bluestem Multifamily', 'Juniper Apartment Group', 'Alder Street Partners', 'Sable Creek Properties'],
  Industrial: ['Northlake Industrial REIT', 'Corbel Logistics', 'Granite Point Realty'],
  Office: ['Halberd Office Partners', 'Granite Point Realty', 'Alder Street Partners'],
  Retail: ['Elm & Main Retail', 'Sable Creek Properties', 'Granite Point Realty'],
  Hospitality: ['Tidewater Hospitality', 'Larkspur Hotel Group'],
};

function resiShape(l: LineDef) {
  const name = l.name.toLowerCase();
  const investor = l.property === '1-4 family rental' || l.dscr != null;
  return {
    lien: name.includes('second') ? 'Second' : 'First',
    doc: name.includes('re-performing') ? 'Re-performing' : investor ? 'DSCR' : name.includes('bank statement') ? 'Bank statement' : 'Full doc',
    amort: (l.io ?? 0) > 0 ? 'Interest-only then amortizing' : 'Fixed amortizing',
    investor,
  };
}

/** Which residential loans are behind: the line's 60+ share by balance, then a few 30-day loans. */
function delinquency(r: () => number, balances: number[], dq60Pct: number): string[] {
  const status = balances.map(() => 'Current');
  const total = balances.reduce((s, x) => s + x, 0);
  const order = balances.map((_, i) => i).sort(() => r() - 0.5);
  let behind = 0;
  const target = total * dq60Pct / 100;
  for (const i of order) {
    if (behind >= target * 0.97) break;
    if (behind + balances[i] > target * 1.6 && behind > 0) continue;
    behind += balances[i];
    status[i] = pick(r, [['60 days', 3], ['90+ days', 3], ['Foreclosure', 2], ['REO', 1]]);
  }
  for (const i of order) if (status[i] === 'Current' && r() < 0.025) status[i] = '30 days';
  return status;
}

let loanTotal = 0;
for (const v of VEHICLES) {
  const dealCode = `${PREFIX}-DEAL-${v.key}`;
  const { projections, past } = runVehicle(v);
  const cre = v.lines[0].type === 'COMMERCIAL_MORTGAGE';
  const domain = cre ? 'COLLATERAL_CRE_LOAN' : 'COLLATERAL_RESI_MORTGAGE_LOAN';
  const p = cre ? 'CRL' : 'RML';
  const tag = v.key.slice(0, 3);
  const dealValue: Val = [dealCode, 'DEAL_COLLATERAL_TYPE', domain, v.deal.opened, OPEN];
  // Dated points: the cut-off at closing, each quarter's last payment date, and the latest.
  const points = past.filter((x, i) => i === past.length - 1 || ['03', '06', '09', '12'].includes(x.collectionEnd.slice(5, 7)));
  let vehicleLoans = 0;
  for (const [li, l] of v.lines.entries()) {
    recs = [];
    vals = li === 0 ? [dealValue] : [];
    rels = [];
    const r = rng(`${v.key}-${l.key}`);
    const n = l.loans;
    // Balances: a skewed spread that adds up to the line's balance, to the cent.
    const raw = Array.from({ length: n }, () => Math.exp(normal(r) * (cre ? 0.55 : 0.45)));
    // A commercial line has few loans: its 60+ share is one loan sized to it.
    if (cre && l.dq60 > 0 && n > 1) raw[0] = (l.dq60 / 100) * raw.slice(1).reduce((t, x) => t + x, 0) / (1 - l.dq60 / 100);
    const scale = l.balance / raw.reduce((s, x) => s + x, 0);
    const orig = raw.map((x) => r2(x * scale));
    orig[n - 1] = r2(l.balance - orig.slice(0, n - 1).reduce((s, x) => s + x, 0));
    const rate = tie(orig.map(() => (l.coupon ?? 0) + normal(r) * (cre ? 0.35 : 0.55)), orig, l.coupon ?? 0, 2, 14).map((x) => Math.round(x * 1000) / 1000);
    const margin = l.margin != null ? tie(orig.map(() => l.margin! + normal(r) * 35), orig, l.margin, 150, 700).map((x) => Math.round(x)) : null;
    const ltv = tie(orig.map(() => l.ltv + normal(r) * (cre ? 6 : 9)), orig, l.ltv, 15, cre ? 85 : 95).map((x) => Math.round(x * 10) / 10);
    const fico = l.fico != null ? tie(orig.map(() => l.fico! + normal(r) * 38), orig, l.fico, 580, 820).map((x) => Math.round(x)) : null;
    const dscr = l.dscr != null ? tie(orig.map(() => l.dscr! + normal(r) * (cre ? 0.18 : 0.15)), orig, l.dscr, 0.7, 3).map((x) => Math.round(x * 100) / 100) : null;
    const terms = orig.map(() => Math.max(6, l.term + Math.round(normal(r) * (cre ? 3 : 4))));
    const latest = past[past.length - 1];
    const latestFactor = latest ? lineAfter(l, projections[li], latest.collectionEnd).balance / l.balance : 1;
    const status = cre
      ? orig.map((_, i) => (i === 0 && l.dq60 > 0 ? 'Special servicing' : 'Current'))
      : delinquency(r, orig.map((x) => x * latestFactor), l.dq60);
    const shape = cre ? null : resiShape(l);
    const poolCode = `${PREFIX}-ACP-${v.key}-${l.key}`;
    for (let i = 0; i < n; i += 1) {
      // At most 200 loans a block, so each applies in a few seconds.
      if (i > 0 && i % 200 === 0) {
        blocks.push({ label: `${v.name}: ${l.name} (loans ${i - 199} to ${i})`, recs, vals, rels });
        recs = [];
        vals = [];
        rels = [];
      }
      vehicleLoans += 1;
      const code = `${PREFIX}-LN-${v.key}-${l.key}-${String(i + 1).padStart(4, '0')}`;
      const loanId = `${tag}${v.closing.slice(2, 4)}-${l.key}${String(i + 1).padStart(4, '0')}`;
      const state = pick(r, cre ? CRE_STATES : RESI_STATES);
      const seasoning = cre ? Math.round(2 + r() * 10) : Math.round(1 + r() * 8);
      const originated = addMonthsIso(v.cutoff, -seasoning);
      const maturity = addMonthsIso(v.cutoff, terms[i]);
      let name: string;
      const fixed: Array<[string, string | number]> = [];
      if (cre) {
        const type = l.property || 'Multifamily';
        const city = (CITY[state] || CITY.Other)[Math.floor(r() * (CITY[state] || CITY.Other).length)];
        const prop = `${NAME_A[Math.floor(r() * NAME_A.length)]} ${(NAME_B[type] || ['Center'])[Math.floor(r() * (NAME_B[type] || ['Center']).length)]}`;
        name = `${prop}, ${city} ${state === 'Other' ? '' : state}`.trim();
        const debtYield = Math.round(((dscr ? dscr[i] : 1.3) * ((l.coupon ?? 7) + 1.2) * (l.io ? 0.85 : 1)) * 10) / 10;
        fixed.push(
          [`${p}_PROPERTY_NAME`, prop], [`${p}_SPONSOR`, (SPONSORS[type] || SPONSORS.Multifamily)[Math.floor(r() * (SPONSORS[type] || SPONSORS.Multifamily).length)]], [`${p}_PROPERTY_TYPE`, type], [`${p}_STATE`, state],
          [`${p}_RATE_TYPE`, margin ? 'Floating' : 'Fixed'], [`${p}_LTV`, ltv[i]], [`${p}_DEBT_YIELD`, debtYield],
          [`${p}_OCCUPANCY`, Math.round(Math.min(99, Math.max(55, (type === 'Hospitality' ? 72 : type === 'Office' ? 81 : 93) + normal(r) * 5)) * 10) / 10],
        );
        if (margin) fixed.push([`${p}_MARGIN_BPS`, margin[i]]); else fixed.push([`${p}_NOTE_RATE`, rate[i]]);
        if (dscr) fixed.push([`${p}_DSCR`, dscr[i]]);
      } else {
        const s = shape!;
        const occupancy = s.investor ? 'Investor' : pick(r, [['Owner occupied', 90], ['Second home', 10]]);
        const property = s.investor ? pick(r, [['Single family', 55], ['2-4 family', 30], ['Condo', 15]]) : pick(r, [['Single family', 62], ['PUD', 24], ['Condo', 11], ['2-4 family', 3]]);
        name = `Loan ${loanId}`;
        fixed.push(
          [`${p}_LIEN_POSITION`, s.lien], [`${p}_LOAN_PURPOSE`, pick(r, [['Purchase', 52], ['Cash-out refinance', 33], ['Rate/term refinance', 15]])], [`${p}_DOC_TYPE`, s.doc],
          [`${p}_AMORT_TYPE`, s.amort], [`${p}_PROPERTY_TYPE`, property], [`${p}_OCCUPANCY`, occupancy], [`${p}_STATE`, state], [`${p}_NOTE_RATE`, rate[i]], [`${p}_LTV`, ltv[i]],
        );
        if (fico) fixed.push([`${p}_FICO`, fico[i]]);
        if (dscr) fixed.push([`${p}_DSCR`, dscr[i]]);
        else fixed.push([`${p}_DTI`, Math.round(Math.min(50, Math.max(18, 37 + normal(r) * 6)) * 10) / 10]);
      }
      fixed.push([`${p}_ORIGINAL_BALANCE`, orig[i]], [`${p}_ORIGINATION_DATE`, originated], [`${p}_MATURITY_DATE`, maturity]);
      recs.push([code, domain, `${domain}_STANDARD`, name, `${cre ? 'Commercial' : 'Residential'} mortgage loan ${loanId} in ${v.name}, ${l.name.toLowerCase()} (sample).`]);
      rels.push([code, dealCode, `${p}_DEAL`, v.closing], [code, poolCode, `${p}_POOL_LINE`, v.closing]);
      for (const [a, x] of fixed) vals.push([code, a, String(x), v.closing, OPEN]);
      // Balance and term at the cut-off, then after each dated payment: the loan's share of the line.
      const bal: Array<[string, string]> = [[v.closing, String(orig[i])]];
      const term: Array<[string, string]> = [[v.closing, String(terms[i])]];
      const pay: Array<[string, string]> = [[v.closing, 'Current']];
      for (const pt of points) {
        const after = lineAfter(l, projections[li], pt.collectionEnd);
        const k = monthsBetween(v.cutoff, pt.collectionEnd);
        bal.push([pt.date, String(r2(orig[i] * after.balance / l.balance))]);
        if (pt === latest) term.push([pt.date, String(Math.max(0, terms[i] - k))]);
        if (pt === latest && status[i] !== 'Current') pay.push([pt.date, status[i]]);
      }
      dated(code, `${p}_CURRENT_BALANCE`, bal);
      dated(code, `${p}_REMAINING_TERM`, term);
      dated(code, `${p}_PAY_STATUS`, pay);
    }
    blocks.push({ label: n > 200 ? `${v.name}: ${l.name} (loans ${Math.floor((n - 1) / 200) * 200 + 1} to ${n})` : `${v.name}: ${l.name}`, recs, vals, rels });
  }
  loanTotal += vehicleLoans;
  notes.push(`${v.name}: ${vehicleLoans} loans on ${v.lines.length} rep lines, dated at ${points.length} payment dates.`);
}

// ---------- SQL ----------
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const totals = blocks.reduce((t, b) => ({ recs: t.recs + b.recs.length, vals: t.vals + b.vals.length, rels: t.rels + b.rels.length }), { recs: 0, vals: 0, rels: 0 });

function blockSql(b: Block): string {
  const recordRows = b.recs.map(([code, domain, template, name, desc]) => `        (${q(code)}, ${q(domain)}, ${q(template)}, ${q(name)}, ${q(desc)})`).join(',\n');
  const valueRows = b.vals.map(([code, a, x, from, to]) => `        (${q(code)}, ${q(a)}, ${q(x)}, DATE ${q(from)}, DATE ${q(to)})`).join(',\n');
  const relRows = b.rels.map(([p, c, rel, from]) => `        (${q(p)}, ${q(c)}, ${q(rel)}, DATE ${q(from)})`).join(',\n');
  return `-- ${b.label}: ${b.recs.length} loans
DO $$
DECLARE
    v_client uuid;
    v_src uuid;
    v_rank integer;
    v_mark constant jsonb := '{"absLoanTape": true}';
BEGIN
    SELECT client_id INTO v_client FROM entity_instances.master_entities WHERE entity_code = 'HOME-FUND-MSC1' AND domain_code = 'FUND' LIMIT 1;
    SELECT id, precedence_rank INTO v_src, v_rank FROM entity_instances.source_registry WHERE source_code = 'MANUAL';
    IF v_client IS NULL OR v_src IS NULL THEN
        RAISE NOTICE 'Skipping the loan tape: Halcyon Multi-Strategy Credit Fund I (%) or the MANUAL source (%) missing', v_client, v_src;
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM metadata_register.domain_types WHERE domain_code = 'COLLATERAL_RESI_MORTGAGE_LOAN') THEN
        RAISE EXCEPTION 'Apply migration 20270620100000_abs_loan_tapes first';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE entity_code = 'ABSS-DEAL-MERROW' AND client_id = v_client) THEN
        RAISE EXCEPTION 'Run seed abs_structured_sample.sql first';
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
    WHERE me.entity_code = r.entity_code AND me.client_id = v_client
      AND (me.entity_name IS DISTINCT FROM r.entity_name OR me.description IS DISTINCT FROM r.description OR NOT me.is_active);

    -- Replace only this block's values: its loans', and the deal's collateral type when it carries it.
    DELETE FROM golden_master.entity_attribute_values eav
    USING entity_instances.master_entities me
    WHERE eav.entity_id = me.id AND me.client_id = v_client AND eav.source_id = v_src
      AND eav.metadata ->> 'absLoanTape' = 'true'
      AND me.entity_code IN (SELECT entity_code FROM t_val);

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
    JOIN metadata_register.attribute_register ar ON ar.attribute_code = v.attribute_code AND ar.client_id IS NULL;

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

    RAISE NOTICE '${b.label.replace(/'/g, "''")}: % loans, % values, % links', (SELECT count(*) FROM t_rec), (SELECT count(*) FROM t_val), (SELECT count(*) FROM t_link);
END $$;
`;
}

const sql = `-- ============================================================================
-- Loan tapes under the sample structured vehicles' deals (Halcyon Multi-Strategy Credit Fund I).
--
-- One record per loan: COLLATERAL_RESI_MORTGAGE_LOAN for Merrow and Wrenfield,
-- COLLATERAL_CRE_LOAN for Harrow Point and Bayside. Each loan is linked to its deal (RML_DEAL /
-- CRL_DEAL) and its rep line (RML_POOL_LINE / CRL_POOL_LINE), and each deal names its type in
-- DEAL_COLLATERAL_TYPE, so the deal's Collateral tab shows the tape.
-- The loans tie to the rep lines: cut-off balances add up to each line's balance, and balance-weighted
-- rate (or margin), LTV, FICO and DSCR are the line's. A loan's current balance after a payment date
-- is its share of the line's balance then. Loans 60+ days down make up the line's 60+ share.
${notes.map((n) => `--   ${n}`).join('\n')}
-- ${totals.recs} loans, ${totals.vals} values, ${totals.rels} links, in one block per rep line or 200 of its loans (each its own
-- transaction when run with psql -f).
--
-- Generated by scripts/seed-gen/abs-loan-tapes.ts; run it again after changing a vehicle:
--   npx tsx scripts/seed-gen/abs-loan-tapes.ts
-- Needs migration 20270620100000_abs_loan_tapes and seeds abs_structured_sample.sql and
-- abs_loan_tape_tabs.sql.
-- Run: psql "$DATABASE_URL" -f supabase/seed/abs_loan_tapes.sql
-- Safe to run again: records are added once by code and each block's values replaced.
-- ============================================================================

${blocks.map(blockSql).join('\n')}`;

const out = join(__dirname, '../../supabase/seed/abs_loan_tapes.sql');
writeFileSync(out, sql);
console.log(notes.join('\n'));
console.log(`${loanTotal} loans: ${totals.recs} records, ${totals.vals} values, ${totals.rels} links in ${blocks.length} blocks -> ${out}`);

/**
 * Time the CLO "Largest buy" (investmentCapacity) against the hosted database,
 * signed in, in a rolled-back transaction. Prints each database call it makes.
 *
 *   npx tsx scripts/perf/time-clo-capacity.ts [securityId]
 */
import { config } from 'dotenv';
import { Client } from 'pg';
import { ComplianceEngine } from '../../packages/graphql/src/lib/compliance-engine';
import { currentKnowledge, pickFixtures } from './cases';

config();

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await db.query('BEGIN');
  try {
    const f = await pickFixtures(db);
    if (!f.cloFundId) throw new Error('No CLO fund');
    const sec = process.argv[2] ?? (await db.query(`
      SELECT me.id, me.entity_name FROM entity_instances.master_entities me
      WHERE me.client_id = $1::uuid AND me.domain_code = 'SECURITY' AND me.is_active
        AND compliance.get_text_value(me.id, 'CLO_MARKET_STATUS', CURRENT_DATE, now(), 'GOLDEN') = 'OFFERED'
      ORDER BY me.id LIMIT 1`, [f.clientId])).rows[0]?.id;
    console.log('fund', f.cloFundId, 'security', sec);
    // One connection per call in flight, as PostgREST serves parallel calls; each signed in and rolled back.
    const claims = JSON.stringify({ sub: f.userId, role: 'authenticated', aal: 'aal2' });
    const idle: Client[] = [];
    const all: Client[] = [];
    const acquire = async () => {
      const c = idle.pop();
      if (c) return c;
      const n = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
      await n.connect();
      await n.query('BEGIN');
      await n.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [claims, f.userId]);
      await n.query('SET LOCAL ROLE authenticated');
      await n.query(`SET LOCAL statement_timeout = '60s'`);
      all.push(n);
      return n;
    };
    for (let i = 0; i < 4; i += 1) idle.push(await acquire());

    const calls: Array<{ name: string; ms: number; legs?: string }> = [];
    const rpc = async (name: string, params: Record<string, unknown>) => {
      const keys = Object.keys(params);
      const sql = `SELECT to_jsonb(t) AS r FROM compliance.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) t`;
      const values = keys.map((k) => {
        const v = params[k];
        return v != null && typeof v === 'object' ? JSON.stringify(v) : v;
      });
      const conn = await acquire();
      const t0 = Date.now();
      try {
        const r = await conn.query(sql, values);
        calls.push({ name, ms: Date.now() - t0, legs: Array.isArray(params.p_legs) ? (params.p_legs as any[]).map((l) => Math.round(l.par)).join(',') : undefined });
        return { data: r.rows.map((row) => row.r), error: null };
      } catch (error: any) {
        calls.push({ name, ms: Date.now() - t0 });
        return { data: null, error: { message: error.message } };
      } finally {
        idle.push(conn);
      }
    };
    const fake = { schema: () => ({ rpc }), rpc } as any;
    const engine = new ComplianceEngine(fake);
    const t0 = Date.now();
    const quote = await engine.investmentCapacity({
      anchorEntityId: f.cloFundId, securityId: sec, asOfDate: f.asOf, knowledgeDate: currentKnowledge(),
      probeAttributes: { FAIR_MARKET_PRICE: 100, CLO_IS_DISCOUNT_OBLIGATION: 'false' }, probeParAttributes: [],
    } as any);
    const total = Date.now() - t0;
    for (const c of calls) console.log(`${c.name.padEnd(24)} ${String(c.ms).padStart(6)} ms ${c.legs ?? ''}`);
    console.log(`calls ${calls.length}, total ${total} ms, capacity ${quote.capacityPar}, binding ${quote.bindingRuleCode} ${quote.bindingGroup ?? ''}`);
    for (const c of all) { await c.query('ROLLBACK'); await c.end(); }
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

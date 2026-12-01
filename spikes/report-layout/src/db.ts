/**
 * Read-only access to the hosted database for the example reports. Every
 * connection opens a READ ONLY transaction that is always rolled back, and
 * reads as a signed-in member of the client with the most records (the pick
 * scripts/perf uses, passing over anyone in support mode on another client), so
 * row security applies as it does in the app.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

function databaseUrl(): string {
  const env = fs.readFileSync(path.resolve(import.meta.dirname, '../../../.env'), 'utf8');
  const line = env.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('DATABASE_URL is not in the repo .env');
  return line.slice('DATABASE_URL='.length).trim().replace(/^"|"$/g, '');
}

export async function withReader<T>(fn: (q: <R = any>(sql: string, params?: unknown[]) => Promise<R[]>, who: { clientId: string; userId: string }) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: databaseUrl(), ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    await db.query('BEGIN READ ONLY');
    const pick = (await db.query(`
      SELECT cu.client_id, cu.user_id FROM tenancy.client_users cu
      WHERE cu.is_active
        AND EXISTS (SELECT 1 FROM tenancy.user_roles ur
                    JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
                    JOIN tenancy.permissions pm ON pm.id = rp.permission_id
                    WHERE ur.user_id = cu.user_id AND ur.client_id = cu.client_id AND pm.permission_code = 'entity.read')
      ORDER BY (SELECT count(*) FROM entity_instances.master_entities me WHERE me.client_id = cu.client_id) DESC,
               -- A staff member in support mode reads the client they are impersonating, not their own.
               EXISTS (SELECT 1 FROM tenancy.impersonation_sessions s WHERE s.admin_user_id = cu.user_id AND s.ended_at IS NULL AND s.expires_at > now()),
               cu.created_at, cu.user_id
      LIMIT 1`)).rows[0];
    const who = { clientId: pick.client_id as string, userId: pick.user_id as string };
    const q = async <R,>(sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as R[];
    return await fn(q, who);
  } finally {
    await db.query('ROLLBACK').catch(() => {});
    await db.end();
  }
}

/** Switch the open transaction to the signed-in member. Do the backend survey before this. */
export async function signIn(q: (sql: string, params?: unknown[]) => Promise<any[]>, userId: string) {
  const claims = JSON.stringify({ sub: userId, role: 'authenticated', aal: 'aal2' });
  await q(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [claims, userId]);
  await q('SET LOCAL ROLE authenticated');
}

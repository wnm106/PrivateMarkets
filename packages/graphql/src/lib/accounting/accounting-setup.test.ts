import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AMORTIZATION_METHODS } from './amortization';
import { RELIEF_METHODS } from './lots';
import { POLICY_KEYS, VALUATION_CHOICES } from './policies';
import { POLICY_INFO } from './policy-info';
import { EVENT_EFFECTS } from './types';
import {
  STANDARD_ACCOUNT_MAP, STANDARD_ACCOUNTS, STANDARD_BASES, STANDARD_BASIS_COPIES, STANDARD_EVENT_TYPES, STANDARD_POLICIES, STANDARD_POSTING_RULES, STANDARD_ROLES, STANDARD_STATEMENT_LINES,
  STANDARD_WRITTEN_RULES,
} from './standard-setup';

const seed = readFileSync(resolve(__dirname, '../../../../../supabase/seed/accounting_standard.sql'), 'utf8');
// The newest migration that sets the allowed amount keys.
const migration = readFileSync(resolve(__dirname, '../../../../../supabase/migrations/20270240100000_accounting_engine_switch.sql'), 'utf8');
// The newest migration that sets the policy setter.
// The policy setter as it stands now.
const setterMigration = readFileSync(resolve(__dirname, '../../../../../supabase/migrations/20270510130000_accounting_valuation_policy.sql'), 'utf8');
// The newest migration that sets the allowed event effects.
const effectsMigration = readFileSync(resolve(__dirname, '../../../../../supabase/migrations/20270510120000_accounting_equity_actions.sql'), 'utf8');
// The newest migration that sets the allowed face move causes.
const causesMigration = readFileSync(resolve(__dirname, '../../../../../supabase/migrations/20270510120000_accounting_equity_actions.sql'), 'utf8');

/** The value tuples of one INSERT INTO <table> in the seed, as lists of SQL literals. */
function rows(table: string): string[][] {
  const start = seed.indexOf(`INSERT INTO accounting.${table} `);
  expect(start, table).toBeGreaterThan(-1);
  const end = seed.indexOf(';', start);
  const conflict = seed.indexOf('ON CONFLICT', start);
  const body = seed.slice(seed.indexOf('VALUES', start) + 6, conflict > -1 && conflict < end ? conflict : end);
  const tuples = body.split('\n').map((line) => line.replace(/--.*$/, '').trim()).filter((line) => line.startsWith('('));
  return tuples.map((tuple) => {
    const inner = tuple.replace(/^\(/, '').replace(/\),?$/, '').replace(/\)\s*ON CONFLICT.*$/, '');
    return (inner.match(/'(?:[^']|'')*'|[^,\s][^,]*/g) || []).map((part) => part.trim().replace(/^'|'$/g, '').replace(/''/g, "'"));
  });
}

const nullable = (value: string) => (value === 'NULL' ? null : value);

describe('the accounting seed matches the engine\'s standard setup', () => {
  it('bases', () => {
    expect(rows('bases').map(([, code, label, kind, ready]) => ({ code, label, kind, engineReady: ready === 'TRUE' })))
      .toEqual(STANDARD_BASES);
  });

  it('event types', () => {
    expect(rows('event_types').map(([, code, label, level, effect, flows, accrued]) => ({
      code, label, level, effect, cashflowTypes: flows.replace(/[{}]/g, '').split(',').filter(Boolean),
      ...(accrued === 'TRUE' ? { accruedInterest: true } : {}),
    }))).toEqual(STANDARD_EVENT_TYPES);
  });

  it('roles, chart and map', () => {
    expect(rows('account_roles').map(([code]) => code)).toEqual([...STANDARD_ROLES]);
    expect(rows('accounts').map(([, code, name, type, parent, control, header]) => ({ code, name, type, parent: nullable(parent), isControl: control === 'TRUE', isHeader: header === 'TRUE' })))
      .toEqual(STANDARD_ACCOUNTS);
    expect(rows('account_map').map(([, basis, book, role, account]) => ({ basis: nullable(basis), bookId: nullable(book), role, account })))
      .toEqual(STANDARD_ACCOUNT_MAP);
  });

  it('statement lines: every leaf account in the shared chart reports on one NAV chart line', () => {
    const update = seed.slice(seed.indexOf('UPDATE accounting.accounts a'));
    const pairs = Object.fromEntries([...update.slice(0, update.indexOf(';')).matchAll(/\('([^']+)', '([A-Z_]+)'\)/g)].map((match) => [match[1], match[2]]));
    expect(pairs).toEqual(STANDARD_STATEMENT_LINES);
    // Every leaf account any INSERT INTO accounting.accounts in the seed adds (the chart, the fund book's, the affiliated).
    const leaves = [...seed.matchAll(/^\s*\(NULL, '(\d+)', '(?:[^']|'')*', '(?:ASSET|LIABILITY|EQUITY|INCOME|EXPENSE)', (?:NULL|'\d+'), (?:TRUE|FALSE), (TRUE|FALSE)/gm)]
      .filter((match) => match[2] === 'FALSE').map((match) => match[1]);
    expect(leaves.length).toBeGreaterThan(40);
    expect(leaves.filter((code) => !STANDARD_STATEMENT_LINES[code])).toEqual([]);
  });

  it('posting rules', () => {
    expect(rows('posting_rules').map(([, eventType, basis, lineNo, role, side, amountKey, cause]) => ({
      eventType, basis: nullable(basis), lineNo: Number(lineNo), role, side, amountKey, cause,
    }))).toEqual(STANDARD_WRITTEN_RULES);
  });

  it("a copied basis's rules are its source's, copied by the seed, and its starting policies are seeded", () => {
    const copy = seed.slice(seed.indexOf('SELECT NULL, r.event_type, c.basis'));
    const pairs = [...(copy.match(/JOIN \(VALUES ([^\n]*)\) AS c\(basis, source\)/)?.[1] || '').matchAll(/\('([A-Z_]+)', '([A-Z_]+)'\)/g)].map((match) => ({ basis: match[1], from: match[2] }));
    expect(pairs).toEqual([...STANDARD_BASIS_COPIES]);
    for (const { basis, from } of STANDARD_BASIS_COPIES) {
      expect(STANDARD_BASES.map((row) => row.code)).toEqual(expect.arrayContaining([basis, from]));
      const own = STANDARD_POSTING_RULES.filter((row) => row.basis === basis).map((row) => ({ ...row, basis: from }));
      expect(own.length).toBeGreaterThan(0);
      expect(own).toEqual(STANDARD_WRITTEN_RULES.filter((row) => row.basis === from));
    }
    const policies = seed.slice(seed.indexOf('INSERT INTO accounting.policies '));
    const seeded = [...(policies.match(/FROM \(VALUES ([^\n]*)\) AS s\(basis, key, value\)/)?.[1] || '').matchAll(/\('([A-Z_]+)', '([A-Z_]+)', '([A-Z_]+)'\)/g)].map((match) => ({ basis: match[1], key: match[2], value: match[3] }));
    expect(seeded).toEqual(STANDARD_POLICIES.map(({ basis, key, value }) => ({ basis, key, value })));
    for (const row of STANDARD_POLICIES) expect(POLICY_INFO.find((item) => item.key === row.key)?.choices, row.key).toContain(row.value);
  });

  it('every account sits under a heading in the chart, and no rule or map row names a heading', () => {
    const codes = new Map(STANDARD_ACCOUNTS.map((account) => [account.code, account]));
    for (const account of STANDARD_ACCOUNTS) {
      if (account.parent) expect(codes.get(account.parent)?.isHeader, account.code).toBe(true);
      if (!account.isHeader) expect(account.parent, account.code).not.toBeNull();
    }
    for (const row of STANDARD_ACCOUNT_MAP) expect(codes.get(row.account)?.isHeader, row.role).toBe(false);
  });

  it('the migration allows every amount key the rules use', () => {
    const allowed = migration.match(/amount_key IN \(([^)]*)\)/)?.[1] || '';
    for (const rule of STANDARD_POSTING_RULES) expect(allowed).toContain(`'${rule.amountKey}'`);
  });

  it('the migration allows every effect the engine knows, and every face move cause', () => {
    const list = (pattern: RegExp, sql = effectsMigration) => (sql.match(pattern)?.[1] || '').split(',').map((item) => item.trim().replace(/'/g, '')).filter(Boolean);
    expect(list(/event_types_effect_check\s+CHECK \(effect IN \(([^)]*)\)/).sort()).toEqual([...EVENT_EFFECTS].sort());
    expect(list(/face_moves_cause_check\s+CHECK \(cause IN \(([^)]*)\)/, causesMigration)).toContain('FEE');
    expect(list(/face_moves_cause_check\s+CHECK \(cause IN \(([^)]*)\)/, causesMigration)).toEqual(expect.arrayContaining(['TRANSFER_IN', 'TRANSFER_OUT']));
    expect(list(/face_moves_cause_check\s+CHECK \(cause IN \(([^)]*)\)/, causesMigration)).toEqual(expect.arrayContaining(['RETURN_OF_CAPITAL', 'UNITS']));
    for (const type of STANDARD_EVENT_TYPES) expect(EVENT_EFFECTS, type.code).toContain(type.effect);
  });

  it("the policy setter takes exactly the engine's policies and choices", () => {
    const setter = setterMigration.slice(setterMigration.indexOf('FUNCTION public.accounting_set_policy('));
    const list = (pattern: RegExp) => (setter.match(pattern)?.[1] || '').split(',').map((item) => item.trim().replace(/'/g, ''));
    expect(list(/p_policy_key NOT IN \(([^)]*)\)/).sort()).toEqual(Object.values(POLICY_KEYS).sort());
    expect(list(/IN \('LOT_RELIEF', 'PAYDOWN_RELIEF'\)\s+AND v_value NOT IN \(([^)]*)\)/)).toEqual([...RELIEF_METHODS]);
    expect(list(/'AMORTIZATION_METHOD' AND v_value NOT IN \(([^)]*)\)/)).toEqual([...AMORTIZATION_METHODS]);
    expect(list(/'VALUATION' AND v_value NOT IN \(([^)]*)\)/)).toEqual([...VALUATION_CHOICES]);
  });

  it('the seed registers an election for each of the engine\'s policies', () => {
    const keys = (seed.match(/INSERT INTO accounting\.policy_keys[\s\S]*?VALUES([\s\S]*?)ON CONFLICT/)?.[1] || '').match(/\('([A-Z_]+)'/g) || [];
    expect(keys.map((key) => key.slice(2, -1)).sort()).toEqual(Object.values(POLICY_KEYS).sort());
  });
});

import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { clearPortfolioOverride, overrideKey, setPortfolioOverride } from './portfolio-overrides';

const fake = (result: { data?: unknown; error?: { message: string; code?: string } | null }) => {
  const rpc = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null });
  return { client: { rpc } as unknown as SupabaseClient, rpc };
};
const base = { fundId: 'f', entityId: 'e', attributeCode: 'IND', byName: 'Ann' };

describe('portfolio overrides', () => {
  it('keys an override by record and attribute', () => {
    expect(overrideKey('issuer-1', 'IND')).toBe('issuer-1|IND');
    expect(overrideKey('issuer-1', 'IND')).not.toBe(overrideKey('issuer-1', 'GROUP'));
  });

  it('sends the database the portfolio, record, attribute, value, reason and start date', async () => {
    const { client, rpc } = fake({ data: 'new-id' });
    const id = await setPortfolioOverride(client, { ...base, value: 'HEALTH', reason: 'Manager view', validFrom: '2026-09-30' });
    expect(id).toBe('new-id');
    expect(rpc).toHaveBeenCalledWith('set_portfolio_override', {
      p_fund_id: 'f', p_entity_id: 'e', p_attribute_code: 'IND', p_value: 'HEALTH', p_reason: 'Manager view', p_valid_from: '2026-09-30', p_by_name: 'Ann',
    });
  });

  it('refuses a start date that is not a day before asking the database', async () => {
    const { client, rpc } = fake({});
    await expect(setPortfolioOverride(client, { ...base, value: 'X', reason: 'r', validFrom: 'soon' })).rejects.toThrow(/YYYY-MM-DD/);
    await expect(clearPortfolioOverride(client, { ...base, from: '30/09/2026' })).rejects.toThrow(/YYYY-MM-DD/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('says the database refusal in words, and a row-security refusal as not allowed', async () => {
    await expect(setPortfolioOverride(fake({ error: { message: 'NOT_A_CODE is not a value on the IND list.', code: '22023' } }).client, { ...base, value: 'NOT_A_CODE', reason: 'r', validFrom: '2026-09-30' }))
      .rejects.toThrow('NOT_A_CODE is not a value on the IND list.');
    await expect(setPortfolioOverride(fake({ error: { message: 'new row violates row-level security policy', code: '42501' } }).client, { ...base, value: 'X', reason: 'r', validFrom: '2026-09-30' }))
      .rejects.toThrow('You cannot change overrides for this CLO.');
  });

  it('ends an override from a date and says how many it reached', async () => {
    const { client, rpc } = fake({ data: 1 });
    expect(await clearPortfolioOverride(client, { ...base, from: '2026-10-01' })).toBe(1);
    expect(rpc).toHaveBeenCalledWith('clear_portfolio_override', { p_fund_id: 'f', p_entity_id: 'e', p_attribute_code: 'IND', p_from: '2026-10-01', p_by_name: 'Ann' });
  });
});

import { describe, expect, it } from 'vitest';
import { inForce, knowledgeInstant as fromFundSurface } from './fund-surface';
import { knownAt } from './known-at';
import { LATEST_KNOWN, knowledgeInstant } from './temporal-attributes';

const OPEN_END = '9999-12-31T23:59:59+00:00';

describe('knowledgeInstant', () => {
  it('reads the latest records when no Knowledge date is set', () => {
    expect(knowledgeInstant(null)).toBe(LATEST_KNOWN);
    expect(knowledgeInstant('')).toBe(LATEST_KNOWN);
    expect(knowledgeInstant('  ')).toBe(LATEST_KNOWN);
  });

  it('reads the latest records for a day of today or later, and an instant not yet past', () => {
    const today = new Date().toISOString().slice(0, 10);
    expect(knowledgeInstant(today)).toBe(LATEST_KNOWN);
    expect(knowledgeInstant('2999-01-01')).toBe(LATEST_KNOWN);
    expect(knowledgeInstant(new Date(Date.now() + 60_000).toISOString())).toBe(LATEST_KNOWN);
    expect(knowledgeInstant('not a date')).toBe(LATEST_KNOWN);
  });

  it('reads an earlier day as known at its end, and an earlier instant as known then', () => {
    expect(knowledgeInstant('2026-06-30')).toBe('2026-06-30T23:59:59.999Z');
    expect(knowledgeInstant('2026-06-30T14:05')).toBe(new Date('2026-06-30T14:05:00').toISOString());
    expect(knowledgeInstant('2026-06-30T14:05:00.000Z')).toBe('2026-06-30T14:05:00.000Z');
  });

  it('round-trips: the latest instant read back is still the latest', () => {
    expect(knowledgeInstant(LATEST_KNOWN)).toBe(LATEST_KNOWN);
  });

  it('is the one helper the fund surface readers use', () => {
    expect(fromFundSurface).toBe(knowledgeInstant);
  });
});

describe('reading the latest records', () => {
  // The database stamps a write with its own clock. With this server's clock behind it, a row
  // written a moment ago carries a system time that is still in this server's future.
  const justWritten = new Date(Date.now() + 2_000).toISOString();

  it('sees a row the database has just written, whatever this server\'s clock says', () => {
    const row = { parent_entity_id: 'a', child_entity_id: 'b', valid_from: '2026-12-04', valid_to: '9999-12-31', system_from: justWritten, system_to: OPEN_END };
    expect(inForce(row, '2026-12-04', knowledgeInstant(null))).toBe(true);
    expect(knownAt(justWritten, OPEN_END, knowledgeInstant(null))).toBe(true);
  });

  it('drops a row the database has just closed', () => {
    const row = { parent_entity_id: 'a', child_entity_id: 'b', valid_from: '2026-12-04', valid_to: '9999-12-31', system_from: '2026-12-01T00:00:00Z', system_to: justWritten };
    expect(inForce(row, '2026-12-04', knowledgeInstant(null))).toBe(false);
    expect(knownAt('2026-12-01T00:00:00Z', justWritten, knowledgeInstant(null))).toBe(false);
  });
});

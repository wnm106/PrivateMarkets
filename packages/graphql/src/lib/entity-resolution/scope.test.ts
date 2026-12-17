import { describe, expect, it } from 'vitest';
import type { RecordContext } from '../record-context';
import { apart, apartMessage, keyConflict } from './scope';

const context = (id: string, parent: string | null, key: Array<[string, string]> = []): RecordContext => ({
  entityId: id,
  domainCode: 'DEAL_OPEN_ITEM',
  parentDomainCode: 'DEAL',
  path: parent ? [{ id: parent, entityCode: parent, entityName: `Project ${parent}`, domainCode: 'DEAL' }] : [],
  otherParents: 0,
  key: key.map(([attributeCode, value]) => ({ attributeCode, attributeName: attributeCode === 'REPORT_DUE_DATE' ? 'Due date' : attributeCode, value })),
});

describe('apart', () => {
  it('keeps records under different parents apart', () => {
    expect(apart(context('a', 'Harbor'), context('b', 'Linden'))).toEqual({ kind: 'parent', left: 'Project Harbor', right: 'Project Linden' });
  });

  it('lets records under the same parent pair', () => {
    expect(apart(context('a', 'Harbor'), context('b', 'Harbor'))).toBeNull();
  });

  it('still compares a record with no parent linked', () => {
    expect(apart(context('a', null), context('b', 'Harbor'))).toBeNull();
    expect(apart(undefined, context('b', 'Harbor'))).toBeNull();
  });

  it('keeps records whose identifier differs apart', () => {
    const reason = apart(context('a', 'Harbor', [['REPORT_DUE_DATE', '2026-11-30']]), context('b', 'Harbor', [['REPORT_DUE_DATE', '2026-12-31']]));
    expect(reason).toEqual({ kind: 'key', attributeName: 'Due date', left: '2026-11-30', right: '2026-12-31' });
    expect(apartMessage(reason!)).toContain('Due date is 2026-11-30 on one and 2026-12-31 on the other');
  });

  it('does not count a field only one record fills as a difference', () => {
    expect(keyConflict([{ attributeCode: 'TRADE_DATE', attributeName: 'Trade date', value: '2026-01-02' }], [])).toBeNull();
    expect(keyConflict(
      [{ attributeCode: 'TICKER', attributeName: 'Ticker', value: 'abc' }],
      [{ attributeCode: 'ticker', attributeName: 'Ticker', value: 'ABC' }],
    )).toBeNull();
  });
});

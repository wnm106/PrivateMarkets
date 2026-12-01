import { describe, expect, it } from 'vitest';
import { feedMapFromAssignments, suggestAssignments, type ColumnHint } from './suggest';
import { isFundReport } from './intake-file';

const hint = (sourceColumn: string, extra: Partial<ColumnHint>): ColumnHint => ({
  sourceColumn,
  role: 'attribute',
  domainCode: 'STATEMENT_PERIOD',
  attributeCode: null,
  parentDomainCode: null,
  confidence: 0.99,
  reason: 'test',
  ...extra,
});

describe('a statements table read from a package', () => {
  it('keeps which link each parent column makes, so plans and reported quarters are linked apart', () => {
    const headers = ['Statement', 'Borrower', 'Plan of', 'Revenue'];
    const rows = [
      { Statement: 'ISS-STMT-202609', Borrower: 'ISS', 'Plan of': '', Revenue: '100' },
      { Statement: 'ISS-STMT-202612-FORECAST', Borrower: '', 'Plan of': 'ISS', Revenue: '110' },
    ];
    const assignments = suggestAssignments(headers, rows, [{ attributeCode: 'REV', attributeName: 'Revenue', dataType: 'CURRENCY', domainCode: 'STATEMENT_PERIOD', referenceListCode: null }], [
      hint('Statement', { role: 'identity' }),
      hint('Borrower', { role: 'parent', parentDomainCode: 'ISSUER', relationshipCode: 'STATEMENT_ISSUER', parentExisting: true }),
      hint('Plan of', { role: 'parent', parentDomainCode: 'ISSUER', relationshipCode: 'STATEMENT_PLAN_ISSUER', parentExisting: true }),
      hint('Revenue', { attributeCode: 'REV' }),
    ]);
    const map = feedMapFromAssignments(assignments);
    expect(map.domains[0].parents).toEqual([
      { column: 'Borrower', parentDomainCode: 'ISSUER', existing: true, relationshipCode: 'STATEMENT_ISSUER' },
      { column: 'Plan of', parentDomainCode: 'ISSUER', existing: true, relationshipCode: 'STATEMENT_PLAN_ISSUER' },
    ]);
  });
});

describe('the filed-report reader', () => {
  it("reads a fund's report and leaves a company's package to the readers that read any table", () => {
    const statement = (labels: string[]) => ({ kind: 'BALANCE_SHEET', lines: labels.map((label) => ({ label })) });
    expect(isFundReport({ schedules: [], statements: [statement(['Total investments', 'Total net assets'])] })).toBe(true);
    expect(isFundReport({ schedules: [{}], statements: [statement(['Cash'])] })).toBe(true);
    expect(isFundReport({ schedules: [], statements: [statement(['Cash and equivalents', 'Term loan', 'Total equity'])] })).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { checkExperience, experienceCodeFrom, normalizeExperience } from './experience-spec';

/** Just enough of the query builder for the catalog reads: select, in, or. */
function fakeSupabase(tables: Record<string, any[]>) {
  return {
    from(table: string) {
      let rows = tables[table] || [];
      const builder: any = {
        select: () => builder,
        in: (column: string, values: string[]) => {
          rows = rows.filter((row) => values.includes(row[column]));
          return builder;
        },
        or: (filter: string) => {
          const match = filter.match(/^domain_code\.in\.\(([^)]*)\),domain_code\.is\.null$/);
          const allowed = match ? match[1].split(',') : [];
          rows = rows.filter((row) => row.domain_code == null || allowed.includes(row.domain_code));
          return builder;
        },
        then: (resolve: (value: any) => void) => resolve({ data: rows, error: null }),
      };
      return builder;
    },
  } as any;
}

const MODEL = fakeSupabase({
  domain_types: [{ domain_code: 'FUND' }, { domain_code: 'POSITION' }, { domain_code: 'MANAGER' }],
  relationship_types: [
    { relationship_code: 'FUND_POSITION', parent_domain_code: 'FUND', child_domain_code: 'POSITION', cardinality: 'ONE_TO_MANY' },
    { relationship_code: 'MANAGER_FUND', parent_domain_code: 'MANAGER', child_domain_code: 'FUND', cardinality: 'ONE_TO_MANY' },
  ],
  attribute_register: [
    { attribute_code: 'FUND_STATUS', domain_code: 'FUND' },
    { attribute_code: 'MARKET_VALUE', domain_code: 'POSITION' },
    { attribute_code: 'MANAGER_NAME', domain_code: 'MANAGER' },
    { attribute_code: 'NOTES', domain_code: null },
  ],
  dashboard_templates: [{ dashboard_code: 'FUND_OVERVIEW', domain_code: 'FUND' }, { dashboard_code: 'DEAL_BOOK', domain_code: 'DEAL' }],
  domain_templates: [{ template_code: 'FUND_STANDARD', domain_code: 'FUND' }],
});

const GOOD = {
  experienceName: 'Fund desk',
  anchorDomainCode: 'fund',
  sections: [
    { title: 'Fund', kind: 'FORM', templateCode: 'FUND_STANDARD', columns: ['FUND_STATUS', 'NOTES'] },
    { title: 'Manager', kind: 'FORM', relationshipCode: 'MANAGER_FUND', direction: 'UP', domainCode: 'MANAGER', columns: ['MANAGER_NAME'] },
    { title: 'Positions', kind: 'GRID', relationshipCode: 'FUND_POSITION', direction: 'DOWN', domainCode: 'POSITION', columns: ['MARKET_VALUE'] },
    { title: 'Overview', kind: 'DASHBOARD', dashboardCode: 'FUND_OVERVIEW' },
  ],
  pipeline: { stageAttribute: 'FUND_STATUS', stages: [{ code: 'OPEN' }, { code: 'CLOSED', label: 'Closed' }], cardAttributes: ['NOTES'] },
};

describe('experience spec', () => {
  it('reads a draft into the stored shape: codes upper case, keys from titles, the anchor as a form\'s default type', () => {
    const { spec, problems } = normalizeExperience(GOOD);
    expect(problems).toEqual([]);
    expect(spec.anchorDomainCode).toBe('FUND');
    expect(spec.sections.map((section) => section.key)).toEqual(['fund', 'manager', 'positions', 'overview']);
    expect(spec.sections[0].domainCode).toBe('FUND');
    expect(spec.sections[2].direction).toBe('DOWN');
    expect(spec.pipeline?.stages[0]).toEqual({ code: 'OPEN', label: 'OPEN' });
  });

  it('keeps section keys unique and off the reserved record tab', () => {
    const { spec } = normalizeExperience({ ...GOOD, sections: [{ title: 'Record' }, { title: 'Notes' }, { title: 'Notes' }] });
    expect(spec.sections.map((section) => section.key)).toEqual(['record-section', 'notes', 'notes-3']);
  });

  it('says what each section is missing before the data model is read', () => {
    const { problems } = normalizeExperience({
      experienceName: '',
      anchorDomainCode: 'FUND',
      sections: [{ title: 'Positions', kind: 'GRID' }, { title: 'Chart', kind: 'DASHBOARD' }, { title: 'Odd', kind: 'TIMELINE' }],
    });
    expect(problems.map((item) => item.field)).toEqual([
      'experienceName',
      'sections[0].relationshipCode', 'sections[0].domainCode', 'sections[0].columns',
      'sections[1].dashboardCode',
      'sections[2].kind',
    ]);
  });

  it('passes a draft that fits the data model', async () => {
    const { problems } = await checkExperience(MODEL, GOOD);
    expect(problems).toEqual([]);
  });

  it('names the direction that would work when a relationship is walked the wrong way', async () => {
    const draft = { ...GOOD, sections: [{ ...GOOD.sections[1], direction: 'DOWN' }] };
    const { problems } = await checkExperience(MODEL, draft);
    expect(problems).toHaveLength(1);
    expect(problems[0].message).toContain('Use direction UP');
  });

  it('rejects a form over a to-many relationship, unknown codes, a dashboard for another type, and a wrong template', async () => {
    const draft = {
      ...GOOD,
      sections: [
        { title: 'Positions', kind: 'FORM', relationshipCode: 'FUND_POSITION', domainCode: 'POSITION' },
        { title: 'Ghost', kind: 'GRID', relationshipCode: 'NO_SUCH', domainCode: 'POSITION', columns: ['NOPE'] },
        { title: 'Deals', kind: 'DASHBOARD', dashboardCode: 'DEAL_BOOK' },
        { title: 'Wrong template', kind: 'FORM', domainCode: 'POSITION', relationshipCode: 'FUND_POSITION', templateCode: 'FUND_STANDARD' },
      ],
      pipeline: { stageAttribute: 'NO_STAGE', stages: [{ code: 'A' }] },
    };
    const { problems } = await checkExperience(MODEL, draft);
    const text = problems.map((item) => item.message).join('\n');
    expect(text).toContain('reaches many POSITION records');
    expect(text).toContain('there is no relationship NO_SUCH');
    expect(text).toContain('POSITION has no attribute NOPE');
    expect(text).toContain('DEAL_BOOK is a DEAL dashboard');
    expect(text).toContain('FUND_STANDARD is a FUND template, not POSITION');
    expect(text).toContain('The pipeline uses NO_STAGE');
  });

  it('reports a malformed or unknown entity type without putting it in a query', async () => {
    const { problems } = await checkExperience(MODEL, { ...GOOD, anchorDomainCode: 'FUND),x.is.null' , sections: [{ title: 'A' }] });
    expect(problems.some((item) => item.field === 'anchorDomainCode')).toBe(true);
  });

  it('makes a code from the name and steps past one that is taken', () => {
    expect(experienceCodeFrom('Fund desk', new Set())).toBe('FUND_DESK');
    expect(experienceCodeFrom('Fund desk', new Set(['FUND_DESK', 'FUND_DESK_2']))).toBe('FUND_DESK_3');
  });
});

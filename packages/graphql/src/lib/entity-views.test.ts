import { describe, expect, it } from 'vitest';
import { normalizeEntityView, viewGridField } from './entity-views';

const base = {
  domainCode: 'POSITION',
  viewName: 'Prices by source',
  lookups: [{ alias: 'sec', direction: 'up', domainCode: 'SECURITY', label: 'Security' }],
  columns: [
    { field: 'entity_name' },
    { field: 'MARKET_VALUE' },
    { field: 'sec.PRICE', source: 'BLOOMBERG' },
    { field: 'sec.PRICE' },
  ],
  sort: [{ field: 'sec.PRICE@BLOOMBERG', dir: 'DESC' }, { field: 'NOT_A_COLUMN', dir: 'asc' }],
};

describe('entity views', () => {
  it('reads golden unless a column names a source', () => {
    expect(viewGridField({ field: 'PRICE' })).toBe('PRICE');
    expect(viewGridField({ field: 'sec.PRICE', source: 'WSO' })).toBe('sec.PRICE@WSO');
    expect(viewGridField({ field: 'PRICE', source: '  ' })).toBe('PRICE');
  });

  it('keeps a column locked to the left only when asked', () => {
    const { value } = normalizeEntityView({
      ...base,
      columns: [{ field: 'entity_name', pinned: true }, { field: 'MARKET_VALUE', pinned: 'yes' }, { field: 'entity_code' }],
    });
    expect(value.columns).toEqual([{ field: 'entity_name', pinned: true }, { field: 'MARKET_VALUE' }, { field: 'entity_code' }]);
  });

  it('keeps a column section heading', () => {
    const { value } = normalizeEntityView({
      ...base,
      columns: [{ field: 'entity_name', section: ' Position Details ' }, { field: 'MARKET_VALUE', section: '' }],
    });
    expect(value.columns).toEqual([{ field: 'entity_name', section: 'Position Details' }, { field: 'MARKET_VALUE' }]);
  });

  it('keeps a valid view and drops sorts on fields it does not show', () => {
    const { value, errors } = normalizeEntityView(base);
    expect(errors).toEqual([]);
    expect(value.lookups[0].direction).toBe('UP');
    expect(value.columns).toHaveLength(4);
    expect(value.sort).toEqual([{ field: 'sec.PRICE@BLOOMBERG', dir: 'desc' }]);
  });

  it('lets the same attribute appear once per source', () => {
    const { errors } = normalizeEntityView({ ...base, columns: [...base.columns, { field: 'sec.PRICE', source: 'BLOOMBERG' }] });
    expect(errors.map((e) => e.message).join(' ')).toMatch(/listed twice/);
  });

  it('refuses a column on a related entity the view does not define', () => {
    const { errors } = normalizeEntityView({ ...base, columns: [{ field: 'iss.RATING' }] });
    expect(errors[0].message).toMatch(/does not define/);
  });

  it('refuses a source on the record name', () => {
    const { errors } = normalizeEntityView({ ...base, columns: [{ field: 'entity_name', source: 'WSO' }] });
    expect(errors[0].message).toMatch(/has no source/);
  });

  it('refuses a chained lookup that starts from a later one', () => {
    const { errors } = normalizeEntityView({
      ...base,
      lookups: [{ alias: 'iss', direction: 'UP', from: 'sec' }, { alias: 'sec', direction: 'UP' }],
      columns: [{ field: 'MARKET_VALUE' }],
    });
    expect(errors[0].message).toMatch(/not listed before/);
  });

  it('keeps a summary: group by fields, totals, and orderings on them and the record count', () => {
    const { value, errors } = normalizeEntityView({
      ...base,
      columns: [
        { field: 'sec.RATING', group: true },
        { field: 'MARKET_VALUE', aggregate: 'SUM' },
        { field: 'sec.PRICE', aggregate: 'min' },
        { field: 'sec.PRICE', aggregate: 'max' },
      ],
      sort: [
        { field: 'MARKET_VALUE|sum', dir: 'desc' },
        { field: '_count', dir: 'desc' },
        { field: 'sec.RATING', dir: 'asc' },
        { field: 'entity_name', dir: 'asc' },
        { field: '_count', dir: 'asc' },
      ],
    });
    expect(errors).toEqual([]);
    expect(value.columns.map((c) => c.aggregate ?? (c.group ? 'group' : ''))).toEqual(['group', 'sum', 'min', 'max']);
    expect(value.sort.map((s) => s.field)).toEqual(['MARKET_VALUE|sum', '_count', 'sec.RATING']);
  });

  it('refuses a summary column that is neither grouped nor totalled', () => {
    const { errors } = normalizeEntityView({ ...base, columns: [{ field: 'sec.RATING', group: true }, { field: 'MARKET_VALUE' }] });
    expect(errors[0].message).toMatch(/group by or a total.*MARKET_VALUE/);
  });

  it('refuses totals that cannot be taken', () => {
    const both = normalizeEntityView({ ...base, columns: [{ field: 'MARKET_VALUE', group: true, aggregate: 'sum' }] });
    expect(both.errors[0].message).toMatch(/both a group by and a total/);
    const unknown = normalizeEntityView({ ...base, columns: [{ field: 'MARKET_VALUE', aggregate: 'median' }] });
    expect(unknown.errors[0].message).toMatch(/does not exist/);
    const name = normalizeEntityView({ ...base, columns: [{ field: 'entity_name', aggregate: 'sum' }] });
    expect(name.errors[0].message).toMatch(/only be counted/);
  });

  it('keeps several orderings of a list, and never the record count', () => {
    const { value } = normalizeEntityView({
      ...base,
      sort: [{ field: 'MARKET_VALUE', dir: 'desc' }, { field: 'entity_name', dir: 'asc' }, { field: '_count', dir: 'asc' }],
    });
    expect(value.sort.map((s) => s.field)).toEqual(['MARKET_VALUE', 'entity_name']);
  });

  it('needs a name, an entity type and a column', () => {
    const { errors } = normalizeEntityView({ columns: [] });
    expect(errors.map((e) => e.field)).toEqual(['domainCode', 'viewName', 'columns']);
  });

  it('keeps conditional columns, filter tree fields, KPI cards, highlights and row detail', () => {
    const { value, errors } = normalizeEntityView({
      ...base,
      columns: [
        { field: 'entity_name' },
        { field: 'MARKET_VALUE' },
        {
          field: 'sec.PRICE', set: 'Priced',
          when: [{ field: 'sec.RATING', operator: 'equals', value: 'B' }],
        },
      ],
      facets: [{ field: 'sec.RATING', label: 'Rating', style: 'select' }],
      kpis: [
        { label: 'Positions', aggregate: 'count' },
        { label: 'Watchlist value', field: 'MARKET_VALUE', aggregate: 'sum', where: [{ field: 'sec.RATING', operator: 'not_equals', value: 'B' }], format: 'money' },
      ],
      highlights: [
        { field: 'MARKET_VALUE', tone: 'negative', badge: true, when: [{ field: 'MARKET_VALUE', operator: 'lt', value: 0 }] },
      ],
      detail: [
        { title: 'Terms', kind: 'fields', fields: [{ field: 'entity_name' }, { field: 'sec.entity_name', label: 'Security' }] },
        { title: 'Before and after', kind: 'compare', fromLabel: 'Cost', toLabel: 'Value', rows: [{ label: 'Value', fromField: 'MARKET_VALUE', toField: 'sec.PRICE', better: 'up', format: 'money' }] },
        { title: 'Related', kind: 'related', lookup: 'sec', fields: [{ field: 'entity_name' }, { field: 'PRICE' }] },
        { title: 'Peers', kind: 'peers', matchField: 'MARKET_VALUE', fields: [{ field: 'entity_name' }] },
      ],
    });
    expect(errors).toEqual([]);
    expect(value.columns[2]).toEqual({
      field: 'sec.PRICE', set: 'Priced',
      when: [{ field: 'sec.RATING', operator: 'equals', value: 'B' }],
    });
    expect(value.facets).toEqual([{ field: 'sec.RATING', label: 'Rating', style: 'select' }]);
    expect(value.kpis).toHaveLength(2);
    expect(value.kpis[1]).toMatchObject({ label: 'Watchlist value', field: 'MARKET_VALUE', aggregate: 'sum', format: 'money' });
    expect(value.highlights[0]).toMatchObject({ field: 'MARKET_VALUE', tone: 'negative', badge: true });
    expect(value.detail.map((section) => section.kind)).toEqual(['fields', 'compare', 'related', 'peers']);
    expect(value.detail[1].rows?.[0]).toMatchObject({ fromField: 'MARKET_VALUE', toField: 'sec.PRICE', better: 'up' });
  });

  it('keeps a dashboard detail reference and records row grouping', () => {
    const { value, errors } = normalizeEntityView({
      ...base,
      columns: [{ field: 'entity_name' }, { field: 'MARKET_VALUE' }, { field: 'sec.PRICE' }],
      detail: [
        { title: 'Position detail', kind: 'dashboard', dashboardFamily: 'position_detail' },
        { title: 'Security detail', kind: 'dashboard', dashboardCode: 'security_detail', subjectLookup: 'sec' },
      ],
      rowGroup: ['sec.PRICE', 'sec.PRICE', 'entity_name'],
    });
    expect(errors).toEqual([]);
    expect(value.detail[0]).toMatchObject({ kind: 'dashboard', dashboardFamily: 'POSITION_DETAIL' });
    expect(value.detail[1]).toMatchObject({ kind: 'dashboard', dashboardCode: 'SECURITY_DETAIL', subjectLookup: 'sec' });
    expect(value.rowGroup).toEqual(['sec.PRICE', 'entity_name']);
  });

  it('refuses dashboard detail without a family or code, and row grouping on unlisted columns', () => {
    const { errors, value } = normalizeEntityView({
      ...base,
      columns: [{ field: 'entity_name' }, { field: 'MARKET_VALUE' }],
      detail: [
        { title: 'Missing dashboard', kind: 'dashboard' },
        { title: 'Unknown subject', kind: 'dashboard', dashboardFamily: 'POSITION_DETAIL', subjectLookup: 'nope' },
      ],
      rowGroup: ['NOT_A_COLUMN'],
    });
    const messages = errors.map((e) => e.message).join(' ');
    expect(messages).toMatch(/needs a dashboard family or a dashboard code/);
    expect(messages).toMatch(/names a related entity the view does not define/);
    expect(messages).toMatch(/can only use a column the view lists/);
    expect(value.rowGroup).toEqual([]);
  });

  it('refuses presentation rules that name an unknown field, operator, tone or lookup', () => {
    const { errors } = normalizeEntityView({
      ...base,
      columns: [{ field: 'entity_name' }],
      facets: [{ field: 'iss.RATING' }, { field: 'sec.RATING' }],
      kpis: [{ label: 'Bad', field: 'MARKET_VALUE', aggregate: 'median' }, { label: 'No field', aggregate: 'sum' }],
      highlights: [{ field: 'sec.RATING', tone: 'loud', when: [{ field: 'sec.RATING', operator: 'equals', value: 'B' }] }],
      detail: [
        { title: 'Bad section', kind: 'fields', fields: [{ field: 'iss.RATING' }] },
        { title: 'No lookup', kind: 'related', lookup: 'nope', fields: [{ field: 'entity_name' }] },
        { title: 'Bad operator', kind: 'compare', rows: [{ label: 'Bad', fromField: 'MARKET_VALUE', toField: 'sec.PRICE' }], when: [{ field: 'sec.RATING', operator: 'matches', value: 'B' }] },
        { title: 'Bad tone', kind: 'fields', fields: [{ field: 'entity_name' }], when: [{ field: 'sec.RATING', operator: 'equals', value: 'B' }] },
        { title: 'Too many', kind: 'fields', fields: [{ field: 'entity_name' }] },
      ],
    });
    const messages = errors.map((e) => e.message).join(' ');
    expect(messages).toMatch(/does not define|does not name an attribute/);
    expect(messages).toMatch(/total that does not exist/);
    expect(messages).toMatch(/tone that does not exist/);
    expect(messages).toMatch(/needs a related entity the view defines/);
    expect(messages).toMatch(/operator that does not exist/);
    expect(messages).toMatch(/at most 4 sections/);
  });
});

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
});

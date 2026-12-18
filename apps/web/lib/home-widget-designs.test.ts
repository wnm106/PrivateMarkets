import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkWidgetSpec, formatValue, membersQuery, outsideStory, queryStory } from './home-widget-designs';

const spec = checkWidgetSpec({
  title: 'MV by fund',
  display: 'bars',
  data: {
    source: 'tapestrai', label: 'fund.entity_name', value: 'mv', format: 'money',
    query: { key: 'q', start: 'DOMAIN', domainCode: 'POSITION', groupBy: ['fund.entity_name'], metrics: [{ alias: 'mv', agg: 'SUM', field: 'MARKET_VALUE' }],
      lookups: [{ alias: 'fund', direction: 'DOWN', relationshipCode: 'POSITION_FUND', domainCode: 'FUND' }] },
  },
}).spec!;

describe('designed widget stories', () => {
  it('tells the rows a grouped query returned, as the widget draws them, with the dates read at', () => {
    const story = queryStory(spec, 'S', {
      mode: 'aggregate', columns: [{ name: 'fund.entity_name' }, { name: 'mv' }], matched: 9, total: 7,
      rows: [{ 'fund.entity_name': 'Fund A', mv: 2_500_000 }, { 'fund.entity_name': null, mv: 1200 }],
    }, { asOf: '2026-12-31', known: '2026-12-18' });
    assert.equal(story.asOf, '2026-12-31');
    assert.deepEqual(story.rows?.map((row) => [row.label, row.text, row.group]), [['Fund A', '$2.5m', 'Fund A'], ['Not set', '$1k', null]]);
    assert.equal(story.more, 5);
  });

  it('lists the records behind one bar: the group as a filter, no grouping or metrics', () => {
    const members = membersQuery(spec, { field: 'fund.entity_name', value: 'Fund A' })!;
    assert.deepEqual(members.filters, [{ field: 'fund.entity_name', op: 'eq', value: 'Fund A' }]);
    assert.deepEqual(members.select, ['entity_name', 'MARKET_VALUE']);
    assert.equal((members as any).groupBy, undefined);
  });

  it('says where and when an outside figure was read, or why it was not', () => {
    const site = checkWidgetSpec({ title: 'News', display: 'links', data: { source: 'website', url: 'https://news.example.com/feed' } }).spec!;
    const story = outsideStory(site, { source: 'news.example.com', readAt: '2026-12-18T20:00:00Z', rows: [{ label: 'Rates', href: 'https://news.example.com/1' }] });
    assert.deepEqual(story.outside, { source: 'news.example.com', readAt: '2026-12-18T20:00:00Z' });
    assert.equal(story.rows?.[0].href, 'https://news.example.com/1');
    assert.equal(outsideStory(site, null, 'Allow it first.').problem, 'Allow it first.');
  });

  it('formats figures the way the design asks', () => {
    assert.equal(formatValue(0.125, 'percent'), '12.5%');
    assert.equal(formatValue(1234.4, 'count'), '1,234');
    assert.equal(formatValue(null, 'money'), '—');
  });
});

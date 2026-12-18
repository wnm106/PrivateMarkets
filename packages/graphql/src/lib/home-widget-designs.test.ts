import { describe, expect, it } from 'vitest';
import { atPath, checkWidgetSpec, outsideSourceOf, sourceAllowed, websiteAddress } from './home-widget-designs';
import { fromJson, headlines } from './home-widget-reads';

const query = { key: 'x', start: 'DOMAIN', domainCode: 'POSITION', groupBy: ['fund.entity_name'], metrics: [{ alias: 'mv', agg: 'SUM', field: 'MARKET_VALUE' }],
  lookups: [{ alias: 'fund', direction: 'DOWN', relationshipCode: 'POSITION_FUND', domainCode: 'FUND' }] };

describe('checkWidgetSpec', () => {
  it('keeps a valid Tapestrai design, with defaults for accent and style and a fixed query key', () => {
    const { spec, problems } = checkWidgetSpec({ title: 'MV by fund', display: 'bars', data: { source: 'tapestrai', query, label: 'fund.entity_name', value: 'mv', format: 'money' } });
    expect(problems).toEqual([]);
    expect(spec?.accent).toBe('blue');
    expect(spec?.style).toBe('plain');
    expect(spec?.data.source === 'tapestrai' && spec.data.query.key).toBe('widget');
  });

  it('refuses code, CONTEXT queries, unknown accents and a number with a grouping', () => {
    expect(checkWidgetSpec({ title: 'x', display: 'html', data: { source: 'note', text: 'hi' } }).problems.join()).toMatch(/display/);
    expect(checkWidgetSpec({ title: 'x', display: 'list', accent: 'hotpink', data: { source: 'tapestrai', query: { ...query, start: 'CONTEXT' }, value: 'mv' } }).problems.join()).toMatch(/DOMAIN.*|accent/);
    expect(checkWidgetSpec({ title: 'x', display: 'number', data: { source: 'tapestrai', query, value: 'mv' } }).problems.join()).toMatch(/leave groupBy out/);
  });

  it('takes only public https addresses for a website', () => {
    expect(websiteAddress('http://example.com')).toBeNull();
    expect(websiteAddress('https://user:pw@example.com')).toBeNull();
    expect(websiteAddress('https://example.com:8443/x')).toBeNull();
    expect(websiteAddress('https://localhost/x')).toBeNull();
    expect(websiteAddress('https://www.federalreserve.gov/feeds/press_all.xml')?.hostname).toBe('www.federalreserve.gov');
  });

  it('reads an outside source only while the say-so covers what the design names', () => {
    const { spec } = checkWidgetSpec({ title: 'News', display: 'links', data: { source: 'website', url: 'https://news.example.com/feed' } });
    expect(outsideSourceOf(spec!)).toEqual({ kind: 'website', host: 'news.example.com' });
    expect(sourceAllowed(spec!, [])).toBe(false);
    expect(sourceAllowed(spec!, [{ kind: 'website', host: 'other.example.com' }])).toBe(false);
    expect(sourceAllowed(spec!, [{ kind: 'website', host: 'news.example.com' }])).toBe(true);
    const connector = checkWidgetSpec({ title: 'CRM', display: 'list', data: { source: 'connector', server: 'dealcloud', tool: 'list_deals', items: 'rows', label: 'name' } }).spec!;
    expect(sourceAllowed(connector, [{ kind: 'connector', server: 'DEALCLOUD', tool: 'get_deal' }])).toBe(false);
    expect(sourceAllowed(connector, [{ kind: 'connector', server: 'DEALCLOUD', tool: 'list_deals' }])).toBe(true);
  });
});

describe('outside reads', () => {
  it('reads RSS items and HTML headings as text with http(s) links only', () => {
    const rss = '<rss><channel><title>Feed</title><item><title><![CDATA[Rates &amp; more]]></title><link>https://a.example/1</link></item><item><title>Two</title><link>javascript:alert(1)</link></item></channel></rss>';
    const read = headlines(rss, 'https://a.example/', 5);
    expect(read.title).toBe('Feed');
    expect(read.rows).toEqual([{ label: 'Rates & more', href: 'https://a.example/1' }, { label: 'Two' }]);
    const html = '<html><head><title>Page</title><script>bad()</script></head><body><h2><a href="/story">A <b>story</b></a></h2></body></html>';
    expect(headlines(html, 'https://b.example/news', 5).rows).toEqual([{ label: 'A story', href: 'https://b.example/story' }]);
  });

  it('picks rows and figures out of JSON by dotted path', () => {
    const json = { data: { items: [{ name: 'A', price: 1.5 }, { name: 'B', price: 2 }] }, total: 7 };
    expect(atPath(json, 'data.items.1.name')).toBe('B');
    expect(fromJson(json, { items: 'data.items', label: 'name', value: 'price' }, 1)).toEqual({ rows: [{ label: 'A', value: 1.5 }] });
    expect(fromJson(json, { value: 'total' }, 5)).toEqual({ value: 7 });
    expect(fromJson(json, { items: 'nothing', value: 'x' }, 5).problem).toBeTruthy();
  });
});

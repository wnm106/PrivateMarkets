import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { followInternalLink, linkTarget, markdownToHtml } from './markdown';

describe('markdownToHtml', () => {
  it('renders every heading level, not only the first three', () => {
    const html = markdownToHtml('#### Consolidated Interest Coverage Ratio\n\n###### Small');
    assert.match(html, /<h4[^>]*>Consolidated Interest Coverage Ratio<\/h4>/);
    assert.match(html, /<h6[^>]*>Small<\/h6>/);
    assert.doesNotMatch(html, /####/);
  });

  it('typesets $$ formulas and leaves no LaTeX source showing', () => {
    const html = markdownToHtml('$$\\text{Ratio} = \\frac{\\text{Consolidated EBITDA}}{\\text{Interest Expense}}$$');
    assert.match(html, /class="md-math"/);
    assert.match(html, /class="katex/);
    assert.doesNotMatch(html, /\$\$/);
  });

  it('typesets \\( inline \\) formulas and leaves money alone', () => {
    const html = markdownToHtml('Coverage is \\(a/b\\) on $5M of debt and $3M of interest.');
    assert.match(html, /class="katex"/);
    assert.match(html, /\$5M of debt and \$3M/);
  });

  it('does not read underscores or asterisks in a formula as emphasis', () => {
    const html = markdownToHtml('$$x_1 * y_2 * z$$');
    assert.doesNotMatch(html, /<em>/);
  });

  it('turns > lines into one block quote with its formatting', () => {
    const html = markdownToHtml('> **Quote:** "the ratio of (a) to (b)"\n> **Citation:** page 18\n\nAfter');
    assert.equal((html.match(/<blockquote/g) || []).length, 1);
    assert.match(html, /<blockquote class="md-quote"><strong>Quote:<\/strong>/);
    assert.doesNotMatch(html, /&gt; /);
  });

  it('routes app paths in place and opens outside links in a new tab', () => {
    const html = markdownToHtml('[Credit Agreement, page 18](/documents/abc?at=1200) and [site](https://example.com)');
    assert.match(html, /<a href="\/documents\/abc\?at=1200" data-internal="1" class="md-link">Credit Agreement, page 18<\/a>/);
    assert.match(html, /<a href="https:\/\/example.com" target="_blank"/);
  });

  it('resolves entity: links to the record page', () => {
    const html = markdownToHtml('[Acme Fund III](entity:FUND/1234-abcd)');
    assert.match(html, /href="\/funds\/1234-abcd" data-internal="1"/);
  });

  it('keeps underscores in a link path', () => {
    const html = markdownToHtml('[Flow](/cash_flows/x_y_z)');
    assert.match(html, /href="\/cash_flows\/x_y_z"/);
  });

  it('never links an unsafe target', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,hi', '//evil.example', 'vbscript:x']) {
      const html = markdownToHtml(`[click](${href})`);
      assert.doesNotMatch(html, /<a /, href);
      assert.match(html, /click/);
    }
  });

  it('draws --- as a rule and leaves a list item alone', () => {
    const html = markdownToHtml('Above\n\n---\n\n- item');
    assert.match(html, /<hr class="md-rule"\/>/);
    assert.doesNotMatch(html, /---/);
    assert.match(html, /<li[^>]*>item<\/li>/);
  });

  it('keeps a table separator out of rules', () => {
    const html = markdownToHtml('| A | B |\n| --- | --- |\n| 1 | 2 |');
    assert.doesNotMatch(html, /<hr/);
    assert.match(html, /<th>A<\/th>/);
  });

  it('keeps code exactly as written', () => {
    const html = markdownToHtml('Run `a_b_c` and\n\n```\n**not bold** $$x$$\n```');
    assert.match(html, /<code[^>]*>a_b_c<\/code>/);
    assert.match(html, /\*\*not bold\*\* \$\$x\$\$/);
  });
});

describe('linkTarget', () => {
  it('tells app paths from outside ones', () => {
    assert.deepEqual(linkTarget('/funds/1'), { href: '/funds/1', internal: true });
    assert.deepEqual(linkTarget('mailto:a@b.c'), { href: 'mailto:a@b.c', internal: false });
    assert.equal(linkTarget('/\\evil.example'), null);
  });
});

describe('followInternalLink', () => {
  function click(href: string | null, extra: Partial<{ metaKey: boolean; button: number }> = {}) {
    let prevented = false;
    let pushed: string | null = null;
    const anchor = href == null ? null : { getAttribute: () => href };
    followInternalLink({
      target: { closest: () => anchor } as unknown as EventTarget,
      defaultPrevented: false,
      button: extra.button ?? 0,
      metaKey: extra.metaKey ?? false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => { prevented = true; },
    }, (to) => { pushed = to; });
    return { prevented, pushed };
  }

  it('routes a plain click on an in-app link', () => {
    assert.deepEqual(click('/documents/a?at=3'), { prevented: true, pushed: '/documents/a?at=3' });
  });

  it('leaves a modified click to the browser', () => {
    assert.deepEqual(click('/documents/a', { metaKey: true }), { prevented: false, pushed: null });
  });

  it('ignores clicks outside a link', () => {
    assert.deepEqual(click(null), { prevented: false, pushed: null });
  });
  it('links the cells, cards and lead of an answer block', () => {
    const html = markdownToHtml('```answer\n{"lead":"Start with [Map columns](/workflows/runs/r1).","kpis":[{"label":"Decisions waiting","value":"6","href":"/workflows/runs"}],"tables":[{"columns":["Task","Count"],"rows":[[{"text":"Map columns","href":"/workflows/runs/r1"},1],["[Acme <b>](entity:FUND/f1)",2]]}]}\n```');
    assert.match(html, /<p class="chat-answer-lead">Start with <a href="\/workflows\/runs\/r1" data-internal="1" class="md-link">Map columns<\/a>/);
    assert.match(html, /<a class="chat-kpi chat-kpi-link" href="\/workflows\/runs" data-internal="1">/);
    assert.match(html, /<td><a href="\/workflows\/runs\/r1" data-internal="1" class="md-link">Map columns<\/a><\/td>/);
    assert.match(html, /<td><a href="[^"]*\/f1" data-internal="1" class="md-link">Acme &lt;b&gt;<\/a><\/td>/);
  });
});

describe('answer pills and buttons', () => {
  const block = (body: unknown) => `\`\`\`answer\n${JSON.stringify(body)}\n\`\`\``;

  it('draws a status cell as a pill', () => {
    const html = markdownToHtml(block({ lead: 'x', tables: [{ columns: ['Sector', 'Share', 'Status'], rows: [['Consumer brands', '24.43%', 'Warning']] }] }));
    assert.match(html, /<td class="has-pill"><span class="chat-pill is-warn">Warning<\/span><\/td>/);
    assert.doesNotMatch(html, /chat-pill[^"]*">Consumer brands/);
  });

  it('renders a link button and a show-row button, escaped', () => {
    const html = markdownToHtml(block({ lead: 'x', actions: [{ label: 'Open rule', href: '/compliance/SECTOR' }, { label: 'Show in grid', show: 'a"b' }] }));
    assert.match(html, /<a class="chat-action" href="\/compliance\/SECTOR" data-internal="1">Open rule<\/a>/);
    assert.match(html, /<button type="button" class="chat-action" data-show-row="a&quot;b">Show in grid<\/button>/);
  });
});

describe('long cells and cards in an answer', () => {
  const sentence = 'Healthcare practice roll-ups had the highest payment default rate of any sector in private credit portfolios.';
  const block = (body: unknown) => `\`\`\`answer\n${JSON.stringify(body)}\n\`\`\``;

  it('draws a few rows of sentences as one card per row, with the source linked under its finding', () => {
    const html = markdownToHtml(block({ tables: [{
      columns: ['Risk Factor', 'Public Finding', 'Public Source', 'Internal Position'],
      rows: [
        ['Roll-up execution', sentence, { text: 'KBRA Research', href: 'https://www.kbra.com/publications/abc' }, sentence],
        ['Labor', sentence, "Moody's", sentence],
      ],
    }] }));
    assert.equal((html.match(/<article class="chat-card">/g) ?? []).length, 2);
    assert.ok(!html.includes('<table'));
    assert.match(html, /<h4 class="chat-card-title">Roll-up execution<\/h4>/);
    assert.match(html, /<p>Healthcare practice[^<]*<\/p><div class="chat-card-source"><span class="chat-card-source-label">Public Source<\/span><a href="https:\/\/www\.kbra\.com\/publications\/abc" target="_blank" rel="noopener noreferrer" class="md-link">KBRA Research<\/a><\/div><\/div>/);
    // A source with no page behind it says so.
    assert.match(html, /Moody&#39;s|Moody's/);
    assert.match(html, /<span class="chat-card-unlinked">no link<\/span>/);
  });

  it('keeps figures as a table and lets a long cell wrap', () => {
    const html = markdownToHtml(block({ tables: [{
      columns: ['Fund', 'Exposure', 'Share', 'Rating', 'Note'],
      rows: [['Fund A', 1200000, 0.4, 'B2', sentence], ['Fund B', 900000, 0.3, 'B3', 'None']],
    }] }));
    assert.ok(html.includes('<table class="chat-answer-table">'));
    assert.ok(html.includes(`<td class="is-long">${sentence}</td>`));
    assert.ok(html.includes('<td>None</td>'));
  });

  it('lets a long cell wrap in a table written by hand', () => {
    const html = markdownToHtml(`| Risk | Finding |\n| --- | --- |\n| Labor | ${sentence} |`);
    assert.ok(html.includes(`<td class="is-long">${sentence}</td>`));
    assert.ok(html.includes('<td>Labor</td>'));
  });
});

import { describe, expect, it } from 'vitest';
import { tableLayout, nestTable, parseChatAnswer, presentAnswer } from './chat-answer';

const message = `Here is the exposure.

\`\`\`answer
{
  "lead": "Total portfolio exposure is $15.65 billion across 6,203 positions.",
  "kpis": [{ "label": "Exposure", "value": "$15.65B", "detail": "6,203 positions" }],
  "meters": {
    "title": "Exposure by fund",
    "format": "currency",
    "items": [
      { "label": "Bench Fund 4", "value": 1164560000, "detail": "463 positions" },
      { "label": "Skip", "value": "nope" }
    ]
  },
  "table": {
    "title": "By fund",
    "columns": ["Fund", "Exposure", "Share"],
    "rows": [["Bench Fund 4", 1164560000, 0.0745]]
  }
}
\`\`\``;

describe('parseChatAnswer', () => {
  it('keeps the lead, the figures, and the grid, and drops the fence from the prose', () => {
    const answer = parseChatAnswer(message);
    expect(answer?.lead).toContain('$15.65 billion');
    expect(answer?.prose).toBe('Here is the exposure.');
    expect(answer?.kpis).toEqual([{ label: 'Exposure', value: '$15.65B', detail: '6,203 positions' }]);
    expect(answer?.meters[0].items).toEqual([
      { label: 'Bench Fund 4', value: 1164560000, detail: '463 positions' },
    ]);
    expect(answer?.tables[0].rows).toEqual([['Bench Fund 4', 1164560000, 0.0745]]);
  });

  it('nests industry exposure under each fund total', () => {
    const nested = nestTable({
      groupBy: 'Fund',
      columns: ['Fund', 'Industry', 'Exposure', 'Share of fund'],
      rows: [
        ['Bench Fund 20', 'Energy', 200, 0.4],
        ['Bench Fund 4', 'Unclassified', 700, 0.7],
        ['Bench Fund 20', 'Software', 300, 0.6],
        ['Bench Fund 4', 'Software', 300, 0.3],
      ],
    });
    expect(nested?.groups.map((group) => [group.label, group.total])).toEqual([
      ['Bench Fund 4', 1000],
      ['Bench Fund 20', 500],
    ]);
    expect(nested?.groups[0].rows.map((row) => row[1])).toEqual(['Unclassified', 'Software']);
  });

  it('presents a fenced answer as tables instead of the raw block', () => {
    const shown = presentAnswer(`\`\`\`answer
{"lead":"Total exposure is $15.65 billion.","kpis":[{"label":"Exposure","value":"$15.65B","detail":"6,216 positions"}],"tables":[{"title":"Exposure by fund and industry","groupBy":"Fund","columns":["Fund","Industry","Exposure","Share of fund"],"rows":[["Bench Fund 4","Unclassified",1164561112.67,1]]}]}
\`\`\``);
    expect(shown).not.toContain('```');
    expect(shown).toContain('Total exposure is $15.65 billion.');
    expect(shown).toContain('Bench Fund 4');
    expect(shown).toContain('Unclassified');
    expect(shown).toContain('| Industry |');
  });

  it('leaves an ordinary reply alone', () => {
    expect(parseChatAnswer('There are 22 funds.')).toBeNull();
  });

  it('leaves a broken block in the prose', () => {
    expect(parseChatAnswer('```answer\n{not json}\n```')).toBeNull();
  });

  it('renders a block the model cut off before the closing fence', () => {
    const cut = `\`\`\`answer
{
  "lead": "Revenue expanded from $40.68M to $51.53M.",
  "kpis": [
    { "label": "LTM Revenue", "value": "$197.28M", "detail": "Latest quarter at $51.53M" },
    { "label": "Cash & Equivalents", "value": "$74.49M", "detail": "+$42`;
    const answer = parseChatAnswer(cut);
    expect(answer?.lead).toContain('$40.68M');
    expect(answer?.kpis.map((kpi) => kpi.label)).toEqual(['LTM Revenue', 'Cash & Equivalents']);
    expect(answer?.kpis[1].detail).toBeUndefined();
    const shown = presentAnswer(cut);
    expect(shown).not.toContain('```');
    expect(shown).toContain('LTM Revenue');
    expect(shown).not.toContain('"$197.28M"');
  });

  it('colors a change by the story, and keeps a quarter trend as a chart', () => {
    const answer = parseChatAnswer(`\`\`\`answer
{"lead":"Revenue rose and net debt fell.","tables":[{"columns":["Line","Change (%)"],"rows":[["Revenue",{"text":"+3.0%","tone":"up"}],["Net debt",{"text":"-4.4%","tone":"up"}]]}],"chart":{"title":"Revenue by quarter","chartType":"line","labels":["Q1","Q2"],"series":[{"name":"Revenue","values":[40,51]}]}}
\`\`\``);
    expect(answer?.tables[0].rows[1][1]).toEqual({ text: '-4.4%', tone: 'up' });
    expect(answer?.chart?.chartType).toBe('line');
    expect(answer?.chart?.series[0].values).toEqual([40, 51]);
  });
  it('keeps a link on a cell or a card, a web page on a cell only, and drops a script', () => {
    const answer = parseChatAnswer(`\`\`\`answer
{"lead":"Start with [Confirm where each column goes](/workflows/runs/r1).","kpis":[{"label":"Decisions waiting","value":"6","href":"/workflows/runs"},{"label":"Bad","value":"1","href":"javascript:alert(1)"}],"tables":[{"columns":["Task","Count"],"rows":[[{"text":"Confirm where each column goes","href":"/workflows/runs/r1"},1],[{"text":"Elsewhere","href":"https://evil.example"},2],["[Acme Fund III](entity:FUND/f1)",3],[{"text":"KBRA Research","href":"https://www.kbra.com/publications/abc"},4],[{"text":"Script","href":"javascript:alert(1)"},5]]}]}
\`\`\``);
    expect(answer?.kpis[0].href).toBe('/workflows/runs');
    expect(answer?.kpis[1].href).toBeUndefined();
    expect(answer?.tables[0].rows[0][0]).toEqual({ text: 'Confirm where each column goes', href: '/workflows/runs/r1' });
    // A web page is kept on a cell (the chat route unlinks one the turn never read); a script never is.
    expect(answer?.tables[0].rows[1][0]).toEqual({ text: 'Elsewhere', href: 'https://evil.example' });
    expect(answer?.tables[0].rows[3][0]).toEqual({ text: 'KBRA Research', href: 'https://www.kbra.com/publications/abc' });
    expect(answer?.tables[0].rows[4][0]).toBe('Script');
    expect(answer?.tables[0].rows[2][0]).toBe('[Acme Fund III](entity:FUND/f1)');
    expect(presentAnswer(`\`\`\`answer
{"tables":[{"columns":["Task"],"rows":[[{"text":"Map columns","href":"/workflows/runs/r1"}]]}]}
\`\`\``)).toContain('[Map columns](/workflows/runs/r1)');
  });
});

describe('table or cards', () => {
  const table = (rows: unknown[][], extra: Record<string, unknown> = {}) => parseChatAnswer(`\`\`\`answer\n${JSON.stringify({ tables: [{ columns: ['Risk', 'Finding', 'Source', 'Position'], rows, ...extra }] })}\n\`\`\``)!.tables[0];
  const sentence = 'Healthcare practice roll-ups had the highest payment default rate of any sector in private credit portfolios, driven by integration delays and add-back leakage across the platform, with aggressive debt-funded acquisitions adding to the strain on borrowers through the year.';

  it('draws a few rows of sentences as cards and keeps the sentence whole', () => {
    const parsed = table([['Roll-up execution', sentence, 'KBRA Research', sentence]]);
    expect(parsed.rows[0][1]).toBe(sentence);
    expect(tableLayout(parsed)).toBe('cards');
  });

  it('keeps figures, short cells and many rows as a table', () => {
    expect(tableLayout(table([['Fund A', 'Software', 'Admin', 12], ['Fund B', 'Energy', 'Admin', 9]]))).toBe('table');
    expect(tableLayout(table(Array.from({ length: 9 }, () => ['Risk', sentence, 'KBRA', sentence])))).toBe('table');
  });

  it('follows the layout the model set', () => {
    expect(tableLayout(table([['Fund A', 'Software', 'Admin', 12]], { layout: 'cards' }))).toBe('cards');
    expect(tableLayout(table([['Risk', sentence, 'KBRA', sentence]], { layout: 'table' }))).toBe('table');
  });
});

describe('answer buttons, next questions and status pills', () => {
  const block = (body: unknown) => `\`\`\`answer\n${JSON.stringify(body)}\n\`\`\``;

  it('keeps buttons that open a page or show a row, and drops ones with nowhere to go', () => {
    const answer = parseChatAnswer(block({
      lead: 'Two sectors are in warning.',
      actions: [
        { label: 'Show in grid', show: 'f1|r2|Consumer brands' },
        { label: 'Open rule', href: '/compliance/SECTOR_SHARE' },
        { label: 'Elsewhere', href: 'https://example.com' },
        { label: 'Fourth', href: '/x' },
      ],
    }));
    expect(answer?.actions).toEqual([
      { label: 'Show in grid', show: 'f1|r2|Consumer brands' },
      { label: 'Open rule', href: '/compliance/SECTOR_SHARE' },
    ]);
  });

  it('keeps up to three distinct next questions', () => {
    const answer = parseChatAnswer(block({ lead: 'Done.', followUps: ['A?', 'A?', 'B?', 'C?', 'D?', ''] }));
    expect(answer?.followUps).toEqual(['A?', 'B?', 'C?']);
  });

  it('reads status words as pills, and a status the model set wins', async () => {
    const { statusFor } = await import('./chat-answer');
    expect(statusFor('Status', 'Warning')).toBe('warn');
    expect(statusFor('Result', 'Within limit')).toBe('ok');
    expect(statusFor('Result', 'Above maximum')).toBe('stop');
    expect(statusFor('Status', 'Queued')).toBe('info');
    expect(statusFor('Sector', 'Consumer brands')).toBeNull();
    expect(statusFor('Sector', { text: 'Consumer brands', status: 'stop' })).toBe('stop');
    const answer = parseChatAnswer(block({ lead: 'x', tables: [{ columns: ['Rule', 'Status'], rows: [['A', { text: 'Late', status: 'warn' }]] }] }));
    expect(answer?.tables[0].rows[0][1]).toEqual({ text: 'Late', status: 'warn' });
  });
});

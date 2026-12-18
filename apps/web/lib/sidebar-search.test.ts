import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nestDomainLinks, type DomainNavItem } from './domain-nav';
import { filterDomainRows, filterMenuSection, menuLabelMatches } from './sidebar-search';

function domain(partial: Partial<DomainNavItem> & Pick<DomainNavItem, 'code' | 'name'>): DomainNavItem {
  return {
    groupName: 'Funds & investors',
    groupOrder: 20,
    displayOrder: 0,
    parentCode: null,
    ...partial,
  };
}

const links = [
  { label: 'Deal Pipeline', href: '/deal-pipeline' },
  { label: 'Compliance', href: '/compliance' },
  { label: 'Fund surface', href: '/fund-surface' },
];

describe('sidebar search', () => {
  it('matches labels ignoring case and word order', () => {
    assert.equal(menuLabelMatches('Commitment Pipeline', 'pipeline commit'), true);
    assert.equal(menuLabelMatches('Commitment Pipeline', 'commit'), true);
    assert.equal(menuLabelMatches('Commitment Pipeline', 'fund'), false);
    assert.equal(menuLabelMatches('Fund surface', '  '), false);
  });

  it('keeps the whole section when the section name matches', () => {
    const match = filterMenuSection('Tools', links, 'tools');
    assert.equal(match?.labelMatched, true);
    assert.deepEqual(match?.items.map((item) => item.label), ['Deal Pipeline', 'Compliance', 'Fund surface']);
  });

  it('shows a section with only its matching children when a child matches', () => {
    const match = filterMenuSection('Tools', links, 'deal');
    assert.equal(match?.labelMatched, false);
    assert.deepEqual(match?.items.map((item) => item.label), ['Deal Pipeline']);
    assert.equal(filterMenuSection('Tools', links, 'missing'), null);
  });

  it('keeps a matching domain with its ancestor domains and drops non-matching siblings', () => {
    const rows = nestDomainLinks([
      domain({ code: 'FUND', name: 'Fund', displayOrder: 10 }),
      domain({ code: 'FUND_CLOSE', name: 'Fund Close', displayOrder: 20, parentCode: 'FUND' }),
      domain({ code: 'REC_DISPOSITION', name: 'Rec Disposition', displayOrder: 21, parentCode: 'FUND_CLOSE' }),
      domain({ code: 'ORDER', name: 'Order', displayOrder: 30, parentCode: 'FUND' }),
      domain({ code: 'INVESTOR', name: 'Investor', displayOrder: 40 }),
      domain({ code: 'POSITION', name: 'Position', groupName: 'Positions', groupOrder: 30, displayOrder: 10 }),
    ]);

    const filtered = filterDomainRows(rows, 'disposition');
    assert.deepEqual(filtered.map((row) => `${row.depth}:${row.domain.code}`), [
      '0:FUND',
      '1:FUND_CLOSE',
      '2:REC_DISPOSITION',
    ]);
    assert.equal(filtered.filter((row) => row.showGroup).length, 1);
  });

  it('shows only matching domains, placing group headings before their first result', () => {
    const rows = nestDomainLinks([
      domain({ code: 'FUND', name: 'Fund', displayOrder: 10 }),
      domain({ code: 'FUND_CLOSE', name: 'Fund Close', displayOrder: 20, parentCode: 'FUND' }),
      domain({ code: 'POSITION', name: 'Position', groupName: 'Positions', groupOrder: 30, displayOrder: 10 }),
      domain({ code: 'POSITION_ROLL', name: 'Position Roll', groupName: 'Positions', groupOrder: 30, displayOrder: 20, parentCode: 'POSITION' }),
    ]);

    const filtered = filterDomainRows(rows, 'position');
    assert.deepEqual(filtered.map((row) => `${row.domain.groupName}:${row.depth}:${row.domain.code}`), [
      'Positions:0:POSITION',
      'Positions:1:POSITION_ROLL',
    ]);
    assert.equal(filtered[0].showGroup, true);
    assert.equal(filtered[1].showGroup, false);
  });

  it('shows every domain when the Domains menu itself matched', () => {
    const rows = nestDomainLinks([
      domain({ code: 'FUND', name: 'Fund', displayOrder: 10 }),
      domain({ code: 'INVESTOR', name: 'Investor', displayOrder: 20 }),
    ]);
    const filtered = filterDomainRows(rows, 'domains', true);
    assert.deepEqual(filtered.map((row) => row.domain.code), ['FUND', 'INVESTOR']);
  });
});

import { describe, expect, it } from 'vitest';
import { bornOf, listTypeOf, normaliseScreening, SCREENING_FEED_MAPS } from './kyc-screening';

describe('listTypeOf', () => {
  it('reads a provider\'s words as one of our lists', () => {
    expect(listTypeOf(['sanction'])).toBe('SANCTIONS');
    expect(listTypeOf(['SAN'])).toBe('SANCTIONS');
    expect(listTypeOf(['pep-class-1'])).toBe('PEP');
    expect(listTypeOf(['adverse-media-financial-crime'])).toBe('ADVERSE_MEDIA');
    expect(listTypeOf(['Law Enforcement'])).toBe('ENFORCEMENT');
    expect(listTypeOf(['SOE'])).toBe('STATE_OWNED');
    expect(listTypeOf(['something new'])).toBe('ADVERSE_MEDIA');
  });
});

describe('bornOf', () => {
  it('keeps a full date or a year, nothing else', () => {
    expect(bornOf('1961-03-11T00:00:00Z')).toBe('1961-03-11');
    expect(bornOf('1981')).toBe('1981');
    expect(bornOf('Born 1979, Oregon')).toBe('1979');
    expect(bornOf('unknown')).toBeNull();
  });
});

describe('normaliseScreening', () => {
  it('takes the sandbox shape as it is, and lists each hit\'s list', () => {
    const out = normaliseScreening('sandbox', {
      providerRef: 'S-1', hits: [{ matchedName: 'PETROV, Ivan', listType: 'sanctions', score: 92, born: '1961-03-11', nationalities: ['ru', 'xx1'], residence: 'cy' }],
    }, 'MONITORING');
    expect(out.kind).toBe('MONITORING');
    expect(out.lists).toEqual(['SANCTIONS']);
    expect(out.hits[0]).toMatchObject({ listType: 'SANCTIONS', score: 92, born: '1961-03-11', nationalities: ['RU'], residence: 'CY' });
  });

  it('reads a World-Check One result list', () => {
    const out = normaliseScreening('WORLD_CHECK', {
      caseSystemId: 'WC-9',
      results: [{
        matchedTerm: 'Ivan Petrov', matchStrength: 'STRONG', categories: ['Sanctions', 'Other Bodies'], referenceId: 'e_tr_wci_123',
        events: [{ type: 'BIRTH', fullDate: '1961-03-11' }], countryLinks: [{ type: 'NATIONALITY', countryCode: 'RU' }, { type: 'LOCATION', countryCode: 'CY' }],
        secondaryFieldResults: [{ field: 'DATE_OF_BIRTH' }],
      }],
    });
    expect(out.providerRef).toBe('WC-9');
    expect(out.hits[0]).toMatchObject({ matchedName: 'Ivan Petrov', listType: 'SANCTIONS', score: 90, born: '1961-03-11', nationalities: ['RU'], residence: 'CY' });
    expect(out.hits[0].matchedOn).toEqual(['Name', 'DATE_OF_BIRTH']);
  });

  it('reads a ComplyAdvantage search', () => {
    const out = normaliseScreening('COMPLY_ADVANTAGE', {
      content: { data: { ref: 'CA-77', search_term: 'Anna Lindqvist', hits: [{
        score: 1.7, match_types: ['name_exact'],
        doc: { name: 'Anna Lindqvist', types: ['pep', 'pep-class-2'], aka: [{ name: 'A. Lindqvist' }], fields: [{ name: 'Date of Birth', value: '1970' }, { name: 'Nationality', value: 'SE' }] },
      }] } },
    });
    expect(out.providerRef).toBe('CA-77');
    expect(out.nameUsed).toBe('Anna Lindqvist');
    expect(out.hits[0]).toMatchObject({ listType: 'PEP', born: '1970', nationalities: ['SE'], otherNames: ['A. Lindqvist'], matchedOn: ['name_exact'] });
  });

  it('reads Dow Jones matches by their risk icons', () => {
    const out = normaliseScreening('DOW_JONES', { search_id: 'DJ-1', matches: [{ primary_name: 'Ivan Petrov', score: 0.92, risk_icons: ['SAN', 'PEP'], countries: [{ type: 'Citizenship', code: 'RU' }] }] });
    expect(out.hits[0]).toMatchObject({ listType: 'SANCTIONS', nationalities: ['RU'] });
  });

  it('says plainly which maps are not yet confirmed against a provider', () => {
    expect(Object.values(SCREENING_FEED_MAPS).filter((map) => !map.confirmed).map((map) => map.provider).sort()).toEqual(['COMPLY_ADVANTAGE', 'DOW_JONES', 'WORLD_CHECK']);
    expect(() => normaliseScreening('NOBODY', {})).toThrow(/No feed map/);
  });
});

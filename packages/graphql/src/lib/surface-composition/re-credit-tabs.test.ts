import { describe, expect, it } from 'vitest';
import { resolveSurfaceComposition, type SurfaceCatalogInput } from './resolve';

// The deal record's real estate tabs, as 20261202160000_real_estate_credit.sql defines them.
function dealCatalog(): SurfaceCatalogInput {
  const reCredit = { attributeCode: 'DEAL_STRATEGY', operator: 'equals' as const, value: 'REAL_ESTATE_CREDIT' };
  return {
    experiences: [
      { id: 'base', code: 'DEAL_BASELINE', name: 'Deal baseline', isBaseline: true, priority: 100, displayOrder: 1, rules: { logic: 'AND', conditions: [] } },
      { id: 're', code: 'RE_CREDIT', name: 'Real estate credit', isBaseline: false, priority: 10, displayOrder: 20, rules: { logic: 'AND', conditions: [reCredit] } },
      { id: 'rec', code: 'RE_CONSTRUCTION', name: 'Real estate construction', isBaseline: false, priority: 10, displayOrder: 21, rules: { logic: 'AND', conditions: [reCredit, { attributeCode: 'DEAL_TYPE', operator: 'in', value: ['CONSTRUCTION', 'Construction'] }] } },
      { id: 'rel', code: 'RE_LEASED', name: 'Real estate with leases', isBaseline: false, priority: 10, displayOrder: 22, rules: { logic: 'AND', conditions: [reCredit, { attributeCode: 'DEAL_SECTOR', operator: 'not_in', value: ['HOSPITALITY', 'Hospitality'] }] } },
      { id: 'recm', code: 'RE_COMMERCIAL', name: 'Real estate with commercial tenants', isBaseline: false, priority: 10, displayOrder: 23, rules: { logic: 'AND', conditions: [reCredit, { attributeCode: 'DEAL_SECTOR', operator: 'not_in', value: ['MULTIFAMILY', 'Multifamily', 'HOSPITALITY', 'Hospitality'] }] } },
    ],
    slots: [
      { id: 's-cap', code: 'CAPITAL', name: 'Capital structure', displayOrder: 1, optionality: 'always' },
      { id: 's-prop', code: 'RE_PROPERTIES', name: 'Properties', displayOrder: 20, optionality: 'when_qualified' },
      { id: 's-ten', code: 'RE_TENANTS', name: 'Tenants', displayOrder: 22, optionality: 'when_qualified' },
      { id: 's-roll', code: 'RE_RENT_ROLL', name: 'Rent roll', displayOrder: 23, optionality: 'when_qualified' },
      { id: 's-cons', code: 'RE_CONSTRUCTION', name: 'Construction', displayOrder: 24, optionality: 'when_qualified' },
    ],
    variants: [
      { id: 'v-cap', slotId: 's-cap', code: 'CAPITAL', name: 'Capital structure', priority: 100, requiredExperienceIds: [] },
      { id: 'v-prop', slotId: 's-prop', code: 'RE_PROPERTIES', name: 'Properties', priority: 10, requiredExperienceIds: ['re'] },
      { id: 'v-ten', slotId: 's-ten', code: 'RE_TENANTS', name: 'Tenants', priority: 10, requiredExperienceIds: ['re', 'recm'] },
      { id: 'v-roll', slotId: 's-roll', code: 'RE_RENT_ROLL', name: 'Rent roll', priority: 10, requiredExperienceIds: ['re', 'rel'] },
      { id: 'v-cons', slotId: 's-cons', code: 'RE_CONSTRUCTION', name: 'Construction', priority: 10, requiredExperienceIds: ['re', 'rec'] },
    ],
    components: [],
  };
}

const rendered = (facts: Record<string, string>) => resolveSurfaceComposition(dealCatalog(), facts)
  .pages.filter((page) => page.status === 'RENDERED').map((page) => page.slotCode);

describe('real estate credit tabs on the deal record', () => {
  it('are hidden on a corporate credit deal', () => {
    expect(rendered({ DEAL_STRATEGY: 'DIRECT_LENDING', DEAL_TYPE: 'Construction' })).toEqual(['CAPITAL']);
  });

  it('show on a real estate credit deal, without Construction unless it is a construction loan', () => {
    expect(rendered({ DEAL_STRATEGY: 'REAL_ESTATE_CREDIT', DEAL_TYPE: 'Acquisition', DEAL_SECTOR: 'Industrial' })).toEqual(['CAPITAL', 'RE_PROPERTIES', 'RE_TENANTS', 'RE_RENT_ROLL']);
    expect(rendered({ DEAL_STRATEGY: 'REAL_ESTATE_CREDIT', DEAL_TYPE: 'Construction', DEAL_SECTOR: 'Mixed use' })).toEqual(['CAPITAL', 'RE_PROPERTIES', 'RE_TENANTS', 'RE_RENT_ROLL', 'RE_CONSTRUCTION']);
  });

  it('leave out the tenant schedule for multifamily, and leases altogether for a hotel', () => {
    expect(rendered({ DEAL_STRATEGY: 'REAL_ESTATE_CREDIT', DEAL_TYPE: 'Bridge', DEAL_SECTOR: 'Multifamily' })).toEqual(['CAPITAL', 'RE_PROPERTIES', 'RE_RENT_ROLL']);
    expect(rendered({ DEAL_STRATEGY: 'REAL_ESTATE_CREDIT', DEAL_TYPE: 'Refinancing', DEAL_SECTOR: 'Hospitality' })).toEqual(['CAPITAL', 'RE_PROPERTIES']);
  });
});

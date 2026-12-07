import { describe, expect, it } from 'vitest';
import { couponText, heldName } from './held';

describe('heldName', () => {
  it('names a position by the security it holds, with its lien, coupon and maturity', () => {
    expect(heldName({
      positionName: 'Atlas Industrial Rentals',
      securityName: 'Atlas Industrial Rentals loan',
      attributes: { LIEN_PRIORITY: 'FIRST_LIEN', SPREAD_BPS: '450', COUPON_RATE: '8.45', IS_FIXED_RATE: 'false', MATURITY_DATE: '2029-06-30' },
    })).toEqual({ name: 'Atlas Industrial Rentals loan', holding: 'Atlas Industrial Rentals', detail: 'First lien · S + 4.50% · due Jun 2029' });
  });

  it('keeps the position name when no security is held', () => {
    expect(heldName({ positionName: 'Cash sleeve' })).toEqual({ name: 'Cash sleeve', holding: null, detail: '' });
  });

  it('reads a coupon with no spread as fixed, and names a non-SOFR index', () => {
    expect(couponText({ COUPON_RATE: '12.5' })).toBe('12.50% fixed');
    expect(couponText({ SPREAD_BPS: 300, BENCHMARK_REFERENCE_RATE: 'PRIME' })).toBe('Prime + 3.00%');
    expect(couponText({})).toBe('');
  });
});

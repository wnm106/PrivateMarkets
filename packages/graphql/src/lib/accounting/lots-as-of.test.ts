import { describe, expect, it } from 'vitest';
import { lotsAsOf } from './lots-as-of';

const lot = (id: string, tradeDate: string, face: number, cost: number, extra: { originalFace?: number; originalCost?: number; amortized?: number } = {}) => ({ bookId: 'B', id, positionId: 'P', openedBy: id, tradeDate, originalFace: face, originalCost: cost, face, cost, amortized: undefined as number | undefined, ...extra });

describe('lots as of a day', () => {
  // An opening lot that took 300,000 of PIK, then a draw the day after the day read.
  const opening = lot('open:1', '2026-01-01', 25_300_000, 25_300_000, { originalFace: 25_000_000, originalCost: 25_000_000 });
  const draw = lot('draw', '2026-12-15', 625_000, 625_000);
  const faceMoves = [
    { bookId: 'B', lotId: 'open:1', positionId: 'P', eventId: 'open:1', date: '2026-01-01', face: 25_000_000, cost: 25_000_000, cause: 'OPENING' },
    { bookId: 'B', lotId: 'open:1', positionId: 'P', eventId: 'pik', date: '2026-09-30', face: 300_000, cost: 300_000, cause: 'PIK' },
    { bookId: 'B', lotId: 'draw', positionId: 'P', eventId: 'draw', date: '2026-12-15', face: 625_000, cost: 625_000, cause: 'PURCHASE' },
  ];

  it('leaves out a lot bought after the day, and its face move', () => {
    const asOf = lotsAsOf({ lots: [opening, draw], reliefs: [], faceMoves }, '2026-12-14');
    expect(asOf.lots.map((row) => row.id)).toEqual(['open:1']);
    expect(asOf.faceMoves.map((row) => row.eventId)).toEqual(['open:1', 'pik']);
    expect(asOf.lots[0]).toBe(opening);
  });

  it('holds the lot from the day it is bought', () => {
    expect(lotsAsOf({ lots: [opening, draw], reliefs: [], faceMoves }, '2026-12-15').lots).toHaveLength(2);
  });

  it('takes a later PIK back out of a lot\'s face and cost', () => {
    const [held] = lotsAsOf({ lots: [opening], reliefs: [], faceMoves }, '2026-09-29').lots;
    expect(held).toMatchObject({ face: 25_000_000, cost: 25_000_000 });
  });

  it('puts a later paydown back, with the amortization it took', () => {
    const paid = lot('L', '2026-01-01', 600, 540, { originalFace: 1000, originalCost: 900, amortized: 12 });
    const relief = { bookId: 'B', lotId: 'L', positionId: 'P', eventId: 'pay', date: '2026-06-30', face: 400, cost: 360, amortization: 8, proceeds: 400, gain: 32 };
    const moves = [
      { bookId: 'B', lotId: 'L', positionId: 'P', eventId: 'L', date: '2026-01-01', face: 1000, cost: 900, cause: 'PURCHASE' },
      { bookId: 'B', lotId: 'L', positionId: 'P', eventId: 'pay', date: '2026-06-30', face: -400, cost: -360, cause: 'PAYDOWN' },
    ];
    const before = lotsAsOf({ lots: [paid], reliefs: [relief], faceMoves: moves }, '2026-06-29');
    expect(before.lots[0]).toMatchObject({ face: 1000, cost: 900, amortized: 20 });
    expect(before.reliefs).toEqual([]);
    const after = lotsAsOf({ lots: [paid], reliefs: [relief], faceMoves: moves }, '2026-06-30');
    expect(after.lots[0]).toBe(paid);
    expect(after.reliefs).toHaveLength(1);
    // With no face moves at all, the relief alone puts the lot back.
    expect(lotsAsOf({ lots: [paid], reliefs: [relief] }, '2026-06-29').lots[0]).toMatchObject({ face: 1000, cost: 900, amortized: 20 });
  });

  it('restates a book\'s lots from what came after the day', () => {
    // A book's read gives the face moves after the day and the stretches that run past it, not the lot's whole life.
    const held = lot('L', '2026-01-01', 1300, 1200, { originalFace: 1000, originalCost: 900, amortized: 6 });
    const later = lot('N', '2026-03-10', 500, 500);
    const laterFaceMoves = [
      { lotId: 'L', positionId: 'P', eventId: 'pik', date: '2026-02-20', face: 300, cost: 300, cause: 'PIK' },
      { lotId: 'N', positionId: 'P', eventId: 'N', date: '2026-03-10', face: 500, cost: 500, cause: 'PURCHASE' },
    ];
    const laterAmortization = [{ lotId: 'L', positionId: 'P', startsOn: '2026-02-01', endsOn: '2026-03-01', days: 28, amount: 2.8 }];
    const asOf = lotsAsOf({ lots: [{ ...held, bookId: undefined }, { ...later, bookId: undefined }], reliefs: [], laterFaceMoves, laterAmortization }, '2026-02-14');
    expect(asOf.lots).toHaveLength(1);
    expect(asOf.lots[0]).toMatchObject({ id: 'L', face: 1000, cost: 900, amortized: 4.6 });
  });

  it('restates amortization to the day from the lot\'s stretches', () => {
    const bought = lot('L', '2026-01-01', 1000, 900, { amortized: 6 });
    const amortization = [
      { bookId: 'B', lotId: 'L', positionId: 'P', startsOn: '2026-01-01', endsOn: '2026-02-01', days: 31, amount: 3.1 },
      { bookId: 'B', lotId: 'L', positionId: 'P', startsOn: '2026-02-01', endsOn: '2026-03-01', days: 28, amount: 2.9 },
    ];
    const moves = [{ bookId: 'B', lotId: 'L', positionId: 'P', eventId: 'L', date: '2026-01-01', face: 1000, cost: 900, cause: 'PURCHASE' }];
    expect(lotsAsOf({ lots: [bought], reliefs: [], faceMoves: moves, amortization }, '2026-01-10').lots[0].amortized).toBe(1);
    expect(lotsAsOf({ lots: [bought], reliefs: [], faceMoves: moves, amortization }, '2026-02-28').lots[0]).toBe(bought);
    // A lot carried in keeps what it brought: only what it amortized after the day comes out.
    const carried = lot('C', '2026-01-01', 1000, 900, { amortized: 26 });
    const carriedIn = [{ bookId: 'B', lotId: 'C', positionId: 'P', eventId: 'C', date: '2026-01-01', face: 1000, cost: 900, cause: 'TRANSFER_IN' }];
    const stretches = amortization.map((row) => ({ ...row, lotId: 'C' }));
    expect(lotsAsOf({ lots: [carried], reliefs: [], faceMoves: carriedIn, amortization: stretches }, '2026-01-31').lots[0].amortized).toBe(23.1);
  });
});

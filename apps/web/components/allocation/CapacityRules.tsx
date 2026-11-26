'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { fundBans, isProhibition, standingsForFund, tightestRoom, type CapacityReading, type CapacityStanding } from '@/lib/capacity-view';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';

function words(code: string): string {
  return code.toLowerCase().replace(/_/g, ' ');
}

export function formatReading(value: number | null | undefined, unit?: string | null): string {
  if (value == null || Number.isNaN(value)) return '—';
  if (unit === 'PERCENTAGE') return `${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  if (unit === 'CURRENCY') return money(value);
  if (unit === 'COUNT') return value.toLocaleString('en-US', { maximumFractionDigits: 0 });
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function money(value: number): string {
  return `$${(value / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}M`;
}

/** How a rule's reading for this fund is worked out: the evaluator's figure now, with this allocation, and the room. */
function ruleHow(item: CapacityStanding, fundName: string, shown: string): Derivation {
  const reading = item.reading;
  const unit = reading.resultUnit;
  const share = unit === 'PERCENTAGE' || unit === 'RATIO';
  return {
    title: `${reading.ruleName}${reading.groupValue ? `, ${reading.groupValue}` : ''}`,
    value: shown,
    formula: `The compliance rule as the evaluator reads it for ${fundName} on the booked book, then with this allocation added to the tranches the rule counts. Room is what the fund can add before the limit${share ? '; the denominator grows with the deal where the rule says so' : ''}.`,
    rows: [
      { label: 'Now (booked)', value: formatReading(item.current, unit) },
      { label: 'With this deal', value: formatReading(item.proForma, unit) },
      { label: 'Limit', value: formatReading(reading.hardLimit, unit) },
      ...(reading.softLimit != null ? [{ label: 'Soft limit', value: formatReading(reading.softLimit, unit) }] : []),
      { label: 'Room before this deal', value: money(Math.max(0, reading.room)) },
      { label: 'Allocated here', value: money(item.used) },
      ...(share && reading.numerator != null ? [{ label: 'Numerator', value: money(reading.numerator) }] : []),
      ...(share && reading.denominator != null ? [{ label: 'Denominator', value: money(reading.denominator) }] : []),
    ],
  };
}

interface FundRow {
  fundId: string;
  fundName: string;
  parentFundId?: string | null;
  cells: Array<{ trancheId: string; amount: number }>;
}

export function useCapacityStandings(fundId: string, readings: CapacityReading[], rows: FundRow[]): CapacityStanding[] {
  return useMemo(() => standingsForFund(fundId, readings, rows), [fundId, readings, rows]);
}

/**
 * The rules this deal would worsen for one fund, read from the room the
 * allocation already respects: where the fund is now, the room left, and
 * where this allocation takes it. Nothing is run or written.
 */
export function CapacityRules({ fundId, readings, rows, tranches = [], onOpenHypo, children }: {
  fundId: string;
  readings: CapacityReading[];
  rows: FundRow[];
  /** The deal's tranches, to name the ones a limit counts when it does not count them all. */
  tranches?: Array<{ id: string; name: string }>;
  onOpenHypo?: () => void;
  /** Rules the allocation moves that have no room to size, drawn after the sized ones. */
  children?: ReactNode;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const standings = useCapacityStandings(fundId, readings, rows);
  const names = useMemo(() => new Map(rows.map((row) => [row.fundId, row.fundName.replace(/^[^:]+:\s*/, '')])), [rows]);

  const tightest = useMemo(() => tightestRoom(standings, tranches.map((tranche) => tranche.id)), [standings, tranches]);
  const bans = useMemo(() => fundBans(standings), [standings]);
  const trancheName = (id: string) => tranches.find((tranche) => tranche.id === id)?.name || 'a tranche';
  const fundName = names.get(fundId) || 'this fund';
  const figure = (item: CapacityStanding, text: string) => <Derived name={item.reading.ruleName} how={() => ruleHow(item, fundName, text)}>{text}</Derived>;

  return (
    <>
      {tightest && (
        <div className={`cr-tightest${tightest.left < 0 ? ' over' : ''}`}>
          <span className="cr-tightest-label">Tightest headroom</span>
          <span className="cr-tightest-value">
            <b>{figure(tightest.standing, money(tightest.room))}</b> the most this fund can take
          </span>
          <span>
            Set by {tightest.standing.reading.ruleName}
            {tightest.standing.reading.groupValue ? `, ${tightest.standing.reading.groupValue}` : ''}
            {tightest.standing.ownerId ? ` (${names.get(tightest.standing.ownerId) || 'a sub-portfolio'})` : ''}
            {tightest.partialTrancheIds ? `, counting ${tightest.partialTrancheIds.map(trancheName).join(', ')} only` : ''}
          </span>
          <span className="cr-tightest-used">
            {tightest.left < 0
              ? `This allocation places ${money(tightest.used)}, over the room by ${money(-tightest.left)}`
              : `This allocation places ${money(tightest.used)}, leaving ${money(tightest.left)}`}
          </span>
          {tightest.trancheCaps.map((cap) => (
            <span key={`cap|${cap.standing.reading.fundId}|${cap.standing.reading.ruleCode}|${cap.standing.reading.groupValue ?? ''}`} className={cap.left < 0 ? 'cr-tightest-used' : undefined}>
              {(cap.partialTrancheIds || []).map(trancheName).join(', ')}: at most {money(cap.room)}, set by {cap.standing.reading.ruleName}
              {cap.left < 0 ? `; this allocation is over by ${money(-cap.left)}` : `; ${money(cap.left)} left`}
            </span>
          ))}
          {bans.map((item) => (
            <span key={`${item.reading.fundId}|${item.reading.ruleCode}|${item.reading.groupValue ?? ''}`}>
              Not permitted: {item.reading.groupValue ? words(item.reading.groupValue) : item.reading.ruleName} ({item.reading.ruleName})
            </span>
          ))}
        </div>
      )}
      {!standings.length && <p className="da-note">No compliance limit on this fund is used up by this allocation.</p>}
      {standings.map((item) => {
        const reading = item.reading;
        const key = `${reading.fundId}|${reading.ruleCode}|${reading.groupValue ?? ''}`;
        const open = openKey === key;
        const banned = isProhibition(reading);
        const group = reading.groupValue
          ? `${reading.groupLabel || 'Group'} ${banned ? words(reading.groupValue) : reading.groupValue}`
          : '';
        const owner = item.ownerId ? names.get(item.ownerId) || '' : '';
        const unit = reading.resultUnit;
        const share = unit === 'PERCENTAGE' || unit === 'RATIO';
        return (
          <div key={key} className={`da-rule${open ? ' open' : ''}`}>
            <button type="button" className="da-rulehead" aria-expanded={open} onClick={() => setOpenKey(open ? null : key)}>
              <span className="da-ruleline">
                <span className="da-twist" aria-hidden="true">{open ? '▾' : '▸'}</span>
                <b>
                  <span className="da-rulename">{reading.ruleName}</span>
                  {(group || owner) && <span className="da-rulegroup">{[group, owner && `(${owner})`].filter(Boolean).join(' ')}</span>}
                </b>
                <span className={`da-st ${item.tone}`}>{item.label}</span>
              </span>
              <span className="cr-line">
                {banned ? (
                  <span>
                    {item.sleeveOnly
                      ? `Limit 0 on ${owner || 'this sub-portfolio'} only. The other sub-portfolios may hold it`
                      : item.everySleeve
                        ? 'Limit 0 on every sub-portfolio: this fund may not hold it'
                        : 'Limit 0: this fund may not hold it'}
                    {item.used > 0 ? `, ${money(item.used)} placed` : ''}
                  </span>
                ) : (
                <span>
                  {item.current != null
                    ? <>{figure(item, formatReading(item.current, unit))} <span aria-hidden="true">→</span> <b>{figure(item, formatReading(item.proForma, unit))}</b> of {figure(item, formatReading(reading.hardLimit, unit))}</>
                    : <>Room {figure(item, money(Math.max(0, reading.room)))}</>}
                </span>
                )}
                {!banned && <span className="cr-room">{figure(item, money(item.used))} of {figure(item, money(Math.max(0, reading.room)))} room</span>}
              </span>
              {/* A sub-portfolio's ban does not use up the portfolio, so it draws no fill. */}
              <span className={`da-gauge ${item.tone}`}><i style={{ width: `${banned && item.sleeveOnly && item.used <= 0 ? 0 : Math.min(100, Math.max(0, (item.utilisation ?? 0) * 100))}%` }} /></span>
            </button>
            {open && (
              <div className="da-ruledetail">
                {item.sleeveOnly && <div><span>Set on</span><b>{owner || 'a sub-portfolio'}, not this fund</b></div>}
                <div><span>Now (booked)</span><b>{figure(item, formatReading(item.current, unit))}</b></div>
                <div><span>With this deal</span><b>{figure(item, formatReading(item.proForma, unit))}</b></div>
                <div><span>Limit</span><b>{figure(item, formatReading(reading.hardLimit, unit))}</b></div>
                {reading.softLimit != null && <div><span>Soft limit</span><b>{figure(item, formatReading(reading.softLimit, unit))}</b></div>}
                <div><span>Room for this deal</span><b>{figure(item, money(Math.max(0, reading.room)))}</b></div>
                <div><span>Allocated here</span><b>{figure(item, money(item.used))}</b></div>
                {/* An amount rule's numerator is its figure now, shown above. */}
                {share && reading.numerator != null && <div><span>Numerator</span><b>{figure(item, money(reading.numerator))}</b></div>}
                {share && reading.denominator != null && (
                  <div><span>Denominator</span><b>{figure(item, money(reading.denominator))}{reading.denominatorGrows ? ', grows with the deal' : ''}</b></div>
                )}
              </div>
            )}
          </div>
        );
      })}
      {children}
      {onOpenHypo && (
        <button type="button" className="btn btn-sm cr-hypo" onClick={onOpenHypo}>Run a full Hypo test</button>
      )}
    </>
  );
}

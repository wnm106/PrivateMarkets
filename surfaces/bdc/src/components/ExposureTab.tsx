'use client';

import { useState } from 'react';
import type { Book, Portfolio } from '../lib/data';
import { onQuarter, recordPath } from '../lib/binds';
import { barHow, nonAccrualHow, onPosition, portfolioHow } from '../lib/how';
import { fmtPct, fmtUsd, fmtX } from '../lib/format';
import { BoundOr, DerivedOr, ErrorPanel, Loading, RecordLink, Section, StatusPill } from './common';

const GROUPS = [['sector', 'Sector'], ['issuer', 'Issuer'], ['strategy', 'Strategy']] as const;
type Group = (typeof GROUPS)[number][0];
const STATUS: Record<string, string> = { OK: 'PASS', NEAR: 'NEAR', OVER: 'FAIL' };

export function ExposureTab({ book, portfolio, loading, error, onRetry }: { book: Book; portfolio: Portfolio | null; loading: boolean; error: string | null; onRetry: () => void }) {
  const [group, setGroup] = useState<Group>('sector');
  const q = book.latest!;
  if (loading && !portfolio) return <Loading text="Reading the fund's positions and limits…" />;
  if (error && !portfolio) return <ErrorPanel message={`Could not read the positions: ${error}`} onRetry={onRetry} />;
  const pf = portfolio;
  const bars = pf ? pf.exposure[group] : [];
  const scale = Math.max(10, ...bars.map((b) => Math.max(b.sharePct ?? 0, b.limitPct ?? 0))) * 1.1;
  const active = pf ? pf.positions.filter((p) => p.active) : [];
  return (
    <>
      <Section title="Portfolio at a glance" note={`Positions are the fund's own and its sleeves' records, as on the fund page. First lien, floating rate and non-accruals are as the BDC reported them for ${q.label}.`}>
        <div className="x-body">
          <dl className="x-facts">
            {pf && <>
              <div><dt>Investments at fair value</dt><dd><DerivedOr name="Investments at fair value" value={pf.investmentsFairValue} shown={fmtUsd(pf.investmentsFairValue)} how={() => portfolioHow(pf, 'investmentsFairValue')} /></dd></div>
              <div><dt>Active positions</dt><dd><DerivedOr name="Active positions" value={pf.activePositions} shown={String(pf.activePositions)} how={() => portfolioHow(pf, 'activePositions')} /></dd></div>
              <div><dt>Sectors</dt><dd><DerivedOr name="Sectors" value={pf.sectorCount} shown={String(pf.sectorCount)} how={() => portfolioHow(pf, 'sectorCount')} /></dd></div>
              <div><dt>Floating rate, positions</dt><dd><DerivedOr name="Floating rate" value={pf.floatingRatePct} shown={fmtPct(pf.floatingRatePct, 0)} how={() => portfolioHow(pf, 'floatingRatePct')} /></dd></div>
              <div><dt>Weighted leverage</dt><dd><DerivedOr name="Weighted leverage" value={pf.weightedLeverage} shown={fmtX(pf.weightedLeverage, 1)} how={() => portfolioHow(pf, 'weightedLeverage')} /></dd></div>
              <div><dt>Weighted mark</dt><dd><DerivedOr name="Weighted mark" value={pf.weightedMark} shown={(pf.weightedMark ?? 0).toFixed(1)} how={() => portfolioHow(pf, 'weightedMark')} /></dd></div>
            </>}
            <div><dt>Portfolio companies, reported</dt><dd><BoundOr bind={onQuarter(q, 'portfolioCompanies')} value={q.portfolioCompanies} shown={String(q.portfolioCompanies ?? '')} /></dd></div>
            <div><dt>First lien, reported</dt><dd><BoundOr bind={onQuarter(q, 'firstLienPct')} value={q.firstLienPct} shown={fmtPct(q.firstLienPct)} /></dd></div>
            <div><dt>Floating rate, reported</dt><dd><BoundOr bind={onQuarter(q, 'floatingRatePct')} value={q.floatingRatePct} shown={fmtPct(q.floatingRatePct)} /></dd></div>
            <div><dt>Non-accruals at cost</dt><dd><DerivedOr name="Non-accruals at cost" value={q.nonAccrual.costPct} shown={fmtPct(q.nonAccrual.costPct)} how={() => nonAccrualHow(q, 'cost')} /></dd></div>
          </dl>
        </div>
      </Section>

      <Section
        title="Concentration against limits"
        note="Share of investments at fair value. The marker is the compliance limit for that name, where one applies."
        aside={(
          <div className="x-seg" role="group" aria-label="Group by">
            {GROUPS.map(([key, label]) => <button key={key} type="button" className="btn btn-sm" aria-pressed={group === key} onClick={() => setGroup(key)}>{label}</button>)}
          </div>
        )}
      >
        <div className="x-body">
          {!pf || !pf.positions.length ? <p className="x-note">No positions are linked to this fund.</p>
            : !pf.investmentsFairValue ? <p className="x-note">{pf.positions.length} positions are linked to this fund, but none has a fair value on file, so there is nothing to weigh. Fair values, sectors and limits are kept on each position and issuer record.</p>
            : (
            <div className="x-bars">
              {bars.map((b) => (
                <div className="x-barrow" key={b.key}>
                  <span className="x-label">{b.label}</span>
                  <span className="x-track">
                    <i style={{ width: `${Math.min(100, ((b.sharePct ?? 0) / scale) * 100)}%` }} />
                    {b.limitPct != null && <b style={{ left: `${Math.min(100, (b.limitPct / scale) * 100)}%` }} title="Limit" />}
                  </span>
                  <span className="x-amt"><DerivedOr name={`${b.label} exposure`} value={b.amount} shown={fmtUsd(b.amount)} how={() => barHow(pf, group, b, 'amount')} /></span>
                  <span className="x-amt"><DerivedOr name={`${b.label} share`} value={b.sharePct} shown={fmtPct(b.sharePct)} how={() => barHow(pf, group, b, 'share')} /></span>
                  <span className="x-amt">{b.limitPct != null ? <>limit <DerivedOr name={`${b.label} limit`} value={b.limitPct} shown={fmtPct(b.limitPct, 0)} how={() => barHow(pf, group, b, 'limit')} /></> : <span className="x-mut">no limit</span>}</span>
                  <span>{b.limitPct != null && <StatusPill status={STATUS[b.status] ?? 'NO_DATA'} text={b.status === 'OVER' ? 'Over' : b.status === 'NEAR' ? 'Near' : 'Within'} />}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </Section>

      <Section title="Positions" note="Active positions. A name opens its record, where marks and terms are edited.">
        <div className="x-body">
          {!active.length ? <p className="x-note">No active positions.</p> : (
            <div className="x-frame">
              <table className="x-table">
                <thead><tr><th>Position</th><th className="x-left">Sector</th><th>Fair value</th><th>Share</th><th>Mark</th><th className="x-left">Coupon</th><th>Leverage</th></tr></thead>
                <tbody>
                  {active.map((p) => (
                    <tr key={p.id}>
                      <td><div className="x-namebox"><RecordLink path={recordPath.position(p.id)}>{p.name}</RecordLink>{p.issuer && p.issuer !== p.name && <small>{p.issuer}</small>}</div></td>
                      <td className="x-left"><BoundOr bind={onPosition(p, 'sector', 'Sector')} value={p.sector} shown={p.sector} /></td>
                      <td><BoundOr bind={onPosition(p, 'fairValue', 'Fair value')} value={p.fairValue} shown={fmtUsd(p.fairValue)} /></td>
                      <td><DerivedOr name="Share of investments" value={pf!.investmentsFairValue ? (p.fairValue / pf!.investmentsFairValue) * 100 : null} shown={fmtPct(pf!.investmentsFairValue ? (p.fairValue / pf!.investmentsFairValue) * 100 : null)} how={() => ({ title: `Share of investments, ${p.name}`, value: fmtPct((p.fairValue / pf!.investmentsFairValue) * 100), formula: 'Fair value over investments at fair value.', rows: [{ label: p.name, value: fmtUsd(p.fairValue), bind: onPosition(p, 'fairValue', 'Fair value') }, { label: 'Investments at fair value', value: fmtUsd(pf!.investmentsFairValue) }] })} /></td>
                      <td><BoundOr bind={onPosition(p, 'mark', 'Administrator mark')} value={p.mark} shown={p.mark == null ? '' : p.mark.toFixed(1)} /></td>
                      <td className="x-left"><BoundOr bind={onPosition(p, 'coupon', 'Coupon')} value={p.coupon} shown={p.coupon} /></td>
                      <td><BoundOr bind={onPosition(p, 'leverage', 'Leverage')} value={p.leverage} shown={fmtX(p.leverage, 1)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Section>
    </>
  );
}

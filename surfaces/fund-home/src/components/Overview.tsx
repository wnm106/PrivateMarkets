'use client';

import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Deal, FigureValue, Home, Position, Rollup } from '../lib/data';
import type { Selection } from '../lib/tree';
import { dealKey, positionKey, strategyKey } from '../lib/tree';
import { countHow, figureHow, irrHow, navShareHow, onDeal, onFund, onPosition, sumHow, unrealizedHow } from '../lib/how';
import { fmtCode, fmtCount, fmtMoney, fmtPct, fmtSignedMoney, fmtUnit } from '../lib/format';
import { BoundOr, Derived, DerivedOr, Empty, Section } from './common';

const figureOf = (deal: Deal, code: string) => deal.figures.find((f) => f.attributeCode === code)?.value ?? null;

/** The headline figures of a level: what it holds and what it has earned. */
export function Ribbon({ home, at }: { home: Home; at: Selection }) {
  const r = at.rollup as Rollup;
  const scope = at.label;
  const held = at.positions;
  return (
    <div className="da-ribbon x-ribbon">
      {at.kind === 'fund' && (
        <div className="da-fact">
          <span>NAV</span>
          <strong><BoundOr bind={onFund(home, 'nav', 'NAV')} value={home.fund.nav} shown={fmtMoney(home.fund.nav)} /></strong>
          <small>cash <BoundOr bind={onFund(home, 'cash', 'Cash')} value={home.fund.cash} shown={fmtMoney(home.fund.cash)} /></small>
        </div>
      )}
      <div className="da-fact">
        <span>Market value</span>
        <strong><Derived name={`Market value, ${scope}`} how={() => sumHow(scope, 'marketValue', r.marketValue, held)}>{fmtMoney(r.marketValue)}</Derived></strong>
        <small><DerivedOr name={`Share of NAV, ${scope}`} value={r.navShare} shown={fmtPct(r.navShare)} how={() => navShareHow(home, scope, r.marketValue, r.navShare)} /> of NAV</small>
      </div>
      <div className="da-fact">
        <span>Cost</span>
        <strong><Derived name={`Cost, ${scope}`} how={() => sumHow(scope, 'cost', r.cost, held)}>{fmtMoney(r.cost)}</Derived></strong>
        <small>unrealized <Derived name={`Unrealized, ${scope}`} how={() => unrealizedHow(scope, r.unrealized, held)}>{fmtSignedMoney(r.unrealized)}</Derived></small>
      </div>
      <div className="da-fact">
        <span>Income</span>
        <strong><Derived name={`Income, ${scope}`} how={() => sumHow(scope, 'income', r.income, held)}>{fmtMoney(r.income)}</Derived></strong>
        <small>collected to date</small>
      </div>
      <div className="da-fact">
        <span>Gross IRR</span>
        <strong><DerivedOr name={`Gross IRR, ${scope}`} value={r.grossIrr} shown={fmtPct(r.grossIrr)} how={() => irrHow(scope, r.grossIrr, held)} /></strong>
        <small>MV-weighted</small>
      </div>
      <div className="da-fact">
        <span>Positions</span>
        <strong><Derived name={`Positions, ${scope}`} how={() => countHow(scope, 'Positions', held.map((p) => ({ label: p.name, sub: p.holdingFundName })))}>{r.positions}</Derived></strong>
        <small>{at.kind === 'deal' ? (at.deal?.sector || at.deal?.strategyLabel) : fmtCount(r.deals, ['deal', 'deals'])}</small>
      </div>
    </div>
  );
}

/** A strategy's or deal's own figures for its kind of lending. */
function OwnFigures({ scope, figures, deals }: { scope: string; figures: FigureValue[]; deals: readonly Deal[] }) {
  if (!figures.length) return <p className="x-quiet">No figures of its own are on file for this kind of lending.</p>;
  return (
    <div className="da-ribbon x-ribbon x-own">
      {figures.map((figure) => (
        <div className="da-fact" key={figure.attributeCode}>
          <span>{figure.label}</span>
          <strong>
            <Derived name={`${figure.label}, ${scope}`} how={() => figureHow(scope, figure, deals, (d) => figureOf(d, figure.attributeCode))}>
              {fmtUnit(figure.value, figure.unit)}
            </Derived>
          </strong>
          <small>{figure.how === 'SUM' ? 'summed' : 'MV-weighted'}{figure.dealsWithValue < figure.deals ? ` · ${figure.dealsWithValue} of ${figure.deals} deals` : ''}</small>
        </div>
      ))}
    </div>
  );
}

function DealTable({ home, deals, showStrategy, onSelect }: { home: Home; deals: readonly Deal[]; showStrategy: boolean; onSelect: (key: string) => void }) {
  const codes = [...new Set(deals.flatMap((d) => d.figures.map((f) => f.attributeCode)))];
  const labels = new Map(deals.flatMap((d) => d.figures.map((f) => [f.attributeCode, f] as const)));
  return (
    <div className="x-scroll">
      <table className="x-table">
        <thead>
          <tr>
            <th>Deal</th>
            {showStrategy && <th>Strategy</th>}
            <th className="num">Market value</th>
            <th className="num">Share of NAV</th>
            <th className="num">Gross IRR</th>
            {codes.map((code) => <th key={code} className="num">{labels.get(code)?.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {deals.map((d) => (
            <tr key={d.id} className="x-click" onClick={() => onSelect(dealKey(d.id))}>
              <td><button type="button" className="x-link" onClick={(e) => { e.stopPropagation(); onSelect(dealKey(d.id)); }}>{d.name}</button>{d.sector && <div className="x-sub"><BoundOr bind={onDeal(d, 'DEAL_SECTOR', 'Sector')} value={d.sector} shown={d.sector} /></div>}</td>
              {showStrategy && <td><BoundOr bind={onDeal(d, 'DEAL_STRATEGY', 'Strategy')} value={d.strategy} shown={d.strategyLabel} /></td>}
              <td className="num"><Derived name={`Market value, ${d.name}`} how={() => sumHow(d.name, 'marketValue', d.rollup.marketValue, positionsOf(home, d))}>{fmtMoney(d.rollup.marketValue)}</Derived></td>
              <td className="num"><DerivedOr name={`Share of NAV, ${d.name}`} value={d.rollup.navShare} shown={fmtPct(d.rollup.navShare)} how={() => navShareHow(home, d.name, d.rollup.marketValue, d.rollup.navShare)} /></td>
              <td className="num"><DerivedOr name={`Gross IRR, ${d.name}`} value={d.rollup.grossIrr} shown={fmtPct(d.rollup.grossIrr)} how={() => irrHow(d.name, d.rollup.grossIrr, positionsOf(home, d))} /></td>
              {codes.map((code) => {
                const value = figureOf(d, code);
                const figure = labels.get(code) as FigureValue;
                return <td key={code} className="num"><BoundOr bind={onDeal(d, code, figure.label)} value={value} shown={fmtUnit(value, figure.unit)} /></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const positionsOf = (home: Home, deal: Deal): Position[] => home.positions.filter((p) => p.dealId === deal.id);

function PositionTable({ positions, onSelect }: { positions: readonly Position[]; onSelect: (key: string) => void }) {
  return (
    <div className="x-scroll">
      <table className="x-table">
        <thead>
          <tr><th>Position</th><th>Held by</th><th className="num">Market value</th><th className="num">Cost</th><th className="num">Share of deal</th><th className="num">Gross IRR</th><th className="num">Mark</th></tr>
        </thead>
        <tbody>
          {positions.map((p) => (
            <tr key={p.id} className="x-click" onClick={() => onSelect(positionKey(p.id))}>
              <td><button type="button" className="x-link" onClick={(e) => { e.stopPropagation(); onSelect(positionKey(p.id)); }}>{p.name}</button>{p.instrument && <div className="x-sub"><BoundOr bind={onPosition(p, 'instrument', 'Instrument')} value={p.instrument} shown={fmtCode(p.instrument)} /></div>}</td>
              <td>{p.holdingFundName}</td>
              <td className="num"><BoundOr bind={onPosition(p, 'marketValue', 'Market value')} value={p.marketValue} shown={fmtMoney(p.marketValue)} /></td>
              <td className="num"><BoundOr bind={onPosition(p, 'cost', 'Cost')} value={p.cost} shown={fmtMoney(p.cost)} /></td>
              <td className="num"><DerivedOr name={`Share of deal, ${p.name}`} value={p.dealShare} shown={fmtPct(p.dealShare)} how={() => ({ title: `Share of deal, ${p.name}`, value: fmtPct(p.dealShare), formula: 'The position\'s market value over all the fund holds in the deal.', rows: [{ label: p.name, value: fmtMoney(p.marketValue), bind: onPosition(p, 'marketValue', 'Market value') }] })} /></td>
              <td className="num"><BoundOr bind={onPosition(p, 'grossIrr', 'Gross IRR')} value={p.grossIrr} shown={fmtPct(p.grossIrr)} /></td>
              <td className="num"><BoundOr bind={onPosition(p, 'mark', 'Mark')} value={p.mark} shown={p.mark == null ? '—' : p.mark.toFixed(2)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each strategy as a card: what it holds and its own figures. Only when the fund holds more than one. */
function StrategyCards({ home, onSelect }: { home: Home; onSelect: (key: string) => void }) {
  return (
    <div className="x-cards">
      {home.strategies.map((s) => {
        const deals = home.deals.filter((d) => s.dealIds.includes(d.id));
        return (
          <div key={s.code ?? 'none'} className="x-card" role="button" tabIndex={0} onClick={() => onSelect(strategyKey(s.code))} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(strategyKey(s.code)); }}>
            <div className="x-cardhead">{s.label}</div>
            <div className="x-cardbig">
              <Derived name={`Market value, ${s.label}`} how={() => sumHow(s.label, 'marketValue', s.rollup.marketValue, home.positions.filter((p) => s.positionIds.includes(p.id) || (p.dealId != null && s.dealIds.includes(p.dealId))))}>{fmtMoney(s.rollup.marketValue)}</Derived>
              {' '}<small><DerivedOr name={`Share of NAV, ${s.label}`} value={s.rollup.navShare} shown={fmtPct(s.rollup.navShare)} how={() => navShareHow(home, s.label, s.rollup.marketValue, s.rollup.navShare)} /> of NAV</small>
            </div>
            <dl className="x-cardfigs">
              <div><dt>Deals</dt><dd><Derived name={`Deals, ${s.label}`} how={() => countHow(s.label, 'Deals', deals.map((d) => ({ label: d.name, sub: d.sector ?? undefined })))}>{s.rollup.deals}</Derived></dd></div>
              {s.figures.slice(0, 3).map((f) => (
                <div key={f.attributeCode}>
                  <dt>{f.label}</dt>
                  <dd><Derived name={`${f.label}, ${s.label}`} how={() => figureHow(s.label, f, deals, (d) => figureOf(d, f.attributeCode))}>{fmtUnit(f.value, f.unit)}</Derived></dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
    </div>
  );
}

export function Overview({ home, at, onSelect }: { home: Home; at: Selection; onSelect: (key: string) => void }) {
  const host = useSurfaceHost();
  if (at.kind === 'fund') {
    const single = !home.levels.strategy ? home.strategies.find((s) => s.code !== null) ?? null : null;
    return (
      <>
        <Ribbon home={home} at={at} />
        {home.levels.strategy ? (
          <Section title="Strategies" note="Each strategy with its own figures. Choose one to read its deals.">
            <StrategyCards home={home} onSelect={onSelect} />
          </Section>
        ) : single && single.figures.length > 0 && (
          <Section title={`${single.label}: own figures`} note="Every deal the fund holds is this one strategy, so the fund has no strategy level.">
            <OwnFigures scope={home.fund.name} figures={single.figures} deals={home.deals} />
          </Section>
        )}
        <Section title="Largest deals" note={home.deals.length > 10 ? `The 10 largest of ${home.deals.length}. Holdings lists every position.` : undefined}>
          {home.deals.length ? <DealTable home={home} deals={home.deals.slice(0, 10)} showStrategy={home.levels.strategy} onSelect={onSelect} /> : <p className="x-quiet">No position is linked to a deal.</p>}
        </Section>
      </>
    );
  }
  if (at.kind === 'strategy' && at.strategy) {
    const deals = home.deals.filter((d) => at.strategy?.dealIds.includes(d.id));
    return (
      <>
        <Ribbon home={home} at={at} />
        {at.strategy.code !== null && (
          <Section title="Own figures" note="The figures of this kind of lending, over the deals that have them.">
            <OwnFigures scope={at.label} figures={at.strategy.figures} deals={deals} />
          </Section>
        )}
        <Section title={deals.length ? 'Deals' : 'Positions'}>
          {deals.length
            ? <DealTable home={home} deals={deals} showStrategy={false} onSelect={onSelect} />
            : <PositionTable positions={at.positions} onSelect={onSelect} />}
        </Section>
      </>
    );
  }
  if (at.kind === 'deal' && at.deal) {
    const deal = at.deal;
    return (
      <>
        <Ribbon home={home} at={at} />
        <Section title="Own figures" aside={<a className="btn btn-sm" href={host.href(`/deals/${deal.id}`)}>Open record</a>}>
          <OwnFigures scope={deal.name} figures={deal.figures} deals={[deal]} />
        </Section>
        <Section title="Our positions">
          <PositionTable positions={at.positions} onSelect={onSelect} />
        </Section>
      </>
    );
  }
  if (at.kind === 'position' && at.position) {
    const p = at.position;
    return (
      <Section title="Position" aside={<a className="btn btn-sm" href={host.href(`/positions/${p.id}`)}>Open record</a>}>
        <dl className="x-facts">
          <div><dt>Market value</dt><dd><BoundOr bind={onPosition(p, 'marketValue', 'Market value')} value={p.marketValue} shown={fmtMoney(p.marketValue)} /></dd></div>
          <div><dt>Cost</dt><dd><BoundOr bind={onPosition(p, 'cost', 'Cost')} value={p.cost} shown={fmtMoney(p.cost)} /></dd></div>
          <div><dt>Unrealized</dt><dd><DerivedOr name={`Unrealized, ${p.name}`} value={p.unrealized} shown={fmtSignedMoney(p.unrealized)} how={() => unrealizedHow(p.name, p.unrealized ?? 0, [p])} /></dd></div>
          <div><dt>Income</dt><dd><BoundOr bind={onPosition(p, 'income', 'Income')} value={p.income} shown={fmtMoney(p.income)} /></dd></div>
          <div><dt>Gross IRR</dt><dd><BoundOr bind={onPosition(p, 'grossIrr', 'Gross IRR')} value={p.grossIrr} shown={fmtPct(p.grossIrr)} /></dd></div>
          <div><dt>Share of NAV</dt><dd><DerivedOr name={`Share of NAV, ${p.name}`} value={p.navShare} shown={fmtPct(p.navShare)} how={() => navShareHow(home, p.name, p.marketValue ?? 0, p.navShare)} /></dd></div>
          <div><dt>Coupon</dt><dd><BoundOr bind={onPosition(p, 'coupon', 'Coupon')} value={p.coupon} shown={p.coupon ?? '—'} /></dd></div>
          <div><dt>Mark</dt><dd><BoundOr bind={onPosition(p, 'mark', 'Mark')} value={p.mark} shown={p.mark == null ? '—' : p.mark.toFixed(2)} /></dd></div>
          <div><dt>Instrument</dt><dd><BoundOr bind={onPosition(p, 'instrument', 'Instrument')} value={p.instrument} shown={fmtCode(p.instrument)} /></dd></div>
          <div><dt>Held by</dt><dd>{p.holdingFundName}</dd></div>
          <div><dt>Deal</dt><dd>{at.deal ? <button type="button" className="x-link" onClick={() => onSelect(dealKey(at.deal!.id))}>{at.deal.name}</button> : 'Not linked to a deal'}</dd></div>
          {at.deal && <div><dt>Share of deal</dt><dd><DerivedOr name={`Share of deal, ${p.name}`} value={p.dealShare} shown={fmtPct(p.dealShare)} how={() => ({ title: `Share of deal, ${p.name}`, value: fmtPct(p.dealShare), formula: 'The position\'s market value over all the fund holds in the deal.', rows: at.positions.length ? [{ label: p.name, value: fmtMoney(p.marketValue), bind: onPosition(p, 'marketValue', 'Market value') }, { label: `Held in ${at.deal!.name}`, value: fmtMoney(at.deal!.rollup.marketValue) }] : [] })} /></dd></div>}
        </dl>
      </Section>
    );
  }
  return <Empty>Nothing is selected.</Empty>;
}


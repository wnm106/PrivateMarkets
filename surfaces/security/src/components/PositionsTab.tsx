'use client';

import type { AssetClass, SecurityBook } from '../lib/data';
import { ATTR } from '../lib/data';
import { onPosition, recordPath } from '../lib/binds';
import { concentrationHow, historyHow, shareOfFundHow, totalUnrealizedHow, unrealizedHow } from '../lib/how';
import { fmtDay, fmtMoney, fmtPct, fmtPrice, fmtQuarter, fmtShares, fmtUsd, words } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink } from './common';
import { Badge, Flags, Section, ShareBar } from './ui';
import { LineChart } from './charts';
import { PositionName, Total } from './parts';
import type { Flag } from '../lib/data';

/** Which funds hold the security, how the holdings moved, and how much of each fund it is. */
export function PositionsTab({ book, assetClass, flags }: { book: SecurityBook; assetClass: AssetClass; flags: Flag[] }) {
  const equity = assetClass === 'EQUITY' || assetClass === 'PE';
  const fund = assetClass === 'FUND';
  const sizeLabel = equity ? 'Shares' : fund ? 'Commitment' : 'Funded par';
  const t = book.totals;
  const hist = book.history;
  return (
    <div className="x-panel">
      <Flags flags={flags} title="Positions" />
      <Section title="Positions by fund" aside={`${book.positions.length} ${book.positions.length === 1 ? 'position' : 'positions'}`}>
        {book.positions.length ? (
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead>
                <tr>
                  <th>Fund and position</th>
                  <th className="num">{sizeLabel}</th>
                  {!fund && <th className="num">{equity ? 'Price' : 'Price (per 100)'}</th>}
                  <th className="num">Cost</th>
                  <th className="num">Fair value</th>
                  <th className="num">Unrealized</th>
                  <th className="num">Share of fund</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {book.positions.map((p) => (
                  <tr key={p.id} className={p.hypothetical ? 'x-muted' : p.nonAccrual ? 'x-flagged' : undefined}>
                    <td><PositionName p={p} /></td>
                    <td className="num">
                      {equity ? <BoundOr bind={onPosition(p, p.sharesCode, 'Shares')} value={p.shares} shown={fmtShares(p.shares)} />
                        : fund ? <BoundOr bind={onPosition(p, ATTR.position.commitment, 'Commitment')} value={p.commitment} shown={fmtMoney(p.commitment)} />
                          : <BoundOr bind={onPosition(p, ATTR.position.par, 'Funded par')} value={p.par} shown={fmtMoney(p.par)} />}
                    </td>
                    {!fund && <td className="num"><BoundOr bind={onPosition(p, p.priceCode, 'Price')} value={p.price} shown={fmtPrice(p.price)} /></td>}
                    <td className="num"><BoundOr bind={onPosition(p, p.costCode, 'Cost')} value={p.cost} shown={fmtMoney(p.cost)} /></td>
                    <td className="num"><BoundOr bind={onPosition(p, p.fairValueCode, 'Fair value')} value={p.fairValue} shown={fmtMoney(p.fairValue)} /></td>
                    <td className={`num${(p.unrealized ?? 0) < 0 ? ' x-dn' : ''}`}><DerivedOr name="Unrealized gain" value={p.unrealized} shown={fmtMoney(p.unrealized)} how={() => unrealizedHow(p)} /></td>
                    <td className="num"><DerivedOr name="Share of fund" value={p.shareOfFund} shown={fmtPct(p.shareOfFund, 1)} how={() => shareOfFundHow(p)} /></td>
                    <td>
                      {p.hypothetical && <Badge title="A scenario position: listed, left out of totals">Scenario</Badge>}
                      {p.nonAccrual && <Badge tone="warn">Non-accrual</Badge>}
                      {p.valuationLevel && <Badge title="Fair value hierarchy level">{words(p.valuationLevel)}</Badge>}
                      {p.booked && p.fundId && <> <RecordLink path={recordPath.accounting(p.fundId, p.id)} className="x-rec x-tag">Accounting</RecordLink></>}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Every fund{book.positions.some((p) => p.hypothetical) ? ', scenarios left out' : ''}</td>
                  <td className="num"><Total book={book} field={equity ? 'shares' : fund ? 'commitment' : 'par'} /></td>
                  {!fund && <td className="num" />}
                  <td className="num"><Total book={book} field="cost" /></td>
                  <td className="num"><Total book={book} field="fairValue" /></td>
                  <td className="num"><DerivedOr name="Unrealized gain" value={t.cost ? t.unrealized : null} shown={fmtMoney(t.unrealized)} how={() => totalUnrealizedHow(book)} /></td>
                  <td className="num" />
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        ) : <p className="acct-muted">No fund holds this security at the As Of date.</p>}
      </Section>
      <Section title="Holdings over time" aside="each quarter end and the As Of date">
        <div className="acct-split-2">
          <LineChart
            label={equity || fund ? 'Fair value held' : 'Price per 100 of par'}
            labels={hist.map((h) => (h.date === book.asOfDate ? 'As Of' : fmtQuarter(h.date)))}
            series={equity || fund ? [{ name: 'Fair value', color: 1, values: hist.map((h) => h.fairValue) }] : [{ name: 'Price', color: 1, values: hist.map((h) => h.price) }]}
            fmt={equity || fund ? fmtUsd : (v) => v.toFixed(1)}
          />
          <div className="acct-tablewrap">
            <table className="acct-table x-table">
              <thead><tr><th>Date</th>{!equity && !fund && <th className="num">Funded par</th>}<th className="num">Price</th><th className="num">Fair value</th></tr></thead>
              <tbody>
                {[...hist].reverse().map((h) => (
                  <tr key={h.date}>
                    <td>{fmtDay(h.date)}</td>
                    {!equity && !fund && <td className="num"><DerivedOr name="Funded par held" value={h.par} shown={fmtUsd(h.par)} how={() => historyHow(book, h, 'par')} /></td>}
                    <td className="num"><DerivedOr name="Price" value={h.price} shown={fmtPrice(h.price)} how={() => historyHow(book, h, 'price')} /></td>
                    <td className="num"><DerivedOr name="Fair value held" value={h.fairValue} shown={fmtUsd(h.fairValue)} how={() => historyHow(book, h, 'fairValue')} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Section>
      <Section title="Concentration in each fund" aside="fair value over the fund's live book">
        {book.concentration.length ? book.concentration.map((c) => (
          <div key={c.fundId} className="x-barrow">
            <span><RecordLink path={recordPath.fund(c.fundId)}>{c.fundName}</RecordLink></span>
            <ShareBar pct={c.sharePct != null ? c.sharePct * 5 : null} warn={(c.sharePct ?? 0) >= 10} />
            <span className="x-barval"><DerivedOr name="Fair value in the fund" value={c.fairValue} shown={fmtUsd(c.fairValue)} how={() => concentrationHow(book, c.fundId)} /></span>
            <span className="x-barval"><DerivedOr name="Share of fund" value={c.sharePct} shown={fmtPct(c.sharePct, 1)} how={() => concentrationHow(book, c.fundId)} /></span>
          </div>
        )) : <p className="acct-muted">No fund holds a valued position in it.</p>}
        <p className="x-note">The bar runs to 20% of the fund; a share at or above 10% is marked.</p>
      </Section>
    </div>
  );
}

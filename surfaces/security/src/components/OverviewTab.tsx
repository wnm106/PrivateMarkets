'use client';

import type { AssetClass, Flag, SecurityBook } from '../lib/data';
import { ATTR } from '../lib/data';
import { onIssuer, onStatement, recordPath } from '../lib/binds';
import { adjustedNavHow, countHow, calledHow, commitmentHow, distributedHow, historyHow, multipleHow, netChangeHow, returnHow, totalUnrealizedHow, unfundedHow } from '../lib/how';
import { fmtDay, fmtMoney, fmtPct, fmtQuarter, fmtRate, fmtUsd, fmtX, words } from '../lib/format';
import { BoundOr, DerivedOr, RecordLink } from './common';
import { Col, Flags, Line, Section } from './ui';
import { LineChart } from './charts';
import { Total } from './parts';

/** The security at a glance: flags, what is held and what it has returned, value over time, who stands behind it. */
export function OverviewTab({ book, assetClass, flags }: { book: SecurityBook; assetClass: AssetClass; flags: Flag[] }) {
  const t = book.totals;
  const m = book.returns.total;
  const f = book.fund;
  const history = book.history;
  const labels = history.map((h) => (h.date === book.asOfDate ? 'As Of' : fmtQuarter(h.date)));
  return (
    <div className="x-panel">
      <Flags flags={flags} title="What to look at first" />
      <Section title="At a glance" aside={`as of ${fmtDay(book.asOfDate)}`}>
        <div className="acct-split-3">
          {f ? (
            <>
              <Col title="Our interest">
                <Line label="NAV carried to today"><DerivedOr name="NAV carried to the As Of date" value={f.adjustedNav} shown={fmtMoney(f.adjustedNav)} how={() => adjustedNavHow(book, f)} /></Line>
                <Line label="Commitment"><DerivedOr name="Commitment" value={f.commitment} shown={fmtMoney(f.commitment)} how={() => commitmentHow(book, f)} /></Line>
                <Line label="Called"><DerivedOr name="Capital called" value={f.called} shown={fmtMoney(f.called)} how={() => calledHow(book, f)} /></Line>
                <Line label="Unfunded"><DerivedOr name="Unfunded commitment" value={f.unfunded} shown={fmtMoney(f.unfunded)} how={() => unfundedHow(book, f)} /></Line>
                <Line label="Distributed"><DerivedOr name="Distributions received" value={f.distributed} shown={fmtMoney(f.distributed)} how={() => distributedHow(book, f)} /></Line>
              </Col>
              <Col title="Latest statement" aside={f.latest ? fmtDay(f.latest.periodEnd) : undefined}>
                {f.latest ? (
                  <>
                    <Line label="Ending NAV"><BoundOr bind={onStatement(f.latest, 'ending')} value={f.latest.ending} shown={fmtMoney(f.latest.ending)} /></Line>
                    <Line label="Earned in the period"><DerivedOr name="What the period earned" value={f.latest.netChange} shown={fmtMoney(f.latest.netChange)} how={() => netChangeHow(f.latest!)} /></Line>
                    <Line label="Whole fund NAV"><BoundOr bind={onStatement(f.latest, 'fundNav')} value={f.latest.fundNav} shown={fmtUsd(f.latest.fundNav)} /></Line>
                    <Line label="Manager's net IRR"><BoundOr bind={onStatement(f.latest, 'gpIrr')} value={f.latest.gpIrr} shown={fmtPct(f.latest.gpIrr, 1)} /></Line>
                    <Line label="Manager's net TVPI"><BoundOr bind={onStatement(f.latest, 'gpTvpi')} value={f.latest.gpTvpi} shown={fmtX(f.latest.gpTvpi)} /></Line>
                  </>
                ) : <p className="acct-muted">No statement on or before the As Of date.</p>}
              </Col>
              <Col title="Returns">
                <Line label="DPI"><DerivedOr name="DPI" value={f.dpi} shown={fmtX(f.dpi)} how={() => multipleHow(book, f, 'dpi')} /></Line>
                <Line label="RVPI"><DerivedOr name="RVPI" value={f.rvpi} shown={fmtX(f.rvpi)} how={() => multipleHow(book, f, 'rvpi')} /></Line>
                <Line label="TVPI" tone="strong"><DerivedOr name="TVPI" value={f.tvpi} shown={fmtX(f.tvpi)} how={() => multipleHow(book, f, 'tvpi')} /></Line>
              </Col>
            </>
          ) : (
            <>
              <Col title="Held across funds">
                <Line label="Fair value"><Total book={book} field="fairValue" /></Line>
                <Line label="Cost"><Total book={book} field="cost" /></Line>
                <Line label="Unrealized gain"><DerivedOr name="Unrealized gain" value={t.cost ? t.unrealized : null} shown={fmtMoney(t.unrealized)} how={() => totalUnrealizedHow(book)} /></Line>
                {assetClass === 'EQUITY'
                  ? <Line label="Shares"><Total book={book} field="shares" /></Line>
                  : <Line label="Funded par"><Total book={book} field="par" /></Line>}
                {t.unfunded > 0 && <Line label="Unfunded" tone="warn"><Total book={book} field="unfunded" /></Line>}
              </Col>
              <Col title="Returns across funds">
                <Line label="IRR"><DerivedOr name="IRR across funds" value={m.irr} shown={fmtRate(m.irr)} how={() => returnHow(book, m, 'irr', null, 'every fund')} /></Line>
                <Line label="MOIC"><DerivedOr name="MOIC across funds" value={m.moic} shown={fmtX(m.moic)} how={() => returnHow(book, m, 'moic', null, 'every fund')} /></Line>
                <Line label="Gain"><DerivedOr name="Gain across funds" value={m.paidIn ? m.gain : null} shown={fmtMoney(m.gain)} how={() => returnHow(book, m, 'gain', null, 'every fund')} /></Line>
              </Col>
              <Col title="Income">
                <Line label="Income received"><Total book={book} field="income" /></Line>
                <Line label="Cash flows on file"><DerivedOr name="Cash flows on file" value={book.cashFlows.length} shown={String(book.cashFlows.length)} how={() => ({ title: 'Cash flows on file', value: String(book.cashFlows.length), formula: 'Cash flow records on the positions in this security, dated on or before the As Of date.' })} /></Line>
              </Col>
            </>
          )}
        </div>
      </Section>
      <Section title={f ? 'NAV over time' : 'Value held over time'} aside="quarter ends and the As Of date">
        {f ? (
          <LineChart
            label="Our ending NAV on each statement"
            labels={[...f.statements].reverse().map((s) => fmtQuarter(s.periodEnd))}
            series={[{ name: 'Ending NAV', color: 1, values: [...f.statements].reverse().map((s) => s.ending) }]}
            fmt={fmtUsd}
          />
        ) : (
          <LineChart
            label="Fair value and funded par held, every fund"
            labels={labels}
            series={[
              { name: 'Fair value', color: 1, values: history.map((h) => h.fairValue) },
              ...(assetClass === 'EQUITY' ? [] : [{ name: 'Funded par', color: 2 as const, values: history.map((h) => h.par) }]),
            ]}
            fmt={fmtUsd}
          />
        )}
        {!f && history.length > 0 && (
          <p className="x-note">
            Latest: fair value <DerivedOr name="Fair value held at the As Of date" value={history[history.length - 1].fairValue} shown={fmtUsd(history[history.length - 1].fairValue)} how={() => historyHow(book, history[history.length - 1], 'fairValue')} />. Positions has each date.
          </p>
        )}
      </Section>
      <Section title={assetClass === 'FUND' ? 'Manager and fund' : assetClass === 'EQUITY' ? 'Company' : 'Issuer and deal'}>
        <div className="acct-split-2">
          <Col title={assetClass === 'FUND' ? 'Manager' : 'Issuer'}>
            {book.issuer ? (
              <>
                <Line label="Name"><RecordLink path={recordPath.issuer(book.issuer.id)}>{book.issuer.name}</RecordLink></Line>
                <Line label="Sector"><BoundOr bind={onIssuer(book.issuer, ATTR.issuer.sector, 'Sector')} value={book.issuer.sector} shown={words(book.issuer.sector)} /></Line>
                <Line label="Country"><BoundOr bind={onIssuer(book.issuer, ATTR.issuer.country, 'Country')} value={book.issuer.country} shown={book.issuer.country ?? '—'} /></Line>
                <Line label="Industry">{book.issuer.industry ? <span>{words(book.issuer.industry)}</span> : <span className="x-nil">—</span>}</Line>
              </>
            ) : <p className="acct-muted">No issuer is linked to this security.</p>}
          </Col>
          <Col title="Security">
            <Line label="Template">{book.security?.templateName ?? <span className="x-nil">—</span>}</Line>
            <Line label="Currency">{book.security?.currency ?? <span className="x-nil">—</span>}</Line>
            {book.deal && <Line label="Deal"><RecordLink path={recordPath.deal(book.deal.id)}>{book.deal.name}</RecordLink></Line>}
            {book.tranche && <Line label="Tranche"><RecordLink path={recordPath.tranche(book.tranche.id)}>{book.tranche.name}</RecordLink></Line>}
            <Line label="Attributes on file"><DerivedOr name="Attributes on file" value={book.attributes.length} shown={String(book.attributes.length)} how={() => countHow('Attributes on file', 'Attributes with a value on the security record at the As Of date. Terms lists each one.', String(book.attributes.length), book.attributes.map((a) => ({ label: a.name, value: a.value })))} /></Line>
          </Col>
        </div>
      </Section>
    </div>
  );
}

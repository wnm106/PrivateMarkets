'use client';

import { Fragment, useState } from 'react';
import { ATTR } from '../lib/data';
import { fmtDay, fmtRange, fmtRate, fmtUsd, words } from '../lib/format';
import { onStatement } from '../lib/how';
import type { InvestorStory } from '../lib/stories';
import type { Ctx } from '../lib/view';
import { BoundOr, Empty, RecordLink } from './common';
import { Caret, Counted, Metric, Sum } from './cells';
import { Badge, Col, Section, Seg } from './ui';

/** Every investor, net, by fund; where one fund reads differently by investor; how fresh the statements are. */
export function InvestorsTab({ ctx, story, exclude, onExclude }: { ctx: Ctx; story: InvestorStory; exclude: boolean; onExclude: (on: boolean) => void }) {
  // Every investor starts collapsed; a caret opens one, Expand all opens them all.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  if (ctx.window.netExcluded) return <Empty>Net figures are left out under a deal or sector filter: capital accounts are held by fund.</Empty>;
  if (!story.rows.length) return <Empty>No capital account statement is held for these funds in this period.</Empty>;
  const rows = story.rows;
  const allOpen = rows.length > 0 && rows.every((r) => open.has(r.investor.key));
  const held = story.heldOut.length > 0;
  return (
    <div className="acct-tab">
      <div className="x-split-rail">
        <Section title="Investors and their funds" aside={<>{story.rows.length} investors · net, from LP capital statements</>}>
          <div className="x-toolbar">
            {held && (
              <>
                <Seg label="Funds" value={exclude ? 'ex' : 'all'} onChange={(k) => onExclude(k === 'ex')} options={[{ key: 'all', label: 'All funds' }, { key: 'ex', label: `Excluding ${story.heldOut.join(', ')}` }]} />
                <span className="acct-muted">{exclude ? 'Every figure here is measured again without the held-out family.' : 'Figures include the held-out family, marked Excluded where it would be left out.'}</span>
              </>
            )}
            <button type="button" className="acct-linkbtn" onClick={() => setOpen(allOpen ? new Set() : new Set(rows.map((r) => r.investor.key)))}>{allOpen ? 'Collapse all' : 'Expand all'}</button>
          </div>
          <div className="acct-tablewrap x-investors-wrap">
            <table className="acct-table x-table">
              <thead><tr><th>Investor and funds</th><th className="num">Commitment</th><th className="num">Contributed</th><th className="num">NAV</th><th className="num">Unfunded</th><th className="num">Net IRR range</th><th className="num">TVPI</th><th className="num">DPI</th><th>Statements</th></tr></thead>
              <tbody>
                {rows.map((row) => {
                  const isOpen = open.has(row.investor.key);
                  const name = row.investor.label;
                  return (
                    <Fragment key={row.investor.key}>
                      <tr className="x-parent">
                        <td>
                          <div className="x-namerow">
                            <Caret open={isOpen} onToggle={() => toggle(row.investor.key)} label={`the funds of ${name}`} />
                            <div className="x-namebox">
                              {row.investor.entityId ? <RecordLink path={`/investors/${row.investor.entityId}`}><b>{name}</b></RecordLink> : <b>{name}</b>}
                              <small>{row.type ? <BoundOr bind={row.investor.entityId ? { entityId: row.investor.entityId, entityName: name, domainCode: 'INVESTOR', code: ATTR.investorType, name: 'Investor type' } : null} value={row.type} shown={words(row.type)} /> : null}{row.type ? ' · ' : ''}{row.funds.length} fund{row.funds.length === 1 ? '' : 's'}</small>
                            </div>
                          </div>
                        </td>
                        <td className="num"><Sum name={`Commitment, ${name}`} value={row.commitment} formula="Commitment on the last statement on or before the period end, in each fund, added up." rows={row.funds.map((f) => ({ label: f.group.label, value: f.latest?.commitment }))} /></td>
                        <td className="num"><Sum name={`Contributed, ${name}`} value={row.contributed} formula="Contributed to date on the last statement in each fund, added up." rows={row.funds.map((f) => ({ label: f.group.label, value: f.latest?.contributedItd }))} /></td>
                        <td className="num"><Sum name={`NAV, ${name}`} value={row.nav} formula="Closing balance on the last statement in each fund, added up." rows={row.funds.map((f) => ({ label: f.group.label, value: f.latest?.closing }))} /></td>
                        <td className="num"><Sum name={`Unfunded, ${name}`} value={row.unfunded} formula="Unfunded on the last statement in each fund, added up." rows={row.funds.map((f) => ({ label: f.group.label, value: f.latest?.unfunded }))} /></td>
                        <td className="num">{row.range ? <Counted name={`Net IRR range, ${name}`} value={fmtRange(row.range)} formula={`The lowest and highest net IRR of ${name}'s funds${exclude && held ? ', the held-out family left out' : ''}. Not a pooled figure.`} rows={row.funds.map((f) => ({ label: f.group.label, value: fmtRate(f.group.net?.irr) }))} /> : <span className="x-nil">—</span>}</td>
                        <td className="num"><Metric ctx={ctx} group={row.investor} basis="net" k="moic" /></td>
                        <td className="num"><Metric ctx={ctx} group={row.investor} basis="net" k="dpi" /></td>
                        <td>{row.dates.length > 1 ? <Badge tone="warn">Mixed dates</Badge> : row.dates[0] ? fmtDay(row.dates[0]) : <span className="x-nil">—</span>}</td>
                      </tr>
                      {isOpen && row.funds.map((f) => {
                        const s = f.latest;
                        const out = row.heldOut.has(f.accountId);
                        return (
                          <tr key={f.accountId} className="x-child">
                            <td className="x-indent-1">{f.group.label}{out && <> <Badge tone="warn">Excluded</Badge></>}</td>
                            <td className="num">{s ? <BoundOr bind={onStatement(s, ATTR.commitment, 'Commitment') ?? null} value={s.commitment} shown={fmtUsd(s.commitment)} /> : <span className="x-nil">—</span>}</td>
                            <td className="num">{s ? <BoundOr bind={onStatement(s, ATTR.contributedItd, 'Contributed to date') ?? null} value={s.contributedItd} shown={fmtUsd(s.contributedItd)} /> : <span className="x-nil">—</span>}</td>
                            <td className="num">{s ? <BoundOr bind={onStatement(s, ATTR.closing, 'Closing balance') ?? null} value={s.closing} shown={fmtUsd(s.closing)} /> : <span className="x-nil">—</span>}</td>
                            <td className="num">{s ? <BoundOr bind={onStatement(s, ATTR.unfunded, 'Unfunded') ?? null} value={s.unfunded} shown={fmtUsd(s.unfunded)} /> : <span className="x-nil">—</span>}</td>
                            <td className="num"><Metric ctx={ctx} group={f.group} basis="net" k="irr" /></td>
                            <td className={`num${out ? ' acct-warn' : ''}`}><Metric ctx={ctx} group={f.group} basis="net" k="moic" /></td>
                            <td className="num"><Metric ctx={ctx} group={f.group} basis="net" k="dpi" /></td>
                            <td>{s ? <BoundOr bind={onStatement(s, ATTR.periodEnd, 'Period end') ?? null} value={s.periodEnd} shown={fmtDay(s.periodEnd)} /> : <span className="x-nil">—</span>}</td>
                          </tr>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="acct-muted">Rollups show the range of fund-level net IRRs rather than a pooled figure. TVPI and DPI pool the investor's accounts{exclude && held ? ', without the held-out family' : ''}.</p>
        </Section>

        <div className="x-rail">
          <Section title="Same fund, different net">
            <p className="acct-muted">Net IRR by investor in each vehicle. The spread is what LPs will ask about.</p>
            {story.sameFund.length ? story.sameFund.slice(0, 4).map((f) => (
              <Col key={f.fundId} title={f.name}>
                {f.tiers.map((t) => (
                  <div key={t.irr} className="acct-line">
                    <span>{t.investors.slice(0, 3).join(' · ')}{t.investors.length > 3 ? ` +${t.investors.length - 3} more` : ''}</span>
                    <span className="acct-line-value"><Counted name={`Net IRR, ${f.name}, ${t.investors.join(', ')}`} value={fmtRate(t.irr)} formula="The net IRR of each listed investor's capital account in this vehicle, pooled from its statements; investors within 0.1% share a line." /></span>
                  </div>
                ))}
              </Col>
            )) : <p className="acct-muted">Every vehicle reads the same net for each of its investors.</p>}
            <p className="acct-muted">Why an investor differs (fee class, timing of its calls) is not recorded.</p>
          </Section>
          <Section title="Statement freshness">
            {story.freshness.map((f) => (
              <div key={f.date ?? 'none'} className="acct-line">
                <span>{f.families.join(', ')}</span>
                <span className="acct-line-value">{f.date ? fmtDay(f.date) : <span className="acct-warn">None loaded</span>}</span>
              </div>
            ))}
          </Section>
        </div>
      </div>
    </div>
  );
}

import type { PackReview, PackStatus, RecBind, RecCheck } from '../lib/types';
import { millions, signedMillions } from '../lib/format';
import { RecBit, RecCell, RecDerived, joinSources } from './RecInspect';

const STATUS_TONE: Record<PackStatus, string> = {
  Ties: 'ok', Breaks: 'breach', Open: 'near', Partial: 'near', 'Not on file': 'blocked', 'Not expected': 'na',
};

const pct = (value: number | null | undefined, digits = 1) => (value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`);
const rate = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? '—' : value.toFixed(4));

/** A check's two figures, as dollars, a count or a percentage, by what the check compares. */
function checkFigure(check: RecCheck, value: number | null): string {
  if (value == null) return '—';
  if (/^(pcapOwnership|valuationCoverage|thirdParty|fxHedge)$/.test(check.id)) return pct(value, 2);
  if (Math.abs(value) < 1000 && Number.isInteger(value)) return String(value);
  return millions(value);
}

/** A total of a field no record carries is not on file, not zero. */
function filedMillions(value: number, sources: RecBind[] | undefined): string {
  return sources && sources.length ? millions(value) : '—';
}

/**
 * One side of a pack check. It opens its own sources, else the check's other sources (a count of
 * records that tie lists only those off, so a full count has none of its own). A side with none
 * at all, such as the 100% the ownership must add to, opens how the check is worked out.
 */
function CheckFig({ check, side }: { check: RecCheck; side: 'a' | 'b' }) {
  const text = checkFigure(check, side === 'a' ? check.a : check.b);
  const own = side === 'a' ? check.aSources : check.bSources;
  const sources = own.length ? own : joinSources(check.aSources, check.bSources);
  if (sources.length) return <Fig text={text} sources={sources} />;
  const counts = Math.abs(check.b ?? 0) < 1000 && Number.isInteger(check.b ?? 0) && Number.isInteger(check.a ?? 0) && !/^(pcapOwnership|valuationCoverage|thirdParty|fxHedge)$/.test(check.id);
  return (
    <td className="num">
      <RecDerived
        name={`${check.label}: ${side === 'a' ? 'figure' : 'compared with'}`}
        how={() => ({
          title: check.label,
          value: text,
          formula: `${side === 'a' ? "The pack's figure" : "What the pack's figure must equal"}, from the ${check.compared.toLowerCase()}.${counts ? ' The figure counts the records that pass; the one compared with counts the records checked.' : ''} ${check.result === 'Ties' ? 'The two agree, so the check ties.' : check.result === 'Break' ? 'The two differ, so the check breaks.' : 'One side is not on file.'}`,
          rows: [
            { label: 'Figure', value: checkFigure(check, check.a) },
            { label: 'Compared with', value: checkFigure(check, check.b) },
            { label: 'Result', value: check.result },
          ],
        })}
      >
        {text}
      </RecDerived>
    </td>
  );
}

/** One figure in a cell that opens where it comes from, or the figures it is worked from. */
function Fig({ text, sources }: { text: string; sources?: RecBind[] }) {
  return <RecCell className="num" sources={sources} display={text}>{text}</RecCell>;
}

/** The administrator's NAV pack, part by part: what is on file, what it is checked against, and where each part stands. */
export function NavPackTab({ pack, checks }: { pack: PackReview; checks: RecCheck[] }) {
  const byId = new Map(checks.map((check) => [check.id, check]));
  const expected = pack.components.filter((part) => part.expected);
  const onFile = expected.filter((part) => part.onFile).length;
  const bridge = pack.bridge;
  const bridgeWorked = joinSources(bridge.openingSources, ...bridge.steps.map((step) => step.sources));
  const capital = pack.capitalAccounts;
  return (
    <>
      <section className="da-sec">
        <div className="da-sechead">
          <h2>NAV pack</h2>
          <p>{onFile} of {expected.length} parts this fund's pack should hold are on file. Each part is checked against the statements and the others; a required part that is missing or breaks blocks certification.</p>
        </div>
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead><tr><th>Part</th><th>Status</th><th>On file</th><th className="num">Checks</th><th>Owner</th></tr></thead>
            <tbody>
              {pack.components.map((part) => {
                const mine = part.checks.map((id) => byId.get(id)).filter((check): check is RecCheck => Boolean(check));
                const ties = mine.filter((check) => check.result === 'Ties').length;
                const behind = joinSources(...mine.flatMap((check) => [check.aSources, check.bSources])).slice(0, 60);
                const tally = mine.length ? `${ties} of ${mine.length} tie` : '—';
                return (
                  <tr key={part.key} className={part.status === 'Breaks' ? 'flag' : ''}>
                    <td><b>{part.label}</b>{part.required && <span className="da-st bind da-gap">Required</span>}<small>{part.covers}</small></td>
                    <RecCell sources={behind} display={part.status}><span className={`da-st ${STATUS_TONE[part.status]}`}>{part.status}</span></RecCell>
                    <RecCell sources={behind} display={part.detail}>{part.detail}</RecCell>
                    <RecCell className="num" sources={behind} display={tally}>{tally}</RecCell>
                    <td>{part.owner}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="da-sec">
        <div className="da-sechead"><h2>NAV bridge</h2><p>Opening NAV to closing NAV, movement by movement, from the statements. $M.</p></div>
        <div className="da-gridwrap">
          <table className="da-grid da-roll">
            <tbody>
              <tr><td>Opening NAV</td><Fig text={millions(bridge.opening)} sources={bridge.openingSources} /></tr>
              {bridge.steps.map((step) => <tr key={step.key} className="indent"><td>{step.label}</td><Fig text={signedMillions(step.amount)} sources={step.sources} /></tr>)}
              <tr className="total"><td>Closing NAV, bridged</td><Fig text={millions(bridge.closing)} sources={bridgeWorked} /></tr>
              <tr><td>Closing NAV, reported</td><Fig text={millions(bridge.reported)} sources={bridge.reportedSources} /></tr>
              <tr className={bridge.difference != null && Math.abs(bridge.difference) >= 5000 ? 'flag' : ''}><td>Difference</td><Fig text={signedMillions(bridge.difference)} sources={joinSources(bridgeWorked, bridge.reportedSources)} /></tr>
            </tbody>
          </table>
        </div>
      </section>

      {capital && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Capital accounts</h2><p>{capital.investors} investors. Each account should roll from opening to closing, and together they should equal NAV. $M.</p></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead><tr><th>Investor</th><th className="num">Opening</th><th className="num">Contrib.</th><th className="num">Distrib.</th><th className="num">P&amp;L</th><th className="num">Carry</th><th className="num">Closing</th><th className="num">Off by</th><th className="num">Commitment</th><th className="num">Unfunded</th><th className="num">Own.</th><th className="num">Fee</th><th className="num">Fee recalc.</th></tr></thead>
              <tbody>
                {capital.rows.slice(0, 50).map((row) => {
                  const s = row.sources || {};
                  return (
                    <tr key={row.id} className={row.difference != null && Math.abs(row.difference) >= 5 ? 'flag' : ''}>
                      <RecCell sources={s.name} display={row.name}>{row.name}{row.isGp && <span className="da-st na da-gap">GP</span>}</RecCell>
                      <Fig text={millions(row.opening)} sources={s.opening} /><Fig text={millions(row.contributions)} sources={s.contributions} /><Fig text={millions(row.distributions)} sources={s.distributions} />
                      <Fig text={signedMillions(row.pnl)} sources={s.pnl} /><Fig text={signedMillions(row.carry)} sources={s.carry} /><Fig text={millions(row.closing)} sources={s.closing} />
                      <Fig text={signedMillions(row.difference)} sources={s.difference} /><Fig text={millions(row.commitment)} sources={s.commitment} /><Fig text={millions(row.unfunded)} sources={s.unfunded} />
                      <Fig text={pct(row.ownershipPct, 2)} sources={s.ownershipPct} /><Fig text={millions(row.feeCharged, 3)} sources={s.feeCharged} /><Fig text={millions(row.feeRecalculated, 3)} sources={s.feeRecalculated} />
                    </tr>
                  );
                })}
                <tr className="total">
                  <td>Total</td>
                  <Fig text={millions(capital.totals.opening)} sources={capital.totalSources?.opening} /><Fig text={millions(capital.totals.contributions)} sources={capital.totalSources?.contributions} />
                  <Fig text={millions(capital.totals.distributions)} sources={capital.totalSources?.distributions} /><Fig text={signedMillions(capital.totals.pnl)} sources={capital.totalSources?.pnl} />
                  <Fig text={signedMillions(capital.totals.carry)} sources={capital.totalSources?.carry} /><Fig text={millions(capital.totals.closing)} sources={capital.totalSources?.closing} />
                  <td /><td /><td /><Fig text={pct(capital.totals.ownershipPct, 2)} sources={capital.totalSources?.ownershipPct} /><td /><td />
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="da-sec">
        <div className="da-sechead">
          <h2>Management fee</h2>
          <p>Charged on {pack.fees.allocation}.{pack.fees.stepDown ? ' The fee steps down in this period, so each part is charged at its own rate for its days.' : ''}{pack.fees.charged != null ? <> <RecBit sources={pack.fees.chargedSources} display={`${millions(pack.fees.charged, 3)}M`}>{millions(pack.fees.charged, 3)}M</RecBit> charged to investors.</> : ''}</p>
        </div>
        <div className="da-gridwrap">
          <table className="da-grid">
            <thead><tr><th>From</th><th>To</th><th className="num">Share of a year</th><th className="num">Rate</th><th>Basis</th><th className="num">Base, $M</th></tr></thead>
            <tbody>{pack.fees.segments.map((segment) => {
              const basis = segment.basis.replace(/_/g, ' ').toLowerCase();
              return (
                <tr key={segment.from}>
                  <RecCell sources={pack.fees.sources} display={segment.from}>{segment.from}</RecCell>
                  <RecCell sources={pack.fees.sources} display={segment.to}>{segment.to}</RecCell>
                  <Fig text={segment.share.toFixed(3)} sources={pack.fees.sources} />
                  <Fig text={pct(segment.ratePct, 2)} sources={pack.fees.sources} />
                  <RecCell sources={pack.fees.sources} display={basis}>{basis}</RecCell>
                  <Fig text={millions(segment.base)} sources={pack.fees.sources} />
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      </section>

      {pack.waterfall && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Waterfall</h2><p>{pack.waterfall.basis === 'WATERFALL' ? 'Hypothetical liquidation' : 'Incentive fee on income'}, tier by tier. The GP's tiers add up to the carry recalculated. $M.</p></div>
          <div className="da-gridwrap">
            <table className="da-grid da-roll">
              <thead><tr><th>Tier</th><th className="num">Amount</th><th className="num">To limited partners</th><th className="num">To the GP</th></tr></thead>
              <tbody>
                {pack.waterfall.tiers.map((tier) => (
                  <tr key={tier.key}>
                    <td>{tier.label}</td>
                    <Fig text={millions(tier.total)} sources={pack.waterfall!.sources} /><Fig text={millions(tier.lp)} sources={pack.waterfall!.sources} /><Fig text={millions(tier.gp)} sources={pack.waterfall!.sources} />
                  </tr>
                ))}
                <tr className="total"><td>GP carry</td><td /><td /><Fig text={millions(pack.waterfall.carry)} sources={pack.waterfall.sources} /></tr>
                {pack.waterfall.gpCarryOnFile != null && <tr><td>In the GP's capital account</td><td /><td /><Fig text={millions(pack.waterfall.gpCarryOnFile)} sources={pack.waterfall.gpCarrySources} /></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {pack.valuation && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Valuation support</h2><p>{pct(pack.valuation.coveragePct)} of {millions(pack.valuation.total)}M at fair value has support dated in the period ({pack.valuation.requiredPct}% required){pack.valuation.thirdPartyPct != null ? `; ${pct(pack.valuation.thirdPartyPct)} has a third-party valuation` : ''}.</p></div>
          {(pack.valuation.outside.length > 0 || pack.valuation.unsupported.length > 0) && (
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead><tr><th>Position</th><th className="num">Mark, $M</th><th>Support</th></tr></thead>
                <tbody>
                  {pack.valuation.outside.slice(0, 25).map((row) => {
                    const support = `Outside: ${row.low != null && row.high != null ? `${millions(row.low)} to ${millions(row.high)}` : millions(row.concluded)} (${(row.source || 'support').replace(/_/g, ' ').toLowerCase()})`;
                    return (
                      <tr key={`o-${row.id}`} className="flag">
                        <RecCell sources={row.sources} display={row.name}>{row.name}</RecCell>
                        <Fig text={millions(row.fairValue)} sources={row.sources} />
                        <RecCell sources={row.supportSources} display={support}>{support}</RecCell>
                      </tr>
                    );
                  })}
                  {pack.valuation.unsupported.slice(0, 25).map((row) => (
                    <tr key={`u-${row.id}`}>
                      <RecCell sources={row.sources} display={row.name}>{row.name}</RecCell>
                      <Fig text={millions(row.fairValue)} sources={row.sources} />
                      <td>None dated in the period</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {(pack.capitalActivity || pack.commitments) && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Calls, distributions and commitments</h2><p>$M.</p></div>
          <div className="da-gridwrap">
            <table className="da-grid da-roll">
              <tbody>
                {pack.capitalActivity && <>
                  <tr><td>Called in the period</td><Fig text={millions(pack.capitalActivity.calledInPeriod)} sources={pack.capitalActivity.sources?.calledInPeriod} /></tr>
                  <tr className="indent"><td>Received</td><Fig text={millions(pack.capitalActivity.receivedInPeriod)} sources={pack.capitalActivity.sources?.receivedInPeriod} /></tr>
                  <tr className="indent"><td>Calls not yet received</td><Fig text={millions(pack.capitalActivity.callsOutstanding)} sources={pack.capitalActivity.sources?.callsOutstanding} /></tr>
                  <tr><td>Distributed in the period</td><Fig text={millions(pack.capitalActivity.distributionsInPeriod)} sources={pack.capitalActivity.sources?.distributionsInPeriod} /></tr>
                  <tr className="indent"><td>Paid</td><Fig text={millions(pack.capitalActivity.paidInPeriod)} sources={pack.capitalActivity.sources?.paidInPeriod} /></tr>
                  <tr className="indent"><td>Declared, not yet paid</td><Fig text={millions(pack.capitalActivity.distributionsPayable)} sources={pack.capitalActivity.sources?.distributionsPayable} /></tr>
                </>}
                {pack.commitments && <>
                  <tr><td>Committed ({pack.commitments.investors} investors)</td><Fig text={millions(pack.commitments.committed)} sources={pack.commitments.sources?.committed} /></tr>
                  <tr className="indent"><td>Contributed to date</td><Fig text={filedMillions(pack.commitments.contributed, pack.commitments.sources?.contributed)} sources={pack.commitments.sources?.contributed} /></tr>
                  <tr className="indent"><td>Unfunded</td><Fig text={filedMillions(pack.commitments.unfunded, pack.commitments.sources?.unfunded)} sources={pack.commitments.sources?.unfunded} /></tr>
                  <tr className="indent"><td>Calls still to come</td><RecCell
                    className="num"
                    sources={pack.commitments.sources?.pendingCalls}
                    display={millions(pack.commitments.pendingCalls)}
                    how={() => ({ title: 'Calls still to come', value: millions(pack.commitments!.pendingCalls), formula: 'Capital calls noticed for the period and not yet received. No call notice on file is outstanding, so it is zero.' })}
                  >{millions(pack.commitments.pendingCalls)}</RecCell></tr>
                </>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {pack.fx && (
        <section className="da-sec">
          <div className="da-sechead"><h2>FX translation</h2><p>Into {pack.fx.base}. Rates are units of {pack.fx.base} for one unit of the currency.{pack.fx.heldWithoutRate.length ? ` Held with no rate in the pack: ${pack.fx.heldWithoutRate.join(', ')}.` : ''}</p></div>
          {pack.fx.currencies.length > 0 && (
            <div className="da-gridwrap">
              <table className="da-grid">
                <thead><tr><th>Currency</th><th className="num">Applied</th><th className="num">Market</th><th className="num">Off by</th><th className="num">Exposure, $M</th><th className="num">Realized FX</th><th className="num">Unrealized FX</th><th className="num">Hedged</th><th className="num">Hedge value</th></tr></thead>
                <tbody>{pack.fx.currencies.map((row) => {
                  const s = row.sources || {};
                  return (
                    <tr key={row.currency}>
                      <RecCell sources={s.currency} display={row.currency}>{row.currency}</RecCell>
                      <Fig text={rate(row.applied)} sources={s.applied} /><Fig text={rate(row.market)} sources={s.market} /><Fig text={pct(row.differencePct, 2)} sources={s.differencePct} />
                      <Fig text={millions(row.exposureBase)} sources={s.exposureBase} /><Fig text={signedMillions(row.realized)} sources={s.realized} /><Fig text={signedMillions(row.unrealized)} sources={s.unrealized} />
                      <Fig text={pct(row.hedgedPct)} sources={s.hedgedPct} /><Fig text={signedMillions(row.hedgeMtm)} sources={s.hedgeMtm} />
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {pack.checks.length > 0 && (
        <section className="da-sec">
          <div className="da-sechead"><h2>Pack checks</h2><p>The checks the pack adds to the reconciliation.</p></div>
          <div className="da-gridwrap">
            <table className="da-grid">
              <thead><tr><th>Check</th><th className="num">Figure</th><th className="num">Compared with</th><th>Result</th></tr></thead>
              <tbody>{pack.checks.map((check) => {
                const both = joinSources(check.aSources, check.bSources);
                return (
                  <tr key={check.id} className={check.result === 'Break' ? 'flag' : ''}>
                    <RecCell sources={both} display={check.label}>{check.label}</RecCell>
                    <CheckFig check={check} side="a" />
                    <CheckFig check={check} side="b" />
                    <RecCell sources={both} display={check.result}><span className={`da-st ${check.result === 'Ties' ? 'ok' : check.result === 'Break' ? 'breach' : 'near'}`}>{check.result}</span></RecCell>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}

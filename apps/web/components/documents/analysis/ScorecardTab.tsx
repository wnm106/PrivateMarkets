'use client';

import { useState } from 'react';
import type { DocumentAnalysisView } from '@tapestrai/graphql/src/lib/document-analysis-store';
import { usdWords, type CriterionScore, type Scorecard } from '@tapestrai/graphql/src/lib/document-analysis';
import { Derived, type Derivation } from '@/components/detail/DerivedValue';
import { graphqlMutation } from '@/lib/graphql';
import { shortDate, type DocumentRow } from '@/components/documents/shared';
import { DriftBadge, multipleWords, pts, scoreDerivation, signed } from './analysis-shared';

const ANALYZE = `mutation($documentId: ID!) { analyzeDocument(documentId: $documentId) { extraction errors { message } } }`;

export const TIER_WORDS: Record<string, string> = { STRONG: 'Strong', MARKET: 'Market', WEAK: 'Weak', ABSENT: 'Absent' };

const EBITDA_SOURCE: Record<string, string> = {
  FINANCIALS: 'Borrower\'s LTM', AGREEMENT: 'Stated at closing', IMPLIED: 'Implied by grower baskets', NONE: 'None',
};

/** The reading on file and the latest one asked for, in a sentence. */
function readingLine(view: DocumentAnalysisView): string {
  const parts: string[] = [];
  if (view.reading) {
    const bits = [
      view.reading.recordedAt ? `on ${shortDate(view.reading.recordedAt)}` : null,
      view.reading.model ? `by ${view.reading.model}` : null,
      view.reading.frameworkVersion ? `with framework version ${view.reading.frameworkVersion}` : null,
    ].filter(Boolean);
    parts.push(bits.length ? `Read ${bits.join(' ')}.` : 'Read.');
  } else {
    parts.push('Not analyzed yet.');
  }
  const latest = view.latest;
  if (latest?.status === 'QUEUED') parts.push('A new reading is queued.');
  if (latest?.status === 'RUNNING') parts.push('A new reading is under way; this page updates when it is done.');
  if (latest?.status === 'FAILED') parts.push(`The last reading failed${latest.message ? `: ${latest.message}` : '.'}`);
  return parts.join(' ');
}

function readingHow(view: DocumentAnalysisView): Derivation {
  const reading = view.reading;
  const latest = view.latest;
  return {
    title: 'Reading',
    formula: 'The reading on file at your Known date is what every figure here is worked out from. Analyze reads the document again; corrections by a person are kept with the reading.',
    rows: [
      { label: 'Read on', value: reading?.recordedAt ? shortDate(reading.recordedAt) : 'Not yet' },
      { label: 'Model', value: reading?.model || '–' },
      { label: 'Framework', value: view.framework ? `${view.framework.name} v${reading?.frameworkVersion ?? view.framework.version}` : 'None published' },
      { label: 'Playbook', value: view.playbook ? `${view.playbook.name} v${view.playbook.version}` : 'None published' },
      ...(reading?.message ? [{ label: 'Note', value: reading.message }] : []),
      ...(latest ? [{ label: 'Latest request', sub: shortDate(latest.requestedAt), value: `${latest.status.toLowerCase()}${latest.message ? `: ${latest.message}` : ''}` }] : []),
    ],
  };
}

function criterionPointsHow(view: DocumentAnalysisView, criterion: CriterionScore): Derivation {
  const share = view.playbook?.definition.settings.tierShares[criterion.tier];
  return {
    title: `${criterion.label}: points`,
    value: `${pts(criterion.points)} of ${pts(criterion.maxPoints)}`,
    formula: 'The criterion\'s points times the share of them its tier earns under the playbook. The rubric tries each tier\'s test in order; the first that passes is the tier.',
    rows: [
      { label: 'Tier', sub: criterion.tierLabel, value: TIER_WORDS[criterion.tier] ?? criterion.tier },
      { label: 'Tier share', value: share === undefined ? '–' : `${Math.round(share * 100)}%` },
      { label: 'Points available', value: pts(criterion.maxPoints) },
      ...criterion.reasons.map((reason, index) => ({ label: index === 0 ? 'Why' : '', value: reason })),
    ],
  };
}

function tierHow(criterion: CriterionScore): Derivation {
  return {
    title: `${criterion.label}: tier`,
    value: TIER_WORDS[criterion.tier] ?? criterion.tier,
    formula: 'Each tier\'s test, tried in order, and whether it passed. The first test that passes is the tier; with none, the last tier is what is left. Absent means none of its fields was found.',
    rows: criterion.reasons.length ? criterion.reasons.map((reason, index) => ({ label: `Test ${index + 1}`, value: reason })) : [{ label: 'Why', value: criterion.tierLabel }],
  };
}

function houseHow(view: DocumentAnalysisView, criterion: CriterionScore): Derivation {
  const share = criterion.houseTier ? view.playbook?.definition.settings.tierShares[criterion.houseTier] : undefined;
  return {
    title: `${criterion.label}: house`,
    value: criterion.housePoints === null ? 'No target' : `${TIER_WORDS[criterion.houseTier ?? ''] ?? criterion.houseTier} (${pts(criterion.housePoints)})`,
    formula: 'The tier the house playbook expects for this criterion, and the points that tier earns.',
    rows: [
      { label: 'House tier', value: criterion.houseTier ? TIER_WORDS[criterion.houseTier] : 'No target in the playbook' },
      { label: 'Tier share', value: share === undefined ? '–' : `${Math.round(share * 100)}%` },
      { label: 'Points available', value: pts(criterion.maxPoints) },
      { label: 'House points', value: pts(criterion.housePoints) },
    ],
  };
}

function varianceHow(view: DocumentAnalysisView, criterion: CriterionScore): Derivation {
  const material = view.playbook?.definition.settings.materialShortfall;
  return {
    title: `${criterion.label}: variance`,
    value: criterion.variance === null ? '–' : `${signed(criterion.variance * 100)}%`,
    formula: '(deal points less house points) over the points available. Below zero is short of the house. A shortfall of at least the playbook\'s material share is a material drift.',
    rows: [
      { label: 'Deal points', value: pts(criterion.points) },
      { label: 'House points', value: pts(criterion.housePoints) },
      { label: 'Points available', value: pts(criterion.maxPoints) },
      { label: 'Material shortfall', value: material === undefined ? '–' : `${Math.round(material * 100)}% of its points` },
      { label: 'Material drift', value: criterion.materialDrift ? 'Yes' : 'No' },
    ],
  };
}

function leakageHow(card: Scorecard): Derivation {
  const leakage = card.leakage;
  return {
    title: 'Day-one leakage',
    value: leakage.unlimited ? 'Unlimited' : multipleWords(leakage.multiple),
    formula: 'The day-one capacity of the leakage baskets added up, over EBITDA, in turns. A basket that cannot be sized is left out, so the total is then a floor; an unlimited one makes the multiple unlimited.',
    rows: [
      ...leakage.lines.map((line) => ({ label: line.label, sub: line.how, value: line.unlimited ? 'Unlimited' : line.unknown ? 'Not sized' : usdWords(line.capacityUsd ?? 0) })),
      { label: 'Total', value: leakage.totalUsd === null ? '–' : usdWords(leakage.totalUsd) },
      { label: 'EBITDA', sub: leakage.ebitda.detail, value: leakage.ebitda.value === null ? 'None' : usdWords(leakage.ebitda.value) },
      { label: 'Multiple', value: leakage.unlimited ? 'Unlimited' : multipleWords(leakage.multiple) },
      { label: 'Band', value: leakage.band?.label ?? '–' },
    ],
  };
}

export function ScorecardTab({ view, loading, error, document, reload }: {
  view: DocumentAnalysisView | null;
  loading: boolean;
  error: string;
  document: DocumentRow;
  reload: () => unknown;
}) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');

  const analyze = async () => {
    setWorking(true);
    const { data, error: failed } = await graphqlMutation<{ analyzeDocument: { errors: Array<{ message: string }> } }>(ANALYZE, { documentId: document.id });
    setWorking(false);
    const message = failed?.message || data?.analyzeDocument.errors[0]?.message || '';
    setProblem(message);
    setNotice(message ? '' : 'Queued to be analyzed. The scorecard updates when the reading is done.');
    if (!message) await reload();
  };

  if (!view) {
    return (
      <div>
        {error && <div role="alert" className="dw-alert">{error}</div>}
        <div className="dw-empty">{loading || !error ? 'Reading the analysis…' : 'The analysis could not be read.'}</div>
      </div>
    );
  }

  const card = view.scorecard;
  const busy = view.latest?.status === 'QUEUED' || view.latest?.status === 'RUNNING';
  const pillarLabel = new Map((card?.pillars ?? []).map((pillar) => [pillar.code, pillar.label]));
  const bindingCaps = card?.caps.filter((cap) => cap.binding) ?? [];
  const drifts = card?.criteria.filter((criterion) => criterion.materialDrift) ?? [];
  const scored = card?.criteria.filter((criterion) => criterion.housePoints !== null) ?? [];

  return (
    <div className="da-an">
      {error && <div role="alert" className="dw-alert">{error}</div>}
      {problem && <div role="alert" className="dw-alert">{problem}</div>}
      {notice && <div role="status" className="dw-notice">{notice}</div>}

      <div className="dw-toolbar da-an-toolbar">
        <span className="da-an-reading">
          <Derived name="Reading" how={() => readingHow(view)}>{readingLine(view)}</Derived>
        </span>
        <button type="button" className="btn btn-primary" disabled={working || busy || document.status !== 'READY'} onClick={analyze}>
          {working ? 'Queuing…' : view.reading ? 'Analyze again' : 'Analyze'}
        </button>
        {document.status !== 'READY' && <span className="dw-meta">The document must finish being read before it can be analyzed.</span>}
      </div>

      {view.problems.length > 0 && (
        <div className="dw-warn" role="alert">
          The document cannot be scored until these are settled: {view.problems.join(' ')}
        </div>
      )}

      {!card ? (
        <div className="dw-empty">
          {view.problems.length ? 'Nothing is scored yet.' : 'This document has not been analyzed yet. Press Analyze to read it into the framework\'s fields and score it.'}
        </div>
      ) : (
        <>
          <div className="dw-meta da-an-basis">
            Scored on: {view.basis.label}
            {view.basis.kind === 'STATE' && view.basis.builtFrom.length > 0 ? `, built from ${view.basis.builtFrom.map((item) => item.title).join(', then ')}` : ''}.
            {view.framework ? ` Framework ${view.framework.name} v${view.framework.version}.` : ''}
            {view.playbook ? ` Playbook ${view.playbook.name} v${view.playbook.version}.` : ''}
          </div>

          <dl className="dw-facts da-an-facts">
            <div>
              <dt>Score (after caps)</dt>
              <dd><Derived name="Score" how={() => scoreDerivation(card)}>{pts(card.score)}</Derived> <small>/ {pts(card.maxScore)}</small></dd>
            </div>
            <div>
              <dt>Raw score</dt>
              <dd><Derived name="Raw score" how={() => ({
                title: 'Raw score', value: pts(card.rawScore),
                formula: 'Every criterion\'s points added up, before any hard cap.',
                rows: card.criteria.map((criterion) => ({ label: criterion.label, sub: TIER_WORDS[criterion.tier], value: pts(criterion.points), how: () => criterionPointsHow(view, criterion) })),
              })}>{pts(card.rawScore)}</Derived></dd>
            </div>
            <div>
              <dt>Binding cap</dt>
              <dd><Derived name="Binding cap" how={() => ({
                title: 'Hard caps', value: bindingCaps.length ? bindingCaps.map((cap) => cap.label).join(', ') : 'None',
                formula: 'A hard cap applies when its test passes and holds the score at or below its ceiling. The lowest that is below the raw score binds.',
                rows: card.caps.length
                  ? card.caps.flatMap((cap) => [
                    { label: cap.label, sub: cap.binding ? 'Binding' : 'Applies, not binding', value: `at most ${pts(cap.cap)}` },
                    ...cap.reasons.map((reason) => ({ label: '', value: reason })),
                  ])
                  : [{ label: 'Hard caps', value: 'None applies' }],
              })}>{bindingCaps.length ? bindingCaps.map((cap) => `${cap.label} (${pts(cap.cap)})`).join(', ') : 'None'}</Derived></dd>
            </div>
            <div>
              <dt>House score</dt>
              <dd><Derived name="House score" how={() => ({
                title: 'House score', value: pts(card.houseScore),
                formula: 'The points each criterion would earn at the tier the house playbook expects, added up over the criteria it sets a target for.',
                rows: scored.map((criterion) => ({ label: criterion.label, sub: TIER_WORDS[criterion.houseTier ?? ''], value: pts(criterion.housePoints) })),
              })}>{pts(card.houseScore)}</Derived></dd>
            </div>
            <div>
              <dt>Net variance</dt>
              <dd><Derived name="Net variance" how={() => ({
                title: 'Net variance', value: signed(card.netVariance),
                formula: 'Deal points less house points, added up over every criterion with a house target. Above zero beats the house.',
                rows: scored.map((criterion) => ({ label: criterion.label, value: signed(criterion.points - (criterion.housePoints ?? 0)) })),
              })}>{signed(card.netVariance)}</Derived></dd>
            </div>
            <div>
              <dt>Downside variance</dt>
              <dd>
                <Derived name="Downside variance" how={() => ({
                  title: 'Downside variance', value: `${pts(card.riskVariance)}${card.riskBand ? ` (${card.riskBand.label})` : ''}`,
                  formula: 'Only the shortfalls: house points less deal points where the deal is short, added up. It is read against the playbook\'s risk bands.',
                  rows: [
                    ...scored.filter((criterion) => (criterion.housePoints ?? 0) > criterion.points).map((criterion) => ({ label: criterion.label, value: pts((criterion.housePoints ?? 0) - criterion.points) })),
                    ...(view.playbook?.definition.settings.riskBands ?? []).map((band) => ({ label: `Band: ${band.label}`, value: band.max === null ? 'above the last' : `up to ${pts(band.max)}` })),
                  ],
                })}>{pts(card.riskVariance)}</Derived>
                {card.riskBand && <small> {card.riskBand.label}</small>}
              </dd>
            </div>
            <div>
              <dt>Material drifts</dt>
              <dd><Derived name="Material drifts" how={() => ({
                title: 'Material drifts', value: String(drifts.length),
                formula: `Criteria short of the house by at least ${Math.round((view.playbook?.definition.settings.materialShortfall ?? 0) * 100)}% of their points.`,
                rows: drifts.length ? drifts.map((criterion) => ({ label: criterion.label, sub: `${TIER_WORDS[criterion.tier]} against house ${TIER_WORDS[criterion.houseTier ?? '']}`, value: `${pts(criterion.points)} of ${pts(criterion.maxPoints)}; house ${pts(criterion.housePoints)}` })) : [{ label: 'None', value: 'No criterion is materially short' }],
              })}>{drifts.length}</Derived></dd>
            </div>
            <div>
              <dt>Day-one leakage</dt>
              <dd>
                <Derived name="Day-one leakage" how={() => leakageHow(card)}>{card.leakage.unlimited ? 'Unlimited' : multipleWords(card.leakage.multiple)}</Derived>
                {card.leakage.band && <small> {card.leakage.band.label}</small>}
                {card.leakage.incomplete && <small> (a floor: a basket is not sized)</small>}
              </dd>
            </div>
            <div>
              <dt>EBITDA</dt>
              <dd>
                <Derived name="EBITDA" how={() => ({
                  title: 'EBITDA', value: card.leakage.ebitda.value === null ? 'None' : usdWords(card.leakage.ebitda.value),
                  formula: 'The EBITDA baskets and leakage are sized on: the borrower\'s LTM EBITDA from its statements when there is one, else what the agreement states at closing, else what its grower baskets imply.',
                  rows: [{ label: 'Source', value: EBITDA_SOURCE[card.leakage.ebitda.source] ?? card.leakage.ebitda.source }, { label: 'Detail', value: card.leakage.ebitda.detail }],
                })}>{card.leakage.ebitda.value === null ? 'None' : usdWords(card.leakage.ebitda.value)}</Derived>
                <small> {EBITDA_SOURCE[card.leakage.ebitda.source] ?? card.leakage.ebitda.source}</small>
              </dd>
            </div>
            <div>
              <dt>Fields read</dt>
              <dd><Derived name="Fields read" how={() => ({
                title: 'Fields read', value: `${card.fieldsFound} of ${card.fieldsTotal}`,
                formula: 'Fields the document settles one way or the other (found, or no such provision), of all the framework\'s fields.',
              })}>{card.fieldsFound} <small>of {card.fieldsTotal}</small></Derived></dd>
            </div>
          </dl>

          <section className="dw-sec">
            <h3>Pillars</h3>
            <table className="dw-table">
              <thead><tr><th>Pillar</th><th>Points</th><th>House</th><th>Against the house</th></tr></thead>
              <tbody>
                {card.pillars.map((pillar) => {
                  const mine = card.criteria.filter((criterion) => criterion.pillar === pillar.code);
                  return (
                    <tr key={pillar.code}>
                      <td>{pillar.label}</td>
                      <td><Derived name={`${pillar.label} points`} how={() => ({
                        title: `${pillar.label}: points`, value: `${pts(pillar.points)} of ${pts(pillar.maxPoints)}`,
                        formula: 'The points its criteria earned, added up.',
                        rows: mine.map((criterion) => ({ label: criterion.label, sub: TIER_WORDS[criterion.tier], value: `${pts(criterion.points)} of ${pts(criterion.maxPoints)}`, how: () => criterionPointsHow(view, criterion) })),
                      })}>{pts(pillar.points)} / {pts(pillar.maxPoints)}</Derived></td>
                      <td><Derived name={`${pillar.label} house`} how={() => ({
                        title: `${pillar.label}: house`, value: pts(pillar.housePoints),
                        formula: 'The points its criteria would earn at the house playbook\'s tiers, added up.',
                        rows: mine.map((criterion) => ({ label: criterion.label, sub: TIER_WORDS[criterion.houseTier ?? ''] ?? 'No target', value: pts(criterion.housePoints) })),
                      })}>{pts(pillar.housePoints)}</Derived></td>
                      <td><Derived name={`${pillar.label} against the house`} how={() => ({
                        title: `${pillar.label}: against the house`, value: signed(pillar.points - pillar.housePoints),
                        formula: 'The pillar\'s points less its house points. Above zero beats the house.',
                        rows: [{ label: 'Points', value: pts(pillar.points) }, { label: 'House', value: pts(pillar.housePoints) }],
                      })}>{signed(pillar.points - pillar.housePoints)}</Derived></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>

          <section className="dw-sec">
            <h3>Criteria</h3>
            <div className="dw-meta da-an-lead">Right-click a tier for each test the rubric tried, and why it landed there.</div>
            <table className="dw-table">
              <thead><tr><th>Criterion</th><th>Pillar</th><th>Tier</th><th>Points</th><th>House</th><th>Variance</th></tr></thead>
              <tbody>
                {card.criteria.map((criterion) => (
                  <tr key={criterion.code}>
                    <td>{criterion.label}{criterion.materialDrift && <> <DriftBadge /></>}</td>
                    <td>{pillarLabel.get(criterion.pillar) ?? criterion.pillar}</td>
                    <td>
                      <Derived name={`${criterion.label} tier`} how={() => tierHow(criterion)}>{TIER_WORDS[criterion.tier] ?? criterion.tier}</Derived>
                      <div className="dw-meta">{criterion.tierLabel}</div>
                    </td>
                    <td className="dw-nowrap"><Derived name={`${criterion.label} points`} how={() => criterionPointsHow(view, criterion)}>{pts(criterion.points)} / {pts(criterion.maxPoints)}</Derived></td>
                    <td className="dw-nowrap"><Derived name={`${criterion.label} house`} how={() => houseHow(view, criterion)}>
                      {criterion.housePoints === null ? 'No target' : `${TIER_WORDS[criterion.houseTier ?? ''] ?? criterion.houseTier} (${pts(criterion.housePoints)})`}
                    </Derived></td>
                    <td className="dw-nowrap"><Derived name={`${criterion.label} variance`} how={() => varianceHow(view, criterion)}>
                      {criterion.variance === null ? '–' : `${signed(criterion.variance * 100)}%`}
                    </Derived></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="dw-sec">
            <h3>Day-one leakage</h3>
            <table className="dw-table">
              <thead><tr><th>Basket</th><th>Day-one capacity</th><th>How it is sized</th></tr></thead>
              <tbody>
                {card.leakage.lines.map((line) => {
                  const capacity = line.unlimited ? 'Unlimited' : line.unknown ? 'Not sized' : usdWords(line.capacityUsd ?? 0);
                  return (
                    <tr key={line.field}>
                      <td>{line.label}</td>
                      <td className="dw-nowrap"><Derived name={`${line.label} capacity`} how={() => ({
                        title: `${line.label}: day-one capacity`, value: capacity,
                        formula: 'What the basket allows on day one: its fixed amount, its share of EBITDA, or the two combined as the agreement says.',
                        rows: [{ label: 'How', value: line.how }, { label: 'EBITDA used', sub: card.leakage.ebitda.detail, value: card.leakage.ebitda.value === null ? 'None' : usdWords(card.leakage.ebitda.value) }],
                      })}>{capacity}</Derived></td>
                      <td>{line.how}</td>
                    </tr>
                  );
                })}
                <tr>
                  <td><b>Total</b></td>
                  <td className="dw-nowrap"><Derived name="Leakage total" how={() => leakageHow(card)}>
                    <b>{card.leakage.totalUsd === null ? '–' : usdWords(card.leakage.totalUsd)}</b>
                  </Derived></td>
                  <td>
                    <Derived name="Day-one leakage" how={() => leakageHow(card)}>{card.leakage.unlimited ? 'Unlimited' : `${multipleWords(card.leakage.multiple)} EBITDA`}</Derived>
                    {card.leakage.band ? ` · ${card.leakage.band.label}` : ''}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}

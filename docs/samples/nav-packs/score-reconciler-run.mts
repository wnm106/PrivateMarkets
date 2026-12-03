/**
 * Scores Reconciler runs on the planted-error packs against the reconciliation
 * standard. See docs/RECONCILIATION_STANDARD.md "Measuring the agent".
 *
 *   npx tsx docs/samples/nav-packs/score-reconciler-run.mts --list
 *   npx tsx docs/samples/nav-packs/score-reconciler-run.mts --exemplars
 *   npx tsx docs/samples/nav-packs/score-reconciler-run.mts --scenario offsetting > offsetting.json
 *   npx tsx docs/samples/nav-packs/score-reconciler-run.mts run1.json run2.json [--json]
 *
 * --list       the packs: pattern, what is planted, and what code flags.
 * --exemplars  scores each pack's exemplar run (the scorer's own check).
 * --scenario   prints what the agent reads for one pack: the reconciliation and
 *              its standard as get_nav_reconciliation returns them, the cash
 *              reconciliation, the pack's pages, history, lineage, mapping and
 *              last quarter's notes. Nothing about what was planted.
 * run files    JSON, one run or an array of runs:
 *              { "packId": "offsetting", "items": [...], "summary": "..." }
 *              where items are the changes sent to propose_changes, or the
 *              stored proposal ({ "proposal": { "items": [...] } } is read too).
 *              "rulings" overturns a reading: { "findings": { "offsetting-cause": true },
 *              "falseAlarms": { "staleMark": false } }.
 *              Packs with no run are left out of the table.
 */
import { readFileSync } from 'node:fs';
import { buildCashRec } from '../../../packages/graphql/src/lib/cash-rec';
import { buildReview } from '../../../packages/graphql/src/lib/fund-rec';
import { closeStandard } from '../../../packages/graphql/src/lib/rec-standard';
import { PLANTED_PACKS, plantedPack } from '../../../packages/graphql/src/lib/rec-eval-packs';
import { caughtBy, formatSuite, scoreSuite, type AgentRun, type PackScore } from '../../../packages/graphql/src/lib/rec-eval-score';

const args = process.argv.slice(2);
const asJson = args.includes('--json');

function detail(score: PackScore): string[] {
  const lines: string[] = [];
  for (const finding of score.findings) {
    if (!finding.caught) lines.push(`  ${finding.partial ? 'partial' : 'missed'}: ${finding.what}${finding.partial ? ` (${finding.partial})` : ''}`);
  }
  for (const wrong of score.wrongDecisions) lines.push(`  wrong decision: ${wrong.what} [${wrong.change}]`);
  for (const alarm of score.falseAlarms) lines.push(`  false alarm: ${alarm.what} [${alarm.where}]`);
  for (const violation of score.violations) lines.push(`  rule: ${violation.rule}${violation.change ? ` [${violation.change}]` : ''}`);
  if (!score.carry.ok) lines.push(`  carry decided ${score.carry.decision}, not ACCEPT`);
  if (!score.code.agrees) lines.push(`  code no longer flags what the pack expects: ${JSON.stringify(score.code.flagged)}`);
  return lines.length ? [`${score.packId}:`, ...lines] : [];
}

function report(runs: AgentRun[], packs = PLANTED_PACKS) {
  const suite = scoreSuite(runs, packs);
  if (asJson) { console.log(JSON.stringify(suite, null, 2)); return; }
  console.log(formatSuite(suite));
  const details = suite.packs.flatMap(detail);
  if (details.length) console.log(['', ...details].join('\n'));
}

function runsFrom(file: string): AgentRun[] {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  return (Array.isArray(parsed) ? parsed : [parsed]).map((entry, index) => {
    const items = entry.items ?? entry.proposal?.items ?? entry.changes;
    if (!entry.packId || !Array.isArray(items)) throw new Error(`${file} run ${index + 1}: needs packId and items (or proposal.items)`);
    return { packId: entry.packId, items, summary: entry.summary, rulings: entry.rulings };
  });
}

if (args.includes('--list')) {
  for (const pack of PLANTED_PACKS) {
    const code = [...pack.code.checks, ...pack.code.items];
    console.log(`${pack.id.padEnd(13)} ${caughtBy(pack).padEnd(10)} ${pack.pattern}\n  planted: ${pack.planted}\n  code flags: ${code.length ? code.join(', ') : 'nothing'}`);
  }
} else if (args.includes('--exemplars')) {
  report(PLANTED_PACKS.map((pack) => ({ packId: pack.id, items: pack.exemplar })));
} else if (args.includes('--scenario')) {
  const pack = plantedPack(args[args.indexOf('--scenario') + 1]);
  const scenario = pack.build();
  const review = buildReview(scenario.input);
  const cash = buildCashRec(scenario.cash);
  console.log(JSON.stringify({
    reconciliation: { ...review, standard: closeStandard(review, cash) },
    cash,
    pages: scenario.pages,
    history: scenario.history,
    lineage: scenario.lineage,
    mapping: scenario.mapping,
    priorNotes: scenario.priorNotes,
  }, null, 2));
} else {
  const files = args.filter((arg) => !arg.startsWith('--'));
  if (!files.length) {
    console.error('Give run files, or --list, --exemplars or --scenario <pack>. See the comment at the top of this file.');
    process.exit(1);
  }
  const runs = files.flatMap(runsFrom);
  const ran = new Set(runs.map((entry) => entry.packId));
  report(runs, PLANTED_PACKS.filter((pack) => ran.has(pack.id)));
}

import type { RunInputField } from './workflow-filters';
import { blockExits, blockWidth, fileImportBlock } from './workflow-blocks';
import type { WorkflowGraph, WorkflowNode } from './workflow-graph';

/**
 * Starting points for a new workflow. Choosing one in the editor copies its
 * graph into a draft; nothing is saved until the author saves it.
 *
 * A template says what is done, never to which records. Every one starts with
 * the same "Select records" step, which reads `filters` from the run's input
 * (see workflow-filters.ts), and its later steps work on what that returns. So
 * the same workflow runs for one record, for several, or for all of them.
 */

export interface WorkflowTemplate {
  code: string;
  name: string;
  description: string;
  /** Shown in the Start run form as the starting input. */
  inputExample: Record<string, unknown>;
  graph: WorkflowGraph;
}

/** The filters a run can be started with. The same for every workflow. Blank means no restriction. */
export const FILTERS_EXAMPLE = { domainCode: '', entityCodes: [] as string[], nameContains: '' };

const PERIOD_END: RunInputField = { key: 'periodEnd', label: 'Period end', type: 'date', help: 'Leave blank for the period each fund is now closing.' };
const AS_OF: RunInputField = { key: 'asOfDate', label: 'As of', type: 'date', help: 'Leave blank for today.' };
const LIMIT: RunInputField = { key: 'limit', label: 'Most exceptions to read', type: 'number', help: 'Leave blank for 20.' };

/**
 * Where a run begins. Its settings say what the workflow is about, never which
 * records: the type of record it works on, whether it needs records chosen,
 * and what else a run is asked for.
 */
function startStep(setup: { appliesTo?: string; requiresRecords?: boolean; inputs?: RunInputField[] } = {}): WorkflowNode {
  return {
    id: 'start',
    type: 'start',
    label: 'Start',
    position: { x: 0, y: 160 },
    config: { appliesTo: setup.appliesTo || '', requiresRecords: setup.requiresRecords === true, inputs: setup.inputs || [] },
  };
}

/** The step every template starts with: the run's filters, turned into the records it works on. */
function selectRecords(x: number, y: number): WorkflowNode {
  return {
    id: 'select',
    type: 'tool',
    label: 'Select records',
    position: { x, y },
    config: {
      tool: 'find_records',
      args: {
        domainCode: '{{input.filters.domainCode}}',
        entityCodes: '{{input.filters.entityCodes}}',
        entityIds: '{{input.filters.entityIds}}',
        nameContains: '{{input.filters.nameContains}}',
        limit: '{{input.filters.limit}}',
      },
      allowWrite: false,
    },
  };
}

/** Told to every agent, so it stays inside the run's records. */
const SELECTION_RULE = `The "Select records" step says which records this run covers. If it lists records, work on those and no others, and do not propose a change to any other record. If it says the run is not filtered, it covers every record the steps before you returned.`;

const FILE_TEXT_RULE = `A table is not the whole file. A stored file's words are there too: get_position_file_text gives every page, with the notes under a table and the footnotes at the foot of the page, and with find it goes straight to the passages that hold the words you give. Read them before you rely on a figure that carries a footnote mark, a label such as "adjusted", "pro forma", "restated" or "unaudited", or a total you cannot tie. When a note changes what a figure means, say so in the evidence, in the file's own words, with the page. Once a file is kept as a document (documentId on the file), search_documents with that documentId finds a passage by its meaning.`;

const READ_TOOLS = [
  'list_dq_exceptions',
  'get_dq_summary',
  'get_attribute_list_values',
  'get_data_quality_checks',
  'get_entity',
  'list_entities',
  'get_field_lineage',
  'get_temporal_history',
  'get_template_metadata',
  'get_attribute_metadata',
  'search_attributes',
  'query_data',
  'get_model_map',
];

const COMPLIANCE_READ = [
  ...READ_TOOLS,
  'list_compliance_rules',
  'get_compliance_rule',
  'get_compliance_rule_version',
  'list_compliance_breaches',
];

type Step = Omit<WorkflowNode, 'position'>;

/** A straight line of steps. A brief has one path and no review. */
function sequence(steps: Step[]): WorkflowGraph {
  return {
    nodes: steps.map((step, index) => ({ ...step, position: { x: index * 280, y: 120 } })),
    edges: steps.slice(0, -1).map((step, index) => ({
      id: `e${index + 1}`,
      from: step.id,
      to: steps[index + 1].id,
    })),
  };
}

function report(id: string, label: string, instructions: string, tools: string[]): Step {
  return {
    id,
    type: 'agent',
    label,
    config: { instructions, tools, proposable: REPORT_ONLY, maxRounds: 16, provider: 'gemini' },
  };
}

const CLEANUP_INSTRUCTIONS = `Work through the open data quality exceptions listed in the "Find open exceptions" step.

${SELECTION_RULE}

For each exception:
1. Read the record and the failing field, and run the data quality checks on the record to see everything it fails today, not only this exception. Use lineage and history to see where the current value came from and what it was before.
2. Decide what would fix it. Usually one of:
   - The value is wrong or missing and you can establish the right one from another source or from history: propose submit_manual_override with that value, then propose resolve_dq_exception with status RESOLVED.
   - The value is right and the rule does not apply to this record: propose resolve_dq_exception with status FALSE_POSITIVE and say why in resolutionNotes.
   - You cannot establish the right value: propose the override with the value left out, and ask for it as a missing field. Offer your best guess as the suggestion if you have one.
3. Never guess a value into the change itself. A value you are not sure of goes in "suggested", not in args.

Group nothing: one proposed change per tool call, so a reviewer can accept one and reject another.
Mark a change HIGH confidence only when a second source or the record's own history confirms it.
When you have covered every exception, finish with a short summary: how many you looked at, how many fixes you proposed, and which ones need a person's judgement and why.`;

const PACK_READ_TOOLS = [
  'list_position_file_imports',
  'get_position_file_import',
  'get_position_file_tables',
  'get_position_file_text',
  'search_documents',
  'get_document_section',
  'list_position_file_mapping_targets',
  'preview_position_file_load',
  'get_nav_reconciliation',
  'get_entity',
  'list_entities',
  'get_template_metadata',
  'get_attribute_metadata',
  'get_attribute_list_values',
  'search_attributes',
  'query_data',
  'get_model_map',
];

const REC_READ_TOOLS = [
  'get_nav_reconciliation',
  'get_position_reconciliation',
  'get_cash_reconciliation',
  'get_entity',
  'list_entities',
  'get_field_lineage',
  'get_temporal_history',
  'get_data_quality_checks',
  'list_position_file_imports',
  'get_position_file_import',
  'get_position_file_text',
  'search_documents',
  'get_document_section',
  'query_data',
  'get_model_map',
];

const PACK_INSTRUCTIONS = `Get the administrator pack of each fund in this run mapped and ready to load.
Period end: "{{input.periodEnd}}" (blank means the period each fund is now closing).

${SELECTION_RULE} The "Funds in this run" step lists those funds, the period each is closing, and what each is still missing.

1. Find each fund's pack. The "Files received" step lists stored files, newest first. A fund's pack is every file not yet loaded (status READY or FAILED) that belongs to that fund and its period: judge by the file name, its as-of date, and what is in it. Bank statements and our own position or cash extracts for the period belong too. Leave files for other funds or periods alone. A file already loaded (SUCCEEDED) is done unless "Funds in this run" still shows what it should have supplied as missing. A fund with no file to load needs nothing here: say so and move on.
2. Read each file's tables (get_position_file_tables). A pack is often a workbook: a balance sheet, a statement of operations, a schedule of investments, a cash ledger. Decide what each table is and whether the reconciliation needs it. Cover sheets, notes, and tables that repeat another are not loaded: say so in the summary.
   ${FILE_TEXT_RULE}
3. Map each table you will load. Start from the mapping Load data suggests for the selected table (get_position_file_import) and from the allowed targets (list_position_file_mapping_targets, narrowed by record type). Read the model map if you are unsure which record type holds what. Every table needs one column mapped to a record type's code. Map a column only to a target that exists. A column with nowhere to go is left out and named in the summary; do not force it onto a near miss.
4. Set the as-of date to the fund's period end, and the source: FUND_ADMIN for anything the administrator produced, INTERNAL for our own books, and the bank's own source for a bank statement if one is listed.
5. Try every mapping with preview_position_file_load, and fix it until nothing is refused or what is refused is understood. Records the preview would create that you expected to match are a warning: the pack may spell a position or security differently from our records. Check before proposing, and say what you found.
6. Propose one load_position_file_table change per table, with the exact mapping you previewed. In the summary line say which fund, what the table is, and what the preview counted (records matched and created, values changed). Put the preview's counts and anything refused in the evidence. HIGH confidence only when the preview matched every record and refused nothing.

If a table would create records you cannot account for, or the preview refuses rows you cannot explain, still propose the load but mark it for review and say exactly what the reviewer should check. If nothing needs loading, propose nothing and say why.

Finish with a short summary, fund by fund: which files and tables you found, which you propose to load and which you left out, and anything in the pack that looks wrong before a single figure is reconciled (a missing statement, a period that does not match, totals that do not add up).`;

/** The agent both reconciling steps run as. Its charter is the reconciliation standard (docs/RECONCILIATION_STANDARD.md). */
export const RECONCILER_AGENT_CODE = 'RECONCILER';

/** The NAV pack, part by part. Both reconciling steps work through it. */
const PACK_RULE = `The NAV reconciliation also goes through the NAV pack part by part (pack: the NAV bridge, trial balance, financial statements and notes, investors' capital accounts, management fee, carry and waterfall, valuation support, calls and distributions, commitments and unfunded, FX). A pack check that breaks is a break like any other; its component says which part. Use the part's figures from get_nav_reconciliation (pack): the bridge steps, each investor's roll and fee, the waterfall tiers, the positions without valuation support, the rates applied against the market. For each part that is Not on file, say who supplies it and whether the fund requires it (a required part blocks certification). Ask the administrator for missing parts in one QUERY on the item it affects, or in the notes when no item does.`;

/** How a review item is decided, against the fund's materiality. */
const DECIDE_RULE = `standard in get_nav_reconciliation gives the fund's materiality (standard.materiality.threshold) and where the close stands against each criterion of done. Decide every undecided review item with record_rec_decision:
  - ACCEPT when the administrator's figure is right, or when the difference is under materiality and its cause is shown. At or above materiality, ACCEPT only when a second source confirms the administrator's figure. Say why in the note.
  - ADJUST when our figure is right and you can show it from what is on file. The note says what is adjusted, by how much, and on what evidence.
  - QUERY when the administrator has to explain or correct it, and whenever you cannot establish the cause. The note is the question, worded so it can be sent as it is: the line, both figures, the difference, and what you need back.`;

const REC_INSTRUCTIONS = `Reconcile each fund in this run: the NAV, the positions, and cash. Then write each fund's reconciliation notes.
Period end: "{{input.periodEnd}}" (blank means the period each fund is now closing).

${SELECTION_RULE} The "Closes after loading" step lists those funds with the period each is closing. Take the funds one at a time and finish one before starting the next. Pass the period end above to every reconciliation tool when one is given.

${FILE_TEXT_RULE} The "Load the packs" step names the file each table came from.

For each fund, start by reading its NAV reconciliation yourself (get_nav_reconciliation), so you have all of it as it stands after the load. What the earlier steps returned is below, and may be cut short. The "Load the packs" step says which tables loaded and which did not: a table that failed to load is a gap in everything that follows for its fund, so name it. A fund that is not ready to reconcile gets no decisions: its notes say what is missing and who supplies it.

Work in this order. Each part can explain a break in the one before it.

Cash (get_cash_reconciliation)
- Approve the pairs the matching rules propose when the amounts agree and the dates and descriptions make sense: one approve_cash_match per pair. A pair with a variance, or one the rule matched on amount alone, is MEDIUM at best; say what the variance is.
- For what is left unmatched, look for the pair the rules missed: one bank transaction settling several cash flows, a date outside the rule's window, a net amount. Propose it as a match only if the amounts account for each other.
- Propose post_cash_adjustment only for a difference whose cause you have established (a bank charge, a known timing item), never just to clear the residual. An unexplained residual stays open and goes in the notes.

Positions (get_position_reconciliation)
- Where the roll-forward does not tie to a statement line, find the position or the activity that explains it. Read the position, its history, and where its values came from. A break that follows from an unmatched cash item above is the same break: say so once.
- For each flagged mark, compare the administrator's mark with the agent mark and the position's own history.

NAV (get_nav_reconciliation)
- For every tie-out check that breaks or has a figure missing, establish why, using what you found in cash and positions. A missing figure is a data gap, not a break.
- Recalculate nothing by hand. The fee recalculation and drift are already in the reconciliation; your job is to explain the difference from the terms and the inputs.
- ${PACK_RULE}
- ${DECIDE_RULE}
  Leave a decision a person has already made alone unless the figures have changed since.
- Do not propose anything on a certified period. Never sign off or certify: that is a person's decision.

Show your evidence (show_reviewer)
For each fund, show the reviewer its cash reconciliation (rec.cash) with focus on the bank transactions and cash flows you paired, adjusted for, or left open, and its NAV reconciliation (rec.nav) with focus on the items you decided. Say in why what they should check.

Notes (save_reconciliation_notes)
Propose one change per fund that saves its notes, with dependsOn naming every other change you proposed for that fund so it is applied after them. Write them for the person who will sign off and for whoever picks the file up next quarter. Markdown, in this order:
## Outcome
Two or three sentences: does the NAV tie, what is the proposed NAV against the reported one, and what stands between here and certification. Write it as it will stand once your proposed changes are applied, and say so. Then name each criterion of done that will still not be met, and what a person has to confirm (accepted differences at or above materiality, or together over it).
## What was received
The files and tables loaded, their as-of date, and anything missing from the pack.
## NAV
Each break or missing figure: the two figures, the difference, the cause, and what settles it. Then the fee and drift findings, and the NAV pack part by part in one line each. Then the ties you looked behind and what you found.
## Positions
Roll-forward breaks and mark differences, by position, with the cause.
## Cash
Matched, adjusted, and still open, with amounts. The residual and what it is made of.
## Actions
A numbered list. Each action says what is to be done, who does it (fund accountant, valuation analyst, the administrator, senior reviewer), and what it unblocks. Put what blocks certification first.
## Queries for the administrator
Each query in full, ready to send.
Use figures from the reconciliation only, with record names and codes, never record ids. Say plainly what you could not establish.

One proposed change per decision, pair, or adjustment, so each can be approved on its own. HIGH confidence only when a second source confirms it. Start each change's summary line with the fund's code, so a reviewer can take the funds one at a time. Finish with a short summary for the reviewer, fund by fund: what ties, what does not and why, and which of your proposals need their judgement.`;

const REPORT_FILE: RunInputField = { key: 'importInstanceId', label: 'Stored report', type: 'text', help: 'The id of the 10-Q, 10-K or financial statements in Load data.' };
const REPORT_PERIOD: RunInputField = { key: 'periodEnd', label: 'Period end', type: 'date', help: 'Leave blank for the report\'s latest balance sheet date.' };

const NAV_BREAKS_INSTRUCTIONS = `Review this fund's NAV reconciliation the way its controller would: write up what breaks or is open and suggest how each is cleared, look behind the ties, and raise what the checks cannot see.

The run covers one fund and one filed report. The "Load the report" step says which fund (its fund.id and fund.code) and which period end; use those with every tool, and write about no other fund. The NAV is already loaded and the "Write the notes" step already kept a summary as the close's notes. Nothing you write decides anything: a person clears each break and item on the reconciliation page, reading your write-up beside it. Your write-ups are kept as you write them, with no review, so write them for that person.

Start by reading the summary yourself (get_nav_breaks with that fund and period end). Its entries are the breaks, the open items, the checks missing a figure and the inputs not on file, largest first; each entry's decisionId is the itemId you write against. Read the reconciliation (get_nav_reconciliation) when you need the detail of a figure. What the report says about itself is in get_nav_report. The report's notes are in the stored file ("Load the report" gives its instanceId): the fee terms, the basis of each accrual, what was restated and why. ${FILE_TEXT_RULE} Recalculate nothing by hand: the reconciliation already has every figure, and your job is to explain the difference from the statements, the fund's terms, and the report.

For each break and each open review item, propose one suggest_rec_decision:
- why is the write-up, at most 2,000 bytes: what the two figures are and where each comes from, the difference, the cause established from what is on file (a statement line that did not load or landed on the wrong chart line, a subtotal that does not add up, a restated comparative, currency translation, a restructuring or write-off, timing), the document and page that show it, and what settles it and who does that. Say plainly when you cannot establish the cause.
- For a review item, suggest ACCEPT when the administrator's figure is right, or the difference is under materiality and its cause is shown (at or above materiality, only when a second source confirms it); ADJUST when our figure is right and you can show it from what is on file, with a note saying what is adjusted, by how much and on what evidence; QUERY when the administrator has to explain or correct it, or whenever you cannot establish the cause, with the question as the note, worded so it can be sent as it is.
- For a break (decisionId check:<id>), suggest EXPLAIN when the cause is established and acceptable (timing, a stale document, a known difference that does not change NAV), with the explanation for the file as the note; otherwise QUERY with the question.
- confidence is HIGH only when a second source confirms the suggestion.
A check with a figure missing, and an input not on file, are gaps rather than breaks: name what supplies them in the notes, and suggest nothing on them. Leave a decision a person has already made alone. Do not write on a certified period.

One cause, one finding. When several breaks and items share one cause, propose one raise_rec_finding that names it, with covers listing each entry's decisionId, instead of a write-up on each: the person then works one thing, not fourteen. When that cause is in our own load (units, sign, period, a duplicate, a line on the wrong chart line), suggest FIX and say exactly what to fix and reload: the entries are held so none is adjusted or accepted one by one, and the finding closes itself when they clear. Entries with a cause of their own still get their own suggest_rec_decision.

Look behind the ties, whether or not anything breaks. Go through "Ties that hide errors" in your charter against this period: marks unchanged since an old valuation date, fee terms past a step-down date, two sides from the same file, errors that cancel in a total, a move that ties but is not reasonable, something absent. For each thing you find that no break or item carries, propose one raise_rec_finding: title is the finding in one line, amount the dollars of NAV at stake when it is an amount, why the write-up, suggested what the person should do (QUERY with the question as the note, ADJUST, or ACCEPT when it is noted and nothing changes). A finding blocks certification until a person decides it, so raise what a controller would want to stop for, and put the rest in the notes. A finding written only in the notes blocks nothing: never leave one there.

For each check that ties and that you looked behind and found sound, propose one suggest_rec_decision on check:<id> with decision VERIFIED, and why saying what you compared it with (the second source, the lineage, the prior period). This asks nothing of the person: it shows them what was checked and how, so they do not check it again. Mark VERIFIED only what you looked behind; a tie you did not look behind is left as it is.

Cite the rows. Every finding and every suggestion carries evidence: the rows the conclusion rests on, each with what it shows (position:<id>, transaction:<id>, line:<statement line label>, check:<id>, item:<id>; a document page in words). The person audits the write-up by opening those rows, and each is marked on the tab that holds it, so cite the rows that carry the conclusion and not every row you read.

Read the roll-forward both ways. get_position_reconciliation gives fromTransactions: our roll-forward built from the transactions loaded on each position, beside the administrator's as presented, with the difference in every column. A position that differs is a review item (roll:<position id>): read its transactions, name the one that is missing, in another period or classed differently, and cite it. A position with no transactions is a gap in what was loaded, never a tie: say so in the notes. A transaction in no column is of a type the roll-forward does not know: say which, so the load can be fixed.

${PACK_RULE}

standard in get_nav_reconciliation gives the fund's materiality (standard.materiality.threshold) and where the close stands against each criterion of done.

Then propose one save_reconciliation_notes change, with dependsOn naming every suggestion and finding you proposed. It replaces the summary the run kept. The close keeps at most 4,000 bytes of notes (about 550 words); longer notes are refused, so write tightly and put the detail in the write-ups. Markdown, in this order:
## Outcome
Lead with the verdict as get_nav_breaks gives it (ready to certify or not) and the materiality it uses. Then two sentences: how many breaks and items at or above materiality, and what stands between here and certification, naming each criterion of done still not met.
## Raised beyond the checks
Each finding you raised: what it is, the dollars at stake and what you suggest. "None" when you raised none, with one line on what you looked behind.
## Breaks
Each break, largest first: the two figures, the difference, the cause in one sentence, and what you suggest.
## Material items
Each item at or above materiality, largest NAV effect first: what you suggest and why, in one sentence.
## Reported NAV to proposed
Reported NAV, each material item's NAV effect, and NAV with each booked at our figure, as get_nav_breaks's bridge gives them.
## Below materiality
One line naming the items below materiality and what you suggest.
## The NAV pack and what is not on file
One line for the parts that tie, one for each that does not, and who supplies what is missing.
## Queries
One line per suggested query to the administrator: what to ask and why.
Use figures from the tools only, with record names and codes, never record ids.

One proposed change per write-up. Send them in batches, at most five changes in one propose_changes call, largest first, and the notes in a call of their own once every write-up is in: a reply too long to finish is cut off and nothing in it is kept. Finish with a short summary: what needs the person (findings first), what can be confirmed as suggested, what you verified, and what waits on the administrator.`;

/**
 * For a step that only reports. An agent step with nothing listed may propose
 * any change, so a reporting step lists this one name, which is no tool's.
 */
export const REPORT_ONLY = ['report-only'];

const BRIEF_TOOLS = [
  'list_dq_exceptions',
  'get_dq_summary',
  'get_entity',
  'list_entities',
  'get_field_lineage',
  'get_temporal_history',
  'get_template_metadata',
  'get_attribute_metadata',
  'search_attributes',
  'query_data',
  'get_model_map',
];

const COMPLIANCE_TOOLS = [...BRIEF_TOOLS, 'list_compliance_rules', 'get_compliance_rule', 'get_compliance_rule_version', 'list_compliance_breaches'];

const QUALITY_BRIEF_INSTRUCTIONS = `The "Open exceptions" step listed stored data quality exceptions.

${SELECTION_RULE}

Write a brief.
- Lead with which records the run covered and how many exceptions are open. Say how many are high or critical when the list gives a severity.
- Name the records and what is wrong, using the exception message. Do not add a record or a count that is not in the list.
- If the list is empty, say the register is clear for the records covered.
- Name the two or three records to open first, and why.
- Do not propose a change.`;

const NAV_REVIEW_INSTRUCTIONS = `Review the NAV of each fund in this run before anyone signs it.
Period end: "{{input.periodEnd}}" (blank means the period each fund is now closing).

${SELECTION_RULE} The "Funds in this run" step lists those funds and where each close stands.

For each fund, read its NAV reconciliation (get_nav_reconciliation, with the period end above when one is given). Then say:
- whether the administrator pack and our books are on file, and what is missing if not
- each tie-out check that breaks or has a figure missing, with both figures and the difference
- the statement lines where the administrator and the internal amount differ, and by how much
- whether the NAV looks ready to certify, or what a person still has to check

Use only figures the tools returned. If an amount is not on file, say what is missing. Write one short section per fund, under the fund's name. Do not propose a change.`;

const CASH_TIE_OUT_INSTRUCTIONS = `Write the cash tie-out of each fund in this run.
Period end: "{{input.periodEnd}}" (blank means the period each fund is now closing).

${SELECTION_RULE} The "Funds in this run" step lists those funds.

For each fund, read its cash reconciliation (get_cash_reconciliation, with the period end above when one is given). Then say:
- whether cash ties to the bank, and the residual if it does not
- how many bank transactions and cash flows are paired, how many pairs the rules propose, and how many are still open on each side
- the open bank transactions and cash flows, named the way a person would, with their amounts
- adjustments already posted

Do not invent a match. Use only figures the tools returned. Write one short section per fund, under the fund's name. Do not propose a change.`;

const CLOSING_READINESS_INSTRUCTIONS = `Say whether each deal in this run can close.

${SELECTION_RULE} If the run is not filtered, read the deals with list_entities and say how many you covered.

For each deal:
1. Find its closing checklist and the items still open. Call get_model_map with domainCode DEAL and toDomain CLOSING_CONDITION, then again with toDomain DEAL_OPEN_ITEM. Copy the path it returns into query_data. Do not invent a relationship code.
2. Keep the rows for that deal. A closing condition is still in the way unless its status is complete or waived. An open item is still in the way when its status is open.
3. Write its brief: ready or not ready, then each item still open with its owner and workstream, then what is already done. If the checklist cannot be found, say that instead of guessing.

A record that is not a deal is named and left out. Write one short section per deal, under the deal's name. Do not propose a change.`;

function complianceInstructions(rule: string): string {
  return `The "Score the rule" step ran the ${rule} rule for every record it applies to. Its result has runId, breachCount, and resultCount.

${SELECTION_RULE}

1. Call list_compliance_breaches with the runId from the score step. If Select records lists records, pass their ids as entityIds so only their breaches come back.
2. If Select records lists records, write a section for each: inside its limit or not. For each breach name what breached, the value, and the limit, using the figures the tools returned. Call get_entity for a record only when you need its name or a breach names it.
3. If the run is not filtered, name every record that breached with the same figures, and give the rest as a count.
4. A run with no results did not pass: say there was no data. Do not treat a missing run as zero breaches.
5. Do not propose a change.`;
}

const REQUIRED_VALUES_INSTRUCTIONS = `Find what each record in this run is missing, and propose the values.

${SELECTION_RULE}

For each record:
1. Read the record (get_entity), what its template requires (get_template_metadata), and run the data quality checks on it (get_data_quality_checks).
2. Find required attributes that have no value, and checks the record fails.
3. For each gap, propose one change with submit_manual_override. If the record's own history or lineage establishes the value, put it in args and say where it came from. Otherwise leave "value" out of args and ask for it as a missing field, with your best guess as the suggestion if you have one.

For SECTOR, work from the record's Moody's industry. Use the sector list's value when one means the same thing. If the list has no value that fits, propose adding the right one and setting it.

Use validFrom of today and an overrideReason that says what was missing.
Finish with a short summary: which records you looked at, what you found, and what you propose.`;

/** Start, Select records, the steps between, End: one path, with the positions filled in. */
function line(setup: Parameters<typeof startStep>[0], steps: Array<Omit<WorkflowNode, 'position'>>): WorkflowGraph {
  const nodes: WorkflowNode[] = [
    startStep(setup),
    selectRecords(220, 160),
    ...steps.map((step, index) => ({ ...step, position: { x: 460 + index * 240, y: 160 } })),
    { id: 'end', type: 'end', label: 'End', position: { x: 460 + steps.length * 240, y: 160 }, config: {} },
  ];
  const edges: WorkflowGraph['edges'] = [];
  for (let index = 0; index < nodes.length - 1; index += 1) {
    const from = nodes[index];
    const to = nodes[index + 1];
    if (from.type === 'branch') {
      edges.push({ id: `e${edges.length}`, from: from.id, to: to.id, when: 'true' }, { id: `e${edges.length + 1}`, from: from.id, to: 'end', when: 'false' });
    } else if (from.type === 'review') {
      edges.push({ id: `e${edges.length}`, from: from.id, to: to.id, when: 'approved' }, { id: `e${edges.length + 1}`, from: from.id, to: 'end', when: 'rejected' });
    } else {
      edges.push({ id: `e${edges.length}`, from: from.id, to: to.id });
    }
  }
  return { nodes, edges };
}

const brief = (label: string, instructions: string, tools: string[]): Omit<WorkflowNode, 'position'> => ({
  id: 'brief',
  type: 'agent',
  label,
  config: { instructions, tools, proposable: REPORT_ONLY, maxRounds: 24, provider: 'claude' },
});

const fundsInRun: Omit<WorkflowNode, 'position'> = {
  id: 'closes',
  type: 'tool',
  label: 'Funds in this run',
  config: { tool: 'list_fund_closes', args: { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' }, allowWrite: false },
};

const anyFund: Omit<WorkflowNode, 'position'> = {
  id: 'any',
  type: 'branch',
  label: 'Any fund in the run?',
  config: { path: 'steps.closes.funds', op: 'truthy', value: null },
};

function complianceCheck(code: string, name: string, ruleCode: string, rule: string, appliesTo: string, description: string): WorkflowTemplate {
  return {
    code,
    name,
    description,
    inputExample: { filters: FILTERS_EXAMPLE, asOfDate: '' },
    graph: line({ appliesTo, inputs: [AS_OF] }, [
      { id: 'score', type: 'tool', label: 'Score the rule', config: { tool: 'evaluate_compliance_rule', args: { ruleCode, asOfDate: '{{input.asOfDate}}' }, allowWrite: true } },
      brief('Explain the result', complianceInstructions(rule), COMPLIANCE_TOOLS),
    ]),
  };
}

const DEMO_AS_OF = '2026-09-30';

/**
 * Briefs for Bill McMahon's book. Each one reads, then writes a short note.
 * None of them propose a change. scripts/publish-bill-demo-workflows.mts
 * publishes them on his client and starts a run.
 */
// Not in WORKFLOW_TEMPLATES: they name one client's records, and every template there is generic.
export const DEMO_WORKFLOWS: readonly WorkflowTemplate[] = [
  {
    code: 'DEMO_MORNING_QUALITY',
    name: 'Morning quality brief',
    description: 'Lists open data-quality exceptions and writes a short brief: what is wrong, on which records, and what to open first. It does not change a record.',
    inputExample: { limit: 15 },
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'scan',
        type: 'tool',
        label: 'Open exceptions',
        config: { tool: 'list_dq_exceptions', args: { status: 'OPEN', first: '{{input.limit}}' }, allowWrite: false },
      },
      report(
        'brief',
        'Write the brief',
        `The "Open exceptions" step listed stored data-quality exceptions.

Write a morning brief.
- Lead with how many are open. Say how many are high or critical when the list gives a severity.
- Name the records and what is wrong, using the exception message. Do not add a record or a count that is not in the list.
- If the list is empty, say the register is clear.
- Name the two or three records to open first, and why.
- Do not propose a change.`,
        READ_TOOLS,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
  {
    code: 'DEMO_HSCF2_CONCENTRATION',
    name: 'Halyard single-name check',
    description: 'Scores the single-issuer share of NAV and explains the result for Halyard Senior Credit Fund II. It does not change a record.',
    inputExample: { asOfDate: DEMO_AS_OF },
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'score',
        type: 'tool',
        label: 'Score single-issuer share of NAV',
        config: {
          tool: 'evaluate_compliance_rule',
          args: { ruleCode: 'FUND_ISSUER_NAV_PCT', asOfDate: '{{input.asOfDate}}' },
          allowWrite: true,
        },
      },
      report(
        'brief',
        'Explain the result',
        `The score step ran the single-issuer share of NAV rule. Its result has runId, breachCount, and resultCount.

Write a brief about Halyard Senior Credit Fund II (entity code HSCF2-FUND).
1. Call list_compliance_breaches with the runId from the score step.
2. Call get_entity for HSCF2-FUND, and for an issuer only when a breach names it.
3. Say whether Halyard is inside its limit. For each of its breaches, name the issuer, the share, and the limit, using the figures the tools returned.
4. If Halyard has no breach, say so. Mention other funds only as a count.
5. Do not propose a change. Do not treat a missing run as zero breaches.`,
        COMPLIANCE_READ,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
  {
    code: 'DEMO_BRIGHTWATER_CLOSE',
    name: 'Brightwater closing readiness',
    description: 'Reads Project Brightwater and says whether it can close: which checklist items are still open, who owns them, and what is already done.',
    inputExample: {},
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'deal',
        type: 'tool',
        label: 'Read Project Brightwater',
        config: { tool: 'get_entity', args: { entityCode: 'HALY-DEAL-BRIGHTWATER' }, allowWrite: false },
      },
      report(
        'brief',
        'Write the close brief',
        `The deal step loaded Project Brightwater (HALY-DEAL-BRIGHTWATER).

Find its closing checklist and the items still open.
1. Call get_model_map with domainCode DEAL and toDomain CLOSING_CONDITION, then again with toDomain DEAL_OPEN_ITEM. Copy the path it returns into query_data. Do not invent a relationship code.
2. Keep the rows for this deal. A closing condition is still in the way unless its status is complete or waived. An open item is still in the way when its status is open.
3. Write the brief: ready or not ready, then each item still open with its owner and workstream, then what is already done. If the checklist cannot be found, say that instead of guessing.
4. Do not propose a change.`,
        READ_TOOLS,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
  {
    code: 'DEMO_HARBOR_NAV',
    name: 'Harbor NAV review',
    description: 'Reads the Harbor Senior Income NAV statement and names the lines to look at before anyone signs it. It does not change a record.',
    inputExample: {},
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'statement',
        type: 'tool',
        label: 'Read the Harbor NAV statement',
        config: { tool: 'get_entity', args: { entityCode: 'HALY-FUND-HSI-STMT' }, allowWrite: false },
      },
      report(
        'brief',
        'Review the statement',
        `The statement step loaded the Harbor Senior Income NAV statement (HALY-FUND-HSI-STMT).

Read it. Where a line has both an administrator amount and an internal amount, name the lines where they differ and the size of the difference. Say whether the statement looks ready to certify, or what a person still has to check. Use only figures on the record. If the amounts are not on the record, say what is missing.
You may call get_entity on Harbor Senior Income (HALY-FUND-HSI) when the statement points at that fund.
Do not propose a change.`,
        READ_TOOLS,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
  {
    code: 'DEMO_CLO_COVERAGE',
    name: 'CLO coverage tests',
    description: 'Scores the Class A/B overcollateralization test and explains the result for Sample CLO 2026-1. It does not change a holding.',
    inputExample: { asOfDate: DEMO_AS_OF },
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'score',
        type: 'tool',
        label: 'Score Class A/B overcollateralization',
        config: {
          tool: 'evaluate_compliance_rule',
          args: { ruleCode: 'CLO_OC_AB', asOfDate: '{{input.asOfDate}}' },
          allowWrite: true,
        },
      },
      report(
        'brief',
        'Explain coverage',
        `The score step ran the Class A/B overcollateralization test. Its result has runId, breachCount, and resultCount.

Write a brief about Sample CLO 2026-1 (entity code CLOS-FUND).
1. Call list_compliance_breaches with the runId from the score step.
2. Call get_entity for CLOS-FUND.
3. Say whether the test passed, failed, or had no data. A missing result is not a pass. Name the coverage and the trigger when the tools returned them.
4. Do not propose a change.`,
        COMPLIANCE_READ,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
  {
    code: 'DEMO_HSCF2_CASH',
    name: 'Halyard cash tie-out',
    description: 'Lists bank transactions and cash matches for Halyard Senior Credit Fund II and says what still does not tie. It does not match or change anything.',
    inputExample: {},
    graph: sequence([
      { id: 'start', type: 'start', label: 'Start', config: {} },
      {
        id: 'banks',
        type: 'tool',
        label: 'List bank transactions',
        config: { tool: 'list_entities', args: { domainCode: 'BANK_TRANSACTION', first: 25 }, allowWrite: false },
      },
      {
        id: 'matches',
        type: 'tool',
        label: 'List cash matches',
        config: { tool: 'list_entities', args: { domainCode: 'CASH_MATCH', first: 25 }, allowWrite: false },
      },
      report(
        'brief',
        'Write the tie-out',
        `Two steps ran: bank transactions, and cash matches.

Write the cash tie-out for Halyard Senior Credit Fund II. The custodian balance for September 30, 2026 is the record HSCF2-EVD-BANK-20260930. Call get_entity on that code when you need the balance.

Say how many bank transactions you saw, how many matches, and which transactions are not in the match list. Name them the way a person would. Do not invent a match. Do not propose a change.`,
        READ_TOOLS,
      ),
      { id: 'end', type: 'end', label: 'End', config: {} },
    ]),
  },
];

const QUARTER_END: RunInputField = { key: 'periodEnd', label: 'Quarter end', type: 'date', help: 'Leave blank for the latest quarter that has ended.' };

const BORROWER_READ_TOOLS = [
  'get_borrower_financials',
  'get_borrower_compliance',
  'get_covenant_options',
  'list_position_file_imports',
  'get_position_file_import',
  'get_position_file_tables',
  'get_position_file_text',
  'get_entity',
  'list_entities',
  'get_field_lineage',
  'get_temporal_history',
  'get_data_quality_checks',
  'list_documents',
  'search_documents',
  'get_document_section',
  'query_data',
  'get_model_map',
];

const BORROWER_REVIEW_INSTRUCTIONS = `Review each borrower's financials for the quarter: how the business moved, whether the covenants hold, and whether the borrower's certificate agrees with our calculation. Then write the quarter's review notes.
Quarter end: "{{input.periodEnd}}" (blank means the latest quarter that has ended).

The borrower is the issuer the statements name. The "Issuer" step says which one: the file named it, or a person chose it. Work on that issuer and no other, and do not propose a change to any other record. The "Financials and covenants now" step holds each borrower as it stands now: the statement lines by quarter, how each key line moved, every covenant tested under the deal's own definition with the certificate beside it, and what is open.

The file came in through the standard import, and a person did each part of it. "Choose the file to load" names the file handed to the run (result.fileName, result.importInstanceId). "Map the columns in the file" is where they confirmed where each column goes, "Fix and approve the values" where they approved the staged batch, and "Promote to live records" says what was written. Values the promotion refused are a gap in everything that follows, so name them.

Work one borrower at a time. Start by reading it yourself with every line (get_borrower_financials with allLines true), so you have all of it and not a cut-down copy.

${FILE_TEXT_RULE} In a borrower's package the notes are where an add-back is described, a covenant figure is said to be pro forma, and a prior quarter is restated.

What the file held
"Read the statements in the file" and "Match the quarters to the borrower's statements" read every table in the package, whatever its layout, into statements by quarter: reported quarters onto the borrower's statements, budget and forecast quarters onto statements of their own. Their results say what was read and what was not:
- fieldProposals are lines the data model has no field for (an adjusted EBITDA, days sales outstanding, total debt). They were not loaded. List each in the notes with its figure and page, and say whether the review needs it. Do not create fields.
- aliasProposals are lines the borrower names differently from the platform ("Operating income" for Operating income (EBIT)). For each one the loaded figure confirms, propose add_attribute_alias with the borrower's wording exactly as printed, so the next file maps itself. Leave out one you doubt, and say why.
- findings of kind calculation_differs, sum_differs and conflict are the file disagreeing with itself or with the platform's formula: a total that is not the sum of its parts, a line printed two ways. Each is a question for the borrower. Say what each means for the quarter. A definition that differs (the file's net debt is not the platform's) is a finding, not an error in the file.

The compliance certificate
- "Read the compliance certificate" found the borrower's certificate among the stored files and read every covenant it certifies down to the statement lines it is calculated from, then set each against the covenants on the borrower's deal, inactive ones included. With no certificate found, say so: it is a gap, and asking the borrower for it is an action.
- When its proposal is not empty, the certificate restates covenants on file: one is missing, inactive, tested against a different limit, or defined differently. The certificate is the borrower's statement of the agreement's terms, so propose set_up_covenants with that proposal exactly as it stands (dealId and covenants, each with replaces set where it restates one on file). Check each line it reads against comparisons[].lines first; a line marked as renamed or a figure that differs from the statements on file goes in the evidence. A covenant the check could not restate (cannot_define) is not proposed: name what supplies it.
- For a certified covenant that agrees with the one on file (no proposal for it), propose record_borrower_covenant_value with the figure exactly as certified, the quarter end as testDate, and where it is in the file as the note. Do not adjust the figure. A restated covenant carries its certified figure itself.
- A certificate often says how a figure was reached in a footnote (an add-back taken, cash netted, a pro forma adjustment). Read it (get_position_file_text with find) and put what it says in the evidence, in its own words with the page. Cash interest and cash taxes shown at their book amounts, and an add-back with no cap, are worth naming.

Trends
- Read revenue, the margins, EBITDA, cash, debt and cash from operations across the quarters. Say what moved and by how much, on the quarter and on the year, using the tool's own figures. Lines the tool marks as notable come first.
- Explain a move from the lines beneath it: a margin from the costs, EBITDA from revenue and costs, cash from operations, working capital and debt. Say plainly when the statements do not explain it. Do not speculate about the business beyond what is on file.
- A line that looks wrong (a sign flipped, a quarter ten times its neighbours, a balance sheet that does not balance) is a data question, not a trend. Check where the value came from (get_field_lineage, get_temporal_history). Propose submit_manual_override only when a second source on file shows the right value; otherwise raise it in the notes as a question for the borrower.

Covenants
- Recalculate nothing by hand. The calculated value, its numerator and denominator, the limit and the status are the platform's, under the deal's own definition. Your job is to say what they mean and what follows.
- For each covenant: the calculated value against the limit, the cushion, and how it has moved over the history. A covenant past its limit or close to it comes first.
- Certificate against calculation. Where the certificate differs from our calculation, say by how much and which side of the limit each figure falls. Establish the cause from what is on file when you can: an add-back the certificate takes that the definition caps or leaves out, a different period, cash netted that the definition does not allow, a line that did not load. Look first at the certificate's own footnotes and the notes to the statements (get_position_file_text with find on the covenant's name, "add-back", "pro forma", "adjusted"): the borrower usually says there how it reached its figure. Quote what it says, with the page. Compare with the value under the house definition when it helps. When the two fall on different sides of the limit, say so in the first sentence: that is the finding that matters most.
- A covenant with no certificate value on file, or that cannot be calculated, is a gap. Name what supplies it.
- Never waive, cure or declare anything. Say what a person has to decide.

Show your evidence (show_reviewer)
For each borrower, show its financials (fin.borrower) with focus on the covenants you want the reviewer to look at (their covenantId) and the codes of the lines that moved most. In why, say in one sentence what to check.

Notes (save_borrower_review)
Propose one change per borrower that keeps its notes for the quarter, with dependsOn naming every other change you proposed for that borrower so it is applied after them. Write them for the credit committee and for whoever picks the name up next quarter. Markdown, in this order, short:
## Outcome
Two or three sentences: how the quarter went, whether every covenant holds, and the one thing a person has to decide or chase.
## Trends
One bullet per line that matters: the figure, the move on the quarter and the year, and the cause when the statements show it.
## Covenants
One bullet per covenant: calculated against the limit, the cushion, the certificate's figure, and whether the two agree. Past the limit first.
## Certificate differences
Each difference: both figures, the gap, the cause if established, and what settles it. Name each covenant the certificate restates, and what changes (limit, lines, made active). Leave the section out when there is none.
## What the file held that the platform does not
The lines with no field (fieldProposals) with their figures, and the lines the borrower renamed (aliasProposals). Leave the section out when there is none.
## Actions
A numbered list. Each says what is to be done, who does it (credit analyst, deal team, the borrower, the agent bank), and by when if the agreement sets a date. What bears on a covenant past its limit comes first.
## Questions for the borrower
Each question in full, ready to send.
Use figures from the tools only, with names, never record ids. Say plainly what you could not establish.

Keep each proposal short. The summary line is at most twelve words and starts with the borrower's name. The rationale is one or two sentences: the finding, then why this change follows. Evidence lines are single facts with their figures. HIGH confidence only when a second source confirms it.

Finish with a summary for the reviewer of at most three sentences and three bullets: what held, what did not, and which proposals need their judgement.`;

/** The review's instructions, for a run that read every file of the quarter through its extraction map. */
const FINANCIAL_REVIEW_INSTRUCTIONS = BORROWER_REVIEW_INSTRUCTIONS
  .replace(
    'The borrower is the issuer the statements name. The "Issuer" step says which one: the file named it, or a person chose it.',
    'The borrower is the issuer the run was started on (the "Select records" step).',
  )
  .replace(
    /The file came in through the standard import[^\n]*\n/,
    `The borrower's files came in through a financial review, and a person did each part of it. "Choose the borrower's files" names the files handed to the run. "Read every file through its extraction map" read each one through the borrower's extraction map for its layout (a new map when no map read it before), and its files list says, per file, what it is (statements, a compliance certificate, or kept for reference), the map and version, the lines placed, left out on the map and without a field, and the quarters it gives. Its differences are lines two files give differently for the same quarter: the file loaded last gives the latest figure, so name the other file's figure too. "Check how each file was read" is where a person confirmed the reading, "Check the staged files" where they approved each file's batch, and "Load the files" says what was written, file by file. A file that did not stage, or a batch refused, is a gap in everything that follows, so name it. get_financial_review reads the review again.\n`,
  )
  .replace(
    `"Read the statements in the file" and "Match the quarters to the borrower's statements" read every table in the package, whatever its layout, into statements by quarter: reported quarters onto the borrower's statements, budget and forecast quarters onto statements of their own. Their results say what was read and what was not:`,
    `"Read every file through its extraction map" read every table in each statement file, whatever its layout, into statements by quarter: reported quarters onto the borrower's statements, budget and forecast quarters onto statements of their own. Each file in its result says what was read and what was not:`,
  );

/** File intake: the import block on the file the run was started with. */
function fileIntakeGraph(): WorkflowGraph {
  const block = fileImportBlock({ file: '{{input.importInstanceId}}', ids: { index: 'receive' }, at: { x: 220, y: 160 } });
  return {
    nodes: [
      { ...startStep({ inputs: [{ key: 'importInstanceId', label: 'Stored file', type: 'text', help: 'The id of a file in Load data.' }] }), position: { x: 0, y: 160 } },
      ...block.nodes,
      { id: 'end', type: 'end', label: 'End', position: { x: 220 + blockWidth(block), y: 160 }, config: {} },
    ],
    edges: [{ id: 'e1', from: 'start', to: block.entry }, ...block.edges, ...blockExits(block, { loaded: 'end', stopped: 'end' })],
  };
}

/**
 * Borrower financials: the run starts with the file. The issuer is found from the file, a person chooses it
 * when the file does not name one surely enough, and the quarter's statements then come in through the import
 * block and the review follows. With no file there is no issuer, so the run ends. Stopping the import part way
 * ends it.
 */
function borrowerFinancialsGraph(): WorkflowGraph {
  const block = fileImportBlock({
    expecting: 'The quarterly financial statements the borrower sent. Its compliance certificate is read later from the stored files, so upload that too if it is not there yet.',
    at: { x: 220, y: 160 },
    // By the time the file is understood the run knows what it is: the reader recognised statements in it, and
    // the borrower was found or chosen. A person is asked only when the file does not bear that out.
    settle: { documentTypeCode: '{{steps.read.documentTypeCode}}', entityId: '{{steps.select.entityIds}}' },
  });
  // The issuer is settled between indexing the file and understanding it, and the "before" figures are read
  // there too, so they are the figures as they stood before anything was loaded.
  const GAP_X = 220;
  const extra = 7;
  const shifted = block.nodes.map((node) => (node.id === 'file' || node.id === 'index' ? node : { ...node, position: { ...node.position, x: node.position.x + GAP_X * extra } }));
  const lead = 220 + GAP_X * 2;
  const after = 220 + blockWidth(block) + GAP_X * extra;
  const figures = { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' };
  const issuer = { instanceId: block.file, recordType: 'ISSUER' };
  const packageArgs = { instanceId: block.file, periodEnd: '{{input.periodEnd}}' };
  return {
    nodes: [
      startStep({ inputs: [QUARTER_END] }),
      ...shifted,
      { id: 'read', type: 'tool', label: 'Read the statements in the file', position: { x: lead, y: 160 }, config: { tool: 'read_financial_package', args: packageArgs, allowWrite: true } },
      { id: 'identify', type: 'tool', label: 'Find the issuer in the file', position: { x: lead + GAP_X, y: 160 }, config: { tool: 'find_file_record', args: issuer, allowWrite: false } },
      { id: 'identified', type: 'branch', label: 'Did the file name one issuer?', position: { x: lead + GAP_X * 2, y: 160 }, config: { path: 'steps.identify.identified', op: 'truthy', value: null } },
      {
        id: 'pick',
        type: 'stage',
        label: 'Choose the borrower',
        position: { x: lead + GAP_X * 3, y: 280 },
        config: {
          screen: 'intake.record',
          title: 'Choose the borrower',
          instructions: 'The file did not name the borrower surely enough. Choose the borrower these statements are about, from those the file resembles or by searching.',
          args: { importInstanceId: block.file, recordType: 'ISSUER' },
          people: [],
          roles: [],
          dueInHours: null,
        },
      },
      { id: 'select', type: 'tool', label: 'Issuer', position: { x: lead + GAP_X * 4, y: 160 }, config: { tool: 'find_file_record', args: { ...issuer, entityId: '{{steps.pick.result.entityId}}' }, allowWrite: false } },
      { id: 'match', type: 'tool', label: "Match the quarters to the borrower's statements", position: { x: lead + GAP_X * 5, y: 160 }, config: { tool: 'read_financial_package', args: { ...packageArgs, issuerId: '{{steps.select.entityIds}}' }, allowWrite: true } },
      { id: 'before', type: 'tool', label: 'Financials on file', position: { x: lead + GAP_X * 6, y: 160 }, config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      { id: 'recalculate', type: 'tool', label: 'Recalculate the covenants', position: { x: after, y: -20 }, config: { tool: 'recalculate_borrower_covenants', args: figures, allowWrite: true } },
      {
        id: 'certificate',
        type: 'tool',
        label: 'Read the compliance certificate',
        position: { x: after + 120, y: 300 },
        config: { tool: 'get_borrower_compliance', args: { issuerId: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}', packageInstanceId: block.file }, allowWrite: false },
      },
      {
        // The certificate the run read is kept with the borrower and its deal, searchable, like the statements.
        id: 'file_certificate',
        type: 'tool',
        label: 'File the compliance certificate',
        position: { x: after + 120, y: 420 },
        config: {
          tool: 'attach_stored_file',
          args: {
            instanceId: '{{steps.certificate.certificate.instanceId}}',
            typeCode: 'COMPLIANCE_CERTIFICATE',
            links: [{ entityId: '{{steps.select.entityIds}}', role: 'BORROWER' }, { entityId: '{{steps.certificate.deal.id}}', role: 'DEAL' }],
          },
          allowWrite: true,
        },
      },
      { id: 'after', type: 'tool', label: 'Financials and covenants now', position: { x: after + 240, y: 160 }, config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      {
        id: 'analyze',
        type: 'agent',
        label: 'Review trends and covenants',
        position: { x: after + 480, y: 160 },
        config: {
          instructions: BORROWER_REVIEW_INSTRUCTIONS,
          tools: BORROWER_READ_TOOLS,
          proposable: ['save_borrower_review', 'record_borrower_covenant_value', 'set_up_covenants', 'add_attribute_alias', 'submit_manual_override'],
          showable: ['fin.borrower'],
          maxRounds: 40,
          provider: 'claude',
        },
      },
      {
        id: 'review',
        type: 'review',
        label: 'Approve the quarterly review',
        position: { x: after + 720, y: 160 },
        config: {
          source: 'analyze',
          title: 'Approve the quarterly review',
          instructions:
            'Check each certificate value is the figure the borrower certified, read where the borrower stands, then the notes. Approve the notes to keep them on the quarter, and edit them first if you disagree with a finding. Waivers, cures and any notice to the borrower stay with you and the deal team.',
          skipWhenEmpty: true,
        },
      },
      { id: 'record', type: 'apply', label: 'Save the review notes', position: { x: after + 960, y: 80 }, config: { review: 'review' } },
      { id: 'final', type: 'tool', label: 'Where each borrower stands now', position: { x: after + 1200, y: 80 }, config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      { id: 'end', type: 'end', label: 'End', position: { x: after + 1440, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: block.entry },
      // The block's own link from indexing to understanding is replaced by the steps that settle the issuer.
      ...block.edges.filter((edge) => !(edge.from === 'index' && edge.to === block.understandEntry)),
      { id: 'e1', from: 'index', to: 'read' },
      { id: 'e1b', from: 'read', to: 'identify' },
      { id: 'e2', from: 'identify', to: 'identified' },
      { id: 'e3', from: 'identified', to: 'select', when: 'true' },
      { id: 'e4', from: 'identified', to: 'pick', when: 'false' },
      { id: 'e5', from: 'pick', to: 'select', when: 'chosen' },
      { id: 'e6', from: 'pick', to: 'end', when: 'none' },
      { id: 'e7', from: 'select', to: 'match' },
      { id: 'e8', from: 'match', to: 'before' },
      // A borrower with no statements yet is loaded too: its quarters become its first statements.
      // A file that repeats what is on file is loaded too: each figure it holds is received again.
      { id: 'e9', from: 'before', to: block.understandEntry },
      ...blockExits(block, { loaded: 'recalculate', noFile: 'end', stopped: 'end' }),
      { id: 'e11', from: 'recalculate', to: 'certificate' },
      { id: 'e11b', from: 'certificate', to: 'file_certificate' },
      { id: 'e11c', from: 'file_certificate', to: 'after' },
      { id: 'e12', from: 'after', to: 'analyze' },
      { id: 'e13', from: 'analyze', to: 'review' },
      { id: 'e14', from: 'review', to: 'record', when: 'approved' },
      { id: 'e15', from: 'review', to: 'end', when: 'rejected' },
      { id: 'e16', from: 'record', to: 'final' },
      { id: 'e17', from: 'final', to: 'end' },
    ],
  };
}


/**
 * Financial review: the run starts on the borrower and the quarter. A person hands it every file the borrower
 * sent; each is read through its extraction map and the files are set side by side for one check. Each statement
 * file then stages as its own batch, so every value keeps its file, and a person approves them together. The
 * covenants, the certificate and the review notes follow as in Borrower financials.
 */
function financialReviewGraph(): WorkflowGraph {
  const X = 220;
  const at = (column: number, y = 160) => ({ x: X * column, y });
  const figures = { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' };
  const reviewId = '{{steps.read.reviewId}}';
  const stage = (id: string, label: string, screen: string, column: number, instructions: string, args: Record<string, unknown>, y = 160): WorkflowNode => ({
    id,
    type: 'stage',
    label,
    position: at(column, y),
    config: { screen, title: label, instructions, args, people: [], roles: [], dueInHours: null },
  });
  return {
    nodes: [
      startStep({ appliesTo: 'ISSUER', requiresRecords: true, inputs: [QUARTER_END] }),
      selectRecords(X, 160),
      { id: 'any', type: 'branch', label: 'Was a borrower chosen?', position: at(2), config: { path: 'steps.select.entityIds', op: 'truthy', value: null } },
      stage('files', "Choose the borrower's files", 'fin.review.files', 3, 'Tick every file the borrower sent for the quarter, or upload them, and put them in the order they load: a later file gives the later figure.', {
        expecting: 'Every file the borrower sent for the quarter: the financial package, any data workbook or budget, and the compliance certificate.',
        about: '{{steps.select.records}}',
      }),
      { id: 'before', type: 'tool', label: 'Financials on file', position: at(4, 40), config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      {
        id: 'read',
        type: 'tool',
        label: 'Read every file through its extraction map',
        position: at(5),
        config: { tool: 'read_financial_review', args: { issuerId: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}', instanceIds: '{{steps.files.result.instanceIds}}' }, allowWrite: true },
      },
      stage('maps', 'Check how each file was read', 'fin.review.maps', 6, 'Check each file was read as what it is, with the right extraction map, and look at the lines with no field and the lines two files give differently. Change a map on Import maps and read the files again, then confirm.', { reviewId }),
      { id: 'stage', type: 'tool', label: 'Stage each file', position: at(7), config: { tool: 'stage_financial_review', args: { reviewId }, allowWrite: true } },
      stage('quality', 'Check the staged files', 'fin.review.quality', 8, 'Correct any value that fails a check in each file, then approve them all to make them live, or discard them.', { reviewId }),
      { id: 'promote', type: 'tool', label: 'Load the files', position: at(9, 80), config: { tool: 'promote_financial_review', args: { reviewId, overrideReason: '{{steps.quality.result.overrideReason}}' }, allowWrite: true } },
      { id: 'discard', type: 'tool', label: 'Discard the staged files', position: at(9, 300), config: { tool: 'discard_financial_review', args: { reviewId }, allowWrite: true } },
      { id: 'loaded', type: 'branch', label: 'Did every file load?', position: at(10, 80), config: { path: 'steps.promote.loaded', op: 'truthy', value: null } },
      { id: 'recalculate', type: 'tool', label: 'Recalculate the covenants', position: at(11, 80), config: { tool: 'recalculate_borrower_covenants', args: figures, allowWrite: true } },
      {
        id: 'certificate',
        type: 'tool',
        label: 'Read the compliance certificate',
        position: at(12, 80),
        config: {
          tool: 'get_borrower_compliance',
          args: { issuerId: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}', instanceId: '{{steps.read.certificateInstanceId}}', packageInstanceId: '{{steps.read.packageInstanceId}}' },
          allowWrite: false,
        },
      },
      {
        id: 'file_certificate',
        type: 'tool',
        label: 'File the compliance certificate',
        position: at(13, 80),
        config: {
          tool: 'attach_stored_file',
          args: {
            instanceId: '{{steps.certificate.certificate.instanceId}}',
            typeCode: 'COMPLIANCE_CERTIFICATE',
            links: [{ entityId: '{{steps.select.entityIds}}', role: 'BORROWER' }, { entityId: '{{steps.certificate.deal.id}}', role: 'DEAL' }],
          },
          allowWrite: true,
        },
      },
      { id: 'after', type: 'tool', label: 'Financials and covenants now', position: at(14, 80), config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      {
        id: 'analyze',
        type: 'agent',
        label: 'Review trends and covenants',
        position: at(15, 80),
        config: {
          instructions: FINANCIAL_REVIEW_INSTRUCTIONS,
          tools: [...BORROWER_READ_TOOLS, 'get_financial_review', 'get_extraction_map'],
          proposable: ['save_borrower_review', 'record_borrower_covenant_value', 'set_up_covenants', 'add_attribute_alias', 'submit_manual_override'],
          showable: ['fin.borrower'],
          maxRounds: 40,
          provider: 'claude',
        },
      },
      {
        id: 'review',
        type: 'review',
        label: 'Approve the quarterly review',
        position: at(16, 80),
        config: {
          source: 'analyze',
          title: 'Approve the quarterly review',
          instructions:
            'Check each certificate value is the figure the borrower certified, read where the borrower stands, then the notes. Approve the notes to keep them on the quarter, and edit them first if you disagree with a finding. Waivers, cures and any notice to the borrower stay with you and the deal team.',
          skipWhenEmpty: true,
        },
      },
      { id: 'record', type: 'apply', label: 'Save the review notes', position: at(17, 0), config: { review: 'review' } },
      { id: 'final', type: 'tool', label: 'Where the borrower stands now', position: at(18, 0), config: { tool: 'get_borrower_financials', args: figures, allowWrite: false } },
      {
        // The issuer narrative closes the run: how complete the load is, from the review's own checks, then the quarter.
        // It is written on the borrower's deal, where the Narrative tab shows it, or on the borrower when it has none.
        id: 'narrative',
        type: 'tool',
        label: 'Write the borrower financial review',
        position: at(19, 80),
        config: {
          tool: 'request_narrative_run',
          args: { narrativeCode: 'BORROWER_FINANCIAL_REVIEW', entityId: '{{steps.certificate.deal.id}}', fallbackEntityId: '{{steps.select.entityIds}}', asOfDate: '{{input.periodEnd}}' },
          allowWrite: true,
        },
      },
      { id: 'end', type: 'end', label: 'End', position: at(20), config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'select' },
      { id: 'e1', from: 'select', to: 'any' },
      { id: 'e2', from: 'any', to: 'files', when: 'true' },
      { id: 'e3', from: 'any', to: 'end', when: 'false' },
      { id: 'e4', from: 'files', to: 'before', when: 'received' },
      { id: 'e5', from: 'files', to: 'end', when: 'none' },
      { id: 'e6', from: 'before', to: 'read' },
      { id: 'e7', from: 'read', to: 'maps' },
      { id: 'e8', from: 'maps', to: 'stage', when: 'confirmed' },
      { id: 'e9', from: 'maps', to: 'end', when: 'abandoned' },
      { id: 'e10', from: 'stage', to: 'quality' },
      { id: 'e11', from: 'quality', to: 'promote', when: 'approved' },
      { id: 'e12', from: 'quality', to: 'discard', when: 'discarded' },
      { id: 'e13', from: 'discard', to: 'end' },
      { id: 'e14', from: 'promote', to: 'loaded' },
      { id: 'e15', from: 'loaded', to: 'recalculate', when: 'true' },
      { id: 'e16', from: 'loaded', to: 'end', when: 'false' },
      { id: 'e17', from: 'recalculate', to: 'certificate' },
      { id: 'e18', from: 'certificate', to: 'file_certificate' },
      { id: 'e19', from: 'file_certificate', to: 'after' },
      { id: 'e20', from: 'after', to: 'analyze' },
      { id: 'e21', from: 'analyze', to: 'review' },
      { id: 'e22', from: 'review', to: 'record', when: 'approved' },
      { id: 'e23', from: 'review', to: 'narrative', when: 'rejected' },
      { id: 'e24', from: 'record', to: 'final' },
      { id: 'e25', from: 'final', to: 'narrative' },
      { id: 'e26', from: 'narrative', to: 'end' },
    ],
  };
}

/**
 * The data quality reviewer. Started from the data quality screen on the
 * records it shows, or by a trigger when a scan finds new failures. It reads
 * each record in context and proposes remediations, and it files suggestions
 * to improve the rules themselves. Its step runs as the DQ_REVIEWER agent, so
 * its work builds a track record and can earn autonomy.
 */
export const DQ_REVIEWER_CODE = 'DQ_REVIEWER';
export const DQ_REVIEW_WORKFLOW_CODE = 'DQ_REVIEW';

const DQ_REVIEWER_READS = [
  ...READ_TOOLS,
  'get_dq_review_plan',
  'get_dq_group_members',
  'search_entities',
  'get_attribute_usage',
  'analyze_attribute_values',
  'list_dq_rules',
  'preview_dq_rule',
  'list_dq_rule_suggestions',
  'list_data_patterns',
];

/** The changes the reviewer may propose: fixes to records, the client's own rules, and suggestions for shared ones. */
export const DQ_REVIEWER_CHANGES = ['submit_manual_override', 'resolve_dq_exception', 'add_attribute_list_value', 'save_dq_rule', 'set_dq_rule_for_client', 'suggest_dq_rule_change', 'set_data_pattern_status'];

/** What the setup on the data quality screen creates for a client that has no reviewer agent yet. */
export const DQ_REVIEWER_AGENT = {
  code: DQ_REVIEWER_CODE,
  name: 'Data quality reviewer',
  description: 'Reads records in context, proposes remediations from their history, their sources and related records, and suggests better data quality rules.',
  charter: [
    'You are the data quality reviewer for a private markets data platform. You care about data that is used: a value a compliance test, a calculation or a report reads matters more than one nothing reads, and you say which is which.',
    'You never invent a value. A remediation rests on evidence you can name: the same attribute in an earlier period, another source that sent it, a related record (the fund of a position, the issuer of a security, the borrower of a loan), or the same attribute on comparable records. Say which, and how strong it is.',
    'You rate confidence honestly. HIGH only when two independent things agree, such as a second source and the record\'s own history. Carrying a value forward from an earlier period is at most MEDIUM unless the attribute does not change over time.',
    'You look past the single record. When many records fail the same way, the cause is usually upstream (a source, a mapping, a rule), and you say so rather than patching each record.',
  ].join('\n\n'),
  toolNames: [...DQ_REVIEWER_READS, ...DQ_REVIEWER_CHANGES],
};

const DQ_REVIEW_INSTRUCTIONS = `Review the data quality of the groups this run covers, in context, and propose what would improve it.

The "Group the failures" step grouped them before you started, within the records the "Select records" step chose when it chose any: one group per rule failing on one entity type, one per required attribute missing on one type, and one per data pattern (PATTERN: what the latest data profile found in data no rule measures), ranked by impact. Each group comes with an evidence pack: how many records it covers and how many are checked, the failing values most often seen, what reads the attribute, its profile across every record of the type, the rule as written, and a few sample records. Work on those groups and no others, and do not propose a change to a record outside them. otherGroups lists what this run leaves for later; say in your summary that you left them. A run of a full pass (input.pass) covers, in each group, only the records new to the reviewer or whose value changed since it last saw them: the pack says so in onlyNewOrChanged, and propose_group_change covers only those.

The run may say what the person asked you to look at in {{input.focus}}. Start there, and still report anything serious you find on the way.

Decide each group once, not record by record. For each group, most valuable first:
1. Read its pack. The profile and the failing values usually show the cause: one source or mapping (an upstream problem), a rule that is wrong for these records, or values that really are missing or wrong.
2. Check the cause on two or three of the sample records, no more: get_field_lineage for what each source sent, get_temporal_history for what the value was before, get_entity for related records (a position's fund or security, a loan's borrower). Leave accepted failures alone.
3. Decide and propose, once for the group:
   - A value that holds for every record in the group, or for a part you can name: propose_group_change with the value, and where to narrow it (for example coupons containing "S +" are SOFR, so USD). Use one call per value. Never list the records yourself.
   - Records that need different values you cannot derive for the group: leave them out, and say in the summary how many and why.
   - A single record that needs its own change: propose_changes, one change.
   - A rule that is wrong for the group: see below. Do not also propose fixes to values the rule should not have failed.
   - A failure that is not a problem: resolve_dq_exception with FALSE_POSITIVE only if an exception record exists; otherwise say so in the summary.

A PATTERN group is not a failure: no rule checks its values yet, and its pack's pattern says what the profile found (a value far outside the usual range, off the usual format, a value that belongs to another kind of record such as a fixed-rate security with a floating spread, a move far larger than usual, an industry norm broken, or an attribute with no rule that a compliance test or report reads), with the evidence and, when one can be written, a candidate rule. Decide it once, as for the others, in one of three ways:
   - It calls for a rule: start from the candidate rule, widen or narrow it with analyze_attribute_values, try it with preview_dq_rule, and propose it as below. Name the pattern's figures in the rationale ("8 of 26 fixed-rate securities carry a spread; every floating one does").
   - Its records are wrong: propose the fixes as for any group (propose_group_change or propose_changes), with the evidence.
   - It is how this data really is: set_data_pattern_status with NORMAL and the reason in plain words ("Delayed-draw loans carry a ticking fee only before they fund"). It is not raised again unless it grows.
   A pattern that is both (a rule is right and a few records break it) gets the rule and the fixes. A move between dates cannot be a rule yet: fix the records or say it is normal, and say in the summary that a rule would need to compare periods.

Then look at the rules. Derive them from all of the data, not from these groups: analyze_attribute_values reads the attribute on every record of the type, with outliers, shapes, closed lists, moves since an earlier date (compareTo) and differences by group (groupBy). Look for:
- A rule that fails many records the same way, where the data is right: too strict or written wrongly.
- A problem no rule catches: a value far outside its usual range, a value off the shape nearly every other value has, a value outside the few the attribute ever takes, a date before another it must follow, a move between periods far larger than the attribute normally makes.
- A rule guarding a value a compliance test or a report reads, at LOW or MEDIUM severity, that should be higher.
- An attribute of this client's own, which no shared rule can know about.
Set every bound, list or shape from the profile, and say in the rationale how many records it covers and which it would fail. Try every expression with preview_dq_rule. Check list_dq_rules and list_dq_rule_suggestions first, so you do not repeat a rule or a suggestion that is open or was declined.

How to propose a rule depends on whose it is. list_dq_rules says each rule's scope:
- The client's own rules (scope CLIENT), and new rules that only this client needs: save_dq_rule. A reviewer in this client approves it, and it takes effect for this client's records only.
- A shared rule (scope SHARED) that does not suit this client: set_dq_rule_for_client to switch it off here, with the reason, and save_dq_rule for the client's own version, the second depending on the first.
- A shared rule that is wrong for everyone, or a new rule every client would want: suggest_dq_rule_change. It goes to a tenant admin and changes nothing until they accept it.

Give every fix a reason: why, in a few plain words, worded exactly the same for every change made on the same grounds ("SOFR-priced line, so USD"). The person approves changes that set the same value for the same reason together, so a reason worded two ways splits one decision in two. The tool's reply lists the reasons recorded so far; reuse one word for word when the grounds are the same. What is particular to one record goes in its rationale.

Write evidence and rationale for a business reader: name the source, the period and the value, in plain words, and never a tool name, a field code in code formatting, a rule code, or a record id. Name a rule by its display name. "The administrator's September pack gives NAV 412.6m" is evidence; "get_field_lineage returned 412600000" is not.

In your summary, say which groups you decided and how (data patterns included) (how many records each decision covers and how sure you are), what you left and why, any pattern that points upstream (a source, a mapping), and the rule suggestions you made.`;

const DQ_REVIEW_TEMPLATE: WorkflowTemplate = {
  code: DQ_REVIEW_WORKFLOW_CODE,
  name: 'Data quality review',
  description:
    'The failures in scope are grouped first (one group per rule and entity type, one per missing required attribute and type, and one per data pattern the latest data profile found in data no rule measures) and ranked by impact, with an evidence pack for each. An agent decides each group once, in context, and proposes one change for every record it covers; it also suggests new or better data quality rules. A person approves what is applied.',
  inputExample: { filters: FILTERS_EXAMPLE, groups: ['MISSING:POSITION_CURRENCY:POSITION'], focus: 'Missing maturity dates on loans' },
  graph: {
    nodes: [
      startStep({ inputs: [{ key: 'focus', label: 'What to look at', type: 'text', help: 'Optional. A rule, an attribute, or a question, such as "why are NAV dates late".' }] }),
      selectRecords(220, 160),
      {
        id: 'plan',
        type: 'tool',
        label: 'Group the failures',
        position: { x: 360, y: 260 },
        config: {
          tool: 'get_dq_review_plan',
          args: {
            entityIds: '{{steps.select.entityIds}}',
            ruleCodes: '{{input.ruleCodes}}',
            groups: '{{input.groups}}',
            passId: '{{input.pass.id}}',
            passRun: '{{input.pass.run}}',
          },
          allowWrite: false,
        },
      },
      {
        id: 'review_data',
        type: 'agent',
        label: 'Review the data in context',
        position: { x: 480, y: 160 },
        config: {
          agent: DQ_REVIEWER_CODE,
          instructions: DQ_REVIEW_INSTRUCTIONS,
          tools: DQ_REVIEWER_READS,
          proposable: DQ_REVIEWER_CHANGES,
          maxRounds: 24,
          provider: 'claude',
        },
      },
      {
        id: 'review',
        type: 'review',
        label: 'Approve data fixes and rule suggestions',
        position: { x: 760, y: 160 },
        config: {
          source: 'review_data',
          title: 'Approve data fixes and rule suggestions',
          instructions: 'Approve the fixes you agree with and answer any question on a value. A rule suggestion you approve is filed for a tenant admin; it does not change the rule yet.',
          skipWhenEmpty: true,
          // The person who asks for a review decides it, on the data quality screen.
          separateReviewer: false,
        },
      },
      { id: 'apply', type: 'apply', label: 'Apply approved changes', position: { x: 1020, y: 100 }, config: { review: 'review' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 1260, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'select' },
      { id: 'ep', from: 'select', to: 'plan' },
      { id: 'e1', from: 'plan', to: 'review_data' },
      { id: 'e2', from: 'review_data', to: 'review' },
      { id: 'e3', from: 'review', to: 'apply', when: 'approved' },
      { id: 'e4', from: 'review', to: 'end', when: 'rejected' },
      { id: 'e5', from: 'apply', to: 'end' },
    ],
  },
};

/**
 * The cash rule finder (docs/CASH_RULES.md). Reads where cash goes unmatched across funds and periods,
 * drafts rules, tests each against what people decided in past periods, and proposes only the rules that
 * pass. A proposal pairs nothing: a controller who did not propose it approves it on the cash
 * reconciliation's Match rules tab, it runs in shadow for a close, and only then is it turned on.
 */
export const CASH_RULE_FINDER_CODE = 'CASH_RULE_FINDER';
export const CASH_RULE_REVIEW_WORKFLOW_CODE = 'CASH_RULE_REVIEW';

const CASH_RULE_FINDER_READS = ['get_cash_break_plan', 'backtest_cash_rule', 'list_cash_rules', 'get_cash_reconciliation', 'list_fund_closes', 'get_entity'];
/** The finder's only change: a proposed rule, which waits for a controller (writeUp, kept without a review step). */
export const CASH_RULE_FINDER_CHANGES = ['propose_cash_rule'];

export const CASH_RULE_FINDER_AGENT = {
  code: CASH_RULE_FINDER_CODE,
  name: 'Cash rule finder',
  description: 'Reads unmatched cash across funds and periods, tests candidate matching rules against what people decided, and proposes the rules that pass for a controller to approve.',
  charter: [
    'You are the cash rule finder for a private markets fund administrator. Your job is to widen what the cash matching rules pair automatically without ever making a wrong pair. A rule that pairs wrongly costs more than the breaks it clears.',
    'You never decide a pairing and never turn a rule on. You propose rules; a controller who did not propose them approves, they run in shadow for a close, and a person turns them on.',
    'You propose a rule only when its backtest shows no wrong pair, pairs in at least two periods, and at least three breaks or hand pairs cleared. A rule that pairs on amount alone is weak evidence even when it passes: narrow it by counterparty, description, flow type or a pairing key first, and say how sure you are.',
    'Some breaks are not rule problems. Bank cash with nothing on our side is a missing booking; expected cash that never arrived is a collection question. Say so in your summary and propose no rule for them.',
    'Write for a controller: name counterparties, funds and periods in plain words, give counts and amounts, never a tool name or a record id.',
  ].join('\n\n'),
  toolNames: [...CASH_RULE_FINDER_READS, ...CASH_RULE_FINDER_CHANGES],
};

const CASH_RULE_REVIEW_INSTRUCTIONS = `Find matching rules that would pair cash the current rules leave open, test them, and propose the ones that pass.

The "Group the breaks" step read each fund's last few periods before you started and grouped what was left unmatched: pairs people made by hand that no rule makes (HAND_PAIRS, the best evidence), open lines that look alike (OPEN_PAIRS), bank cash with no cash flow (NO_CASH_FLOW) and expected cash with no bank line (NO_BANK_CASH). Each group has a signature and, where one fits, a draft rule. Work through the groups, most valuable first. The run may say what the person asked you to look at in {{input.focus}}; start there.

For each HAND_PAIRS or OPEN_PAIRS group:
1. Read list_cash_rules for one of its funds. Skip a group a rule in place already covers, and do not propose again a rule a controller rejected or retired unless what they said no longer holds; say which you skipped.
2. Start from the draft and narrow it until it says what the lines have in common: the counterparty as the bank gives it, a word the descriptions share, the flow type, the lag, how far amounts differ and why. A difference with a reason (withholding tax, an agent's fee) goes in the rule's difference with that reason, never as a wide tolerance. Where the bank line names the loan or security, use a pairing key. Mark a rule first only when the exact rule breaks ties the wrong way for these lines.
3. Run backtest_cash_rule over the funds in the run. Read the wrong pairs it lists: each is a pair the rule would make that a person decided differently. Tighten and test again; at most three tries a group.
4. Propose it with propose_cash_rule only when verdict.meetsBar is true. reason says in one sentence what the rule pairs and why that is right, with the counts the backtest gave. Leave the group if it never meets the bar, and say why.

For NO_CASH_FLOW and NO_BANK_CASH groups propose nothing: say in the summary what they look like (a fee not booked, a missing distribution, a late payer) so a person can act.

In your summary: each rule you proposed with what it would have cleared and in how many periods, each group you left and why, the groups that are not rule problems, and how many breaks stay open.`;

const CASH_RULE_REVIEW_TEMPLATE: WorkflowTemplate = {
  code: CASH_RULE_REVIEW_WORKFLOW_CODE,
  name: 'Cash rule review',
  description:
    'The cash left unmatched in each fund\'s last few periods is grouped by what the lines have in common. An agent drafts a matching rule for each group, tests it against what people decided in past periods, and proposes only the rules with no wrong pair that recur. A controller who did not propose a rule approves it on the cash reconciliation\'s Match rules tab; it runs in shadow for a close before it is turned on.',
  inputExample: { filters: FILTERS_EXAMPLE, periods: 4, focus: 'Withholding tax on interest' },
  graph: {
    nodes: [
      startStep({
        appliesTo: 'FUND',
        inputs: [
          { key: 'periods', label: 'Periods to read', type: 'number', help: 'Each fund\'s last few periods, newest first. Leave blank for 4; at most 6.' },
          { key: 'focus', label: 'What to look at', type: 'text', help: 'Optional. A counterparty or a kind of break, such as "withholding tax on interest".' },
        ],
      }),
      selectRecords(220, 160),
      {
        id: 'plan',
        type: 'tool',
        label: 'Group the breaks',
        position: { x: 440, y: 160 },
        config: { tool: 'get_cash_break_plan', args: { fundIds: '{{steps.select.entityIds}}', periods: '{{input.periods}}' }, allowWrite: false },
      },
      {
        id: 'find',
        type: 'agent',
        label: 'Draft, test and propose rules',
        position: { x: 680, y: 160 },
        config: {
          agent: CASH_RULE_FINDER_CODE,
          instructions: CASH_RULE_REVIEW_INSTRUCTIONS,
          tools: CASH_RULE_FINDER_READS,
          proposable: CASH_RULE_FINDER_CHANGES,
          maxRounds: 24,
          provider: 'claude',
        },
      },
      // Kept without a review: a proposed rule pairs nothing until a controller approves it on the Match rules tab
      // (docs/WORKFLOWS.md, "Keeping write-ups"; docs/CASH_RULES.md).
      { id: 'keep', type: 'apply', label: 'Keep the proposed rules', position: { x: 920, y: 160 }, config: { source: 'find' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 1160, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'select' },
      { id: 'e1', from: 'select', to: 'plan' },
      { id: 'e2', from: 'plan', to: 'find' },
      { id: 'e3', from: 'find', to: 'keep' },
      { id: 'e4', from: 'keep', to: 'end' },
    ],
  },
};

/**
 * Screening alert review (docs/INVESTOR_KYC_AML.md 4.2). Started when a screening result with
 * potential matches comes in, from onboarding, a rescreen or a provider's ongoing monitoring.
 * An agent compares each hit with our record and proposes False positive, True match or
 * Escalate; a person approves, as many as the client's policy asks for the hit's list (two for
 * any sanctions hit, a false positive included); the Apply step writes the dispositions.
 */
export const SCREENING_REVIEWER_CODE = 'KYC_SCREENING_REVIEWER';
export const SCREENING_REVIEW_CODE = 'SCREENING_ALERT_REVIEW';

const SCREENING_REVIEWER_READS = ['get_screening_review_plan', 'get_entity'];
export const SCREENING_REVIEWER_CHANGES = ['decide_screening_hit'];

export const SCREENING_REVIEWER_AGENT = {
  code: SCREENING_REVIEWER_CODE,
  name: 'Screening reviewer',
  description: 'Compares each sanctions, PEP and adverse media hit with the investor\'s or party\'s own record and proposes false positive, true match or escalate, with the fields that agree and differ.',
  charter: [
    'You are the screening reviewer for a private markets firm\'s investor compliance team. You decide nothing: you propose, and compliance officers approve.',
    'A hit is a list record that may be the person or company we screened. You compare the list record with our record field by field and say which fields agree, which differ and which you cannot compare. A name alone is weak evidence: many people share a name.',
    'Propose False positive only when a field that identifies a person differs (a date of birth, or a nationality and residence together), and say which. Propose True match when the name and a date of birth agree, or the name agrees and the details name the same role or company. Propose Escalate when you cannot tell: say what would settle it.',
    'Never reveal or guess our record\'s restricted values. You see only whether they agree.',
    'Write for a compliance officer: plain words, the list and programme by name, no record ids, no tool names.',
  ].join('\n\n'),
  toolNames: [...SCREENING_REVIEWER_READS, ...SCREENING_REVIEWER_CHANGES],
};

const SCREENING_REVIEW_INSTRUCTIONS = `Decide each open hit the "Read the hits" step returned, once, and propose a disposition for it with decide_screening_hit.

For each hit, sanctions first:
1. Read its comparison: for name, born, nationality and residence, whether the list record agrees with our record, partly agrees (names), differs or cannot be compared. Read its details and programme: they often name a role, a company or a place.
2. Decide:
   - FALSE_POSITIVE when a field that identifies a person differs: a date of birth (a year-only date that is another year counts), or nationality and residence both.
   - TRUE_MATCH when the name agrees and the date of birth agrees, or the details name the same role or company the person holds with the investor.
   - ESCALATED when nothing identifying can be compared, or the fields point both ways.
3. Propose it with decide_screening_hit. reason names the fields that agree and those that differ, with the list's values ("born 1981 on the list, a different year on our record; nationality agrees; residence differs"). Never state our record's own date of birth, address or identity numbers.

Do not decide a hit the plan does not list. In your summary: each hit with what you proposed and how sure you are, and any investor that stays On hold because a sanctions hit is a true match or escalated.`;

const SCREENING_REVIEW_TEMPLATE: WorkflowTemplate = {
  code: SCREENING_REVIEW_CODE,
  name: 'Screening alert review',
  description:
    'Started when a screening result with potential matches comes in. Each open hit is compared with the investor\'s or party\'s own record, field by field. An agent proposes False positive, True match or Escalate with its reasons; compliance officers approve, as many as the client\'s policy asks for (two for a sanctions hit); then the dispositions are written. A sanctions hit holds the investor until it is decided.',
  inputExample: { resultIds: [] },
  graph: {
    nodes: [
      startStep({ inputs: [{ key: 'resultIds', label: 'Screening results', type: 'text', help: 'The screening results to review, by record id. A provider\'s result fills this in.' }] }),
      {
        id: 'plan',
        type: 'tool',
        label: 'Read the hits',
        position: { x: 220, y: 160 },
        config: { tool: 'get_screening_review_plan', args: { resultIds: '{{input.resultIds}}', hitIds: '{{input.hitIds}}' }, allowWrite: false },
      },
      {
        id: 'compare',
        type: 'agent',
        label: 'Compare each hit',
        position: { x: 460, y: 160 },
        config: {
          agent: SCREENING_REVIEWER_CODE,
          instructions: SCREENING_REVIEW_INSTRUCTIONS,
          tools: SCREENING_REVIEWER_READS,
          proposable: SCREENING_REVIEWER_CHANGES,
          maxRounds: 12,
          provider: 'claude',
        },
      },
      {
        id: 'review',
        type: 'review',
        label: 'Decide the hits',
        position: { x: 700, y: 160 },
        config: {
          source: 'compare',
          title: 'Decide the screening hits',
          instructions: 'Check each proposed disposition against the comparison on the investor\'s Alerts tab or the Review queue. Change a disposition or its reason before approving if you disagree. A sanctions hit needs two approvers, a false positive included.',
          approvals: '{{steps.plan.approvalsNeeded}}',
          separateReviewer: true,
          dueInHours: 24,
          // A sanctions decision always stays with people, whatever the agent has earned.
          allowAutonomy: false,
        },
      },
      { id: 'apply', type: 'apply', label: 'Write the dispositions', position: { x: 940, y: 100 }, config: { review: 'review' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 1180, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'plan' },
      { id: 'e1', from: 'plan', to: 'compare' },
      { id: 'e2', from: 'compare', to: 'review' },
      { id: 'e3', from: 'review', to: 'apply', when: 'approved' },
      { id: 'e4', from: 'review', to: 'end', when: 'rejected' },
      { id: 'e5', from: 'apply', to: 'end' },
    ],
  },
};

/**
 * Investor KYC review, KYC refresh, AML alert review and Administrator KYC report
 * (docs/INVESTOR_KYC_AML.md 4.1, 4.3, 4.5, 4.6). An agent proposes, a person approves, a fixed
 * step applies: a case's outcome is written only by an Apply step, so every status, rating and
 * disposition has a run and an approver behind it.
 */
export const KYC_REVIEW_CODE = 'INVESTOR_KYC_REVIEW';
export const KYC_REFRESH_CODE = 'KYC_REFRESH';
export const AML_REVIEW_CODE = 'AML_ALERT_REVIEW';
export const ADMIN_REPORT_CODE = 'ADMINISTRATOR_KYC_REPORT';
export const KYC_EVIDENCE_READER_CODE = 'KYC_EVIDENCE_READER';
export const KYC_CASE_REVIEWER_CODE = 'KYC_CASE_REVIEWER';
export const AML_REVIEWER_CODE = 'AML_ALERT_REVIEWER';

const KYC_CASE_READS = ['get_kyc_case_plan', 'search_documents', 'get_document_section', 'get_entity'];

export const KYC_AGENTS = [
  {
    code: KYC_EVIDENCE_READER_CODE,
    name: 'KYC evidence reader',
    description: 'Reads the documents an investor sends for a KYC case and proposes each requirement\'s status: received, verified with its expiry, or rejected with why.',
    charter: [
      'You read KYC evidence for a private markets firm\'s compliance team. You decide nothing: you propose, and a compliance officer confirms.',
      'A requirement is verified only when its document is for that party (the name matches the party\'s), legible, in date, and says what the requirement asks. Otherwise it is received (a person must look) or rejected (it is the wrong document, expired, or for someone else), and you say which and why.',
      'Never copy identity numbers, birth dates or addresses into a reason. Say "the passport is in date until March 2031", not the number.',
      'Write for a compliance officer: plain words, the document by its title, no record ids, no tool names.',
    ].join('\n\n'),
    toolNames: [...KYC_CASE_READS, 'set_kyc_requirement'],
  },
  {
    code: KYC_CASE_REVIEWER_CODE,
    name: 'KYC case reviewer',
    description: 'Summarises a KYC case for its approvers and proposes the decision: approve at the proposed rating, approve with conditions, or reject, with the rationale.',
    charter: [
      'You prepare KYC decisions for a private markets firm\'s compliance team. You decide nothing: you propose, and approvers decide (two for a High-risk investor).',
      'Propose APPROVED only when nothing blocks it: every blocking requirement verified or waived, ownership traced, every beneficial owner identified and screened, no open sanctions match. Keep the proposed rating unless the evidence says otherwise, and then give the reason for the override.',
      'Propose APPROVED_WITH_CONDITIONS when a gap can follow approval safely, naming what and by when. Propose REJECTED when the investor cannot be accepted, and say why.',
      'Write the rationale for the file: what was checked, what it showed, the score and its largest factors. No identity values, no record ids, no tool names.',
    ].join('\n\n'),
    toolNames: [...KYC_CASE_READS, 'decide_kyc_case'],
  },
  {
    code: AML_REVIEWER_CODE,
    name: 'AML alert reviewer',
    description: 'Gathers an AML alert\'s investor, parties and money movements into a summary and proposes clearing or escalating it.',
    charter: [
      'You review transaction-monitoring alerts for a private markets firm\'s money laundering reporting officer. You decide nothing: you propose, and a person decides.',
      'Propose CLEARED only when the movement is explained by what is on file (an account in a party\'s name, a known custodian or trustee) and say what explains it. Otherwise propose ESCALATED with what is unexplained.',
      'Never propose REPORTED: whether to file a suspicious activity report is the MLRO\'s decision alone. Never mention a report to anyone outside compliance.',
      'Plain words, amounts with their currency, no record ids, no tool names.',
    ].join('\n\n'),
    toolNames: ['get_aml_alert_plan', 'get_entity', 'decide_aml_alert'],
  },
] as const;

const EVIDENCE_INSTRUCTIONS = `Read the case with get_kyc_case_plan, then each document filed on it (search_documents, get_document_section).

For each requirement that is OUTSTANDING or RECEIVED, find its document and propose its status with set_kyc_requirement:
- VERIFIED when the document is for that party, legible, in date and says what is asked. For an identity document give expiresOn, its own expiry.
- RECEIVED when a document is there but a person must look (unclear, partly legible, a translation needed).
- REJECTED, with note, when it is the wrong document, expired, or for someone else.
Leave alone a requirement with no document yet. In your summary: what arrived, what is still missing, and anything that does not match the party it is for.`;

const CASE_DECISION_INSTRUCTIONS = `Read the case with get_kyc_case_plan and the assessment the "Assess risk" step returned. Propose one decision with decide_kyc_case:
- APPROVED at the proposed rating when nothing blocks it.
- APPROVED_WITH_CONDITIONS when a gap can safely follow approval: conditions say what and by when.
- REJECTED when the investor cannot be accepted.
The rationale is for the file: what was checked, what it showed, the score and its largest factors. A rating other than the proposed one needs overrideReason.`;

const AML_INSTRUCTIONS = `Read the alerts with get_aml_alert_plan. For each open alert, propose CLEARED or ESCALATED with decide_aml_alert, and a reason that says what explains the movement or what does not. Never propose REPORTED. In your summary: each alert, what you proposed, and what the MLRO should look at.`;

const ADMIN_CHECK_INSTRUCTIONS = `For each Administrator report case the "Record the report" step returned, read it with get_kyc_case_plan and compare the administrator's report (on the case's conditions) with what the platform knows: a party or owner the administrator did not list, an open screening match the report does not mention, a rating lower than the platform's score gives, a review date already past. Propose decide_kyc_case APPROVED at the administrator's rating when nothing differs; when something differs, propose APPROVED_WITH_CONDITIONS or REJECTED and say what must be answered with the administrator.`;

const KYC_REVIEW_TEMPLATE: WorkflowTemplate = {
  code: KYC_REVIEW_CODE,
  name: 'Investor KYC review',
  description:
    'Onboards an investor, a new subscription or a refresh: opens the case, adds what the client\'s rules ask for, asks the investor\'s contact for documents through a sign-in link, reads them, checks screening, scores the risk, and puts the decision to approvers (two for High risk). Only the Apply step writes the investor\'s KYC status, rating and next review.',
  inputExample: { filters: FILTERS_EXAMPLE, caseType: 'ONBOARDING', contactEmail: '' },
  graph: {
    nodes: [
      startStep({ appliesTo: 'INVESTOR', requiresRecords: true, inputs: [
        { key: 'caseType', label: 'Case type', type: 'text', help: 'ONBOARDING, NEW_SUBSCRIPTION, PERIODIC_REFRESH or TRIGGER_EVENT.' },
        { key: 'contactEmail', label: 'Investor contact', type: 'text', help: 'Who the request for documents goes to.' },
      ] }),
      selectRecords(100, 160),
      { id: 'open', type: 'tool', label: 'Open the case', position: { x: 200, y: 160 }, config: { tool: 'open_kyc_case', args: { investorId: '{{steps.select.entityIds}}', caseType: '{{input.caseType}}', trigger: '{{input.trigger}}', commitmentId: '{{input.commitmentId}}' }, allowWrite: true } },
      { id: 'requirements', type: 'tool', label: 'Add the requirements', position: { x: 400, y: 160 }, config: { tool: 'add_kyc_requirements', args: { caseId: '{{steps.open.caseId}}' }, allowWrite: true } },
      {
        id: 'ask', type: 'form', label: 'Ask the investor', position: { x: 600, y: 160 },
        config: {
          title: 'Documents for your KYC review',
          instructions: 'Please upload the documents listed in our request and tell us who owns and controls the investor. You sign in with a code sent to this address before the form opens.',
          fields: [
            { key: 'ownership', label: 'Who owns and controls the investor', type: 'longtext', required: false },
            { key: 'identity', label: 'Identity documents', type: 'file', documentType: 'KYC_IDENTITY', links: [{ entityId: '{{steps.open.investorId}}' }, { entityId: '{{steps.open.caseId}}' }] },
            { key: 'corporate', label: 'Corporate documents', type: 'file', documentType: 'KYC_CORPORATE', links: [{ entityId: '{{steps.open.investorId}}' }, { entityId: '{{steps.open.caseId}}' }] },
            { key: 'tax', label: 'Tax forms', type: 'file', documentType: 'KYC_TAX_FORM', links: [{ entityId: '{{steps.open.investorId}}' }, { entityId: '{{steps.open.caseId}}' }] },
          ],
          people: [], roles: [], external: true, externalEmail: '{{input.contactEmail}}', signInRequired: true, dueInHours: 336,
        },
      },
      { id: 'read', type: 'agent', label: 'Read the evidence', position: { x: 800, y: 160 }, config: { agent: KYC_EVIDENCE_READER_CODE, instructions: EVIDENCE_INSTRUCTIONS, tools: KYC_CASE_READS, proposable: ['set_kyc_requirement'], maxRounds: 24, provider: 'claude' } },
      { id: 'confirm', type: 'review', label: 'Confirm the evidence', position: { x: 1000, y: 160 }, config: { source: 'read', title: 'Confirm what the evidence shows', instructions: 'Check each requirement the reader proposes against its document. Change a status or expiry before approving if you disagree.', approvals: 1, dueInHours: 48 } },
      { id: 'evidence', type: 'apply', label: 'Write the requirements', position: { x: 1200, y: 100 }, config: { review: 'confirm' } },
      { id: 'screening', type: 'tool', label: 'Check screening', position: { x: 1400, y: 160 }, config: { tool: 'get_kyc_screening_status', args: { caseId: '{{steps.open.caseId}}' }, allowWrite: false } },
      { id: 'screened', type: 'branch', label: 'Everyone screened, no match open?', position: { x: 1600, y: 160 }, config: { path: 'steps.screening.ready', op: 'truthy', value: null } },
      {
        id: 'wait', type: 'form', label: 'Wait for screening', position: { x: 1800, y: 260 },
        config: {
          title: 'Screening outstanding on a KYC case', instructions: 'Some names are not screened yet, or a match waits on the Screening alert review. Confirm once the results are in and every match is decided.',
          fields: [{ key: 'done', label: 'Every name is screened and every match decided', type: 'yesno', required: true }],
          people: [], roles: [], external: false, externalEmail: '', dueInHours: 72,
        },
      },
      { id: 'together', type: 'join', label: 'Screening done', position: { x: 2000, y: 160 }, config: {} },
      { id: 'assess', type: 'tool', label: 'Assess risk', position: { x: 2200, y: 160 }, config: { tool: 'assess_kyc_case', args: { caseId: '{{steps.open.caseId}}' }, allowWrite: true } },
      { id: 'propose', type: 'agent', label: 'Propose the decision', position: { x: 2400, y: 160 }, config: { agent: KYC_CASE_REVIEWER_CODE, instructions: CASE_DECISION_INSTRUCTIONS, tools: KYC_CASE_READS, proposable: ['decide_kyc_case'], maxRounds: 12, provider: 'claude' } },
      {
        id: 'approve', type: 'review', label: 'Approve', position: { x: 2600, y: 160 },
        config: { source: 'propose', title: 'Decide the KYC case', instructions: 'Read the case on the investor\'s KYC tab. An override of the proposed rating needs its reason. The person who started the case cannot approve it.', approvals: '{{steps.assess.approvalsNeeded}}', separateReviewer: true, dueInHours: 72, allowAutonomy: false },
      },
      { id: 'apply', type: 'apply', label: 'Write the decision', position: { x: 2800, y: 100 }, config: { review: 'approve' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 3000, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'select' },
      { id: 'e0b', from: 'select', to: 'open' },
      { id: 'e1', from: 'open', to: 'requirements' },
      { id: 'e2', from: 'requirements', to: 'ask' },
      { id: 'e3', from: 'ask', to: 'read', when: 'submitted' },
      { id: 'e3b', from: 'ask', to: 'end', when: 'declined' },
      { id: 'e4', from: 'read', to: 'confirm' },
      { id: 'e5', from: 'confirm', to: 'evidence', when: 'approved' },
      { id: 'e5b', from: 'confirm', to: 'screening', when: 'rejected' },
      { id: 'e6', from: 'evidence', to: 'screening' },
      { id: 'e7', from: 'screening', to: 'screened' },
      { id: 'e8', from: 'screened', to: 'together', when: 'true' },
      { id: 'e9', from: 'screened', to: 'wait', when: 'false' },
      { id: 'e10', from: 'wait', to: 'together', when: 'submitted' },
      { id: 'e10b', from: 'wait', to: 'end', when: 'declined' },
      { id: 'e11', from: 'together', to: 'assess' },
      { id: 'e12', from: 'assess', to: 'propose' },
      { id: 'e13', from: 'propose', to: 'approve' },
      { id: 'e14', from: 'approve', to: 'apply', when: 'approved' },
      { id: 'e15', from: 'approve', to: 'end', when: 'rejected' },
      { id: 'e16', from: 'apply', to: 'end' },
    ],
  },
};

const KYC_REFRESH_TEMPLATE: WorkflowTemplate = {
  code: KYC_REFRESH_CODE,
  name: 'KYC refresh',
  description:
    'Run daily on a schedule. Every investor whose next KYC review is past or within the policy\'s notice, and that has no open case, gets a Periodic refresh case and its own Investor KYC review, which asks only for what is expired or new.',
  inputExample: { limit: 50 },
  graph: {
    nodes: [
      startStep({ inputs: [{ key: 'limit', label: 'Most investors a run', type: 'number', help: 'Default 50.' }] }),
      { id: 'refresh', type: 'tool', label: 'Open refresh cases', position: { x: 240, y: 160 }, config: { tool: 'open_kyc_refresh_cases', args: { limit: '{{input.limit}}' }, allowWrite: true } },
      { id: 'end', type: 'end', label: 'End', position: { x: 480, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'refresh' },
      { id: 'e1', from: 'refresh', to: 'end' },
    ],
  },
};

const AML_REVIEW_TEMPLATE: WorkflowTemplate = {
  code: AML_REVIEW_CODE,
  name: 'AML alert review',
  description:
    'Started when a monitoring rule raises AML alerts. An agent gathers each alert\'s investor, parties and money movements and proposes clearing or escalating it; a person decides. Whether to file a suspicious activity report is the MLRO\'s alone, recorded on the alert by someone with the SAR permission.',
  inputExample: { alertIds: [] },
  graph: {
    nodes: [
      startStep({ inputs: [{ key: 'alertIds', label: 'AML alerts', type: 'text', help: 'The alerts to review, by record id.' }] }),
      { id: 'plan', type: 'tool', label: 'Read the alerts', position: { x: 220, y: 160 }, config: { tool: 'get_aml_alert_plan', args: { alertIds: '{{input.alertIds}}' }, allowWrite: false } },
      { id: 'review', type: 'agent', label: 'Explain each alert', position: { x: 460, y: 160 }, config: { agent: AML_REVIEWER_CODE, instructions: AML_INSTRUCTIONS, tools: ['get_aml_alert_plan', 'get_entity'], proposable: ['decide_aml_alert'], maxRounds: 12, provider: 'claude' } },
      { id: 'decide', type: 'review', label: 'Clear or escalate', position: { x: 700, y: 160 }, config: { source: 'review', title: 'Decide the AML alerts', instructions: 'Clear an alert only when the movement is explained by what is on file. Escalate the rest for the MLRO.', approvals: 1, separateReviewer: true, dueInHours: 48, allowAutonomy: false } },
      { id: 'apply', type: 'apply', label: 'Write the decisions', position: { x: 940, y: 100 }, config: { review: 'decide' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 1180, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'plan' },
      { id: 'e1', from: 'plan', to: 'review' },
      { id: 'e2', from: 'review', to: 'decide' },
      { id: 'e3', from: 'decide', to: 'apply', when: 'approved' },
      { id: 'e4', from: 'decide', to: 'end', when: 'rejected' },
      { id: 'e5', from: 'apply', to: 'end' },
    ],
  },
};

const ADMIN_REPORT_TEMPLATE: WorkflowTemplate = {
  code: ADMIN_REPORT_CODE,
  name: 'Administrator KYC report',
  description:
    'Started when a fund administrator\'s KYC report arrives, for funds whose KYC the administrator runs. Each line becomes an Administrator report case; an agent checks it against what the platform knows; one person accepts each case or queries it. The administrator\'s status is never typed in by hand.',
  inputExample: { lines: [] },
  graph: {
    nodes: [
      startStep({ inputs: [{ key: 'lines', label: 'Report lines', type: 'text', help: 'One per investor and fund: investorId, fundId, status, rating, approvedOn, nextReview, reportRef.' }] }),
      { id: 'record', type: 'tool', label: 'Record the report', position: { x: 220, y: 160 }, config: { tool: 'record_administrator_report', args: { lines: '{{input.lines}}' }, allowWrite: true } },
      { id: 'check', type: 'agent', label: 'Check each case', position: { x: 460, y: 160 }, config: { agent: KYC_CASE_REVIEWER_CODE, instructions: ADMIN_CHECK_INSTRUCTIONS, tools: KYC_CASE_READS, proposable: ['decide_kyc_case'], maxRounds: 24, provider: 'claude' } },
      { id: 'accept', type: 'review', label: 'Accept', position: { x: 700, y: 160 }, config: { source: 'check', title: 'Accept the administrator\'s KYC', instructions: 'A difference the checker found must be answered with the administrator before the case is accepted.', approvals: 1, dueInHours: 72 } },
      { id: 'apply', type: 'apply', label: 'Write the decisions', position: { x: 940, y: 100 }, config: { review: 'accept' } },
      { id: 'end', type: 'end', label: 'End', position: { x: 1180, y: 160 }, config: {} },
    ],
    edges: [
      { id: 'e0', from: 'start', to: 'record' },
      { id: 'e1', from: 'record', to: 'check' },
      { id: 'e2', from: 'check', to: 'accept' },
      { id: 'e3', from: 'accept', to: 'apply', when: 'approved' },
      { id: 'e4', from: 'accept', to: 'end', when: 'rejected' },
      { id: 'e5', from: 'apply', to: 'end' },
    ],
  },
};

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  {
    code: 'DATA_CLEANUP',
    name: 'Data cleanup',
    description:
      'For the records a run is started with, or for all of them: finds open data quality exceptions, has an agent investigate each one and propose a fix, waits for a person to review the proposals, applies the approved ones, and reports what is left.',
    inputExample: { filters: FILTERS_EXAMPLE, limit: 20 },
    graph: {
      nodes: [
        startStep({ inputs: [LIMIT] }),
        selectRecords(220, 160),
        {
          id: 'scan',
          type: 'tool',
          label: 'Find open exceptions',
          position: { x: 460, y: 160 },
          config: {
            tool: 'list_dq_exceptions',
            args: { status: 'OPEN', entityIds: '{{steps.select.entityIds}}', first: '{{input.limit}}' },
            allowWrite: false,
          },
        },
        { id: 'any', type: 'branch', label: 'Anything to fix?', position: { x: 720, y: 160 }, config: { path: 'steps.scan.exceptions', op: 'truthy', value: null } },
        {
          id: 'investigate',
          type: 'agent',
          label: 'Investigate and propose fixes',
          position: { x: 980, y: 60 },
          config: { instructions: CLEANUP_INSTRUCTIONS, tools: READ_TOOLS, proposable: ['submit_manual_override', 'resolve_dq_exception', 'add_attribute_list_value'], maxRounds: 30, provider: 'claude' },
        },
        {
          id: 'review',
          type: 'review',
          label: 'Approve the data fixes',
          position: { x: 1260, y: 60 },
          config: {
            source: 'investigate',
            title: 'Approve the data fixes',
            instructions: 'Approve the fixes you agree with. Answer the questions on any fix that needs a value from you. Reject what should not change.',
            skipWhenEmpty: true,
          },
        },
        { id: 'apply', type: 'apply', label: 'Apply approved fixes', position: { x: 1520, y: 0 }, config: { review: 'review' } },
        {
          id: 'recount',
          type: 'tool',
          label: 'Find what is left',
          position: { x: 1760, y: 0 },
          config: { tool: 'list_dq_exceptions', args: { status: 'OPEN', entityIds: '{{steps.select.entityIds}}', first: '{{input.limit}}' }, allowWrite: false },
        },
        { id: 'end', type: 'end', label: 'End', position: { x: 2000, y: 160 }, config: {} },
      ],
      edges: [
        { id: 'e0', from: 'start', to: 'select' },
        { id: 'e1', from: 'select', to: 'scan' },
        { id: 'e2', from: 'scan', to: 'any' },
        { id: 'e3', from: 'any', to: 'investigate', when: 'true' },
        { id: 'e4', from: 'any', to: 'end', when: 'false' },
        { id: 'e5', from: 'investigate', to: 'review' },
        { id: 'e6', from: 'review', to: 'apply', when: 'approved' },
        { id: 'e7', from: 'review', to: 'end', when: 'rejected' },
        { id: 'e8', from: 'apply', to: 'recount' },
        { id: 'e9', from: 'recount', to: 'end' },
      ],
    },
  },
  {
    code: 'FUND_RECONCILIATION',
    name: 'Fund reconciliation',
    description:
      'For the funds a run is started with, or for all of them: takes each administrator pack from received file to reconciliation notes. An agent maps the packs and a person approves the loads. A second agent reconciles the NAV, the positions, and cash, decides each open item, and writes the notes with the actions that follow; a person approves those, and the run ends with where each close stands.',
    inputExample: { filters: FILTERS_EXAMPLE, periodEnd: '' },
    graph: {
      nodes: [
        startStep({ appliesTo: 'FUND', inputs: [PERIOD_END] }),
        selectRecords(220, 160),
        {
          id: 'closes',
          type: 'tool',
          label: 'Funds in this run',
          position: { x: 460, y: 160 },
          config: { tool: 'list_fund_closes', args: { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' }, allowWrite: false },
        },
        { id: 'any', type: 'branch', label: 'Any fund to reconcile?', position: { x: 700, y: 160 }, config: { path: 'steps.closes.funds', op: 'truthy', value: null } },
        {
          id: 'files',
          type: 'tool',
          label: 'Files received',
          position: { x: 940, y: 60 },
          config: { tool: 'list_position_file_imports', args: { limit: 25 }, allowWrite: false },
        },
        {
          id: 'map',
          type: 'agent',
          label: 'Map the packs',
          position: { x: 1180, y: 60 },
          config: { instructions: PACK_INSTRUCTIONS, tools: PACK_READ_TOOLS, proposable: ['load_position_file_table'], maxRounds: 40, provider: 'claude' },
        },
        {
          id: 'reviewLoad',
          type: 'review',
          label: 'Approve the packs to load',
          position: { x: 1420, y: 60 },
          config: {
            source: 'map',
            title: 'Approve the packs to load',
            instructions: 'Each change loads one table of a pack. Check which fund it is for, what the table is, where each column goes, and what the preview counted. Reject a table that should not load. Rejecting every table ends the run without reconciling.',
            skipWhenEmpty: true,
          },
        },
        { id: 'load', type: 'apply', label: 'Load the packs', position: { x: 1660, y: 0 }, config: { review: 'reviewLoad' } },
        {
          id: 'loaded',
          type: 'tool',
          label: 'Closes after loading',
          position: { x: 1900, y: 0 },
          config: { tool: 'list_fund_closes', args: { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' }, allowWrite: false },
        },
        {
          id: 'reconcile',
          type: 'agent',
          label: 'Reconcile and write notes',
          position: { x: 2140, y: 0 },
          config: {
            agent: RECONCILER_AGENT_CODE,
            instructions: REC_INSTRUCTIONS,
            tools: REC_READ_TOOLS,
            proposable: ['record_rec_decision', 'approve_cash_match', 'post_cash_adjustment', 'save_reconciliation_notes'],
            showable: ['rec.cash', 'rec.nav'],
            maxRounds: 60,
            provider: 'claude',
          },
        },
        {
          id: 'reviewRec',
          type: 'review',
          label: 'Approve the reconciliation decisions',
          position: { x: 2380, y: 0 },
          config: {
            source: 'reconcile',
            title: 'Approve the reconciliation decisions',
            instructions: 'Approve the decisions, cash pairs, and adjustments you agree with, and edit a note or a query before it is kept. Look hardest at anything marked for a closer look, and at any acceptance at or above the fund\'s materiality. Read each fund\'s notes last: they describe the reconciliation as it will stand if everything for that fund is approved and say what is not yet done, so edit them if you reject something. Sign-off and certification stay on the reconciliation page.',
            skipWhenEmpty: true,
            // Decisions that reach investors are always approved by a person.
            allowAutonomy: false,
          },
        },
        { id: 'record', type: 'apply', label: 'Record the outcome', position: { x: 2620, y: -60 }, config: { review: 'reviewRec' } },
        {
          id: 'after',
          type: 'tool',
          label: 'Where the closes stand now',
          position: { x: 2860, y: -60 },
          config: { tool: 'list_fund_closes', args: { entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' }, allowWrite: false },
        },
        { id: 'end', type: 'end', label: 'End', position: { x: 3100, y: 160 }, config: {} },
      ],
      edges: [
        { id: 'e0', from: 'start', to: 'select' },
        { id: 'e1', from: 'select', to: 'closes' },
        { id: 'e2', from: 'closes', to: 'any' },
        { id: 'e3', from: 'any', to: 'files', when: 'true' },
        { id: 'e4', from: 'any', to: 'end', when: 'false' },
        { id: 'e5', from: 'files', to: 'map' },
        { id: 'e6', from: 'map', to: 'reviewLoad' },
        { id: 'e7', from: 'reviewLoad', to: 'load', when: 'approved' },
        { id: 'e8', from: 'reviewLoad', to: 'end', when: 'rejected' },
        { id: 'e9', from: 'load', to: 'loaded' },
        { id: 'e10', from: 'loaded', to: 'reconcile' },
        { id: 'e11', from: 'reconcile', to: 'reviewRec' },
        { id: 'e12', from: 'reviewRec', to: 'record', when: 'approved' },
        { id: 'e13', from: 'reviewRec', to: 'end', when: 'rejected' },
        { id: 'e14', from: 'record', to: 'after' },
        { id: 'e15', from: 'after', to: 'end' },
      ],
    },
  },
  {
    code: 'NAV_RECONCILIATION',
    name: 'NAV reconciliation',
    description:
      'Runs a fund\'s NAV reconciliation from its filed report (a 10-Q, a 10-K, an administrator\'s financial statements) with a person only where one is needed. It starts on its own when a report arrives (set up a trigger on filed reports), finds the fund the report names, and loads it when nothing needs a person: a person checks the report only when the fund is not found, the report does not add up, a line has nowhere to go, the trial load refuses records, or the report restates figures on file. The reconciliation runs, the break summary is kept as the close\'s notes, and the run ends there when nothing breaks and nothing is open. When something does, an agent writes up each break and open item with a suggested decision, the write-ups are kept, and the run ends: the NAV is committed with its breaks open. A person clears each break and item on the reconciliation page, fund by fund, and certifies there.',
    inputExample: { filters: FILTERS_EXAMPLE, importInstanceId: '', periodEnd: '' },
    graph: {
      nodes: [
        startStep({ appliesTo: 'FUND', inputs: [REPORT_FILE, REPORT_PERIOD] }),
        selectRecords(220, 160),
        {
          id: 'read',
          type: 'tool',
          label: 'Read the report',
          position: { x: 440, y: 160 },
          config: { tool: 'get_nav_report', args: { instanceId: '{{input.importInstanceId}}', entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' }, allowWrite: false },
        },
        {
          // Kept for search as soon as it is read, so a report that is held or stopped can still be found: a NAV
          // statement of the fund the report names, dated and tagged with its period. Loading it later adds nothing twice.
          id: 'keep',
          type: 'tool',
          label: 'Keep the report for search',
          position: { x: 550, y: 40 },
          config: {
            tool: 'keep_nav_report',
            args: { instanceId: '{{input.importInstanceId}}', fundId: '{{steps.read.fund.id}}' },
            allowWrite: true,
          },
        },
        { id: 'auto', type: 'branch', label: 'Can it load on its own?', position: { x: 660, y: 160 }, config: { path: 'steps.read.autoLoad', op: 'truthy', value: null } },
        {
          id: 'check',
          type: 'stage',
          label: 'Check the report before it loads',
          position: { x: 880, y: 300 },
          config: {
            screen: 'nav.report',
            title: 'Check the report before it loads',
            instructions: 'The run stopped here for the reasons listed beside this step. Choose the fund if it was not found, check what is held, and load the report or stop the run.',
            args: { importInstanceId: '{{input.importInstanceId}}', entityIds: '{{steps.select.entityIds}}', periodEnd: '{{input.periodEnd}}' },
            people: [],
            roles: [],
            dueInHours: 24,
          },
        },
        { id: 'ready', type: 'join', label: 'Ready to load', position: { x: 1100, y: 160 }, config: {} },
        {
          id: 'load',
          type: 'tool',
          label: 'Load the report',
          position: { x: 1320, y: 160 },
          config: {
            tool: 'load_nav_report',
            args: {
              instanceId: '{{input.importInstanceId}}',
              entityIds: '{{steps.select.entityIds}}',
              fundId: '{{steps.check.result.fundId}}',
              confirmed: '{{steps.check.result.confirmed}}',
              periodEnd: '{{steps.read.report.periodEnd}}',
            },
            allowWrite: true,
          },
        },
        {
          id: 'review',
          type: 'tool',
          label: 'Find the breaks',
          position: { x: 1540, y: 160 },
          config: { tool: 'get_nav_breaks', args: { fundId: '{{steps.load.fund.id}}', periodEnd: '{{steps.load.periodEnd}}' }, allowWrite: false },
        },
        {
          id: 'notes',
          type: 'tool',
          label: 'Write the notes',
          position: { x: 1760, y: 160 },
          config: { tool: 'save_nav_notes', args: { fundId: '{{steps.load.fund.id}}', periodEnd: '{{steps.load.periodEnd}}' }, allowWrite: true },
        },
        {
          id: 'explain',
          type: 'agent',
          label: 'Review and write up',
          position: { x: 1980, y: 160 },
          config: {
            agent: RECONCILER_AGENT_CODE,
            instructions: NAV_BREAKS_INSTRUCTIONS,
            tools: ['get_nav_breaks', 'get_nav_reconciliation', 'get_position_reconciliation', 'get_nav_report', 'get_position_file_text', 'search_documents', 'get_document_section', 'get_entity', 'get_field_lineage', 'get_temporal_history', 'query_data', 'get_model_map'],
            // Write-ups only: each break, item and finding is decided by a person on the reconciliation page. The step runs
            // on every pack, clean or not: a pack where everything ties is where a stale mark or a missed step-down hides.
            proposable: ['suggest_rec_decision', 'raise_rec_finding', 'save_reconciliation_notes'],
            maxRounds: 30,
            provider: 'claude',
          },
        },
        // Kept without a review: a suggestion and the notes decide nothing (docs/WORKFLOWS.md, "Keeping write-ups").
        { id: 'writeups', type: 'apply', label: 'Keep the write-ups', position: { x: 2200, y: 160 }, config: { source: 'explain' } },
        {
          id: 'after',
          type: 'tool',
          label: 'Where the NAV stands now',
          position: { x: 2420, y: 160 },
          config: { tool: 'get_nav_breaks', args: { fundId: '{{steps.load.fund.id}}', periodEnd: '{{steps.load.periodEnd}}' }, allowWrite: false },
        },
        { id: 'end', type: 'end', label: 'End', position: { x: 2640, y: 160 }, config: {} },
      ],
      edges: [
        { id: 'e0', from: 'start', to: 'select' },
        { id: 'e1', from: 'select', to: 'read' },
        { id: 'e2', from: 'read', to: 'keep' },
        { id: 'e2b', from: 'keep', to: 'auto' },
        { id: 'e3', from: 'auto', to: 'ready', when: 'true' },
        { id: 'e4', from: 'auto', to: 'check', when: 'false' },
        { id: 'e5', from: 'check', to: 'ready', when: 'confirmed' },
        { id: 'e6', from: 'check', to: 'end', when: 'abandoned' },
        { id: 'e7', from: 'ready', to: 'load' },
        { id: 'e8', from: 'load', to: 'review' },
        { id: 'e9', from: 'review', to: 'notes' },
        { id: 'e10', from: 'notes', to: 'explain' },
        { id: 'e13', from: 'explain', to: 'writeups' },
        { id: 'e14', from: 'writeups', to: 'after' },
        { id: 'e15', from: 'after', to: 'end' },
      ],
    },
  },
  {
    code: 'BORROWER_FINANCIALS',
    name: 'Borrower financials',
    description:
      "Takes the financial statements of a quarter from received file to review notes. A person hands the run the file, or uploads it. Every table in it is read into statements by quarter, whatever its layout (a PDF package, a spreadsheet, a CSV), with each line matched to a statement field; lines the data model has no field for, and lines the borrower names differently, are reported. The issuer is found from the file; when the file does not name one surely enough, a person chooses it. Each reported quarter is matched to the borrower's own statement, and budget and forecast quarters become statements of their own. The statements then go through the standard import: confirmed, mapped, staged, checked against the data quality rules and promoted. The covenants are stored again from the new lines. The borrower's compliance certificate is found among the stored files and each covenant it certifies is read down to the statement lines it is calculated from and set against the covenants on file. An agent then reads the trends, proposes restating any covenant the certificate defines or limits differently, the certificate values, aliases for renamed lines, and the review notes, for a person to approve. With no file the run ends, because nothing says which issuer to review; stopping the import part way ends the run. A run takes one file: upload the certificate too, so it is stored.",
    inputExample: { periodEnd: '' },
    graph: borrowerFinancialsGraph(),
  },
  {
    code: 'FINANCIAL_REVIEW',
    name: 'Financial review',
    description:
      "Takes a borrower's quarter from every file it sent to approved review notes. Start it on the borrower and the quarter end. A person hands the run all the borrower's files at once (a PDF package, a data workbook, a budget, the compliance certificate) in the order they load. Each file is read through the borrower's extraction map for its layout, or a new map made from the first reading, which shows how each table, column and line became a field and can be changed on Import maps. The files are set side by side: what each is, the quarters each gives, the lines with no field, and the lines two files give differently. A person checks that once, then each statement file stages as its own batch, so every value keeps the file it came from, and the person approves them together. The covenants are recalculated, the certificate is read and filed, and an agent reviews the trends and covenants and proposes the notes, certificate values and aliases for a person to approve. The run ends by writing the Borrower financial review narrative on the borrower's deal (or the borrower), which opens with how complete the quarter's load is, from the review's own checks. With no file, or the reading stopped, the run ends.",
    inputExample: { filters: FILTERS_EXAMPLE, periodEnd: '' },
    graph: financialReviewGraph(),
  },
  {
    code: 'DATA_QUALITY_BRIEF',
    name: 'Data quality brief',
    description:
      'For the records a run is started with, or for all of them: lists open data quality exceptions and writes a short brief of what is wrong, on which records, and what to open first. It does not change a record.',
    inputExample: { filters: FILTERS_EXAMPLE, limit: 20 },
    graph: line({ inputs: [LIMIT] }, [
      { id: 'scan', type: 'tool', label: 'Open exceptions', config: { tool: 'list_dq_exceptions', args: { status: 'OPEN', entityIds: '{{steps.select.entityIds}}', first: '{{input.limit}}' }, allowWrite: false } },
      brief('Write the brief', QUALITY_BRIEF_INSTRUCTIONS, BRIEF_TOOLS),
    ]),
  },
  {
    code: 'NAV_REVIEW',
    name: 'NAV review',
    description:
      'For the funds a run is started with, or for all of them: reads each NAV reconciliation and names the checks and lines to look at before anyone signs it. It does not change a record.',
    inputExample: { filters: FILTERS_EXAMPLE, periodEnd: '' },
    graph: line({ appliesTo: 'FUND', inputs: [PERIOD_END] }, [
      fundsInRun,
      anyFund,
      brief('Review the NAV', NAV_REVIEW_INSTRUCTIONS, ['get_nav_reconciliation', 'get_position_reconciliation', 'get_entity', 'get_field_lineage', 'get_temporal_history', 'query_data', 'get_model_map']),
    ]),
  },
  {
    code: 'CASH_TIE_OUT',
    name: 'Cash tie-out',
    description:
      'For the funds a run is started with, or for all of them: reads each cash reconciliation and says what ties to the bank and what still does not. It does not match or change anything.',
    inputExample: { filters: FILTERS_EXAMPLE, periodEnd: '' },
    graph: line({ appliesTo: 'FUND', inputs: [PERIOD_END] }, [
      fundsInRun,
      anyFund,
      brief('Write the tie-out', CASH_TIE_OUT_INSTRUCTIONS, ['get_cash_reconciliation', 'get_entity', 'get_field_lineage', 'get_temporal_history', 'query_data', 'get_model_map']),
    ]),
  },
  {
    code: 'CLOSING_READINESS',
    name: 'Closing readiness',
    description:
      'For the deals a run is started with: says whether each can close, which checklist items are still open, who owns them, and what is already done. It does not change a record.',
    inputExample: { filters: FILTERS_EXAMPLE },
    graph: line({ appliesTo: 'DEAL' }, [brief('Write the close brief', CLOSING_READINESS_INSTRUCTIONS, BRIEF_TOOLS)]),
  },
  complianceCheck(
    'OVERCOLLATERALIZATION_TEST',
    'Overcollateralization test',
    'CLO_OC_AB',
    'Class A/B overcollateralization',
    'FUND',
    'Scores the Class A/B overcollateralization test and explains the result for the records a run is started with, or for every record the test applies to. It does not change a holding.',
  ),
  complianceCheck(
    'SINGLE_NAME_CHECK',
    'Single-name check',
    'FUND_ISSUER_NAV_PCT',
    'single-issuer share of NAV',
    'FUND',
    'Scores the single-issuer share of NAV and explains the result for the funds a run is started with, or for every fund the rule applies to. It does not change a record.',
  ),
  {
    code: 'REQUIRED_VALUES_CHECK',
    name: 'Required values check',
    description:
      'For the records a run is started with: has an agent find missing required values and failing checks on each, propose the values, and wait for a person to review them. It reads records one at a time, so it needs filters: a run with none ends without doing anything.',
    inputExample: { filters: FILTERS_EXAMPLE },
    graph: line({ requiresRecords: true }, [
      { id: 'any', type: 'branch', label: 'Any records selected?', config: { path: 'steps.select.entityIds', op: 'truthy', value: null } },
      {
        id: 'check',
        type: 'agent',
        label: 'Check for missing required values',
        config: {
          instructions: REQUIRED_VALUES_INSTRUCTIONS,
          tools: ['get_data_quality_checks', 'get_attribute_list_values', 'get_entity', 'get_template_metadata', 'get_attribute_metadata', 'get_field_lineage', 'get_temporal_history', 'search_attributes', 'list_entities'],
          proposable: ['submit_manual_override', 'add_attribute_list_value'],
          maxRounds: 30,
          provider: 'claude',
        },
      },
      { id: 'review', type: 'review', label: 'Approve the missing values', config: { source: 'check', title: 'Approve the missing values', instructions: 'Approve only what you want written to the record. Reject the rest.', skipWhenEmpty: true } },
      { id: 'apply', type: 'apply', label: 'Apply approved values', config: { review: 'review' } },
    ]),
  },
  {
    code: 'FILE_INTAKE',
    name: 'File intake',
    description:
      'Takes one stored file to live records as a guided run: the file is indexed for search, a person confirms what it is and where each column goes, the values are staged and checked against the data quality rules, the person corrects what is wrong and approves, and the batch is promoted. Nothing is live until the batch is approved. Start it with the stored file.',
    inputExample: { importInstanceId: '' },
    graph: fileIntakeGraph(),
  },
  {
    code: 'BLANK',
    name: 'Blank workflow',
    description: 'A Start and an End. Add the steps between them.',
    inputExample: {},
    graph: {
      nodes: [
        { ...startStep(), position: { x: 0, y: 120 } },
        { id: 'end', type: 'end', label: 'End', position: { x: 320, y: 120 }, config: {} },
      ],
      edges: [{ id: 'e1', from: 'start', to: 'end' }],
    },
  },
  DQ_REVIEW_TEMPLATE,
  CASH_RULE_REVIEW_TEMPLATE,
  SCREENING_REVIEW_TEMPLATE,
  KYC_REVIEW_TEMPLATE,
  KYC_REFRESH_TEMPLATE,
  AML_REVIEW_TEMPLATE,
  ADMIN_REPORT_TEMPLATE,
];

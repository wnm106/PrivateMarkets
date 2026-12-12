/**
 * Reading a borrower's package and compliance certificate, whatever their
 * layout, for workflows and the assistant.
 *
 * read_financial_package reads every table in a stored file into statements by
 * quarter and basis, matches each line to a statement field, and keeps the
 * result on the file as a table the standard import maps, stages, checks and
 * promotes. It reports the lines the data model has no field for, and the
 * lines the borrower names differently from the platform.
 *
 * get_borrower_compliance finds the borrower's certificate among the
 * stored files, reads each covenant it certifies down to the statement lines it
 * is calculated from, and sets it against the covenants on file. When a
 * covenant is missing, inactive, or defined or limited differently, it proposes
 * the set_up_covenants call that restates it. It changes nothing.
 *
 * add_attribute_alias keeps a borrower's wording for a field, so the next file
 * maps itself.
 */

import { loadEntities } from '@tapestrai/graphql/src/lib/fund-surface';
import { borrowersOfDeal, covenantsOnFile, issuerStatements, statementCatalog, statementLineValues } from '@tapestrai/graphql/src/lib/financial-package-store';
import { checkCovenants, definitionOf, definitionWords, reviewCompleteness } from '@tapestrai/graphql/src/lib/financial-package';
import { toAttributeCode } from '@tapestrai/graphql/src/lib/statement-template';
import { selectedIds } from '@tapestrai/graphql/src/lib/workflow-filters';
import { findCertificate, readFinancialPackage } from '../feeds/financial-package';
import { getExtractionMap, listExtractionMaps } from '../feeds/extraction-maps';
import { EXTRACTION_MAP_TABS, extractionMapTabs, type ExtractionMapTab } from '../feeds/extraction-map-tabs';
import { requireLoadPromote, requireLoadWrite, sessionClientId } from '../feeds/session-client';
import { discardFinancialReview, getFinancialReview, promoteFinancialReview, readFinancialReview, refreshReviewBatches, reviewHeadline, stageFinancialReview, type FinancialReview } from '../feeds/financial-review';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

function firstId(value: unknown): string | null {
  const chosen = selectedIds(value);
  if (chosen?.length) return chosen[0];
  const one = String(value ?? '').trim();
  return one || null;
}

const periodOf = (value: unknown): string | null => {
  const match = String(value ?? '').match(/\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : null;
};

/** The latest quarter end on or before today. */
function latestQuarterEnd(today = new Date()): string {
  const year = today.getUTCFullYear();
  // The quarter before the one today falls in has ended.
  const quarterMonth = Math.floor(today.getUTCMonth() / 3) * 3;
  const endYear = quarterMonth === 0 ? year - 1 : year;
  const endMonth = quarterMonth === 0 ? 12 : quarterMonth;
  return new Date(Date.UTC(endYear, endMonth, 0)).toISOString().slice(0, 10);
}

async function issuerOf(supabase: Parameters<ToolDefinition['execute']>[1], id: string | null) {
  if (!id) return null;
  const [row] = await loadEntities(supabase, [id]);
  if (!row) throw new Error('The borrower was not found, or you may not see it.');
  return { id: row.id, code: row.entity_code, name: row.entity_name };
}

const readPackage: ToolDefinition = {
  name: 'read_financial_package',
  effect: 'stage',
  description:
    "Read a stored borrower package (financial statements in any layout: a PDF, a spreadsheet, a CSV, a file an outside reader parsed) into statements by quarter, and keep them on the file as the table 'Statements by period' for the standard import to map and load. Lines down the side or periods across the top, quarters, balances, year to date, last twelve months, budget, forecast and variance columns are all read; budget and forecast quarters become statements of their own. Each line is matched to a statement field by name, stored alias, a finance synonym, or nearly the same words. Returns the statements read, the lines the data model has no field for (fieldProposals), the lines the borrower named differently (aliasProposals), the file's own totals checked against the platform's formulas and its quarters, and open items. Every file is read through an extraction map, the stored record of how a layout is read with a person's overrides (a table skipped or rescaled, a column's basis or use, a line sent to another field or left out): the map whose layout matches best, the borrower's own first, or the one named. Once the borrower is known, a layout no map reads gets a map of its own, and the file is stamped with the map and version that read it; extractionMap in the result says which, how alike the layout was, and the other maps that could read it. Pass issuerId once the borrower is known, so each quarter loads onto the borrower's own statement; without it the borrower's name is taken from the document (or, when its pages never name one, the file name) for the issuer search. With issuerId the quarters are also set against the statements on file, for the person who approves the load: which figures match (loaded all the same, so each is received again and its received date refreshed), which are the stored figure rounded (rounded, and a 'rounded_on_file' finding: loading puts the rounded figure in the exact one's place), which restate it (restatements, and a 'restated' finding), which are new, and which quarters the file dates differently from the statement on file. Every figure is loaded as provided. Nothing is loaded by this call.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      instanceId: { type: 'string', description: 'The stored file.' },
      issuerId: { description: 'The borrower record id, or the Select records result. Leave out before the borrower is known.' },
      periodEnd: { type: 'string', description: 'The quarter the package reports, YYYY-MM-DD. Leave out for the latest it holds.' },
      extractionMap: { type: 'string', description: "The extraction map to read the file with: its id or code from extractionMap.alternatives, or 'new' for a map of its own. Leave out to use the map whose layout matches best, the borrower's own first." },
    },
    required: ['instanceId'],
  },
  execute: async (args, supabase) => {
    const clientId = await requireLoadWrite(supabase);
    const [{ catalog, register }, issuer, who] = await Promise.all([statementCatalog(supabase), issuerOf(supabase, firstId(args.issuerId)), supabase.auth.getUser().catch(() => null)]);
    const statements = issuer ? await issuerStatements(supabase, issuer.id) : [];
    const extractionMap = args.extractionMap ? String(args.extractionMap) : null;
    return readFinancialPackage(String(args.instanceId), clientId, { catalog, register, issuer, statements, periodEnd: periodOf(args.periodEnd), extractionMap, actorId: who?.data?.user?.id ?? null });
  },
};

const readCertificate: ToolDefinition = {
  name: 'get_borrower_compliance',
  effect: 'read',
  description:
    "Find the borrower's compliance certificate among the stored files (or read the one given), read every covenant it certifies (summary rows, prose, a schedule per covenant, or a spreadsheet row per covenant) with its limit, certified figure and compliance answer, follow each schedule's references down to the statement lines it is calculated from, and check the certificate's own arithmetic. Then set each covenant against the covenants on the borrower's deal, inactive ones included: missing, inactive, a different limit or direction, lines the certificate counts that the definition on file leaves out or the other way round, and each line's certificate figure against the statements on file. Returns the certificate, a comparison per covenant, findings, open items, and `proposal`: the set_up_covenants input that restates each covenant that differs (replacing the one on file) with the certified figure, for a person to approve. Each comparison also says how far inside its limit the covenant runs (cushion, status PASS, WATCH or BREACH, by the platform's watch rule); one inside the watch cushion is reported as on_watch. Changes nothing.",
  category: 'compliance',
  inputSchema: {
    type: 'object',
    properties: {
      issuerId: { description: 'The borrower record id, or the Select records result.' },
      periodEnd: { type: 'string', description: 'The quarter end tested, YYYY-MM-DD. Leave out for the latest that has ended.' },
      instanceId: { type: 'string', description: 'The stored certificate, when known. Leave out to search the stored files.' },
      packageInstanceId: { type: 'string', description: 'The package the run loaded, so it is not taken for the certificate unless it is one.' },
    },
    required: ['issuerId'],
  },
  execute: async (args, supabase) => {
    const clientId = await sessionClientId(supabase);
    const issuer = await issuerOf(supabase, firstId(args.issuerId));
    if (!issuer) throw new Error('issuerId is required.');
    const periodEnd = periodOf(args.periodEnd) || latestQuarterEnd();
    const { catalog } = await statementCatalog(supabase);
    const packageId = args.packageInstanceId ? String(args.packageInstanceId) : null;
    let { found, looked } = await findCertificate(clientId, { names: [issuer.name, issuer.code], periodEnd, instanceId: args.instanceId ? String(args.instanceId) : null, excludeIds: packageId ? [packageId] : [], catalog });
    if (!found && packageId) {
      // The package itself may carry the certificate.
      ({ found } = await findCertificate(clientId, { names: [issuer.name], periodEnd, instanceId: packageId, catalog }));
    }
    if (!found) {
      return {
        headline: `No compliance certificate for ${issuer.name} for the quarter to ${periodEnd} is stored.`,
        borrower: issuer,
        periodEnd,
        certificate: null,
        looked,
        comparisons: [],
        findings: [],
        proposal: null,
        entries: [{ title: `No compliance certificate for the quarter to ${periodEnd}`, action: 'Ask the borrower for it, or upload it on the Receive a file screen or in Load data.', owner: 'The deal team' }],
      };
    }
    const reading = found.reading;
    const testDate = reading.testDate || periodEnd;
    const [{ deals, covenants }, value] = await Promise.all([covenantsOnFile(supabase, issuer.id, testDate), statementLineValues(supabase, issuer.id, testDate)]);
    const metrics = new Set(reading.covenants.map((covenant) => covenant.metric).filter(Boolean));
    const deal = [...deals].sort((a, b) =>
      covenants.filter((covenant) => covenant.dealId === b.id && metrics.has(covenant.metric || '')).length
      - covenants.filter((covenant) => covenant.dealId === a.id && metrics.has(covenant.metric || '')).length)[0] || null;
    const check = deal
      ? checkCovenants({ dealId: deal.id, certificate: reading, onFile: covenants.filter((covenant) => covenant.dealId === deal.id), value, testDate })
      : null;
    const findings = [...reading.findings, ...(check?.findings || [])];
    const problems = findings.filter((finding) => finding.severity !== 'info').length;
    const watched = (check?.comparisons || []).filter((comparison) => comparison.status === 'WATCH').map((comparison) => `${comparison.name} (${((comparison.cushion ?? 0) * 100).toFixed(1)}% headroom)`);
    const toRestate = check?.proposal?.covenants.length || 0;
    const entries = [
      ...(deal ? [] : [{ title: `${issuer.name} has no deal on file`, action: 'Set up the deal the certificate is for before its covenants can be tested.', owner: 'The deal team' }]),
      ...findings.filter((finding) => finding.severity !== 'info').map((finding) => ({ title: finding.title, action: finding.detail, owner: 'The reviewer', blocking: finding.kind === 'level_differs' || finding.kind === 'covenant_missing' })),
    ];
    return {
      headline: `${found.fileName} certifies ${reading.covenants.length} covenant${reading.covenants.length === 1 ? '' : 's'} at ${testDate}${reading.agreement ? ` under the ${reading.agreement.name}${reading.agreement.date ? ` dated ${reading.agreement.date}` : ''}` : ''}. ${problems} finding${problems === 1 ? ' needs' : 's need'} a look${toRestate ? `, and ${toRestate} covenant${toRestate === 1 ? '' : 's'} would be restated from it` : ''}.${watched.length ? ` On watch: ${watched.join(', ')}.` : ''}`,
      borrower: issuer,
      deal,
      periodEnd: testDate,
      certificate: {
        instanceId: found.instanceId,
        fileName: found.fileName,
        testDate,
        agreement: reading.agreement,
        declarations: reading.declarations,
        covenants: reading.covenants.map((covenant) => {
          const definition = definitionOf(covenant, reading);
          return {
            name: covenant.name,
            metric: covenant.metric,
            direction: covenant.direction,
            level: covenant.level,
            certified: covenant.certified,
            unit: covenant.unit,
            compliant: covenant.compliant,
            clause: covenant.clause,
            where: covenant.where,
            calculation: definitionWords(definition.lines),
            lines: definition.lines,
            notTraced: definition.unmatched,
            arithmetic: covenant.arithmetic,
          };
        }),
        caps: reading.caps,
      },
      looked,
      comparisons: check?.comparisons || [],
      findings,
      proposal: check?.proposal || null,
      entries,
    };
  },
};

const addAlias: ToolDefinition = {
  name: 'add_attribute_alias',
  effect: 'write',
  description:
    "Keep a borrower's or a file's wording for an existing field as an alias, so the next file that uses it is mapped to the field without asking. Use it for a line read_financial_package reported as renamed, once a person agrees it is that field. It changes no value.",
  category: 'domain-write',
  inputSchema: {
    type: 'object',
    properties: {
      attributeCode: { type: 'string', description: 'The field, such as a code from aliasProposals.' },
      aliasLabel: { type: 'string', description: 'The wording, exactly as the file prints it.' },
    },
    required: ['attributeCode', 'aliasLabel'],
  },
  execute: async (args, supabase) => {
    const code = String(args.attributeCode || '').trim().toUpperCase();
    const label = String(args.aliasLabel || '').replace(/\s+/g, ' ').trim();
    if (!code || !label) throw new Error('attributeCode and aliasLabel are required.');
    const { data: attribute, error } = await supabase.from('attribute_register').select('id, attribute_name, domain_code').eq('attribute_code', code).maybeSingle();
    if (error || !attribute?.id) throw new Error(error?.message || `${code} is not a field.`);
    const aliasCode = toAttributeCode(label);
    const existing = await supabase.from('attribute_aliases').select('id, attribute_id').eq('alias_code', aliasCode).eq('domain_code', attribute.domain_code).is('template_id', null).maybeSingle();
    if (existing.error) throw new Error(existing.error.message);
    if (existing.data?.id && existing.data.attribute_id !== attribute.id) {
      throw new Error(`"${label}" is already an alias of another field. Remove that alias first if it is wrong.`);
    }
    const write = existing.data?.id
      ? await supabase.from('attribute_aliases').update({ alias_label: label, is_active: true, match_kind: 'manual', confidence: 1, updated_at: new Date().toISOString() }).eq('id', existing.data.id)
      : await supabase.from('attribute_aliases').insert({ attribute_id: attribute.id, alias_label: label, alias_code: aliasCode, domain_code: attribute.domain_code, match_kind: 'manual', confidence: 1, is_active: true });
    if (write.error) throw new Error(write.error.message);
    return { headline: `"${label}" is now kept as an alias of ${attribute.attribute_name}.`, attributeCode: code, aliasLabel: label };
  },
};

const getExtractionMapTool: ToolDefinition = {
  name: 'get_extraction_map',
  effect: 'read',
  description:
    "The extraction maps borrower financial files are read with, as the Import maps page (/maps, Financial extraction maps) shows them. With no mapCode: every map of this client, by borrower, with its version, overrides, files read and how its last file read (lines placed, left out, with no field). With a mapCode: the map's tabs, built the way the page builds them: extraction (each figure's path from its page and table, column, line and field to the borrower's statement), lines (each line's field and how it matched, the lines with no field, the person's overrides), periods (each table's statement and scale, each column's period, basis and use), files (each file read with it and the version) and history (each version, who, why, what changed). Use it to answer why a line went to a field, why a figure did not load, or who changed how a borrower's package is read. Name tabs to return only those.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      mapCode: { type: 'string', description: 'The map, from the list this tool returns with no mapCode, or extractionMap.mapCode from read_financial_package.' },
      tabs: { type: 'array', items: { type: 'string', enum: [...EXTRACTION_MAP_TABS] }, description: 'Only these tabs. Leave out for all five.' },
    },
  },
  execute: async (args, supabase) => {
    const clientId = await sessionClientId(supabase);
    if (!args.mapCode) return { maps: await listExtractionMaps(clientId), page: '/maps' };
    const map = await getExtractionMap(clientId, String(args.mapCode));
    if (!map) return { error: `Extraction map ${args.mapCode} was not found for this client.` };
    const tabs = extractionMapTabs(map);
    const wanted = Array.isArray(args.tabs) && args.tabs.length ? (args.tabs as string[]).filter((key): key is ExtractionMapTab => (EXTRACTION_MAP_TABS as readonly string[]).includes(key)) : [...EXTRACTION_MAP_TABS];
    return {
      map: { mapCode: map.mapCode, name: map.name, borrower: map.issuer, kind: map.fileKind, version: map.version, overrides: map.overrides },
      page: `/maps?map=${encodeURIComponent(map.mapCode)}`,
      tabs: Object.fromEntries(wanted.map((key) => [key, tabs[key]])),
    };
  },
};


const ids = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value ? [String(value)] : []).map((one) => one.trim()).filter(Boolean);

async function actorOf(supabase: Parameters<ToolDefinition['execute']>[1]): Promise<string | null> {
  const who = await supabase.auth.getUser().catch(() => null);
  return who?.data?.user?.id ?? null;
}

/** The review as a run step returns it: the record, a headline, and the ids the next steps read. */
function reviewOutput(review: FinancialReview, extra: Record<string, unknown> = {}) {
  const statements = review.files.filter((file) => file.role === 'STATEMENTS');
  const blocking = statements.reduce((total, file) => total + (file.batch?.blocking ?? 0), 0);
  return {
    headline: reviewHeadline(review),
    reviewId: review.id,
    status: review.status,
    issuerId: review.issuerId,
    periodEnd: review.periodEnd,
    // The first statement file, for steps that read one package (the certificate step leaves it out of its search).
    packageInstanceId: statements[0]?.instanceId ?? null,
    certificateInstanceId: review.certificateInstanceId,
    statementFiles: statements.length,
    staged: statements.filter((file) => file.batch?.status === 'STAGED').length,
    unstaged: statements.filter((file) => !file.batch).map((file) => ({ fileName: file.fileName, problem: file.problem })),
    blocking,
    conflicts: review.combined.conflicts.length,
    files: review.files.map((file) => ({
      fileName: file.fileName,
      role: file.roleWords,
      map: file.map ? { mapCode: file.map.mapCode, name: file.map.name, version: file.map.version, created: file.map.created, overrides: file.map.overrides, page: file.map.mapCode ? `/maps?map=${encodeURIComponent(file.map.mapCode)}` : null } : null,
      counts: file.counts,
      quarters: file.quarters,
      settled: file.settled,
      batch: file.batch,
      problem: file.problem,
      aliasProposals: file.aliasProposals || [],
      fieldProposals: file.fieldProposals || [],
    })),
    differences: review.combined.conflicts.slice(0, 25).map((conflict) => ({
      line: review.combined.names[conflict.code] || conflict.code,
      periodEnd: conflict.periodEnd,
      basis: conflict.basis,
      values: conflict.values.map((one) => ({ fileName: one.fileName, value: one.value, page: one.page })),
      latest: conflict.latest.fileName,
    })),
    ...extra,
  };
}

const readReviewTool: ToolDefinition = {
  name: 'read_financial_review',
  effect: 'stage',
  description:
    "Read every file a borrower sent for one quarter (a PDF package, a data workbook, a compliance certificate, a budget) for a financial review. Each file is indexed and read through its extraction map (the borrower's own map for that layout, or a new one made from this reading), and a statement file is settled as the borrower's financial statement when that can be done surely. A file with no statements is read as a compliance certificate, or kept for reference. The files' figures are then set side by side: the quarters each gives, the lines they agree on, and the lines they disagree on by more than rounding (the file listed last loads last, so its figure is the latest received). Keeps the review and returns it with reviewId. Pass reviewId to read the same review's files again after a map is fixed; its staged batches are dropped. Nothing is loaded.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      issuerId: { description: 'The borrower record id, or the Select records result.' },
      periodEnd: { type: 'string', description: 'The quarter end under review, YYYY-MM-DD.' },
      instanceIds: { description: 'The stored files, in the order they load. A later file is the later received figure.' },
      reviewId: { type: 'string', description: 'A review to read again.' },
    },
    required: ['issuerId', 'periodEnd'],
  },
  execute: async (args, supabase) => {
    const clientId = await requireLoadWrite(supabase);
    const issuer = await issuerOf(supabase, firstId(args.issuerId));
    if (!issuer) throw new Error('issuerId is required.');
    const periodEnd = periodOf(args.periodEnd) || latestQuarterEnd();
    const earlier = args.reviewId ? await getFinancialReview(clientId, { reviewId: String(args.reviewId) }) : null;
    const instanceIds = ids(args.instanceIds).length ? ids(args.instanceIds) : earlier?.files.map((file) => file.instanceId) || [];
    const [{ catalog, register }, statements, actorId] = await Promise.all([statementCatalog(supabase), issuerStatements(supabase, issuer.id), actorOf(supabase)]);
    const review = await readFinancialReview(clientId, { issuer, periodEnd, instanceIds, catalog, register, statements, actorId, reviewId: earlier?.id ?? null });
    return reviewOutput(review);
  },
};

const getReviewTool: ToolDefinition = {
  name: 'get_financial_review',
  effect: 'read',
  description:
    "A borrower's financial review for a quarter: the files it read, the extraction map and version each was read with (and its page), what each gave, where files disagree, each file's staged or loaded batch with its checks, whether the review is read, staged, loaded or discarded, and completeness: the platform's own checks of how complete the quarter's load is (every file read, the quarter reported, each file read through a map, every line with a field, the files' own totals tie, the files agree, every statement file loaded, a compliance certificate among the files), each DONE, WATCH or OPEN with its detail. Report those checks as they are; do not judge them again. Pass reviewId, or entityId (the borrower, or a deal: its borrower is used) with periodEnd for that quarter's latest review (periodEnd left out: the latest review of any quarter). Reads only.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      reviewId: { type: 'string' },
      entityId: { description: 'The borrower record id, or a deal record id, or the Select records result.' },
      issuerId: { description: 'The borrower record id (the same as entityId).' },
      periodEnd: { type: 'string', description: 'YYYY-MM-DD.' },
    },
  },
  execute: async (args, supabase) => {
    const clientId = await sessionClientId(supabase);
    let issuerId = firstId(args.entityId) || firstId(args.issuerId);
    if (issuerId) {
      const [row] = await loadEntities(supabase, [issuerId]);
      if (row && (row as { domain_code?: string }).domain_code === 'DEAL') issuerId = (await borrowersOfDeal(supabase, row.id))[0] ?? null;
    }
    const review = await getFinancialReview(clientId, { reviewId: args.reviewId ? String(args.reviewId) : null, issuerId, periodEnd: periodOf(args.periodEnd) });
    if (!review) return { found: false, note: 'No financial review was found for that borrower and quarter. The quarter was not loaded through the Financial review workflow.' };
    const fresh = await refreshReviewBatches(clientId, review);
    return { found: true, ...reviewOutput(fresh), completeness: reviewCompleteness(fresh) };
  },
};

const stageReviewTool: ToolDefinition = {
  name: 'stage_financial_review',
  effect: 'stage',
  description:
    "Stage each statement file of a financial review as its own batch, in load order, dated at the quarter end, so every value keeps the file it came from. Each batch is checked against the data quality rules as its records would stand once live. Returns the review with each file's batch (values added and changed, critical checks failing) and the files that did not stage, with why. Nothing is live until promote_financial_review.",
  category: 'import',
  inputSchema: { type: 'object', properties: { reviewId: { type: 'string' } }, required: ['reviewId'] },
  execute: async (args, supabase) => {
    const clientId = await requireLoadWrite(supabase);
    return reviewOutput(await stageFinancialReview(clientId, String(args.reviewId), await actorOf(supabase)));
  },
};

const promoteReviewTool: ToolDefinition = {
  name: 'promote_financial_review',
  description:
    "Make a financial review's staged batches live, file by file in load order, with their corrections. A batch refused (a critical check failing with no overrideReason) stops the rest, and the result names it. Returns the review, loaded once every batch is live.",
  category: 'import',
  inputSchema: {
    type: 'object',
    properties: {
      reviewId: { type: 'string' },
      overrideReason: { type: 'string', description: 'Only to promote despite a critical failing check.' },
    },
    required: ['reviewId'],
  },
  execute: async (args, supabase) => {
    const clientId = await requireLoadPromote(supabase);
    const review = await promoteFinancialReview(clientId, String(args.reviewId), { actorId: await actorOf(supabase), overrideReason: args.overrideReason ? String(args.overrideReason) : null });
    return reviewOutput(review, { refused: review.refused, loaded: review.status === 'LOADED' });
  },
};

const discardReviewTool: ToolDefinition = {
  name: 'discard_financial_review',
  effect: 'stage',
  description: "Drop a financial review's staged batches. Nothing live was changed, so there is nothing to undo. The review is kept as discarded.",
  category: 'import',
  inputSchema: { type: 'object', properties: { reviewId: { type: 'string' } }, required: ['reviewId'] },
  execute: async (args, supabase) => reviewOutput(await discardFinancialReview(await requireLoadWrite(supabase), String(args.reviewId))),
};

export function registerFinancialPackageTools(registry: ToolRegistry): void {
  registry.registerTool(readReviewTool);
  registry.registerTool(getReviewTool);
  registry.registerTool(stageReviewTool);
  registry.registerTool(promoteReviewTool);
  registry.registerTool(discardReviewTool);
  registry.registerTool(getExtractionMapTool);
  registry.registerTool(readPackage);
  registry.registerTool(readCertificate);
  registry.registerTool(addAlias);
}

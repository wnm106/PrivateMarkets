// The deal page's tabs, registered before read_surface's description lists what can be read.
// Its tab modules live with the page (apps/web/lib/deal-tabs) and have no React, so they load here too.
import '../../../../apps/web/lib/deal-surface-reader';
// The Narrative tab on the other surfaces that mount it (the fund page), built by the tab's one builder.
import '../../../../apps/web/lib/narrative-surface-reader';
// The fund page's All positions tab, read from the saved position view and grid.
import '../../../../apps/web/lib/positions-tab-reader';
import { readEntitySurface, readableSurfaceIndex, registerReadableSurface } from '@tapestrai/graphql/src/lib/surface-reader';
import { loadBdcBook } from '@tapestrai/graphql/src/lib/bdc-book-store';
import { loadCloBook, loadCloDrift, loadCloOpportunities } from '@tapestrai/graphql/src/lib/clo-book-store';
import { loadCloModel } from '@tapestrai/graphql/src/lib/clo-model-store';
import { loadCloHypo } from '@tapestrai/graphql/src/lib/clo-hypo-store';
import { listCloHypos } from '@tapestrai/graphql/src/lib/clo-hypo-saved';
import { listOverrideAttributes, listPortfolioOverrides } from '@tapestrai/graphql/src/lib/portfolio-overrides';
import type { Hypo, SavedHypo } from '../../../../surfaces/clo/src/lib/hypo';
import type { OverridesData } from '../../../../surfaces/clo/src/lib/overrides';
import { loadEntities, loadEntitiesOfDomain, loadFundSurface } from '@tapestrai/graphql/src/lib/fund-surface';
import { fundFamilyIds, loadPerformanceBook } from '@tapestrai/graphql/src/lib/performance-store';
import { loadPerformanceIncome } from '@tapestrai/graphql/src/lib/performance-income';
import type { IncomeData as PerformanceIncomeData } from '../../../../surfaces/performance/src/lib/income';
import { buildTabs as buildPerformanceTabs, TAB_INFO as PERFORMANCE_TAB_INFO } from '../../../../surfaces/performance/src/lib/publish';
import { DEFAULT_SPEC as PERFORMANCE_DEFAULT_SPEC } from '../../../../surfaces/performance/src/lib/adhoc';
import type { Book as PerformanceBook } from '../../../../surfaces/performance/src/lib/data';
import { manifest as performanceManifest } from '../../../../surfaces/performance/src/manifest';
import { buildTabs as buildBdcTabs, PANE as BDC_PANE, TAB_INFO as BDC_TAB_INFO } from '../../../../surfaces/bdc/src/lib/publish';
import type { Book as BdcBook, Portfolio as BdcPortfolio } from '../../../../surfaces/bdc/src/lib/data';
import { manifest as bdcManifest } from '../../../../surfaces/bdc/src/manifest';
import { loadFundHome } from '@tapestrai/graphql/src/lib/fund-home-store';
import { buildTabs as buildFundHomeTabs, PANE as FUND_HOME_PANE, TAB_INFO as FUND_HOME_TAB_INFO } from '../../../../surfaces/fund-home/src/lib/publish';
import type { Home as FundHomeBook } from '../../../../surfaces/fund-home/src/lib/data';
import { manifest as fundHomeManifest } from '../../../../surfaces/fund-home/src/manifest';
import { loadSecurityBook } from '@tapestrai/graphql/src/lib/security-book-store';
import { loadSecurityValuation } from '@tapestrai/graphql/src/lib/security-valuation-store';
import { loadAbsStructure } from '@tapestrai/graphql/src/lib/abs-structure-store';
import { loadPeInvestment } from '@tapestrai/graphql/src/lib/pe-investment-store';
import type { PeInvestment as SecurityPe } from '../../../../surfaces/security/src/lib/pe';
import type { AbsStructure as SecurityAbs } from '../../../../surfaces/security/src/lib/abs';
import { buildTabs as buildSecurityTabs, PANE_BY_CLASS as SECURITY_PANE, TABS_BY_CLASS as SECURITY_TABS, TAB_INFO_BY_CLASS as SECURITY_TAB_INFO } from '../../../../surfaces/security/src/lib/publish';
import { VALUES as SECURITY_VALUES, type AssetClass as SecurityAssetClass, type SecurityBook, type Valuation as SecurityValuation } from '../../../../surfaces/security/src/lib/data';
import { absManifest, bondManifest, equityManifest, fundManifest as fundInterestManifest, loanManifest, peManifest } from '../../../../surfaces/security/src/manifest';
import { buildTabs as buildCloTabs, PANE as CLO_PANE, TAB_INFO as CLO_TAB_INFO } from '../../../../surfaces/clo/src/lib/publish';
import type { Book, Drift, Opportunities } from '../../../../surfaces/clo/src/lib/data';
import type { CloModel } from '../../../../surfaces/clo/src/lib/model';
import { manifest as cloManifest } from '../../../../surfaces/clo/src/manifest';
import { loadOperationsBook } from '@tapestrai/graphql/src/lib/operations-store';
import { buildTabs as buildOperationsTabs, TAB_INFO as OPERATIONS_TAB_INFO } from '../../../../surfaces/operations/src/lib/publish';
import { concentrationRuleIds, Ctx as OperationsCtx, parseScope as parseOperationsScope, recFundOf } from '../../../../surfaces/operations/src/lib/view';
import type { CashRec as OperationsCashRec } from '../../../../surfaces/operations/src/lib/cash-rec';
import type { RuleBook as OperationsRuleBook } from '../../../../surfaces/operations/src/lib/cash-rules';
import { listCashRules } from '@tapestrai/graphql/src/lib/cash-rule-store';
import { loadCashRec } from '@tapestrai/graphql/src/lib/cash-rec-store';
import type { OperationsBook } from '../../../../surfaces/operations/src/lib/data';
import { manifest as operationsManifest } from '../../../../surfaces/operations/src/manifest';
import { companyOfRoleRecord, loadCrmBook } from '@tapestrai/graphql/src/lib/crm-store';
import { buildTabs as buildCrmTabs, TAB_INFO as CRM_TAB_INFO } from '../../../../surfaces/crm/src/lib/publish';
import { parseScope as parseCrmScope } from '../../../../surfaces/crm/src/lib/view';
import type { CrmBook } from '../../../../surfaces/crm/src/lib/data';
import { manifest as crmManifest } from '../../../../surfaces/crm/src/manifest';
import { manifest as fundRecManifest } from '../../../../surfaces/fund-rec/src/manifest';
import { REC_TAB_INFO, recTabs } from '../../../../surfaces/fund-rec/src/lib/publish';
import { closeCertification, coversFundRec, loadFundRecClose } from '@tapestrai/graphql/src/lib/fund-rec-close';
import { loadPackIntake } from '@tapestrai/graphql/src/lib/rec-pack-intake';
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import type { RunQuery } from '@tapestrai/graphql/src/lib/run-as-caller';
import { manifest as ocioManifest } from '../../../../surfaces/ocio/src/manifest';
import { pipelineManifest as ocioPipelineManifest } from '../../../../surfaces/ocio/src/pipeline-manifest';
import { ATTR as OCIO_ATTR, loadOcio, text as ocioText } from '../../../../surfaces/ocio/src/lib/data';
import { loadRuleMeta, loadSleeveResults, rulesFromSnapshot } from '../../../../surfaces/ocio/src/lib/compliance';
import { ENTITY_COMPLIANCE_PANE, readEntityComplianceTab } from '@tapestrai/graphql/src/lib/compliance-tabs';
import { buildTrees } from '../../../../surfaces/ocio/src/lib/tree';
import { summarize } from '../../../../surfaces/ocio/src/lib/summary';
import { parseDay } from '../../../../surfaces/ocio/src/lib/format';
import { pendingLines } from '../../../../surfaces/ocio/src/lib/pipeline';
import {
  buildClientTabs as buildOcioTabs,
  buildPipelineTabs as buildOcioPipelineTabs,
  CLIENT_TAB_INFO as OCIO_TAB_INFO,
  PIPELINE_TAB_INFO as OCIO_PIPELINE_TAB_INFO,
} from '../../../../surfaces/ocio/src/lib/publish';
import { REPORT_TAB_INFO, reportTabs } from '@tapestrai/graphql/src/lib/report-tabs';
import { buildTabs as buildInvestorTabs, PANE as INVESTOR_PANE, TAB_INFO as INVESTOR_TAB_INFO } from '../../../../surfaces/investors/src/lib/publish';
import { loadDocuments as loadInvestorDocuments, loadInvestor, loadKyc as loadInvestorKyc, loadOwners as loadInvestorOwners, loadPipeline as loadInvestorPipeline, loadQueue as loadKycQueue, loadRegister as loadKycRegister } from '../../../../surfaces/investors/src/lib/data';
import { manifest as investorsManifest } from '../../../../surfaces/investors/src/manifest';
import { loadCampaigns as loadInvestorCampaigns, loadWaterfall as loadInvestorWaterfall } from '../../../../surfaces/investors/src/lib/campaigns';
import { ToolRegistry } from '../lib/tool-registry';
import { ToolDefinition } from '../lib/types';

/**
 * The CLO surface, read on the server. It is the surface a CLO fund opens on (the fund surface
 * rules hand the fund to it). Its tabs are built by the surface's own builder from the same
 * loads its GraphQL queries make (cloBook, cloDrift, cloOpportunities). The drift is read
 * with the book, as the page warms it. Offered loans are scored, and the other CLOs read for
 * the KPIs comparison, only when those tabs are asked for, as the page reads them only when
 * they are opened.
 */
registerReadableSurface(cloManifest.code, {
  name: cloManifest.title,
  tabs: CLO_TAB_INFO,
  pane: CLO_PANE,
  read: async (supabase, fundId, { requested, asOfDate, knowledgeDate }) => {
    const dates = { asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null };
    const wants = (key: string) => requested?.has(key) ?? false;
    // Every active fund, as the page's KPIs tab reads them; the book keeps the CLOs among them.
    const everyFund = async () => (await loadEntitiesOfDomain(supabase, 'FUND')).map((row) => row.id);
    const [book, drift, opportunities, peers] = await Promise.all([
      loadCloBook(supabase, { fundIds: [fundId], ...dates }),
      !requested || wants('drift') ? loadCloDrift(supabase, { fundId, quarters: 8, ...dates }) : Promise.resolve(null),
      wants('opportunities') ? loadCloOpportunities(supabase, { fundId, ...dates }) : Promise.resolve(null),
      wants('kpis') ? everyFund().then((fundIds) => loadCloBook(supabase, { fundIds, ...dates })) : Promise.resolve(null),
    ]);
    // The book is the JSON the surface's cloBook query returns.
    const cloBook = book as unknown as Book;
    const vehicle = cloBook.vehicles.find((x) => x.id === fundId) ?? null;
    // The model portfolio, as the page warms it with the book when the CLO has one.
    const model = vehicle?.modelId && (!requested || wants('model')) ? await loadCloModel(supabase, { fundId, ...dates }) : null;
    // The hypos kept for the CLO are listed with every read. The one changed last stands in for the open one and is
    // scored only when the Hypo tab is asked for by name, as the page scores it when it is opened.
    const saved = (await listCloHypos(supabase, fundId).catch(() => [])) as unknown as SavedHypo[];
    const latest = saved[0] ?? null;
    const hypoResult = wants('hypo') && latest?.trades.length ? ((await loadCloHypo(supabase, { fundId, trades: latest.trades, ...dates })) as unknown as Hypo) : null;
    // The manager's overrides for the CLO, read with the book at its dates: the tests above already read them.
    const overrides = (await Promise.all([listOverrideAttributes(supabase), listPortfolioOverrides(supabase, fundId, cloBook.asOfDate, cloBook.knowledgeDate)])
      .then(([attributes, rows]) => ({ fundId, asOfDate: cloBook.asOfDate, knowledgeDate: cloBook.knowledgeDate, attributes, overrides: rows }) as unknown as OverridesData)
      .catch(() => null));
    return buildCloTabs({
      overrides,
      hypo: wants('hypo') ? { trades: latest?.trades ?? [], result: hypoResult, saved, activeId: latest?.id ?? null } : { trades: [], result: null, saved, activeId: null, notScored: true },
      book: cloBook,
      vehicle,
      model: model as unknown as CloModel | null,
      peers: peers ? (peers as unknown as Book).vehicles : null,
      drift: drift as unknown as Drift | null,
      opportunities: opportunities as unknown as Opportunities | null,
      opportunitiesOpened: wants('opportunities'),
    });
  },
});

/**
 * The BDC surface, read on the server. It is the surface a business development company's fund
 * page opens on (the fund surface rules hand the fund to it). Every tab is built by the surface's
 * own builder from the same loads the page makes (bdcBook, the fund's positions through
 * fundSurface, and Tools > Compliance's Results for the fund and its sleeves), so the assistant reads the same figures the page draws, at the same dates.
 */
registerReadableSurface(bdcManifest.code, {
  name: bdcManifest.title,
  tabs: BDC_TAB_INFO,
  pane: { quarter: BDC_PANE.quarter, capital: BDC_PANE.capital, liquidity: BDC_PANE.liquidity, compliance: ENTITY_COMPLIANCE_PANE },
  read: async (supabase, fundId, { asOfDate, knowledgeDate, run }) => {
    const [book, portfolio, compliance] = await Promise.all([
      loadBdcBook(supabase, { fundId, asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null }),
      // The fund's positions, limits and cash forecast, as the surface reads them through fundSurface.
      loadFundSurface(supabase, fundId, asOfDate ?? null, knowledgeDate ?? null).catch(() => null),
      // The Compliance tab: Tools > Compliance's Results for the fund and the funds under it, as the page builds it.
      readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: [fundId], includeDescendants: true, entityId: fundId, asOfDate, knowledgeDate }),
    ]);
    // The book is the JSON the surface's bdcBook query returns; the portfolio is the fundSurface subset it asks for.
    return buildBdcTabs({ book: book as unknown as BdcBook, portfolio: portfolio as unknown as BdcPortfolio | null, compliance });
  },
});

/**
 * The fund home, read on the server. It is the surface a fund that holds positions opens on (the
 * fund surface rules hand the fund to it, supabase/seed/shape_facts.sql). Every tab is built by
 * the surface's own builder from the same fundHome load the page makes, for the fund level, so the
 * assistant reads the same figures and the same levels (no strategy level for a one-strategy fund).
 */
registerReadableSurface(fundHomeManifest.code, {
  name: fundHomeManifest.title,
  tabs: FUND_HOME_TAB_INFO,
  pane: { ...FUND_HOME_PANE, compliance: ENTITY_COMPLIANCE_PANE },
  read: async (supabase, fundId, { asOfDate, knowledgeDate, run }) => {
    const [home, compliance] = await Promise.all([
      loadFundHome(supabase, { fundId, asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null }),
      // The Compliance tab: Tools > Compliance's Results for the fund and the funds under it, as the page builds it.
      readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: [fundId], includeDescendants: true, entityId: fundId, asOfDate, knowledgeDate }),
    ]);
    // The book is the JSON the surface's fundHome query returns.
    return buildFundHomeTabs({ home: home as unknown as FundHomeBook, node: null, compliance });
  },
});

/**
 * The security surfaces (loan, bond, equity, interest in a fund, asset-backed, private equity), read on the server. A security
 * opens on the one its asset class picks (the SECURITY_SURFACE handoffs in the database). Every tab
 * is built by the surface's own builder from the same securityBook load the page makes, for the
 * same asset class, so the assistant reads the figures the page draws at the same dates. An
 * asset-backed class also runs the absStructure projection with its default inputs, as the page does, and a
 * private equity class reads its company's cap table and plan (peInvestment) with the plan on file.
 */
for (const [manifest, assetClass] of [[loanManifest, 'LOAN'], [bondManifest, 'BOND'], [equityManifest, 'EQUITY'], [fundInterestManifest, 'FUND'], [absManifest, 'ABS'], [peManifest, 'PE']] as const) {
  const info = SECURITY_TAB_INFO[assetClass as SecurityAssetClass];
  registerReadableSurface(manifest.code, {
    name: manifest.title,
    tabs: Object.fromEntries(SECURITY_TABS[assetClass].map((key) => [key, info[key]])),
    pane: SECURITY_PANE[assetClass as SecurityAssetClass],
    read: async (supabase, securityId, { asOfDate, knowledgeDate }) => {
      const dates = { securityId, assetClass, asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null };
      // The Valuation tab runs the model with its default inputs, as the page does before anyone changes them.
      const [book, valuation, abs, pe] = await Promise.all([
        loadSecurityBook(supabase, dates),
        SECURITY_VALUES(assetClass as SecurityAssetClass) ? loadSecurityValuation(supabase, dates).catch(() => null) : Promise.resolve(null),
        assetClass === 'ABS' ? loadAbsStructure(supabase, dates).catch(() => null) : Promise.resolve(null),
        assetClass === 'PE' ? loadPeInvestment(supabase, dates).catch(() => null) : Promise.resolve(null),
      ]);
      // The book, the valuation, the projection and the cap table are the JSON the surface's securityBook, securityValuation, absStructure and peInvestment queries return.
      return buildSecurityTabs(assetClass, book as unknown as SecurityBook, valuation as unknown as SecurityValuation | null, abs as unknown as SecurityAbs | null, pe as unknown as SecurityPe | null);
    },
  });
}

/**
 * The Performance surface, read on the server for one fund. No surface rule opens a record on it
 * (the page is firm-wide), so read_surface lists it under alsoOn for a fund and reads it when
 * asked for by `surface`. The book is the one the surface's performanceBook query returns,
 * measured over the fund's family (its parent, or itself, and every vehicle under it), so the
 * family's row pools the same records as the page's. Its tabs are built by the surface's own
 * builder for the page's default period (inception to date), with the fund chosen on Funds and the
 * default Explore selection, and Overview scoped to the family. Pooled net is not measured again without held-out families here; the
 * tabs say it is withheld.
 */
registerReadableSurface(performanceManifest.code, {
  name: performanceManifest.title,
  tabs: PERFORMANCE_TAB_INFO,
  covers: async (supabase, entityId) => (await loadEntities(supabase, [entityId]))[0]?.domain_code === 'FUND',
  read: async (supabase, fundId, { asOfDate, knowledgeDate }) => {
    const fundIds = await fundFamilyIds(supabase, fundId, asOfDate, knowledgeDate);
    const result = await loadPerformanceBook(supabase, { fundIds, asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null });
    // The book is the JSON the surface's performanceBook query returns.
    const book = result as unknown as PerformanceBook;
    const fund = book.funds.find((item) => item.id === fundId);
    const family = book.funds.find((item) => item.id === (fund?.familyId ?? fundId));
    // Income by basis over the same window (inception to the As Of), from the family's books, as the page's Income tab reads it.
    const itd = book.windows.find((window) => window.key === 'ITD') ?? book.windows[0];
    const income = itd
      ? await loadPerformanceIncome(supabase, { fundIds, from: itd.startDate ?? null, to: itd.endDate, knowledgeDate: knowledgeDate ?? null })
        .then((data) => ({ data: data as unknown as PerformanceIncomeData, basis: null }))
        .catch((error: Error) => ({ data: null, basis: null, note: `Could not read income from the ledger: ${error.message}` }))
      : null;
    return buildPerformanceTabs({
      book,
      windowKey: 'ITD',
      // The fund is the vehicle chosen on Funds, so its deals and tranches are read too.
      fundId,
      adhoc: { book, spec: PERFORMANCE_DEFAULT_SPEC, stale: false },
      // Overview is read with the fund's family picked in its tree, as the page shows it at ?scope=<family>.
      overview: { scope: family?.id ?? fundId, book },
      scope: `${family?.name ?? fund?.name ?? 'This fund'} and its vehicles, not the whole firm`,
      income,
    });
  },
});

/**
 * The CRM (/s/crm), read on the server for a company, a person, an affiliation or a role record
 * (an Issuer, a Sponsor...) linked to a company, a deal, a raise or an investor's place in a raise. No surface rule opens a record on it, so
 * read_surface lists it under alsoOn for those records and reads it when asked for by `surface`.
 * The book is the one the surface's crmBook query returns, and its tabs are built by the surface's
 * own builder with the company or person selected in its tree, as the page shows it: a role record
 * reads as its company, an affiliation as its person, a raise investor as its raise. The firm's tabs
 * (Coverage, Team, Contacts, Deals, Fundraising, Inbox, Setup) cover every company whatever is chosen.
 */
registerReadableSurface(crmManifest.code, {
  name: crmManifest.title,
  tabs: CRM_TAB_INFO,
  covers: async (supabase, entityId) => {
    const domain = (await loadEntities(supabase, [entityId]))[0]?.domain_code ?? '';
    if (crmManifest.domains?.includes(domain) || domain === 'DEAL') return true;
    return Boolean(await companyOfRoleRecord(supabase, entityId));
  },
  read: async (supabase, entityId, { asOfDate, knowledgeDate }) => {
    const book = (await loadCrmBook(supabase, { asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null })) as unknown as CrmBook;
    const record = (await loadEntities(supabase, [entityId]))[0];
    const companyOfRole = book.roleLinks.find((link) => link.recordId === entityId)?.companyId;
    const contactOfAffiliation = book.affiliations.find((a) => a.id === entityId)?.contactId;
    const raiseOfInvestor = (book.raiseInvestors || []).find((i) => i.id === entityId)?.raiseId;
    const item = record?.domain_code === 'COMPANY' ? `company:${entityId}`
      : record?.domain_code === 'CONTACT' ? `contact:${entityId}`
      : record?.domain_code === 'DEAL' ? `deal:${entityId}`
      : record?.domain_code === 'FUNDRAISE' ? `raise:${entityId}`
      : raiseOfInvestor ? `raise:${raiseOfInvestor}`
      : contactOfAffiliation ? `contact:${contactOfAffiliation}`
      : companyOfRole ? `company:${companyOfRole}` : null;
    return buildCrmTabs({ book, scope: parseCrmScope(book, item) });
  },
});

/**
 * The Operations hub (/s/operations), read on the server for a fund, a credit facility or a bank
 * account. No surface rule opens a record on it, so read_surface lists it under alsoOn for those
 * records and reads it when asked for by `surface`. The book is the one the surface's
 * operationsBook query returns, across every fund the caller can read (transfers and the
 * forecast's suggestions reach across affiliated funds), and its tabs are built by the surface's
 * own builder with the record selected in its tree, as the page shows it. A facility reads as the
 * page shows it: its stored test results for the As Of date, or not scored. The reader never scores.
 * A fund or bank account also reads the fund's cash reconciliation for the period now closing.
 * A facility's Concentration limits tab is Tools > Compliance's Results for its concentration
 * rules, built by the platform's builder as host.useComplianceResults builds it on the page.
 */
const OPERATIONS_DOMAINS: Record<string, 'fund' | 'facility' | 'account'> = { FUND: 'fund', CREDIT_FACILITY: 'facility', BANK_ACCOUNT: 'account' };
registerReadableSurface(operationsManifest.code, {
  name: operationsManifest.title,
  tabs: OPERATIONS_TAB_INFO,
  covers: async (supabase, entityId) => Boolean(OPERATIONS_DOMAINS[(await loadEntities(supabase, [entityId]))[0]?.domain_code ?? '']),
  read: async (supabase, entityId, { asOfDate, knowledgeDate, run }) => {
    const record = (await loadEntities(supabase, [entityId]))[0];
    const kind = OPERATIONS_DOMAINS[record?.domain_code ?? ''] ?? 'fund';
    // The book is the JSON the surface's operationsBook query returns.
    const book = (await loadOperationsBook(supabase, { asOfDate: asOfDate ?? null, knowledgeDate: knowledgeDate ?? null })) as unknown as OperationsBook;
    const scope = parseOperationsScope(book, `${kind}:${entityId}`);
    // A fund or account reads the fund's own cash reconciliation, as the page reads it when the fund is chosen.
    const ctx = new OperationsCtx(book);
    const hubScope = scope.kind === 'facility' ? { kind: 'fund' as const, id: ctx.facility.get(scope.id)?.fundId ?? '' } : scope;
    const recFund = recFundOf(ctx, hubScope);
    const [cashRec, rules] = recFund
      ? await Promise.all([
        loadCashRec(supabase, recFund, null, book.asOfDate, knowledgeDate ?? null).catch(() => null) as Promise<unknown> as Promise<OperationsCashRec | null>,
        // The Match rules tab: the fund's rules as the page reads them. The rule finder's runs are the page's alone.
        listCashRules(supabase, recFund, book.asOfDate, knowledgeDate ?? null).catch(() => null) as Promise<unknown> as Promise<OperationsRuleBook | null>,
      ])
      : [null, null];
    const concentration = scope.kind === 'facility'
      ? { facilityId: scope.id, tab: await readEntityComplianceTab(run, { domainCode: 'CREDIT_FACILITY', entityIds: [scope.id], entityId: scope.id, asOfDate: book.asOfDate, knowledgeDate, ruleIds: concentrationRuleIds(book) }) }
      : null;
    return buildOperationsTabs({ book, scope, cashRec, cashRules: recFund && rules ? { fundId: recFund, book: rules, finder: null } : null, concentration });
  },
});

/**
 * Fund reconciliation (/s/fund-rec), read on the server for a fund with a NAV statement. No surface
 * rule opens a fund on it (a fund opens on its own page), so read_surface lists it under alsoOn for
 * such a fund and reads it when asked for by `surface`. Its tabs are built by the surface's own
 * builder from the same load its fundRecClose query makes, for the period now closing, with the
 * close's certification as it stands. It reads current data, so a certified close says so in its
 * close tab; the model's further points are the page's alone and read as null.
 */
registerReadableSurface(fundRecManifest.code, {
  name: fundRecManifest.title,
  tabs: REC_TAB_INFO,
  covers: (supabase, entityId) => coversFundRec(supabase, entityId),
  read: async (supabase, fundId, { asOfDate, knowledgeDate, run }) => {
    // The server's own result: tsc checks it against the shapes the surface reads.
    const close = await loadFundRecClose(supabase, fundId, null, asOfDate ?? null, knowledgeDate ?? null);
    const { certification, reopened } = await closeCertification(run, close.rec);
    // What a pack submitted on this fund starts and how its review runs stand, as Rec inputs shows it.
    const intake = await loadPackIntake(supabase, fundId).catch(() => null);
    return recTabs({ close, certification, view: 'current', reopened, intake });
  },
});

/**
 * A record's surface, read without opening its page. The surface is the curated
 * story the app tells about a record: the figures, flags and rankings the page's
 * tabs show. Questions about one record start here, not from its raw attributes.
 */

/**
 * A surface host on the server, for a surface's own loaders: its queries run in-process as the
 * caller, at the user's dates. It cannot write: mutate refuses, so a loader that would write fails
 * instead of changing anything. It has no page, so the page-only members are inert.
 */
function serverHost(run: RunQuery, dates: { asOfDate?: string | null; knowledgeDate?: string | null }): SurfaceHost {
  return {
    subject: null,
    clientCode: null,
    permissions: [],
    asOfDate: dates.asOfDate || new Date().toISOString().slice(0, 10),
    knowledgeDate: dates.knowledgeDate || '',
    basePath: '',
    navigate: () => undefined,
    useQueryParam: () => [null, () => undefined],
    query: (document: string, variables?: Record<string, unknown>) => run(document, variables),
    mutate: async () => ({ error: { message: 'The surface reader does not write.' } }),
    post: async () => { throw new Error('The surface reader does not post.'); },
    href: (path: string) => path,
    useCrumbs: () => undefined,
    inspectAttribute: () => undefined,
    inspectDerived: () => undefined,
  } as unknown as SurfaceHost;
}

/**
 * The investor surface (/s/investors), read on the server. It shows an investor: the investor
 * tabs (Investments, Capital, Waterfall, Look-through, Statements, Structure, Campaigns) and, for a caller who may read
 * KYC, its KYC, Alerts and Parties tabs; and the views that span every investor (Investor
 * pipeline, Review queue, KYC register). Every tab is built by the surface's own builder from the
 * surface's own loaders, run through a server host, so the assistant reads what the page draws at
 * the same dates. KYC is read only when the caller holds kyc.read, as the page shows it only then;
 * the published KYC stories carry no personal details. The register reads every investor's KYC
 * book, so it is read only when asked for.
 */
registerReadableSurface(investorsManifest.code, {
  name: investorsManifest.title,
  tabs: INVESTOR_TAB_INFO,
  pane: INVESTOR_PANE,
  covers: async (supabase, entityId) => (await loadEntities(supabase, [entityId]))[0]?.domain_code === 'INVESTOR',
  read: async (supabase, investorId, { requested, run, asOfDate, knowledgeDate }) => {
    const host = serverHost(run, { asOfDate, knowledgeDate });
    const wants = (key: string) => !requested || requested.has(key);
    const { data: caller } = await supabase.schema('tenancy').rpc('surface_caller');
    const permissions = Array.isArray((caller as { permissions?: unknown } | null)?.permissions) ? (caller as { permissions: unknown[] }).permissions : [];
    const kycReader = permissions.includes('kyc.read');
    const record = (await loadEntities(supabase, [investorId]))[0];
    const isInvestor = record?.domain_code === 'INVESTOR';
    const [pipeline, investor, documents, owners, kyc, queue, register, campaigns, waterfall] = await Promise.all([
      loadInvestorPipeline(host),
      isInvestor ? loadInvestor(host, investorId) : Promise.resolve(null),
      isInvestor ? loadInvestorDocuments(host, investorId) : Promise.resolve(null),
      loadInvestorOwners(host),
      kycReader && isInvestor && (wants('kyc') || wants('alerts') || wants('parties')) ? loadInvestorKyc(host, investorId) : Promise.resolve(null),
      kycReader && wants('review') ? loadKycQueue(host) : Promise.resolve(null),
      kycReader && requested?.has('register') ? loadKycRegister(host) : Promise.resolve(null),
      isInvestor && wants('campaigns') ? loadInvestorCampaigns(host, investorId) : Promise.resolve(null),
      // Each fund's waterfall reads that fund's books, so it is read only when it is asked for or every tab is.
      isInvestor && wants('waterfall') ? loadInvestorWaterfall(host, investorId) : Promise.resolve(null),
    ]);
    return buildInvestorTabs({
      pipeline: pipeline.data,
      shown: null,
      owners,
      investor: investor?.data ?? null,
      // The investor is chosen: its KYC tabs read from the KYC book even if its figures failed.
      investorChosen: isInvestor,
      documents: documents?.documents ?? null,
      kyc: kycReader ? { data: kyc?.data ?? null, failed: kyc?.error ?? null } : null,
      queue: kycReader ? { data: queue?.data ?? null, failed: queue?.error ?? null } : null,
      register: kycReader ? { data: register?.data ?? null, failed: register?.error ?? null } : null,
      campaigns: { data: campaigns?.data ?? null, failed: campaigns?.error ?? null },
      waterfall: { data: waterfall?.data ?? null, failed: waterfall?.error ?? null },
    });
  },
});

/**
 * Client Management (/s/ocio), read on the server. No surface rule opens a fund on it: it
 * shows a client program or mandate sleeve, a fund with a target percent basis. Its tabs are built
 * by the surface's own builder from its own loaders, run through a server host: the OCIO book, then
 * every sleeve's stored compliance results, as the page loads them. Its Compliance tab is
 * Tools > Compliance's Results for the client's sleeves or the sleeve, built by the platform's
 * builder (readEntityComplianceTab), as host.useComplianceResults builds it on the page.
 */
registerReadableSurface(ocioManifest.code, {
  name: ocioManifest.title,
  tabs: OCIO_TAB_INFO,
  covers: async (_supabase, entityId, run) => {
    const result = await run<{ entity: { attributes: Record<string, unknown> } | null }>(
      'query OcioCovers($id: ID!) { entity(id: $id) { attributes } }', { id: entityId },
    );
    return ocioText(result.data?.entity?.attributes || {}, OCIO_ATTR.basis) != null;
  },
  read: async (_supabase, fundId, { run, asOfDate, knowledgeDate }) => {
    const host = serverHost(run, { asOfDate, knowledgeDate });
    const loaded = await loadOcio(host);
    if (loaded.error || !loaded.data) throw new Error(loaded.error || 'The OCIO book came back empty.');
    const data = loaded.data;
    const trees = buildTrees(data.taxonomy);
    const sleeves = data.funds.filter((fund) => fund.kind === 'sleeve').map((fund) => fund.id);
    const [meta, snaps] = await Promise.all([loadRuleMeta(host), loadSleeveResults(host, sleeves)]);
    // Only sleeves that were scored get a result; the rest are not scored, as on the page.
    const rules = Object.fromEntries(sleeves.filter((id) => !snaps.errors[id]).map((id) => [id, rulesFromSnapshot(snaps.lines[id] || [], meta)]));
    const asOf = parseDay(host.asOfDate) ?? new Date();
    const summaries = data.funds.map((fund) => summarize(fund, data, trees, asOf, rules));
    const open = summaries.find((summary) => summary.fund.id === fundId) || null;
    // Funding plans not yet funded, for the client's sleeves or the sleeve, as the page lists them.
    const ids = open?.fund.kind === 'client' ? data.funds.filter((fund) => fund.parentId === fundId).map((fund) => fund.id) : [fundId];
    const compliance = open && ids.length
      ? await readEntityComplianceTab(run, { domainCode: 'FUND', entityIds: ids, entityId: fundId, asOfDate, knowledgeDate })
      : null;
    return buildOcioTabs({ open, summaries, data, trees, asOf, compliance, pending: pendingLines(data, new Set(open ? ids : [])) });
  },
});

/**
 * Commitment Pipeline (/s/ocio-pipeline), read on the server. A deal opens on its own deal
 * record; the pipeline also shows it, so it is listed under alsoOn for a deal. Its tab is built
 * by the same builder the page publishes, from the same OCIO book. A deal's allocation grid is
 * worked out on its page, so off the page the open deal is left out and the list stands.
 */
registerReadableSurface(ocioPipelineManifest.code, {
  name: ocioPipelineManifest.title,
  tabs: OCIO_PIPELINE_TAB_INFO,
  covers: async (supabase, entityId) => (await loadEntities(supabase, [entityId]))[0]?.domain_code === 'DEAL',
  read: async (_supabase, _dealId, { run, asOfDate, knowledgeDate }) => {
    const host = serverHost(run, { asOfDate, knowledgeDate });
    const loaded = await loadOcio(host);
    if (loaded.error || !loaded.data) throw new Error(loaded.error || 'The OCIO book came back empty.');
    const asOf = parseDay(host.asOfDate) ?? new Date();
    return buildOcioPipelineTabs({ data: loaded.data, asOf, openDeal: null });
  },
});

/**
 * Reports (apps/web/app/reports), a standalone surface: it covers a record when a report
 * template is set up for the record's type. Its tabs are built by the page's own builder
 * (report-tabs.ts) from the same server preview the page draws, for the first of the
 * record's templates by name, at the caller's dates. Reading it binds the report's queries
 * as the caller; it writes nothing and keeps no run.
 */
registerReadableSurface('REPORTS', {
  name: 'Reports',
  tabs: REPORT_TAB_INFO,
  covers: async (supabase, entityId) => {
    const record = (await loadEntities(supabase, [entityId]))[0];
    if (!record) return false;
    const { data } = await supabase
      .from('report_templates')
      .select('id')
      .eq('is_active', true)
      .or(`domain_code.eq.${record.domain_code},exposed_domains.cs.{${record.domain_code}}`)
      .limit(1);
    return (data?.length ?? 0) > 0;
  },
  read: async (supabase, entityId, { asOfDate, knowledgeDate }) => {
    const record = (await loadEntities(supabase, [entityId]))[0];
    if (!record) return reportTabs(null, null);
    const { data: templates } = await supabase
      .from('report_templates')
      .select('id, template_name')
      .eq('is_active', true)
      .or(`domain_code.eq.${record.domain_code},exposed_domains.cs.{${record.domain_code}}`)
      .order('template_name')
      .limit(1);
    const template = templates?.[0];
    if (!template) return reportTabs(null, null);
    const day = (asOfDate ?? new Date().toISOString()).slice(0, 10);
    // Loaded only when a report is read: the PDF libraries behind it must never be
    // able to stop the assistant and the MCP server, which import this file.
    const { previewReport } = await import('@tapestrai/graphql/src/lib/report-service');
    const [preview, runs] = await Promise.all([
      previewReport(supabase, { templateId: template.id, entityId, asOfDate: day, knowledgeDate: knowledgeDate ?? null }),
      supabase
        .from('report_runs')
        .select('created_at, created_by_label, as_of_date, knowledge_at, status, page_count, figure_count, template_version, checks')
        .eq('template_id', template.id)
        .eq('entity_id', entityId)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    const runRows = (runs.data ?? []).map((r: any) => ({
      createdAt: r.created_at,
      createdByLabel: r.created_by_label,
      asOfDate: r.as_of_date,
      knowledgeAt: r.knowledge_at,
      status: r.status,
      pageCount: r.page_count,
      figureCount: r.figure_count,
      templateVersion: r.template_version,
      checks: r.checks ?? [],
    }));
    return reportTabs(preview, runRows);
  },
});

const readSurface: ToolDefinition = {
  name: 'read_surface',
  description:
    "Read the surface the app shows for one record (a fund, say): each tab's figures, flags and rankings, built the same way its page builds them, at the user's dates. Call it first whenever the question is about one record and it is not the page on screen: how it is doing, what stands out, risks, whether it is on plan or within limits. Use other tools only for what the surface does not cover, to go below one of its figures, or for questions across many records. Find the record's id with search_entities first. Without `tabs` it returns every tab; to fit, the largest tabs show headline figures only, with each list as a row count, and the note names them. Usually that is enough to answer. Pass `tabs` only for rows a headline tab held back, one or two tabs at a time. Read each tab's purpose and howToRead before you quote its data. A record can also show on surfaces no rule opens it on (Performance for a fund, Client Management for a client program, Commitment Pipeline for a deal); the result lists them under alsoOn: read one with `surface` when the question is about what it shows. A result with found: false says what to do instead.\nTabs that can be read:\n" +
    readableSurfaceIndex(),
  category: 'domain-read',
  effect: 'read',
  inputSchema: {
    type: 'object',
    properties: {
      entityId: { type: 'string', description: 'The record id, from search_entities.' },
      surface: {
        type: 'string',
        description: 'A surface that also shows the record, as an earlier read listed it under alsoOn (such as "ocio" or "performance"). Leave out to read the surface the record opens on.',
      },
      tabs: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tab keys or labels to read with their rows, such as ["liquidity", "exposure"]. Leave out for every tab\'s headline figures.',
      },
      asOfDate: { type: 'string', description: 'YYYY-MM-DD. Defaults to the user\'s As Of date.' },
      knowledgeDate: { type: 'string', description: 'Defaults to the user\'s Knowledge date.' },
    },
    required: ['entityId'],
  },
  execute: async (args, supabase) =>
    readEntitySurface(supabase, {
      entityId: String(args.entityId || ''),
      tabs: Array.isArray(args.tabs) ? args.tabs.map(String) : undefined,
      surface: args.surface ? String(args.surface) : undefined,
      asOfDate: args.asOfDate ? String(args.asOfDate) : null,
      knowledgeDate: args.knowledgeDate ? String(args.knowledgeDate) : null,
    }),
};

export function registerSurfaceTools(registry: ToolRegistry) {
  registry.registerTool(readSurface);
}

/**
 * What the performance check measures, and the inputs it measures them with.
 *
 * Each case is a call the app makes often or one that was slow before (see
 * docs/PERFORMANCE_AUDIT.md and docs/PERFORMANCE_TESTS.md). Inputs are picked
 * from the data, never named in code: the client with the most records, one of
 * its members who can read records, its largest domain, and so on. The picks
 * are saved in baseline.json so later runs measure the same records.
 */
import type { Client } from 'pg';
import { LATEST_KNOWN } from '../../packages/graphql/src/lib/temporal-attributes';

export interface Leg {
  security_id: string;
  tranche_id: string;
  par: number;
  unfunded: boolean;
}

export interface Fixtures {
  clientId: string;
  userId: string;
  asOf: string;
  knowledge: string;
  domainCode: string;
  entityId: string;
  pageIds: string[];
  pageAttributeIds: string[];
  fundIds: string[];
  anchorFundId: string | null;
  /** The CLO fund with the most positions: its tests are composite terms over every holding. */
  cloFundId?: string | null;
  dealCode: string | null;
  dealIds: string[];
  legs: Leg[];
  /** The Accounting book with the most journal entries, its basis, the month of its latest entry, and its position with the most lots. */
  accountingBook?: { id: string; basis: string; from: string; to: string; positionId?: string | null } | null;
  /** Whether the database has accounting_transactions yet (checked each run, never saved). */
  hasAccountingTransactions?: boolean;
  hasAccountingPeriods?: boolean;
  hasManualJournals?: boolean;
  hasFundBook?: boolean;
  hasStructure?: boolean;
  hasCapital?: boolean;
  hasFeesCarry?: boolean;
  hasOwnerAllocations?: boolean;
  hasCloseOrder?: boolean;
  hasConsolidation?: boolean;
  hasBookHoldings?: boolean;
  hasGlFeed?: boolean;
  hasAdminBalances?: boolean;
  /** Whether the database has the figures written to positions, and their measures seeded (checked each run). */
  hasPositionFigures?: boolean;
  /** Whether the database has the accounting watch, and its paths seeded (checked each run). */
  hasAccountingWatch?: boolean;
  hasComplianceWatch?: boolean;
  hasKeptWarm?: boolean;
  /** Whether the database has the document analysis readers yet (checked each run, never saved). */
  hasDocumentAnalysis?: boolean;
  /** Whether the database can score legs as a fund's only positions (20270300110000; checked each run). */
  hasLegsAlone?: boolean;
  /** metadata_register.list_property exists (20270350100000). */
  hasListProperties?: boolean;
  /** compliance.clo_matrix exists (20270350120000). */
  hasCloMatrix?: boolean;
}

export interface PerfCase {
  name: string;
  /** Why it is here: the screen that makes the call, or the past slowdown it guards. */
  why: string;
  /** Run as the signed-in member (row security on), or as the backend. */
  signedIn: boolean;
  /** Run as the worker (service role claims), for a function only the worker may call. */
  asWorker?: boolean;
  sql: string;
  params: (f: Fixtures) => unknown[];
  /** Skip when the data has nothing to measure. */
  needs?: (f: Fixtures) => boolean;
}

const RETURN_CODES = ['DEAL_IRR_ITD', 'DEAL_MOIC_ITD', 'TRANCHE_IRR_ITD', 'TRANCHE_MOIC_ITD'];

export const CASES: PerfCase[] = [
  {
    name: 'readable_entity_ids',
    why: 'Row security on every record read builds this id set (~11k ids)',
    signedIn: true,
    sql: `SELECT count(*) FROM tenancy.readable_entity_ids()`,
    params: () => [],
  },
  {
    name: 'dq_rules_for_client',
    why: 'The Rules tab of the Data quality page lists every rule with its owner, whether it is switched off here, and the client\'s copies (20261224100000)',
    signedIn: true,
    sql: `SELECT jsonb_array_length(public.dq_rules_for_client(NULL, $1))`,
    params: (f) => [f.clientId],
  },
  {
    name: 'dq_profile_findings',
    why: 'The Patterns tab of the Data quality page and the reviewer\'s plan read the latest data profile and every finding, members cut to 8 (20270570100000)',
    signedIn: true,
    sql: `SELECT jsonb_array_length(public.dq_profile_findings('ALL', $1) -> 'findings')`,
    params: (f) => [f.clientId],
  },
  {
    name: 'preference_decision_page',
    why: 'The golden-source waterfall every value write runs, for a page of records and attributes. 20261227100000 adds the data quality gate: an attribute no gating rule checks must cost what it did before',
    signedIn: false,
    sql: `SELECT count(d.winner)
            FROM unnest($1::uuid[]) AS e(id)
            CROSS JOIN unnest($2::uuid[]) AS a(id)
            CROSS JOIN LATERAL golden_master.preference_decision(e.id, a.id, NULL, NULL, NULL, NULL) d`,
    params: (f) => [f.pageIds, f.pageAttributeIds],
    needs: (f) => f.pageIds.length > 0 && f.pageAttributeIds.length > 0,
  },
  {
    name: 'dq_gate_summary',
    why: 'The Quality card and the Gated view of the Data quality page: values held at the gate by each gating rule, by source (20261227100000)',
    signedIn: true,
    sql: `SELECT public.dq_gate_summary(NULL, NULL, NULL, NULL, NULL, false)`,
    params: () => [],
  },
  {
    name: 'entity_master_page',
    why: 'Record list page, the costliest app call (5.2s before 20261127210000)',
    signedIn: true,
    sql: `SELECT * FROM public.entity_master WHERE domain_code = $1 AND is_active ORDER BY entity_name LIMIT 20`,
    params: (f) => [f.domainCode],
  },
  {
    name: 'entity_master_count',
    why: 'count=exact on the record list (1.45s before 20261127210000)',
    signedIn: true,
    sql: `SELECT count(*) FROM public.entity_master WHERE domain_code = $1 AND is_active`,
    params: (f) => [f.domainCode],
  },
  {
    name: 'entity_master_links',
    why: 'One record with its relationship arrays (~90ms per array under row security)',
    signedIn: true,
    sql: `SELECT entity_id, parent_relationships, child_relationships FROM public.entity_master WHERE entity_id = $1::uuid`,
    params: (f) => [f.entityId],
  },
  {
    name: 'domain_types',
    why: 'Schema-table read policies decided once per statement (20261127200000)',
    signedIn: true,
    sql: `SELECT * FROM public.domain_types WHERE is_active`,
    params: () => [],
  },
  {
    name: 'domain_record_counts',
    why: 'Sidebar counts on every navigation',
    signedIn: true,
    sql: `SELECT * FROM public.domain_record_counts()`,
    params: () => [],
  },
  {
    name: 'relationship_link_counts',
    why: 'Relationship counts on the schema screens',
    signedIn: true,
    sql: `SELECT * FROM public.relationship_link_counts()`,
    params: () => [],
  },
  {
    name: 'winning_attribute_values',
    why: 'Attribute values for a page of records, the most frequent value read',
    signedIn: true,
    sql: `SELECT count(*) FROM public.winning_attribute_values($1::uuid[], $2::uuid[], $3::date, $4::timestamptz, false)`,
    params: (f) => [f.pageIds, f.pageAttributeIds, f.asOf, f.knowledge],
    needs: (f) => f.pageIds.length > 0 && (f.pageAttributeIds?.length ?? 0) > 0,
  },
  {
    name: 'data_fabric_links',
    why: 'The Data Fabric pop-out reads every link the client has over eight quarters, as of the As Of and Known dates, a page of 1,000 at a time',
    signedIn: true,
    // The first slider stop is the quarter end seven quarters before the quarter the As Of date falls in (timePoints).
    sql: `SELECT count(*) FROM public.entity_relationships
          WHERE valid_from <= $1::date AND valid_to >= ($1::date - interval '24 months')::date
            AND system_from <= $2::timestamptz AND system_to > $2::timestamptz`,
    params: (f) => [f.asOf, f.knowledge],
  },
  {
    name: 'golden_values_of_source_value',
    why: 'Foreign-key check on every source value delete (a full value-table scan per row before 20261128000000)',
    signedIn: false,
    // Any id will do: the check costs the same whether or not a row points at it.
    sql: `SELECT count(*) FROM golden_master.entity_attribute_values WHERE source_value_id = $1::uuid`,
    params: (f) => [f.entityId],
    needs: (f) => Boolean(f.entityId),
  },
  {
    name: 'golden_numeric_one_by_one',
    why: 'A figure that reads values one call at a time (period returns, IRR): each call is its own statement, so the read policy decided who the caller is every time until tenancy.caller_scope() kept it for the transaction (docs/SCALING.md 3.2)',
    signedIn: true,
    sql: `SELECT count(golden_master.golden_numeric(e.id, a.attribute_code, $3::date))
            FROM unnest($1::uuid[]) AS e(id)
            CROSS JOIN LATERAL (
              SELECT ar.attribute_code FROM metadata_register.attribute_register ar
              WHERE ar.id = ANY ($2::uuid[])
                AND NOT EXISTS (SELECT 1 FROM metadata_register.calc_definitions cd
                                WHERE cd.attribute_id = ar.id AND cd.evaluation_mode = 'ON_READ')
            ) AS a`,
    params: (f) => [f.pageIds, f.pageAttributeIds, f.asOf],
    needs: (f) => f.pageIds.length > 0 && (f.pageAttributeIds?.length ?? 0) > 0,
  },
  {
    name: 'signed_in_value_rows',
    why: 'A signed-in read of values by record through the public view: the read policy bounds client_id, so only the caller\'s partition is read (20261128110000)',
    signedIn: true,
    sql: `SELECT count(*) FROM public.entity_attribute_values WHERE entity_id = ANY($1::uuid[])`,
    params: (f) => [f.pageIds],
    needs: (f) => f.pageIds.length > 0,
  },
  {
    name: 'walk_positions_of_funds',
    why: 'Relationship walk behind the fund and performance surfaces',
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.walk_relationship($1::uuid[], 'POSITION_FUND', 'UP', false, $2::date, $3::timestamptz)`,
    params: (f) => [f.fundIds, f.asOf, f.knowledge],
    needs: (f) => f.fundIds.length > 0,
  },
  {
    name: 'shape_facts_fund',
    why: 'Shape facts read on every fund page open, to pick the fund home and its levels (20270120100000); a Knowledge date two minutes back takes the live path, not the kept answer',
    signedIn: true,
    sql: `SELECT public.shape_facts($1::uuid, 'FUND', $2::date, $3::timestamptz - interval '2 minutes') IS NOT NULL`,
    params: (f) => [f.anchorFundId, f.asOf, f.knowledge],
    needs: (f) => !!f.anchorFundId,
  },
  {
    name: 'deal_capacity_observations',
    why: 'Deal capacity across eligible funds, the second costliest app call',
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.deal_capacity_observations($1::uuid[], $2::jsonb, $3::date, $4::timestamptz, $5, NULL, false)`,
    params: (f) => [f.fundIds, JSON.stringify(f.legs), f.asOf, f.knowledge, f.dealCode],
    needs: (f) => f.fundIds.length > 0 && f.legs.length > 0,
  },
  {
    name: 'proforma_snapshot',
    why: 'Pro forma for a hypothetical trade (5.6s signed in before 20261123190000)',
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.proforma_snapshot($1::uuid, $2::jsonb, $3::date, $4::timestamptz, NULL, NULL)`,
    params: (f) => [f.anchorFundId, JSON.stringify(f.legs), f.asOf, f.knowledge],
    needs: (f) => !!f.anchorFundId && f.legs.length > 0,
  },
  {
    name: 'clo_snapshot',
    why: 'A CLO scored on its ~40 tests, behind every CLO surface tab (5.4s as backend, 7.5s signed in, timing out, before 20261128130000)',
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.proforma_snapshot($1::uuid, '[]'::jsonb, $2::date, $3::timestamptz, NULL, NULL)`,
    params: (f) => [f.cloFundId, f.asOf, f.knowledge],
    needs: (f) => !!f.cloFundId,
  },
  {
    name: 'clo_model_snapshot',
    why: "A CLO's model portfolio scored as the targets alone (Model set of the CLO Model tab): the CLO's own holdings sent as legs, $1m each, with the book left out",
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.proforma_snapshot_alone($1::uuid, (
            SELECT jsonb_agg(jsonb_build_object('security_id', s.child_entity_id, 'par', 1000000, 'attributes', jsonb_build_object('FAIR_MARKET_PRICE', '99')))
              FROM entity_instances.entity_relationships p
              JOIN entity_instances.entity_relationships s ON s.parent_entity_id = p.parent_entity_id AND s.relationship_code = 'POSITION_SECURITY'
               AND s.system_to >= TIMESTAMP '9999-01-01' AND s.valid_to >= $2::date
             WHERE p.child_entity_id = $1::uuid AND p.relationship_code = 'POSITION_FUND'
               AND p.system_to >= TIMESTAMP '9999-01-01' AND p.valid_from <= $2::date AND p.valid_to >= $2::date
          ), $2::date, $3::timestamptz, NULL, NULL)`,
    params: (f) => [f.cloFundId, f.asOf, f.knowledge],
    needs: (f) => !!f.cloFundId && !!f.hasLegsAlone,
  },
  {
    name: 'list_property_scale',
    why: "Every Moody's rating's factor read off its list as of a date and as known: what each rating calculation and the Lists Properties tab read",
    signedIn: true,
    sql: `SELECT count(metadata_register.list_property('MOODYS_RATING_SCALE', v.value_code, 'rating_factor', $1::date, $2::timestamptz))
            FROM metadata_register.reference_list_values v
            JOIN metadata_register.reference_lists l ON l.id = v.list_id
           WHERE l.list_code = 'MOODYS_RATING_SCALE'`,
    params: (f) => [f.asOf, f.knowledge],
    needs: (f) => !!f.hasListProperties,
  },
  {
    name: 'clo_matrix_read',
    why: "A CLO's Moody's matrix and the point in force, read for the Matrix tab and before choosing a point",
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.clo_matrix($1::uuid, $2::date, $3::timestamptz)`,
    params: (f) => [f.cloFundId, f.asOf, f.knowledge],
    needs: (f) => !!f.cloFundId && !!f.hasCloMatrix,
  },
  {
    name: 'period_returns',
    why: 'Deal actual returns tab (4.8s mean in live stats)',
    signedIn: true,
    sql: `SELECT count(*) FROM golden_master.period_returns($1::uuid[], $2::text[], ($3::date - 365), $3::date)`,
    params: (f) => [f.dealIds, RETURN_CODES, f.asOf],
    needs: (f) => f.dealIds.length > 0,
  },
  {
    name: 'period_returns_figure',
    why: 'One deal return, the statement the Actual returns tab sends: all at once passed the 8s signed-in limit',
    signedIn: true,
    sql: `SELECT count(*) FROM golden_master.period_returns($1::uuid[], $2::text[], NULL, $3::date)`,
    params: (f) => [f.dealIds.slice(0, 1), RETURN_CODES.slice(0, 1), f.asOf],
    needs: (f) => f.dealIds.length > 0,
  },
  {
    name: 'view_summary',
    why: 'A summary view: every record of the largest domain grouped by one attribute and counted on a page of them (reporting.grid totals)',
    signedIn: true,
    sql: `SELECT public.report_grid(jsonb_build_object(
            'start', 'DOMAIN', 'domainCode', $1::text, 'asOfDate', $2::text, 'knowledgeDate', $3::text,
            'flat', true, 'recordTotals', true, 'limit', 10000,
            'groupBy', (SELECT jsonb_build_array(attribute_code) FROM metadata_register.attribute_register WHERE id = ($4::uuid[])[1]),
            'metrics', (SELECT jsonb_agg(jsonb_build_object('alias', attribute_code || '|count_distinct', 'field', attribute_code, 'agg', 'count_distinct'))
                        FROM metadata_register.attribute_register WHERE id = ANY ($4::uuid[])))) IS NOT NULL`,
    params: (f) => [f.domainCode, f.asOf, f.knowledge, f.pageAttributeIds],
    needs: (f) => f.pageAttributeIds.length > 0,
  },
  {
    name: 'view_scope_for_caller',
    why: 'Read once per GraphQL request that lists records, to know whether a view scope narrows them (20261201200000)',
    signedIn: true,
    sql: `SELECT public.view_scope_for_caller() IS NOT NULL`,
    params: () => [],
  },
  {
    name: 'view_scope_my_follows',
    why: 'Read once per GraphQL request while My Follows is in force: the follows, the records under them, one access check (20261210120000; about 8s before the records were gathered first)',
    signedIn: true,
    sql: `SELECT public.view_scope_for_caller('MY_FOLLOWS') IS NOT NULL`,
    params: () => [],
  },
  {
    name: 'view_scope_deal_list',
    why: 'The deal list narrowed by a view scope: the matcher runs once per deal under row security (about 28ms each on 2026-12-01)',
    signedIn: true,
    sql: `WITH d AS (SELECT domain_code FROM entity_instances.master_entities WHERE id = $1::uuid),
               c AS (SELECT jsonb_build_array(jsonb_build_object('attribute_code', a.attribute_code, 'operator', 'is_not_null')) AS j
                     FROM metadata_register.attribute_register a, d WHERE a.domain_code = d.domain_code ORDER BY a.attribute_code LIMIT 1)
          SELECT count(*) FROM d, c, LATERAL public.entity_master_matching(d.domain_code::text, c.j, $2::date, $3::timestamptz) m`,
    params: (f) => [f.dealIds[0], f.asOf, f.knowledge],
    needs: (f) => f.dealIds.length > 0,
  },
  {
    name: 'report_bind_holdings',
    why: 'A report run binds a fund\'s positions with their security and issuer (the investor report and the schedule of investments)',
    signedIn: true,
    sql: `SELECT (public.report_grid($1::jsonb) ->> 'total')::int`,
    params: (f) => [
      JSON.stringify({
        start: 'CONTEXT',
        contextEntityId: f.anchorFundId,
        path: [{ direction: 'UP', relationshipCode: 'POSITION_FUND', domainCode: 'POSITION' }],
        lookups: [
          { alias: 'sec', direction: 'DOWN', relationshipCode: 'POSITION_SECURITY', domainCode: 'SECURITY' },
          { alias: 'iss', from: 'sec', direction: 'DOWN', relationshipCode: 'SECURITY_ISSUER', domainCode: 'ISSUER' },
        ],
        columns: ['MARKET_VALUE', 'COST_BASIS', 'FUNDED_PAR_AMOUNT', 'sec.entity_id', 'sec.LIEN_PRIORITY', 'sec.SPREAD_BPS', 'sec.MATURITY_DATE', 'iss.entity_id', 'iss.entity_name', 'iss.MOODYS_INDUSTRY_CODE', 'iss.SECTOR'],
        asOfDate: f.asOf,
        knowledgeDate: f.knowledge,
        offset: 0,
        limit: 500,
      }),
    ],
    needs: (f) => !!f.anchorFundId,
  },
  {
    name: 'accounting_book',
    why: "Accounting page: a book's ledger for a month (lines, lots and reliefs), read beside the roll-forward and transactions",
    signedIn: true,
    sql: `SELECT length(public.accounting_book($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook,
  },
  {
    name: 'accounting_periods',
    why: "Accounting page, Close tab: a book's ended months with each one's close status, history and certification, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_periods($1::uuid, $2)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis],
    needs: (f) => !!f.accountingBook && !!f.hasAccountingPeriods,
  },
  {
    name: 'accounting_prior_period_adjustments',
    why: "Accounting page, Ledger > Prior-period adjustments: every prior-day adjustment of a book by the month it corrects, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_prior_period_adjustments($1::uuid, $2)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis],
    needs: (f) => !!f.accountingBook && !!f.hasAccountingPeriods,
  },
  {
    name: 'accounting_manual_journals',
    why: "Accounting page, Ledger > Manual journals: a book's journals booked by hand with who entered and decided each, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_manual_journals($1::uuid)::text)`,
    params: (f) => [f.accountingBook!.id],
    needs: (f) => !!f.accountingBook && !!f.hasManualJournals,
  },
  {
    name: 'accounting_admin_book',
    why: "Accounting page, Fund > Fund book: who keeps each part and the administrator's balance on every account to a day, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_admin_book($1::uuid, $2::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasFundBook,
  },
  {
    name: 'accounting_structure',
    why: "Accounting page, Fund > Structure: what a book holds and who holds it, with each investee's figures for the period from its journal, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_structure($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasStructure,
  },
  {
    name: 'accounting_capital',
    why: "Accounting page, Fund > Capital: a book's classes, interests and capital events to a day, the ledger accounts they must agree to and the period's result by account, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_capital($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasCapital,
  },
  {
    name: 'accounting_fees_and_carry',
    why: "Accounting page, Fund > Fees and carry: a book's carry terms, the fee and carry accruals booked and the balances of the four accounts they book to, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_fees_and_carry($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasFeesCarry,
  },
  {
    name: 'accounting_owner_allocations',
    why: "Accounting page, Fund > Capital accounts: a book's kept allocations and the ledger's figures for the stretch not kept yet, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_owner_allocations($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasOwnerAllocations,
  },
  {
    name: 'accounting_close_order',
    why: "Accounting page, Fund > Close order: the family of entities joined to a book by holdings, each one's lock and each holding's pickup, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_close_order($1::uuid, $2, $3::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasCloseOrder,
  },
  {
    name: 'accounting_consolidation',
    why: "Accounting page, Fund > Consolidated: a book and every entity under it with balances by account from the journal, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_consolidation($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasConsolidation,
  },
  {
    name: 'accounting_gl_feed',
    why: "Accounting page, Ledger > GL feed: each external ledger with the locked journal lines not yet in a batch by account, its mappings and its batches, read beside the book",
    signedIn: true,
    sql: `SELECT length(public.accounting_gl_feed($1::uuid, $2)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis],
    needs: (f) => !!f.accountingBook && !!f.hasGlFeed,
  },
  {
    name: 'accounting_book_holdings',
    why: 'Accounting page, the tree of funds: the holdings in force between the books the reader can see, read with the list of books on every open',
    signedIn: true,
    sql: `SELECT length(public.accounting_book_holdings()::text)`,
    params: () => [],
    needs: (f) => !!f.hasBookHoldings,
  },
  {
    name: 'accounting_admin_balances',
    why: "Accounting page, Fund > Fund book, loading a trial balance: the administrator's balance on each of its accounts from the journals loaded",
    signedIn: true,
    sql: `SELECT length(public.accounting_admin_balances($1::uuid, $2::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasAdminBalances,
  },
  {
    name: 'accounting_transactions',
    why: "Accounting page, Transactions tab: every entry in a month by role, accruals and amortization by position and month, reliefs",
    signedIn: true,
    sql: `SELECT length(public.accounting_transactions($1::uuid, $2, $3::date, $4::date)::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to],
    needs: (f) => !!f.accountingBook && !!f.hasAccountingTransactions,
  },
  {
    name: 'accounting_activity',
    why: "Accounting page, a position's tabs: its journal lines, accrual, amortization and commitment stretches, lots, reliefs and events for a month",
    signedIn: true,
    sql: `SELECT length(public.accounting_activity($2, $3::date, $4::date, $1::uuid, ARRAY[$5::uuid])::text)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis, f.accountingBook!.from, f.accountingBook!.to, f.accountingBook!.positionId],
    needs: (f) => !!f.accountingBook?.positionId,
  },
  {
    name: 'accounting_write_position_figures',
    why: "Every live run of a book: each position's figures by day from the run's lines and face moves, compared with the values on file. The first call writes; the measured calls find nothing changed, the usual run",
    signedIn: false,
    asWorker: true,
    sql: `SELECT accounting.write_position_figures($1::uuid, $2)`,
    params: (f) => [f.accountingBook!.id, f.accountingBook!.basis],
    needs: (f) => !!f.accountingBook && !!f.hasPositionFigures,
  },
  {
    name: 'accounting_watch',
    why: 'The accounting watch, every minute: values written since the cursor on records that feed a book. The first call starts the cursors; the measured calls are the idle scan (1.3s before the trigger lists were worked out once)',
    signedIn: false,
    asWorker: true,
    sql: `SELECT public.job_run_accounting_watch()::text`,
    params: () => [],
    needs: (f) => !!f.hasAccountingWatch,
  },
  {
    name: 'compliance_watch',
    why: 'The compliance watch, every minute: values and links written since the cursors on anything a rule reads, then the queue of stale results. The first call starts the cursors; the measured calls are the idle scan and drain',
    signedIn: false,
    asWorker: true,
    sql: `SELECT public.job_run_compliance_watch()::text`,
    params: () => [],
    needs: (f) => !!f.hasComplianceWatch,
  },
  {
    name: 'kept_warm',
    why: 'The warm job, every minute: each kept answer asked for in the last 7 days, as its asker. With nothing changed (the measured calls) it is a token per ask and no work',
    signedIn: false,
    asWorker: true,
    sql: `SELECT public.job_run_kept_warm(20000, 12)::text`,
    params: () => [],
    needs: (f) => !!f.hasKeptWarm,
  },
  {
    name: 'compliance_rule_versions',
    why: 'Compliance Rules list: every rule\'s current version in one call (one call per rule ran past the Worker subrequest limit)',
    signedIn: true,
    sql: `SELECT count(*) FROM compliance.resolve_rule_versions(ARRAY(SELECT id FROM compliance.rules), $1::date, $2::timestamptz)`,
    params: (f) => [f.asOf, f.knowledge],
  },
  {
    name: 'surface_variant_requirements',
    why: 'Every surface page reads which experiences each active page variant needs (1.2 s signed in on 2026-12-08: the read policy worked out the caller once per row)',
    signedIn: true,
    sql: `SELECT count(*) FROM public.surface_variant_requirements
          WHERE variant_id IN (SELECT id FROM public.surface_page_variants WHERE is_active)`,
    params: () => [],
  },
  {
    name: 'surface_page_variants',
    why: 'Every surface page reads its active page variants',
    signedIn: true,
    sql: `SELECT count(*) FROM public.surface_page_variants WHERE is_active`,
    params: () => [],
  },
  {
    name: 'data_quality_dashboard_all',
    why: 'The Data quality page as it opens: every entity type, today, without the per-record lists (3 s signed in on 2026-12-08; 9.7 s and a 17 MB answer on 2026-12-18 before 20270720100000)',
    signedIn: true,
    sql: `SELECT length(public.data_quality_dashboard(NULL, $1::date, $1::date, NULL, NULL, ARRAY[]::text[], false)::text)`,
    params: (f) => [f.asOf],
  },
  {
    name: 'dq_override_matches_all',
    why: "The Overrides card's All on the Data quality page: every manual override in effect, read on its own (20270720100000)",
    signedIn: true,
    sql: `SELECT length(public.data_quality_dashboard(NULL, $1::date, $1::date, NULL, NULL, ARRAY['allOverrides', 'overridesOnly']::text[], false)::text)`,
    params: (f) => [f.asOf],
  },
  {
    name: 'stale_attributes',
    why: 'The Data quality page as it opens: values not received for 30 days, every entity type (174k blocks on 2026-12-08)',
    signedIn: true,
    sql: `SELECT length(public.stale_attributes(NULL, 30, $1::date, NULL, NULL, false)::text)`,
    params: (f) => [f.asOf],
  },
  {
    name: 'entity_resolution_population',
    why: 'The Resolve page: every active record with its match attributes (216k blocks on 2026-12-08)',
    signedIn: true,
    sql: `SELECT count(*) FROM public.entity_resolution_population()`,
    params: () => [],
  },
  {
    name: 'compliance_latest_results',
    why: 'The Compliance page: the latest result of every rule as of a date (1.7 to 9.5 s signed in in live stats, 2026-12-08)',
    signedIn: true,
    sql: `SELECT jsonb_array_length(compliance.latest_results_as_of(ARRAY(SELECT id FROM compliance.rules), $1::date, $2::timestamptz))`,
    params: (f) => [f.asOf, f.knowledge],
  },
  {
    name: 'accounting_books',
    why: 'The Accounting page: the books the caller can open, read on every Accounting view',
    signedIn: true,
    sql: `SELECT length(public.accounting_books()::text)`,
    params: () => [],
    needs: (f) => !!f.accountingBook,
  },
  {
    name: 'accounting_kept_positions',
    why: 'The Accounting page tree: the positions each book keeps on a basis',
    signedIn: true,
    sql: `SELECT length(public.accounting_kept_positions($1)::text)`,
    params: (f) => [f.accountingBook!.basis],
    needs: (f) => !!f.accountingBook,
  },
  {
    name: 'on_read_attribute_values',
    why: "A record page: the figures worked out when read (a fund's, here), 0.6 s mean and 4.4 s at worst in live stats on 2026-12-08",
    signedIn: true,
    sql: `SELECT count(*) FROM public.on_read_attribute_values($1::uuid, $2::date, NULL)`,
    params: (f) => [f.anchorFundId, f.asOf],
    needs: (f) => !!f.anchorFundId,
  },
  {
    name: 'kyc_investor_overviews',
    why: 'The KYC register: every investor\'s risk and standing at once (16.8 s signed in for 18 investors on 2026-12-16, timed out)',
    signedIn: true,
    sql: `SELECT length(public.kyc_investor_overviews(ARRAY(SELECT id FROM public.master_entities WHERE domain_code = 'INVESTOR' AND is_active), $1::date, $2::timestamptz)::text)`,
    params: (f) => [f.asOf, f.knowledge],
  },
  {
    name: 'kyc_review_queue',
    why: 'The KYC Review queue: what waits on compliance across every investor (5.9 s signed in on 2026-12-16)',
    signedIn: true,
    sql: `SELECT length(public.kyc_review_queue(ARRAY(SELECT id FROM public.master_entities WHERE domain_code = 'INVESTOR' AND is_active), $1::date, $2::timestamptz)::text)`,
    params: (f) => [f.asOf, f.knowledge],
  },
  {
    name: 'document_analysis_index',
    why: 'Documents, Compare: every document with a reading on file at the Known date, each read through extraction_at',
    signedIn: true,
    sql: `SELECT count(*) FROM public.document_analysis_index(NULL, $1::timestamptz)`,
    params: (f) => [f.knowledge],
    needs: (f) => !!f.hasDocumentAnalysis,
  },
  {
    name: 'document_analysis_read',
    why: 'A document\'s Scorecard and its family: the readings and fields of up to 50 documents at the Known date',
    signedIn: true,
    sql: `SELECT count(*) FROM public.document_analysis_read(ARRAY(SELECT (d ->> 'id')::uuid FROM public.documents_list(NULL, NULL, 50) AS d), $1::timestamptz)`,
    params: (f) => [f.knowledge],
    needs: (f) => !!f.hasDocumentAnalysis,
  },
  {
    name: 'data_quality_dashboard',
    why: 'Data quality dashboard for the largest domain (6.8s mean in live stats)',
    signedIn: true,
    sql: `SELECT public.data_quality_dashboard($1, NULL, NULL, $2::timestamptz, NULL, NULL, false) IS NOT NULL`,
    params: (f) => [f.domainCode, f.knowledge],
  },
];

async function one<T = Record<string, unknown>>(db: Client, sql: string, params: unknown[] = []): Promise<T | undefined> {
  const { rows } = await db.query(sql, params);
  return rows[0] as T | undefined;
}

/** Do the saved picks still exist? A pick that was deleted is chosen again. */
export async function fixturesStillValid(db: Client, f: Fixtures): Promise<boolean> {
  const ids = [f.clientId, f.userId, f.entityId];
  const row = await one<{ ok: boolean }>(db, `
    SELECT EXISTS (SELECT 1 FROM tenancy.clients WHERE id = $1::uuid)
       AND EXISTS (SELECT 1 FROM tenancy.client_users WHERE client_id = $1::uuid AND user_id = $2::uuid AND is_active)
       AND EXISTS (SELECT 1 FROM entity_instances.master_entities WHERE id = $3::uuid) AS ok`, ids);
  return !!row?.ok;
}

/**
 * The latest records, the instant a screen reads at when no Knowledge date is set
 * (knowledgeInstant in packages/graphql/src/lib/temporal-attributes.ts). It never
 * falls into the past, so a saved baseline keeps reading the live path; a past
 * Knowledge date takes another (golden_source_at looks up the history of every value row).
 */
export function currentKnowledge(): string {
  return LATEST_KNOWN;
}

/** Pick the inputs from the data. */
export async function pickFixtures(db: Client): Promise<Fixtures> {
  const asOf = new Date().toISOString().slice(0, 10);
  const knowledge = currentKnowledge();
  // The client with the most records that has a member who can read them: a
  // client nobody signs in to (a load test, say) measures no screen.
  const pick = await one<{ client_id: string; user_id: string }>(db, `
    SELECT cu.client_id, cu.user_id FROM tenancy.client_users cu
    WHERE cu.is_active
      AND EXISTS (SELECT 1 FROM tenancy.user_roles ur
                  JOIN tenancy.role_permissions rp ON rp.role_id = ur.role_id
                  JOIN tenancy.permissions pm ON pm.id = rp.permission_id
                  WHERE ur.user_id = cu.user_id AND ur.client_id = cu.client_id AND pm.permission_code = 'entity.read')
    ORDER BY (SELECT count(*) FROM entity_instances.master_entities me WHERE me.client_id = cu.client_id) DESC,
             cu.created_at, cu.user_id
    LIMIT 1`);
  if (!pick) throw new Error('No client has a member who can read records: nothing to measure signed in.');
  const client = { id: pick.client_id };
  const user = { id: pick.user_id };
  const domain = await one<{ code: string }>(db, `
    SELECT domain_code AS code FROM entity_instances.master_entities
    WHERE client_id = $1::uuid AND is_active GROUP BY domain_code ORDER BY count(*) DESC, domain_code LIMIT 1`, [client.id]);
  const entity = await one<{ id: string }>(db, `
    SELECT me.id FROM entity_instances.master_entities me
    JOIN entity_instances.entity_relationships r ON me.id IN (r.parent_entity_id, r.child_entity_id)
    WHERE me.client_id = $1::uuid AND me.is_active
    GROUP BY me.id ORDER BY count(*) DESC, me.id LIMIT 1`, [client.id]);
  const page = await db.query(`
    SELECT id FROM entity_instances.master_entities
    WHERE client_id = $1::uuid AND domain_code = $2 AND is_active ORDER BY entity_name, id LIMIT 20`, [client.id, domain!.code]);
  const attributes = await db.query(`
    SELECT DISTINCT attribute_id AS id FROM golden_master.entity_attribute_values
    WHERE entity_id = ANY ($1::uuid[]) ORDER BY attribute_id LIMIT 40`, [page.rows.map((row) => row.id)]);
  const funds = await db.query(`
    SELECT f.id FROM entity_instances.master_entities f
    WHERE f.client_id = $1::uuid AND f.domain_code = 'FUND' AND f.is_active
      AND lower(COALESCE(compliance.get_text_value(f.id, 'FUND_IS_ALLOCATION_ELIGIBLE', CURRENT_DATE, now(), 'GOLDEN'), '')) = 'true'
    ORDER BY f.entity_code`, [client.id]);
  const deal = await one<{ code: string; id: string; tranche_ids: string[]; legs: Leg[] }>(db, `
    SELECT d.entity_code AS code, d.id,
           array_agg(DISTINCT t.id) AS tranche_ids,
           jsonb_agg(jsonb_build_object('security_id', ts.child_entity_id, 'tranche_id', t.id, 'par', 1000000,
             'unfunded', lower(COALESCE(compliance.get_text_value(t.id, 'TRANCHE_IS_UNFUNDED', $2::date, now(), 'GOLDEN'), '')) IN ('true', 't', '1'))
             ORDER BY t.entity_code) AS legs
    FROM entity_instances.master_entities d
    JOIN entity_instances.entity_relationships td ON td.child_entity_id = d.id AND td.relationship_code = 'TRANCHE_DEAL' AND td.system_to >= TIMESTAMP '9999-01-01'
    JOIN entity_instances.master_entities t ON t.id = td.parent_entity_id
    JOIN entity_instances.entity_relationships ts ON ts.parent_entity_id = t.id AND ts.relationship_code = 'TRANCHE_SECURITY' AND ts.system_to >= TIMESTAMP '9999-01-01'
    WHERE d.domain_code = 'DEAL' AND d.client_id = $1::uuid
    GROUP BY d.entity_code, d.id
    ORDER BY count(*) DESC, d.entity_code LIMIT 1`, [client.id, asOf]);
  const clo = await one<{ id: string }>(db, `
    SELECT f.id FROM entity_instances.master_entities f
    JOIN entity_instances.entity_relationships t ON t.parent_entity_id = f.id AND t.relationship_code = 'FUND_CLO_TRANSACTION' AND t.system_to >= TIMESTAMP '9999-01-01'
    LEFT JOIN entity_instances.entity_relationships p ON f.id IN (p.parent_entity_id, p.child_entity_id) AND p.relationship_code = 'POSITION_FUND' AND p.system_to >= TIMESTAMP '9999-01-01'
    WHERE f.client_id = $1::uuid AND f.is_active
    GROUP BY f.id ORDER BY count(p.*) DESC, f.id LIMIT 1`, [client.id]);
  const fundIds = funds.rows.map((row) => row.id as string);
  const accountingBook = await pickAccountingBook(db, client.id);
  return {
    clientId: client.id,
    userId: user.id,
    asOf,
    knowledge,
    domainCode: domain!.code,
    entityId: entity?.id ?? page.rows[0]?.id,
    pageIds: page.rows.map((row) => row.id as string),
    pageAttributeIds: attributes.rows.map((row) => row.id as string),
    fundIds,
    anchorFundId: fundIds[0] ?? null,
    cloFundId: clo?.id ?? null,
    dealCode: deal?.code ?? null,
    dealIds: deal ? [deal.id, ...deal.tranche_ids] : [],
    legs: deal?.legs ?? [],
    accountingBook,
  };
}

/** The client's Accounting book with the most journal entries, and the month of its latest entry. */
export async function pickAccountingBook(db: Client, clientId: string): Promise<Fixtures['accountingBook']> {
  if (!(await db.query(`SELECT to_regclass('accounting.journal_entries') IS NOT NULL AS ok`)).rows[0]?.ok) return null;
  const { rows } = await db.query(`
    SELECT e.book_id AS id, e.basis_code AS basis, date_trunc('month', max(e.accounting_date))::date::text AS "from",
           (date_trunc('month', max(e.accounting_date)) + interval '1 month - 1 day')::date::text AS "to"
    FROM accounting.journal_entries e
    WHERE e.client_id = $1::uuid
    GROUP BY e.book_id, e.basis_code ORDER BY count(*) DESC, e.book_id LIMIT 1`, [clientId]);
  if (!rows[0]) return null;
  return { id: rows[0].id, basis: rows[0].basis, from: rows[0].from, to: rows[0].to, positionId: await pickAccountingPosition(db, rows[0].id, rows[0].basis) };
}

/** The book's position with the most lots on the basis: the heaviest position page. */
export async function pickAccountingPosition(db: Client, bookId: string, basis: string): Promise<string | null> {
  const { rows } = await db.query(`
    SELECT position_id::text AS id FROM accounting.lots WHERE book_id = $1::uuid AND basis_code = $2
    GROUP BY position_id ORDER BY count(*) DESC, position_id LIMIT 1`, [bookId, basis]);
  return rows[0]?.id ?? null;
}

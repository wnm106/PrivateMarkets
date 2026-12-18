/**
 * Guided onboarding: New security, New deal, New fund and New investor (docs/ONBOARDING.md).
 *
 * A flow is a tree of records. Its root is the record being onboarded. Under it are the records it is
 * linked to: one a person picks from those on file or sets up new on the spot (a security's issuer, a
 * commitment's fund), and rows of records made with it (a deal's tranches, a fund's credit facilities).
 *
 * What a record must carry is the catalog's, not this file's: the fields its template marks required
 * and the links its entity type must have (relationship types marked required). A flow adds only the
 * few fields it shows up front (`essentials`) and the ones it cannot do without (`needs`, such as a
 * commitment's amount). Everything else on the template is under More fields.
 *
 * Pure data: plan.ts checks an input against it, store.ts writes it.
 */

/** Where a link ends: this record, the record it sits under, or the one record a top-level node holds. */
export type LinkEnd = 'self' | 'up' | `node:${string}`;

export interface FlowLink {
  /** The relationship type, as metadata_register.relationship_types holds it. */
  code: string;
  /** The end stored as parent_entity_id. */
  parent: LinkEnd;
  /** The end stored as child_entity_id. */
  child: LinkEnd;
  /** Written only when this record is new: a security picked from those on file keeps its own issuer. */
  whenNew?: boolean;
}

export interface FlowNode {
  key: string;
  domain: string;
  /** What the record is called in this flow: Issuer, Company, Tranche. */
  label: string;
  /** NEW is always made here; PICK_OR_NEW is one on file or a new one set up on the spot. */
  mode: 'NEW' | 'PICK_OR_NEW';
  /** Rows: none or more of them. */
  many?: boolean;
  /** A single related record that may be left out. */
  optional?: boolean;
  /** Fields shown up front beside the template's required ones. A code the template lacks is skipped. */
  essentials: string[];
  /** Fields this flow cannot do without, on top of the template's required ones. */
  needs?: string[];
  /** One line under the record's heading. */
  help: string;
  /** Written when either end is new. */
  links: FlowLink[];
  children?: FlowNode[];
  /** A new record's name when none is given, from its parent's and related records' names. */
  defaultName?: string;
}

export type FlowKey = 'SECURITY' | 'DEAL' | 'FUND' | 'INVESTOR';

export interface FlowDefinition {
  key: FlowKey;
  slug: string;
  label: string;
  /** The tab's purpose sentence. */
  purpose: string;
  howToRead: string;
  root: FlowNode;
  /** The fund flow can set up the fund's books. */
  books?: boolean;
}

const ISSUER_FIELDS = ['ISSUER_INDUSTRY_SECTOR', 'COUNTRY_OF_DOMICILE', 'ISSUER_LEGAL_NAME'];
const SECURITY_FIELDS = ['SECURITY_TYPE', 'CURRENCY', 'MATURITY_DATE', 'LIEN_PRIORITY', 'IS_FIXED_RATE', 'COUPON_RATE', 'SPREAD_BPS', 'ORIGINAL_PRINCIPAL_AMOUNT', 'CUSIP', 'ISIN'];
const FUND_FIELDS = ['FUND_TYPE', 'FUND_STRUCTURE', 'FUND_VEHICLE_ROLE', 'FUND_STRATEGY', 'FUND_BASE_CURRENCY', 'FUND_VINTAGE', 'INCEPTION_DATE', 'FUND_TOTAL_COMMITMENTS', 'MANAGER'];
const INVESTOR_FIELDS = ['INVESTOR_TYPE', 'INVESTOR_DOMICILE', 'INVESTOR_TAX_STATUS', 'INVESTOR_KYC_STATUS', 'INVESTOR_SINCE'];
const COMMITMENT_FIELDS = ['COMMITMENT_AMOUNT', 'COMMITMENT_DATE', 'COMMITMENT_STATUS'];
const COMMITMENT_NEEDS = ['COMMITMENT_AMOUNT', 'COMMITMENT_DATE'];

/** A security's issuer: one on file, or a new one. */
const issuerOf = (label = 'Issuer'): FlowNode => ({
  key: 'issuer', domain: 'ISSUER', label, mode: 'PICK_OR_NEW', essentials: ISSUER_FIELDS,
  help: 'The company that issues it. Pick one on file, or set up a new one.',
  links: [{ code: 'SECURITY_ISSUER', parent: 'up', child: 'self' }],
});

export const FLOWS: Record<FlowKey, FlowDefinition> = {
  SECURITY: {
    key: 'SECURITY',
    slug: 'security',
    label: 'Security',
    purpose: 'Set up a new security with its issuer, picked from those on file or set up new, before anything is written.',
    howToRead: "Required lists the fields the security's template marks required and the few this flow asks for up front; More fields holds the rest of the template. The issuer is one on file or a new one with its own required fields. Check lists each record and link it will write and what is missing; nothing is written until Create.",
    root: {
      key: 'security', domain: 'SECURITY', label: 'Security', mode: 'NEW', essentials: SECURITY_FIELDS,
      help: 'The instrument: a loan, a bond, a note or an equity interest.',
      links: [],
      children: [issuerOf()],
    },
  },
  DEAL: {
    key: 'DEAL',
    slug: 'deal',
    label: 'Deal',
    purpose: 'Set up a new deal: the company it finances, its sponsor and lead fund, and its tranches, each on a security on file or a new one.',
    howToRead: "The company is the deal's issuer, picked or set up new; a new tranche security is issued by it. Each tranche is linked to its security (Tranche security) and the deal to each tranche's security (Deal security). Rank orders the tranches, 1 most senior. The capital structure is not set up here: it is worked out from the borrower's statement periods.",
    root: {
      key: 'deal', domain: 'DEAL', label: 'Deal', mode: 'NEW',
      essentials: ['DEAL_STAGE', 'DEAL_TYPE', 'DEAL_STRATEGY', 'DEAL_ABF_SUBTYPE', 'DEAL_SECTOR', 'DEAL_TARGET_CLOSE_DATE', 'DEAL_FACILITY_SIZE', 'DEAL_TARGET_HOLD', 'DEAL_DESCRIPTION'],
      needs: ['DEAL_STAGE'],
      help: 'The financing being worked on, from pipeline to close.',
      links: [],
      children: [
        {
          key: 'issuer', domain: 'ISSUER', label: 'Company', mode: 'PICK_OR_NEW', essentials: ISSUER_FIELDS,
          help: 'The borrower the deal finances. Pick one on file, or set up a new one.',
          links: [{ code: 'DEAL_ISSUER', parent: 'up', child: 'self' }],
        },
        {
          key: 'sponsor', domain: 'SPONSOR', label: 'Sponsor', mode: 'PICK_OR_NEW', optional: true, essentials: ['SPONSOR_TYPE'],
          help: 'The private equity owner, if any.',
          links: [{ code: 'DEAL_SPONSOR', parent: 'up', child: 'self' }],
        },
        {
          key: 'fund', domain: 'FUND', label: 'Lead fund', mode: 'PICK_OR_NEW', optional: true, essentials: FUND_FIELDS,
          help: 'The fund leading the deal. Allocation to every fund is done on the deal page.',
          links: [{ code: 'DEAL_FUND', parent: 'up', child: 'self' }],
        },
        {
          key: 'tranche', domain: 'DEAL_TRANCHE', label: 'Tranche', mode: 'NEW', many: true,
          essentials: ['TRANCHE_SIZE', 'TRANCHE_RANK', 'TRANCHE_SENIORITY', 'TRANCHE_PRICING', 'TRANCHE_HOLD_AMOUNT', 'TRANCHE_IS_UNFUNDED'],
          help: 'A piece of the financing: a term loan, a delayed draw, a revolver.',
          links: [{ code: 'TRANCHE_DEAL', parent: 'self', child: 'up' }],
          defaultName: '{up} tranche {n}',
          children: [{
            key: 'security', domain: 'SECURITY', label: 'Tranche security', mode: 'PICK_OR_NEW', essentials: SECURITY_FIELDS,
            help: "The instrument the tranche is booked as. A new one is issued by the deal's company.",
            links: [
              { code: 'TRANCHE_SECURITY', parent: 'up', child: 'self' },
              { code: 'SECURITY_ISSUER', parent: 'self', child: 'node:issuer', whenNew: true },
              { code: 'DEAL_SECURITY', parent: 'node:deal', child: 'self' },
            ],
          }],
        },
      ],
    },
  },
  FUND: {
    key: 'FUND',
    slug: 'fund',
    label: 'Fund',
    purpose: 'Set up a new fund: its parent fund, credit facilities, investor commitments (each investor picked or new) and the books the engine keeps for it.',
    howToRead: "A commitment is an investor's promise to the fund: its amount and the day it was made. Each investor is one on file or a new one. A credit facility is the fund's own borrowing, by its lender and commitment. Books are what the accounting engine keeps for the fund: a basis (GAAP, Cash), its coverage (Shadow runs beside the administrator; Book of record is the official book) and the first day it keeps.",
    books: true,
    root: {
      key: 'fund', domain: 'FUND', label: 'Fund', mode: 'NEW', essentials: FUND_FIELDS,
      help: 'The vehicle: a main fund, a feeder, a separate account or a BDC.',
      links: [],
      children: [
        {
          key: 'parent', domain: 'FUND', label: 'Parent fund', mode: 'PICK_OR_NEW', optional: true, essentials: FUND_FIELDS,
          help: 'The fund program or master fund it sits under, if any.',
          links: [{ code: 'FUND_PARENT', parent: 'up', child: 'self' }],
        },
        {
          key: 'facility', domain: 'CREDIT_FACILITY', label: 'Credit facility', mode: 'NEW', many: true,
          essentials: ['FACILITY_TYPE', 'FACILITY_LENDER', 'FACILITY_COMMITMENT', 'FACILITY_MATURITY', 'FACILITY_BENCHMARK', 'FACILITY_SPREAD_BPS'],
          needs: ['FACILITY_COMMITMENT'],
          help: "The fund's own borrowing: a subscription line, an asset-based facility.",
          links: [{ code: 'FACILITY_FUND', parent: 'self', child: 'up' }],
          defaultName: '{up} credit facility {n}',
        },
        {
          key: 'commitment', domain: 'INVESTOR_COMMITMENT', label: 'Commitment', mode: 'NEW', many: true,
          essentials: COMMITMENT_FIELDS, needs: COMMITMENT_NEEDS,
          help: "An investor's commitment to the fund.",
          links: [{ code: 'COMMITMENT_FUND', parent: 'self', child: 'up' }],
          defaultName: '{investor} in {up}',
          children: [{
            key: 'investor', domain: 'INVESTOR', label: 'Investor', mode: 'PICK_OR_NEW', essentials: INVESTOR_FIELDS,
            help: 'Who commits. Pick one on file, or set up a new one.',
            links: [{ code: 'COMMITMENT_INVESTOR', parent: 'up', child: 'self' }],
          }],
        },
      ],
    },
  },
  INVESTOR: {
    key: 'INVESTOR',
    slug: 'investor',
    label: 'Investor',
    purpose: 'Set up a new investor and its commitments, each to a fund on file or a new one.',
    howToRead: "A commitment is the investor's promise to a fund: its amount and the day it was made. Each fund is one on file or a new one with its own required fields. KYC status is where the investor's onboarding checks stand.",
    root: {
      key: 'investor', domain: 'INVESTOR', label: 'Investor', mode: 'NEW', essentials: INVESTOR_FIELDS,
      help: 'A limited partner or account that commits capital to funds.',
      links: [],
      children: [{
        key: 'commitment', domain: 'INVESTOR_COMMITMENT', label: 'Commitment', mode: 'NEW', many: true,
        essentials: COMMITMENT_FIELDS, needs: COMMITMENT_NEEDS,
        help: 'A commitment to one fund.',
        links: [{ code: 'COMMITMENT_INVESTOR', parent: 'self', child: 'up' }],
        defaultName: '{up} in {fund}',
        children: [{
          key: 'fund', domain: 'FUND', label: 'Fund', mode: 'PICK_OR_NEW', essentials: FUND_FIELDS,
          help: 'The fund committed to. Pick one on file, or set up a new one.',
          links: [{ code: 'COMMITMENT_FUND', parent: 'up', child: 'self' }],
        }],
      }],
    },
  },
};

export const FLOW_KEYS: FlowKey[] = ['SECURITY', 'DEAL', 'FUND', 'INVESTOR'];
export const flowOfSlug = (slug: string | null | undefined): FlowKey | null => FLOW_KEYS.find((key) => FLOWS[key].slug === slug) || null;

/** Every node of a flow, depth first, with the path of keys to it. */
export function flowNodes(flow: FlowDefinition): Array<{ node: FlowNode; path: string[] }> {
  const out: Array<{ node: FlowNode; path: string[] }> = [];
  const walk = (node: FlowNode, path: string[]) => {
    out.push({ node, path: [...path, node.key] });
    for (const child of node.children || []) walk(child, [...path, node.key]);
  };
  walk(flow.root, []);
  return out;
}

/** The entity types a flow touches. */
export const flowDomains = (flow: FlowDefinition) => [...new Set(flowNodes(flow).map(({ node }) => node.domain))];

/** The relationship types a flow writes. */
/** A row node's label in the plural: Tranches, Credit facilities. */
export const pluralLabel = (label: string) => (/[^aeiou]y$/i.test(label) ? `${label.slice(0, -1)}ies` : `${label}s`);

export const flowLinkCodes = (flow: FlowDefinition) => [...new Set(flowNodes(flow).flatMap(({ node }) => node.links.map((link) => link.code)))];

// ---------------------------------------------------------------------------------------------------
// A client's own steps (docs/ONBOARDING.md, "Per-client steps")

/**
 * One row of metadata_register.client_onboarding_steps: how one client's flow differs from the shared
 * one. Stored by client, not coded per client.
 *
 * - ADD puts rows of new records of another type under a node (by default the root), linked by a
 *   relationship type: Harbor Lite's allocation targets under a new fund.
 * - FIELDS shows more fields up front on a node (`fields`), and makes some of them needed (`needs`).
 * - HIDE leaves out a node the flow can do without (an optional related record or a row node).
 */
export interface ClientStep {
  stepKey: string;
  action: 'ADD' | 'FIELDS' | 'HIDE';
  /** ADD: the node the rows sit under; empty means the root. */
  underKey: string | null;
  label: string | null;
  help: string | null;
  domain: string | null;
  relationship: string | null;
  /** ADD: which end of the relationship the new record is. */
  recordEnd: 'PARENT' | 'CHILD' | null;
  many: boolean;
  optional: boolean;
  fields: string[];
  needs: string[];
  defaultName: string | null;
  order: number;
}

const cloneNode = (node: FlowNode): FlowNode => ({ ...node, essentials: [...node.essentials], needs: node.needs ? [...node.needs] : undefined, links: node.links.map((link) => ({ ...link })), children: node.children?.map(cloneNode) });

function findNode(node: FlowNode, key: string): FlowNode | null {
  if (node.key === key) return node;
  for (const child of node.children || []) {
    const found = findNode(child, key);
    if (found) return found;
  }
  return null;
}

/**
 * A flow with one client's steps applied. Steps that do not fit are skipped, never half applied: a step
 * that would hide a record the flow cannot do without, or add one under a key already in use.
 */
export function flowWithSteps(flow: FlowDefinition, steps: ClientStep[] | null | undefined): FlowDefinition {
  if (!steps?.length) return flow;
  const root = cloneNode(flow.root);
  const ordered = [...steps].sort((a, b) => a.order - b.order || a.stepKey.localeCompare(b.stepKey));
  for (const step of ordered.filter((row) => row.action === 'HIDE')) {
    const visit = (node: FlowNode) => {
      node.children = (node.children || []).filter((child) => !(child.key === step.stepKey && (child.optional || child.many)));
      node.children.forEach(visit);
    };
    visit(root);
  }
  for (const step of ordered.filter((row) => row.action === 'FIELDS')) {
    const node = findNode(root, step.stepKey);
    if (!node) continue;
    node.essentials = [...new Set([...node.essentials, ...step.fields, ...step.needs])];
    if (step.needs.length) node.needs = [...new Set([...(node.needs || []), ...step.needs])];
  }
  for (const step of ordered.filter((row) => row.action === 'ADD')) {
    const under = findNode(root, step.underKey || root.key);
    if (!under || !step.domain || !step.relationship || !step.recordEnd || !step.label) continue;
    if (findNode(root, step.stepKey)) continue;
    const self: LinkEnd = 'self';
    const up: LinkEnd = 'up';
    under.children = [...(under.children || []), {
      key: step.stepKey,
      domain: step.domain,
      label: step.label,
      mode: 'NEW',
      many: step.many || undefined,
      optional: !step.many && step.optional ? true : undefined,
      essentials: [...new Set([...step.fields, ...step.needs])],
      needs: step.needs.length ? [...step.needs] : undefined,
      help: step.help || '',
      links: [{ code: step.relationship, parent: step.recordEnd === 'PARENT' ? self : up, child: step.recordEnd === 'PARENT' ? up : self }],
      defaultName: step.defaultName || (step.many ? `{up} ${step.label.toLowerCase()} {n}` : undefined),
    }];
  }
  return { ...flow, root };
}

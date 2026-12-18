/**
 * The CRM's tabs: their keys, labels, what each is for and how to read it. Server-safe, so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 *
 * Five sets, by what is chosen in the tree: the whole firm (or a lens or owner filter on it),
 * one company, one person, one deal or one raise. Activity is in the firm, company and person
 * sets and shows what is chosen. Labels are names only, never counts.
 */
import { DUE_SOON_DAYS, TOUCH_WINDOW_DAYS, UNTIERED_DISPLAY_DAYS } from './metrics';

export type TabKey =
  | 'coverage' | 'team' | 'contacts' | 'activity' | 'deals' | 'fundraising' | 'inbox' | 'setup'
  | 'overview' | 'companyCoverage' | 'companyContacts' | 'companyDeals' | 'companyInbox'
  | 'profile'
  | 'deal' | 'dealComms'
  | 'raise' | 'raiseInvestors' | 'raiseComms';

export type ScopeKind = 'firm' | 'company' | 'contact' | 'deal' | 'raise';

export const FIRM_TABS: TabKey[] = ['coverage', 'team', 'contacts', 'activity', 'deals', 'fundraising', 'inbox', 'setup'];
export const COMPANY_TABS: TabKey[] = ['overview', 'companyCoverage', 'companyContacts', 'activity', 'companyDeals', 'companyInbox'];
export const CONTACT_TABS: TabKey[] = ['profile', 'activity'];
export const DEAL_TABS: TabKey[] = ['deal', 'dealComms'];
export const RAISE_TABS: TabKey[] = ['raise', 'raiseInvestors', 'raiseComms'];
export const ALL_TABS: TabKey[] = [...FIRM_TABS, ...COMPANY_TABS.filter((t) => t !== 'activity'), 'profile', ...DEAL_TABS, ...RAISE_TABS];

export const tabsFor = (kind: ScopeKind): TabKey[] =>
  (kind === 'company' ? COMPANY_TABS : kind === 'contact' ? CONTACT_TABS : kind === 'deal' ? DEAL_TABS : kind === 'raise' ? RAISE_TABS : FIRM_TABS);

const LENS = 'A company is under the lens of each of its roles (Sponsors, Investors, Lenders and capital markets; the lens of a role is set on the role in the role list) and of any Lenses set on it. Issuers and borrowers (the Borrower role) are grouped under Issuers / borrowers in the tree. Deal sources are a source tag, not a coverage lens. A company with no lens is reference data: listed, never scored.';
const CADENCE = `A tiered company under a lens is scored: its cadence is its Contact Every (days), else its tier's cadence. Past cadence is more days since the last touch than the cadence; due soon is within ${DUE_SOON_DAYS} days of it. An untiered company is awaiting a tier and is never past cadence (${UNTIERED_DISPLAY_DAYS} days is shown only as a guide). Do not contact and archived companies are never scored.`;
const TOUCH = `A touch is an email, meeting, call or note (a task is not), on or before the As Of date and known at the Knowledge date, with the company or anyone who is or was at it. Touched in 90 days means at least one touch in the ${TOUCH_WINDOW_DAYS} days to the As Of date.`;
const FILTERS = 'The lens chosen in the tree and the Internal coverage filter above the tabs filter Coverage, Team, Contacts and Activity; inView says which.';

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
  coverage: {
    label: 'Coverage',
    purpose: 'Where we are exposed and what needs a decision today: the headline, signals this week, coverage figures, coverage by lens and the companies that need attention, worst first.',
    howToRead: `${LENS} ${CADENCE} ${TOUCH} Needs attention lists past-cadence companies, then any with an open signal or a live deal; reference data and never-contacted companies are left out. Order: past cadence first, then tier (1 first), days past cadence (most first), signals, live deals, then exposure. ${FILTERS}`,
  },
  team: {
    label: 'Team',
    purpose: 'Who on our side covers whom: days since each of our people last touched each company, the owner marked, and each person\'s load (touches in 30 days against accounts owned).',
    howToRead: `A touch is credited to the team member set on it, else whoever saved it, else our address on the email. The owner is the company's Coverage Owner. ${TOUCH} ${FILTERS}`,
  },
  contacts: {
    label: 'Contacts',
    purpose: 'Everyone in the CRM, longest since a touch first: their company, role, title, owner and days since we last spoke, with filters for no touch in 90 days, never contacted and companies with no CFO on file.',
    howToRead: 'A person\'s company is their main affiliation that holds at the As Of date. Days since is green to 30 days, amber to 90, red past 90, grey never. No CFO on file uses the key seats: a person at the company holds the Finance seat when their role is a finance role or their title has one of the seat\'s words (CFO, finance director...). ' + FILTERS,
  },
  activity: {
    label: 'Activity',
    purpose: 'Every email, meeting, call, note and task with what is chosen in the tree, grouped by week, with the deals and campaigns each is tagged to, a one-tap suggested tag, open tasks and signals.',
    howToRead: `${TOUCH} Duplicate threads (same subject without Re:/Fw:, kind and day) are one row while Collapse duplicate threads is on. A suggested tag is the company's open deal, else a campaign it is an investor in. A signal is a phrase in a subject or note that a signal type lists; a task is made from it only when someone chooses Add task.`,
  },
  deals: {
    label: 'Deals',
    purpose: 'The deal dashboard, tailored to the relationship type chosen in the tree: for borrowers, every deal where a borrower in the group is the issuer; for sponsors, every deal where a sponsor showed the deal; for lenders, every facility where a lender in the group is named as lender or agent bank. Otherwise, all deals with a company in the CRM.',
    howToRead: 'A deal is open until it reaches the last stage of the deal stage list. Borrower and Sponsor come from the deal\'s issuer and sponsor links to companies. Lender seats come from the syndicate book: role is the seat role (Administrative agent, Lead arranger, Joint lead, Participant), assignment documents is its assignment status, and a broadly syndicated loan where the company is Administrative agent counts as an agent bank role. Size is the deal facility size; owner its deal team. The stage is changed on the deal\'s own page, where a stage change also books allocations.',
  },
  fundraising: {
    label: 'Fundraising closes',
    purpose: 'The fundraising closes pipeline: every campaign with its status, investors, first close and days left, indicated against target, and weighted pipeline; open closes first.',
    howToRead: 'Open closes are campaigns whose status is not closed or stopped. Next first close is the earliest First Close among open campaigns on or after the As Of date. Across open campaigns, indicated sums amounts at soft circle, committed and closed against their targets; weighted is each investor\'s amount (its ask while the amount is zero) times its stage\'s probability. Stage probabilities are on the campaign stage list.',
  },
  inbox: {
    label: 'Inbox',
    purpose: 'Addresses seen on emails that match no contact, most seen first, each with a suggested action (add to a company, create a company, this is us), merge or dismiss, and every decision with Undo.',
    howToRead: 'Ours when the domain is one of our email domains or the name is one of our people; else the company whose email domain or website has the domain; else make a company from the domain. Our own addresses never become contacts. Undo reopens a decision.',
  },
  setup: {
    label: 'Setup',
    purpose: 'What the CRM is built on: how many role records are mapped to a company, suggested clusters to make one company or exclude placeholders, our email domains, and cadence by tier.',
    howToRead: 'Mapped is role records with a company over all role records not excluded. A parent cluster is two or more records whose names share a parent once suffixes such as Group, Holdings, Partners and LLC are trimmed; Make 1 company links every record to one new company. A placeholder cluster is three or more names that are one stem and a number; Exclude all keeps them out of the CRM and makes no company.',
  },
  overview: {
    label: 'Overview',
    purpose: 'One company at a glance: its relationship story, next best actions, last touch, past cadence, people touched, interactions this year, open tasks, recent activity and its people.',
    howToRead: `${CADENCE} ${TOUCH} The story takes the first that fits: past cadence, a signal, touched and current, never contacted.`,
  },
  companyCoverage: {
    label: 'Coverage',
    purpose: 'How well we cover one company: cadence gauge, tier and owner, which of our people touched which of theirs and how long ago, key seats filled or missing, and touches by month.',
    howToRead: `${CADENCE} Key seats are Finance, Operations, Legal and Executive: filled when a person now at the company has a role in the seat's roles or a title with one of its words. ${TOUCH}`,
  },
  companyContacts: {
    label: 'Contacts',
    purpose: 'Who we know at the company: name, title, role, email, phone, last touch and days since, with Log touch on each row and adding a contact.',
    howToRead: 'An affiliation holds when it has started by the As Of date and not ended before it; past ones are listed after. The primary contact is marked.',
  },
  companyDeals: {
    label: 'Deals',
    purpose: 'The company\'s relationship dashboard: as issuer/borrower every deal it was shown as borrower; as sponsor every deal it showed; as bank or lender every facility where it is named lender or agent bank; as investor its places in each campaign.',
    howToRead: 'A company may hold more than one relationship type, so it shows one section for each. Borrower deals come from the deal\'s issuer link; sponsor deals from its sponsor link; lender facilities and agent bank roles from syndicate seats linked to the lender company. Campaigns are its places in raises with stage, our ask and indicated or committed. Deal stage, size, comms and last communication read the same as on the Deals tab.',
  },
  companyInbox: {
    label: 'Inbox',
    purpose: 'Addresses waiting for review that are suggested for this company, and those decided.',
    howToRead: 'Suggested when the address\'s domain is one of the company\'s email domains or its website, or the email it was on was with the company.',
  },
  profile: {
    label: 'Profile',
    purpose: 'One person: how to reach them, where they work and in what role, every company they have been at, and when we last spoke with them.',
    howToRead: `A person is scored against their main company's cadence. ${TOUCH}`,
  },
  deal: {
    label: 'Deal',
    purpose: 'One deal: its story (stage, communications tagged, latest), counterparties, size, owner, next step and the people involved.',
    howToRead: 'Communications are interactions tagged to the deal. The stage is the deal\'s own and is changed on the deal page.',
  },
  dealComms: {
    label: 'Communications',
    purpose: 'Every communication tagged to the deal, and untagged ones with its counterparties to tag here in one tap.',
    howToRead: 'Untagged lists touches with the counterparties in the last 90 days that carry no deal or campaign tag.',
  },
  raise: {
    label: 'Campaign',
    purpose: 'One campaign: its story, progress against target and hard cap, terms, days to first close, pace needed and the stage funnel.',
    howToRead: 'Committed is amounts at committed or closed stages, soft circled at soft circle, pipeline is asks before soft circle; weighted applies each stage\'s probability. Gap is target less indicated; pace needed is the gap over the weeks to first close.',
  },
  raiseInvestors: {
    label: 'Investors',
    purpose: 'Every investor in the campaign with stage, our ask, indicated or committed, weight, last touch, communications tagged and owner, editable in place; and investors not in it yet.',
    howToRead: 'Moving to soft circle, committed or closed sets the amount to the ask when it is zero; moving before soft circle sets it to zero; an amount above zero on an earlier stage moves it to soft circle. Every change is kept with its date, so the As Of date shows the campaign as it stood.',
  },
  raiseComms: {
    label: 'Communications',
    purpose: 'Every communication tagged to the campaign, newest first.',
    howToRead: 'Interactions tagged to the campaign record.',
  },
};

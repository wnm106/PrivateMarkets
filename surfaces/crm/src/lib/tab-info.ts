/**
 * The CRM's tabs: their keys, labels, what each is for and how to read it. Server-safe, so the
 * page and read_surface describe the tabs from one place (docs/SURFACE_TABS.md).
 *
 * Three sets, by what is chosen in the tree: the whole firm, one company, or one person. Activity
 * is in all three and shows what is chosen.
 */
import { DEFAULT_CADENCE } from './view';

export type TabKey = 'coverage' | 'contacts' | 'activity' | 'staged' | 'setup' | 'overview' | 'people' | 'profile';

export const FIRM_TABS: TabKey[] = ['coverage', 'contacts', 'activity', 'staged', 'setup'];
export const COMPANY_TABS: TabKey[] = ['overview', 'people', 'activity'];
export const CONTACT_TABS: TabKey[] = ['profile', 'activity'];
export const ALL_TABS: TabKey[] = ['coverage', 'contacts', 'activity', 'staged', 'setup', 'overview', 'people', 'profile'];

export const tabsFor = (kind: 'firm' | 'company' | 'contact'): TabKey[] => (kind === 'company' ? COMPANY_TABS : kind === 'contact' ? CONTACT_TABS : FIRM_TABS);

const STALE = `Staleness compares days since the last touch (the latest email, meeting, call or note with the company or anyone who is or was at it, on or before the As Of date) with how often the company should be contacted: its Contact Every (days), else its coverage tier's cadence, else ${DEFAULT_CADENCE} days. CURRENT is below three quarters of the cadence, DUE is from three quarters up to the cadence, STALE is past it, NEVER has no interaction on record. A task is not a touch.`;
const WINDOWS = 'Counts are of emails, meetings, calls and notes dated in the last 90 days to the As Of date (last90), the 90 days before those (prior90) and the last 365 days. trend = last 90 − prior 90.';

export const TAB_INFO: Record<TabKey, { label: string; purpose: string; howToRead: string }> = {
  coverage: {
    label: 'Coverage',
    purpose: 'Which companies we are in touch with and which have gone quiet: every company with its roles, coverage tier, last touch, days since and staleness against how often it should be contacted, and its interactions in the last 90 days.',
    howToRead: `${STALE} ${WINDOWS} peopleTouched90 / activePeople is the share of the company's people now there (not left, not do not contact) who were in a touch in the last 90 days. Rows are worst first: stale, never, due, then current, and within each the furthest past its cadence. Roles come from the role records linked to the company (an Issuer is a borrower, a Sponsor a sponsor) and from its Roles.`,
  },
  contacts: {
    label: 'Contacts',
    purpose: 'Everyone in the CRM: their company, role and title there, how to reach them, and when we last spoke with them.',
    howToRead: 'A person\'s company is their main affiliation that holds at the As Of date (started, not ended), else any that holds. Their last touch is the latest email, meeting, call or note they were part of. Status LEFT means they left the firm; DO_NOT_CONTACT means they asked not to be contacted.',
  },
  activity: {
    label: 'Activity',
    purpose: 'Every email, meeting, call, note and task with what is chosen in the tree: the firm, a company (and everyone who is or was at it) or a person, newest first, and logging a new one.',
    howToRead: `${WINDOWS} An email published from Outlook keeps its body and attachments; a private one shows only to the person who saved it. Inbound emails came from them, outbound from us. with lists who it involved apart from our own side. A task with no done date is open.`,
  },
  staged: {
    label: 'Staged contacts',
    purpose: 'Addresses seen on emails that match no contact, waiting for someone to approve each as a new contact, merge it into an existing one, or dismiss it.',
    howToRead: 'An address is staged when an email published or logged involves it and no contact holds it as Email or Other Emails, it is not one of our own domains, and it was not dismissed before. companyGuess is the company whose Email Domains has the address\'s domain. seen counts the emails it was on. Approving makes the contact (with an affiliation to the company chosen) and points those emails at them; merging adds the address to the contact\'s Other Emails.',
  },
  setup: {
    label: 'Setup',
    purpose: 'What the CRM is built on: the role records (issuers, sponsors, investors, lenders...) with no company yet, the client\'s own email domains, and adding a company.',
    howToRead: 'Each role record (an Issuer, a Sponsor, an Investor...) should point at the company it is a role of: one company per firm, carrying all its roles. unlinked counts the records of each role with no company. Making companies gives records whose names are the same firm (case, punctuation and a legal suffix such as LLC or LP aside) one company between them, and uses a company of that name already there. People writing from our own domains are our side and are never staged.',
  },
  overview: {
    label: 'Overview',
    purpose: 'One company at a glance: its roles and the records behind them, coverage tier and owner, last touch and staleness, how often it should be contacted, its interaction KPIs and its profile.',
    howToRead: `${STALE} ${WINDOWS} coverage is the share of its people now there who were in a touch in the last 90 days. ourPeople90 counts our own people in those touches (who saved them and our addresses on them). inbound and outbound count emails.`,
  },
  people: {
    label: 'People',
    purpose: 'Who we know at the company: each person\'s role, title, whether it is their main affiliation, from and to dates, and when we last spoke with them; and adding someone.',
    howToRead: 'An affiliation holds when it has started by the As Of date and has not ended before it; past ones are listed after, with their end date. A person\'s last touch is the latest email, meeting, call or note they were part of, with any company.',
  },
  profile: {
    label: 'Profile',
    purpose: 'One person: how to reach them, where they work and in what role, every company they have been at, and when we last spoke with them.',
    howToRead: `A person is stale against their main company's cadence. ${WINDOWS}`,
  },
};

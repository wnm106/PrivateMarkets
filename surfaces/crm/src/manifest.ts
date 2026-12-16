import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'crm',
  title: 'CRM',
  description: 'Companies (borrowers, sponsors, investors, lenders, advisers), the people at them and their roles, every email, meeting, call, note and task with them, emails published from Outlook, new addresses staged for review, and how well each company is covered: last touch, staleness against its cadence and interaction KPIs.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['COMPANY', 'CONTACT', 'CONTACT_AFFILIATION'],
  guide: {
    summary: 'The CRM: pick All companies, a company or a person in the tree, then pick a view of it in the tabs. The tree lists companies under each of their roles (Borrowers, Sponsors, Investors, Lenders and so on), each marked Stale or Due when it needs a call, with the people now at it underneath. One company per firm: a firm that is both a sponsor and a lender is one company listed under both.',
    tasks: [
      { title: 'See which companies have gone quiet', steps: ['Choose All companies in the tree and open Coverage.', 'The facts across the top count companies Stale, Due soon and Never contacted. Rows are worst first.', 'Use Role and Status above the table to narrow it. Right-click Last touch or Days since for how it is worked out, and Cadence for where the cadence comes from.', 'Choose a company name to open it.'] },
      { title: 'Set how often a company should be contacted', steps: ['Open the company and choose its name above the tabs to open its record.', 'Set Coverage Tier (Tier 1 every 30 days, Tier 2 every 60, Tier 3 every 120, Watch only every 365), or set Contact Every (days) to override the tier.', 'Back on the CRM, Overview shows the new Cadence and staleness.'] },
      { title: 'Log a call, meeting, note or task', steps: ['Choose the company or person in the tree and open Activity, or choose All companies and open Activity.', 'Choose Log activity. Pick the Kind, write the Subject, set the Date and add Notes.', 'Under With, tick the people at the company, or use Add someone to tag anyone else in the CRM. Every person ticked and their company count it.', 'For a task, set Due. Tick Private to keep it to yourself.', 'Choose Save.'] },
      { title: 'Read an email or note in full', steps: ['Open Activity and choose the subject of a row.', 'The body, everyone on it and its attached files show under the row. Choose Mark done on an open task, or Remove to take it off the record.'] },
      { title: 'Search what was said', steps: ['Open Activity with All companies chosen, type words in Search emails and notes and choose Search.', 'Each hit shows an extract with the words; choose a subject to read it.'] },
      { title: 'Publish an email from Outlook', steps: ['In Outlook, open the email and choose Publish to CRM on the ribbon. Choose Sign in the first time, and the client your emails go to.', 'Under Addresses on this email, a person the CRM knows is marked In the CRM with their company; an unknown address is marked New and will be staged. Untick an address to leave it off.', 'Under Tag to a deal or other record, choose Deals (or Funds, Companies, People) and search, then pick the record. Tick Private to keep the body and files to yourself.', 'Choose Publish. The email, its body and files are saved and show under Activity for every person and company on it and every record tagged. Publishing it again updates the saved copy.'] },
      { title: 'See what Tapestry knows about an email in Outlook', steps: ['Open the email and choose Publish to CRM. The banner says Synced when it is already in the CRM, with when it was published and how many records it is tagged to.', 'In Tapestry lists the people on it, their companies, the records those companies hold (a borrower or sponsor record) and the deals tied to them, and everything tagged by hand.', 'Open a person or company for their staleness, touches in the last 90 days, open tasks, people and latest activity. Open a deal or fund and choose Show details from Tapestry to read it as its own page shows it.', 'Choose Open in Tapestry to go to the record.'] },
      { title: 'Tag an email to a deal it does not mention', steps: ['Open the email in Outlook and choose Publish to CRM.', 'Under Tag to a deal or other record, choose Deals and search for the deal by name.', 'Pick it. Before the email is published it is tagged when you choose Publish; once it is synced it is tagged at once, and shows under In Tapestry as Tagged.', 'To take a tag off a synced email, open the record under In Tapestry and choose Untag.'] },
      { title: 'Approve, merge or dismiss a new address', steps: ['Choose All companies and open Staged contacts. Each address shows its guessed company, how often it was seen and the last email.', 'Choose Approve, check First name, Last name, Company, Role and Title, and choose Create contact. Company is chosen for you when the email\'s domain is the Website or an Email Domain of a company (mailbox providers such as gmail.com are ignored). If no company matches, choose Add a new company…, give its name and website, and it is made with the contact and keeps the domain so later addresses match. The emails it was on now count for the new contact.', 'Or choose Merge, pick the contact it belongs to and choose Merge: the address is added to their Other Emails.', 'Or choose Dismiss: it is never staged again.'] },
      { title: 'Add a person at a company', steps: ['Choose the company and open People.', 'Under Add a person, fill in First name, Last name, Email, Phone, Role and Title, and choose Add person.', 'For someone already in the CRM, use Add someone already in the CRM: pick the Person, Role and Title, and choose Add affiliation.', 'When someone leaves, open their affiliation from People and set its To date; they stay listed under Past.'] },
      { title: 'Add a contact or company', steps: ['Choose All companies. Open Contacts and use Add a contact (Company works the same way: matched by the email\'s domain, or Add a new company…), or open Setup and use Add a company.', 'A company with roles that have no record of their own (Adviser, Law firm, Consultant, Prospect) gets them under Roles.'] },
      { title: 'Give every borrower, sponsor and investor its company', steps: ['Choose All companies and open Setup.', 'Role records with no company lists each role with its count. Tick the records, or choose Select all, then choose Make companies.', 'Records with the same firm name share one company; a company already there with that name is used.'] },
      { title: 'Set our own email domains', steps: ['Open Setup and write the domains under Our email domains, separated by commas.', 'Choose Save domains. People writing from them are our side: never staged and not counted as the company\'s people.'] },
    ],
    terms: [
      { term: 'Company', meaning: 'One firm. Its roles come from the role records that point at it (an Issuer makes it a borrower, a Sponsor a sponsor) and from its Roles.' },
      { term: 'Affiliation', meaning: 'A person at a company: their role, title, whether it is their main company, and from and to dates.' },
      { term: 'Touch', meaning: 'An email, meeting, call or note. A task is not a touch.' },
      { term: 'Last touch', meaning: 'The latest touch with the company, or with anyone who is or was at it, on or before the As Of date.' },
      { term: 'Cadence', meaning: 'How often a company should be contacted: its Contact Every (days), else its coverage tier\'s cadence, else 180 days.' },
      { term: 'Stale', meaning: 'Longer since the last touch than the cadence. Due soon is from three quarters of the cadence up to it.' },
      { term: 'Coverage', meaning: 'Of the company\'s people now there and reachable, the share who were in a touch in the last 90 days.' },
      { term: 'Staged contact', meaning: 'An address seen on an email that no contact holds, waiting to be approved, merged or dismissed.' },
      { term: 'Private', meaning: 'An interaction only the person who saved it can see.' },
    ],
    tips: [
      'Right-click any value: a value from a record opens its sources; a figure such as Days since opens how it is worked out.',
      'The As Of date moves the whole CRM back in time: last touches, staleness and KPIs are as they stood then. The Knowledge date hides activity saved after it.',
    ],
  },
};

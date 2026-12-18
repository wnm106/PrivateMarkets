import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/** Server-safe: no React, so the host can read it without loading the surface. */
export const manifest: SurfaceManifest = {
  code: 'crm',
  title: 'CRM',
  description: 'Relationship coverage for a private markets firm: which sponsors, investors and lenders we are in touch with and which have gone quiet against their tier\'s cadence, who on our side covers whom, the people at each company and their key seats, every email, meeting, call, note and task tagged to deals and campaigns, the deals with CRM companies, fundraises with investor stages and amounts, new addresses to review, and setting up companies from role records.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '2.1.0',
  domains: ['COMPANY', 'CONTACT', 'CONTACT_AFFILIATION', 'FUNDRAISE', 'RAISE_INVESTOR'],
  guide: {
    summary: 'The CRM: pick in the tree, then pick a view in the tabs. The tree has All relationships, then Issuers / borrowers and each tracked lens (Sponsors, Investors, Lenders and capital markets) with its companies, and Reference data; only companies are tree rows. Coverage opens by default. Choosing a group or lens filters Coverage, Team, Contacts and Activity, and Internal coverage above the tabs filters them by owner. The Deals tab tailors itself to the relationship type: borrower deal universe, sponsor deals, facilities and agent bank roles, or a company\'s own relationship dashboard. Investors have the Fundraising closes pipeline. Only tiered companies under a lens are scored for cadence.',
    tasks: [
      { title: 'See where coverage is slipping', steps: ['Choose All relationships (or a lens) in the tree and open Coverage.', 'The headline names the company furthest past cadence and how many still need a tier. Choose Review past cadence to list them, or Assign tiers to list those with none.', 'The tiles (Tiered and on cadence, Past cadence, Due in next 14 days, Touched in 90 days, Awaiting a tier) each list their companies when chosen.', 'Needs attention ranks past-cadence companies, then those with an open signal or a live deal. Right-click Last touch or Past cadence for how it is worked out.'] },
      { title: 'Set a tier or owner', steps: ['On Coverage under Needs attention, or in a company\'s header, use Set tier… or Set owner… where none is set.', 'The counts, headline and tree follow at once. To change one already set, choose the company name above the tabs to open its record.'] },
      { title: 'Log a touch', steps: ['On Needs attention choose Log touch on a past-cadence row, or open a company and choose Log a touch on Overview, or Log touch on a row of its Contacts.', 'Pick the Kind (Call, Meeting, Email, Note), the Person, a deal or campaign under Tag, and write a Note.', 'Choose Log touch. It is dated now, credited to the company\'s owner, and the company\'s clock starts again.'] },
      { title: 'Filter by lens or owner', steps: ['Choose a group or lens in the tree, or choose a person (or No owner) in the Internal coverage filter above the tabs. A Showing bar names the filters.', 'Coverage, Team, Contacts and Activity show only those companies. Choose Clear filters to show all.'] },
      { title: 'See who covers whom', steps: ['Open Team. Who covers whom shows days since each of our people last touched each company; the dot marks the owner.', 'Team load shows each person\'s accounts owned and touches in 30 days. Choose Show them to list companies with no owner.'] },
      { title: 'Find people we have not spoken to', steps: ['Open Contacts. Choose No contact in 90+ days, Never contacted or Company has no CFO on file.', 'The table is longest since a touch first. Add a contact adds someone.'] },
      { title: 'Tag a touch to a deal or campaign', steps: ['Open Activity. Choose Untagged under Tag to see touches with no tag.', 'Choose the suggested tag (the company\'s open deal, else a campaign it is in), or pick one from + Tag. Choose × on a tag to take it off.', 'Collapse duplicate threads shows one row for the same subject, kind and day; open it to see each.'] },
      { title: 'Act on a signal', steps: ['Signals this week on Coverage, and Signals beside Activity, list phrases found in notes and emails (a CFO change, a term sheet, a closing timeline).', 'Choose Add task to make a task for the company\'s owner, or Dismiss. Nothing is made until you choose.'] },
      { title: 'See a relationship type\'s dashboard', steps: ['Choose Issuers / borrowers, Sponsors or Lenders in the tree, then open Deals for its deal dashboard: borrower deal universe, deals shown by sponsors, or facilities and agent bank roles. Choose Investors and open Fundraising closes for the pipeline.', 'Choose a company of that type to open its own tailored dashboard: borrower deals, sponsor deals, lender facilities and agent bank roles, or campaigns as an investor.', 'Choose Deals (or the company\'s Deals tab) to see the dashboard; the company Overview, Coverage, Contacts, Activity and Inbox remain beside it.'] },
      { title: 'Follow a deal', steps: ['Open Deals or the company\'s Deals dashboard and choose a deal.', 'Deal shows its story, next step and stage; the stage is changed on the deal\'s own page.', 'Communications lists what is tagged to it and untagged touches with its counterparties; choose Tag here on one.'] },
      { title: 'Run a campaign', steps: ['Open Fundraising closes and choose New campaign, or choose a campaign in the pipeline.', 'Campaign shows indicated against target, the bar to the hard cap, terms and By stage.', 'On Investors change Stage, Our ask ($M) or Indicated or committed ($M) in place. Moving to Soft circle or later sets the amount to the ask when it is zero; moving earlier sets it to zero; an amount on an earlier stage moves it to Soft circle.', 'Under Not in this campaign yet choose Add as prospect.'] },
      { title: 'Review new addresses', steps: ['Open Inbox. Each address shows why it is suggested.', 'Choose the suggested action (Add to the company, Create the company, or This is us), or Edit and add, Merge or Dismiss.', 'Under Decided choose Undo to put one back.'] },
      { title: 'Give role records their companies', steps: ['Open Setup. Mapped shows how many role records have a company.', 'Under Suggested clusters choose Make 1 company for records with the same parent, or Exclude all for placeholders.', 'Use Add a company for one by one, and set Our email domains so our own people are never staged.'] },
      { title: 'Search', steps: ['Press / or click the search box at the top. Type any words; every word must match.', 'A company opens its Overview, a person their company\'s Contacts, an address the Inbox. Use the arrow keys and Enter.'] },
      { title: 'Publish an email from Outlook', steps: ['In Outlook, open the email and choose Publish to CRM on the ribbon.', 'Untick any address to leave it off, tag it to a deal or other record, tick Private to keep the body to yourself, and choose Publish.', 'It shows under Activity for every person and company on it and each record tagged.'] },
    ],
    terms: [
      { term: 'Lens', meaning: 'A view of the book by relationship: Sponsors, Investors, Lenders and capital markets. A company is under the lens of each of its roles and any set on it. Deal sources are a tag, not a lens.' },
      { term: 'Reference data', meaning: 'A company under no lens (an adviser or law firm, or an issuer or borrower with no coverage lens): listed, never scored.' },
      { term: 'Touch', meaning: 'An email, meeting, call or note. A task is not a touch.' },
      { term: 'Cadence', meaning: 'How often a tiered company should be touched: its Contact Every (days), else its tier\'s days.' },
      { term: 'Past cadence', meaning: 'More days since the last touch than the cadence. Only tiered companies under a lens can be past cadence.' },
      { term: 'Awaiting a tier', meaning: 'A company under a lens with no tier. Never past cadence until it has one.' },
      { term: 'Key seats', meaning: 'Finance, Operations, Legal and Executive: filled when someone now at the company has a matching role or title.' },
      { term: 'Indicated', meaning: 'Soft circled plus committed amounts in a campaign. Weighted applies each stage\'s probability.' },
      { term: 'Do not contact', meaning: 'A company or person kept out of scoring, suggestions and prospect lists.' },
    ],
    tips: [
      'Right-click any value: a value from a record opens its sources; a figure such as Past cadence opens how it is worked out.',
      'The As Of date moves the whole CRM back in time, including campaign stages and amounts. The Knowledge date hides what was saved after it.',
    ],
  },
};

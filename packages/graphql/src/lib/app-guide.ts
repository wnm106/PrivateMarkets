/**
 * The app's training guide: what each page is for, how to do the common tasks on it,
 * and the terms it uses. One source for both readers: the Guide panel in the app shows it
 * to the person, and the assistant reads the same words (the page's guide in its prompt,
 * any other page's through get_app_guide), so the two never explain a page differently.
 *
 * Plain data, no React and no database, so the web app, the chat route and the tool
 * server can all import it. What one tab of a surface shows is not repeated here: each
 * tab publishes its own purpose and howToRead (docs/SURFACE_TABS.md), and the Guide panel
 * shows those beside this page guide. See docs/APP_GUIDE.md.
 */

export interface GuideTask {
  /** What the person wants to do, as they would ask it: "Load a file". */
  title: string;
  /** The steps in order, naming controls as the screen labels them. */
  steps: string[];
}

export interface GuideTerm {
  term: string;
  meaning: string;
}

export interface PageGuide {
  id: string;
  title: string;
  /**
   * Routes the guide covers. A segment starting with ':' matches any one segment, and a
   * trailing '/*' matches the rest of the path. The most specific match wins.
   */
  paths: string[];
  /** What the page is for and the question it answers, in one or two sentences. */
  summary: string;
  tasks: GuideTask[];
  terms?: GuideTerm[];
  /** Short points worth knowing that are not a task. */
  tips?: string[];
  /** Ids of guides a reader of this one often needs next. */
  related?: string[];
}

/** How to work anywhere in the app. Shown on every page under the page's own guide. */
export const BASICS_GUIDE: PageGuide = {
  id: 'basics',
  title: 'Getting around',
  paths: [],
  summary:
    'Every screen works the same way: pick a thing in the sidebar or a tree, then pick a view of it in the tabs. The dates at the top decide what every screen and the assistant read.',
  tasks: [
    {
      title: 'See where a value comes from',
      steps: [
        'Right-click any value on any screen, including cells in a grid.',
        'A value read from a record opens its Sources: each source that supplied it, its date, and which one won.',
        'A source value loaded from a file shows Read from under it, with the file and the page. Choose it to open the file with the value boxed where it was read.',
        'A calculated field opens on its Calculation tab. The calculation is the value whenever it works out, even when a source or a manual entry supplied the field too: those are listed under Also reported, with how far each is from the calculation. When the formula has no result, the stored value wins: that WINNER value and its source are at the top and the Calculation under them is marked NOT USED, with the reason.',
        'A figure worked out from others opens How this is worked out: the formula and each input, and you can right-click those inputs in turn.',
      ],
    },
    {
      title: 'Always take one source for a value',
      steps: [
        'Right-click the value and open Data Source Sequence in its Sources.',
        'Choose the pin icon to the left of the source to take, give the reason, and choose Pin and the source\'s name. It needs a current value from that source.',
        'The pinned source now wins for this field on this record whatever the source order says, and each new value it sends is used as it arrives. An open manual value still wins over it.',
        'The note above the sources says who pinned it, when and why. If the pinned source has no current value, the note says the order decides until it sends one.',
        'The pinned source\'s icon is filled. Choose it, or Unpin on the note, to let the source order decide again. Earlier Known dates still show the winner known then.',
      ],
    },
    {
      title: 'Look at the data as it was on another date',
      steps: [
        'Set As Of at the top of the page to the date the data should be true for.',
        'Leave Known blank to use everything known today, or set it to see only what had been recorded by then, before later corrections.',
        'The status pill changes from Live to Historical while either date is in the past. The reset button returns As Of to today.',
        'A date you type in As Of or Known applies when you press Enter or click away, not while you type; Escape puts the last date back. A day chosen in the calendar applies at once.',
        'Every screen and every assistant answer use these dates until you change them.',
      ],
    },
    {
      title: 'Find a record',
      steps: [
        'Type a name, code or identifier in the search box at the top.',
        'Choose a result to open its record.',
        'Or open Tools > Domains in the sidebar, choose its type, and use the search above the list.',
      ],
    },
    {
      title: 'Find a screen in the menu',
      steps: [
        'Type part of its name in Search menu at the top of the sidebar.',
        'A matching child item shows under its parent section, and Domains shows only the matching entity types.',
        'Choose the item to open it, or choose × in Search menu or press Escape to show the full menu again.',
      ],
    },
    {
      title: 'See how entity types, links, sources and time fit together',
      steps: [
        'Open Tools in the sidebar, then Domains, and choose Data Fabric. Its Table schema tab draws the model as tables; its Data Fabric tab draws it as a 3D graph.',
        'To see one record\'s own links, open the record and choose its Data Fabric tab.',
      ],
    },
    {
      title: 'Ask support for help',
      steps: [
        'On the page you need help with, open the Guide (the ? in the top bar) and choose Ask support for help at the bottom.',
        'Support sees the page, the tab and the dates you had open. Replies arrive on the Support page in the sidebar.',
      ],
    },
    {
      title: 'Ask the assistant',
      steps: [
        'Open the assistant with the button at the top right. It opens beside the page, under the top bar, and the tag beside Assistant names the page it reads. Choose the tag to see what it reads there.',
        'Before you ask, it says what it can see on the page and lists Suggested questions. Choose one to ask it.',
        'To bring one value or row to the conversation, right-click the value and choose Ask Assistant at the top of its sources. On a page with its own Ask Assistant button (Compliance, in a test\'s working), choose that. A new conversation opens about it: it says what the value is, at your As Of and Known dates and from which source, and suggests questions about it. The assistant reads the record, the attribute, the value, the dates and every source\'s value. The value shows above the message box as Selected:, the page tags its row In chat, and your questions are about it until you choose × beside it or leave the page. Your earlier conversation stays in the history.',
        'Under an answer, buttons such as Open rule open a page, and Show in grid scrolls the page to the row. The questions under the latest answer ask it next with one click.',
        'To make the conversation the main thing on screen, choose Widen the assistant (the arrows in its header). It takes two thirds of the width and the page keeps the rest. Choose Narrow the assistant to put it back. Your choice is kept for next time.',
        'It already sees the page you are on, every tab of it, and your dates, so you can ask about what is on screen without copying anything.',
        'Ask how to do something on any page and it answers from this guide.',
        'Ask it to look something up on the web, such as news on a sponsor or a regulation. It says which parts come from the web and links each source. It does not put your firm\'s own figures in a search unless you ask it to.',
        'Type @ in the message box to name an entity, an attribute or a person. The list groups entities and attributes under their entity type, with People last, and shows only entity types turned on for search, as the search box at the top does; use the arrow keys and Enter, or click. Name as many as you like: each shows above the box under Research, and the assistant looks each one up before it answers, together when you name several.',
        'When it proposes a change, nothing happens until you press Confirm under its reply.',
      ],
    },
    {
      title: 'See what is waiting for me',
      steps: [
        'Tasks at the top shows reviews and decisions that workflows have assigned to you, overdue first.',
        'Choose a task to open the screen where you decide it.',
      ],
    },
    {
      title: 'Switch client',
      steps: [
        'Open your name at the bottom of the sidebar.',
        'Choose a client under Client. Only clients you have your own account in are listed. Switching signs you in to that client afresh and opens its home page; your home page and saved views are kept per client.',
        'To work in a client that is not listed, ask its administrator to add you as a user (Members & Roles, Invite a user). There is no other way in, for platform staff too.',
        'If a client requires a second factor and you signed in with a password only, the switch is refused. Sign out, then sign in again with your authenticator code.',
        'Every sign-in works in one client. Right after you sign in, Choose a client lists your clients if you have more than one (Last used marks where you were); choose one to open its home. With one client you go straight in.',
      ],
    },
    {
      title: 'See only my book, or every record',
      steps: [
        'Scope at the top shows which records your lists show. It turns blue, with a filter mark, whenever a scope other than Every record narrows them.',
        'Open Scope and choose another scope, or Every record, to change your lists until you reload the app.',
        'Choose My Follows to see only the records you follow, and the records under one you follow with the records under it, such as a fund\'s positions. A type you follow nothing of shows every record. Follow or unfollow a record and the lists change at once. Point at Scope to see how many records of each type it keeps.',
        'Choose the star beside a scope, or beside Every record, to make it your favorite: the app opens with it every time, until you choose the star again to unstar it. With no favorite, the app opens with your role\'s default, else Every record.',
        'A scope narrows lists, and the sidebar counts, of the entity types it names. Search still finds every record and marks the ones outside your scope; pickers in forms list every record. A record\'s own page, totals and compliance count every record.',
        'A ! beside Scope means a population in it changed and needs certifying again; until then those lists show every record.',
      ],
    },
  ],
  terms: [
    { term: 'Golden record', meaning: 'The one agreed version of a fund, issuer, security or other record, built from every source that sends data about it.' },
    { term: 'Source', meaning: 'A system or file that supplies values, such as an administrator, a data vendor or a manual entry. Sources are ranked, and the highest-ranked active value wins.' },
    { term: 'As Of', meaning: 'The date the data should be true for.' },
    { term: 'Known', meaning: 'The knowledge date: only what had been recorded by then. Blank means everything known now.' },
    { term: 'Override', meaning: 'A value a person set by hand that wins over every source until it is cleared.' },
    { term: 'Pinned source', meaning: 'A source a person chose for one field on one record. It wins over the source order, and follows that source\'s new values, until it is unpinned. A manual value still wins over it.' },
    { term: 'Surface', meaning: 'A page built for one kind of work on one kind of record, such as the deal allocation or a fund close, with its views in tabs.' },
    { term: 'Certified', meaning: 'Signed off at a point in time. A certified page keeps showing what was signed off, even when data changes later, until it is reopened.' },
  ],
};

export const PAGE_GUIDES: PageGuide[] = [
  {
    id: 'home',
    title: 'Home',
    paths: ['/'],
    summary: 'Your briefing as a grid of widgets you arrange: your daily brief, what is waiting on you, fund NAV and compliance, what your agents and feeds did, and where to go next.',
    tasks: [
      {
        title: 'Choose what my home shows',
        steps: [
          'Choose Edit home.',
          'Under Add a widget, choose Add beside a widget. Drag a widget by its heading to move it, or use its arrows. S, M and L change its size, and × removes it.',
          'Under Pin a surface, pin the surfaces you work in; they show in Jump back in.',
          "Reset to my role's home puts it back to your role profile's home. Choose Done when finished.",
        ],
      },
      {
        title: 'Keep a widget on one scope',
        steps: [
          'Choose Edit home.',
          'On a Funds or Compliance widget, pick a scope in its scope list in place of Follow the top bar. To add a new one with a scope, pick it beside New widgets read, then choose Add.',
          'The widget shows that scope in its heading and keeps it whatever the top bar shows. Add the same widget again to see two scopes side by side.',
        ],
      },
      {
        title: "Set the home a role profile opens with",
        steps: [
          'You need the right to manage roles. Choose Edit home.',
          'Under Editing, choose Template: and the profile. Add, move, size and remove widgets as for your own home; each change is saved to the template.',
          'People with that profile open on it until they arrange their own home. Remove this template returns them to the default.',
        ],
      },
      {
        title: 'Design a widget of my own',
        steps: [
          'Choose Edit home, then Describe a widget to the assistant (or ask the assistant from anywhere).',
          'Say what it should show, how it should look (a colour and a style) and where its data comes from: your records, one of your firm\'s assistant connections, or a website.',
          'The assistant shows the widget before it is saved. Choose Confirm. If it reads a connection or a website, confirming allows it to.',
          'It is added to your home the next time Home opens. To change it later, tell the assistant what to change.',
        ],
      },
      {
        title: 'Follow a record or feed',
        steps: ['Choose Choose what to follow.', 'Pick records, feeds or kinds of alerts. Their latest changes show on your home.'],
      },
      {
        title: 'Ask a question from home',
        steps: ['Type in the box on the home page and choose Ask, or choose one of the suggested questions under it.', 'The assistant opens with your question. It starts from the work already under way and links each review, step or run it names.'],
      },
      {
        title: 'Hand off a piece of work',
        steps: [
          'Type what you need in the box and choose Ask.',
          'The assistant shows any run that already covers it, with a link.',
          'When nothing covers it, the assistant can start a workflow. Check the workflow and records it shows, then choose Confirm. The run appears under Agents at work.',
        ],
      },
    ],
    terms: [
      { term: 'Widget', meaning: 'One tile of the home page. S takes one column, M two, and L two columns and two rows.' },
      { term: 'Follow the top bar', meaning: "A widget that lists records reads the scope chosen under Scope in the top bar. One kept on its own scope shows that scope's name in its heading." },
      { term: 'Template', meaning: "The home a role profile opens with, set by someone who manages roles. Your own arrangement wins over it; Reset to my role's home goes back to it." },
    ],
  },
  {
    id: 'settings-widgets',
    title: 'Settings > Widgets',
    paths: ['/settings', '/settings/widgets'],
    summary: 'The widgets for your home page that you designed with the assistant, your firm\'s widget templates and the built-in ones. Choose one to preview it, see what it reads, and put it on your home.',
    tasks: [
      {
        title: 'Start a widget from a template',
        steps: [
          'Choose a widget under Your firm\'s templates or Built-in templates.',
          'Choose Use this template to put a copy of your own on your home, or Copy to my widgets to change it first.',
          'If it reads a website or a connection, the button says Allow and add to Home: choosing it is your say-so for that source.',
        ],
      },
      {
        title: 'Design a new widget',
        steps: ['Choose Describe a new widget.', 'Tell the assistant what it should show, how it should look and where its data comes from, then choose Confirm on what it proposes.'],
      },
      {
        title: 'Change or remove one of my widgets',
        steps: [
          'Choose it under Your widgets.',
          'Choose Change it with the assistant and say what to change, then Confirm. Delete removes it from your home too.',
          'Someone who manages roles can choose Save as a template to share it with everyone in the firm.',
        ],
      },
    ],
    terms: [
      { term: 'Allowed source', meaning: 'A website or connection a widget reads from outside Tapestrai. It is read only after you allow it, and changing the address or tool needs a new say-so. What it shows is not as of your As Of date.' },
    ],
  },
  {
    id: 'entity-list',
    title: 'Records of one type',
    paths: ['/:domain', '/funds', '/issuers', '/securities', '/investors', '/positions', '/deals'],
    summary: 'Every record of one type, such as funds or securities, with reports, dashboards and data quality for that type. Its saved views open from Saved views beside the tabs, on Tools, Views.',
    tasks: [
      {
        title: 'Open a record',
        steps: ['Search or filter the list.', 'Choose a row, then Open record.'],
      },
      {
        title: 'Open a saved view of this type',
        steps: ['Choose Saved views beside the tabs. Tools, Views opens on this entity type, where its views are opened and built.'],
      },
      {
        title: 'Follow records and see only what you follow',
        steps: [
          'Press the bell in the Follow column to follow a record. A filled bell means you follow it; press it again to stop.',
          'In the box under the Follow heading, choose Following to list only what you follow, or Not following for the rest.',
          'Choose All in that box, or Clear above the list, to show every record again.',
        ],
      },
      {
        title: 'Add a record',
        steps: [
          'On Securities, Deals, Funds and Investors choose + New security, + New deal, + New fund or + New investor: the New records page sets the record up with the records it links to (see that page\'s guide). Blank form opens the plain form.',
          'On any other list choose + New Record, fill in the required fields and save. What you enter is kept as a manual source.',
        ],
      },
      {
        title: 'Run a report or dashboard for one record',
        steps: ['Select a row in the list.', 'Open the Reports tab. Reports, dashboards and narratives run for the selected record.'],
      },
      {
        title: 'Check data quality for this type',
        steps: ['Open the Data Quality tab. Its figures are read when you open it, so it can take a moment.'],
      },
    ],
    related: ['record', 'data-quality', 'views'],
  },
  {
    id: 'record',
    title: 'A record',
    paths: ['/:domain/:id'],
    summary: 'One golden record: its values with where each came from, its links to other records, and its history. When its type has a record surface, the record opens on that surface first.',
    tasks: [
      {
        title: 'Switch between the surface and the record',
        steps: ['Use the two buttons at the top right: the surface\'s name opens the surface, Record opens this record page. They appear only when an administrator has set a surface for the type, on Admin, Record surfaces.'],
      },
      {
        title: 'Find a field',
        steps: ['Type in Search fields or values above the attributes.', 'Use the filter to show All, Populated, Missing or Required fields.'],
      },
      {
        title: 'See why a value is what it is',
        steps: ['Right-click the value to open its sources.', 'Each source shows the value it sent and when. The one marked as winning is what the record shows.'],
      },
      {
        title: 'Correct a value',
        steps: ['Use the edit control beside the value to change it in place. This saves a manual override.', 'An override wins until it is cleared, so when a source is wrong, prefer fixing the source.'],
      },
      {
        title: 'See related records',
        steps: ['Open the Relationships tab. Parents and children are listed by type; choose one to open it.'],
      },
      {
        title: 'See the record\'s own graph',
        steps: [
          'Open the Data Fabric tab. It draws this record and only the records it links to, with the links that touch it. Nothing unrelated to the record is shown.',
          'Choose Relationships, Sources or Time in the View box to lay it out by what it connects to, by the source behind each record\'s values, or by the date its links began.',
          'Drag the slider along the bottom, or choose Play, to see it on another date. Choose a record to see its sources and links.',
        ],
      },
      {
        title: 'See what changed',
        steps: ['Open the Activity tab for every change to the record, newest first, with who or what made it.', 'Right-click any value to see the sources behind it.', 'Change As Of or Known at the top to see the record as it was.'],
      },
    ],
    terms: [
      { term: 'Required', meaning: 'A field the record\'s template expects. A missing required field fails data quality.' },
      { term: 'Conflict', meaning: 'Two sources of the same rank disagree about a value. Settle it on Resolve.' },
    ],
    related: ['record-edit', 'lineage', 'resolve'],
  },
  {
    id: 'record-edit',
    title: 'Editing a record',
    paths: ['/:domain/:id/edit', '/:domain/new', '/funds/new', '/issuers/new', '/securities/new', '/investors/new', '/positions/new', '/deals/new'],
    summary: 'Add a record or change its values by hand. What you enter is saved as a manual source.',
    tasks: [
      {
        title: 'Save a change',
        steps: ['Change the fields you need. Required fields are marked.', 'Save. Your values are kept as a manual source, ranked with the other sources.'],
      },
    ],
    tips: ['A manual value can be outranked by a higher-ranked source. To make a value win whatever the sources say, set an override from the record page instead.'],
  },
  {
    id: 'lineage',
    title: 'Value history',
    paths: ['/:domain/:id/lineage/:attribute'],
    summary: 'The full history of one value on one record: every source\'s value over time and which won when.',
    tasks: [
      {
        title: 'Find when a value changed',
        steps: ['Read the timeline from newest to oldest.', 'Each row shows the value, its source, when it applied and when it was recorded.'],
      },
    ],
    terms: [
      { term: 'Applied from', meaning: 'When the value became true (As Of).' },
      { term: 'Recorded', meaning: 'When we learned it (Known). A correction is a later recorded row for the same applied date.' },
    ],
  },
  {
    id: 'deal-allocation',
    title: 'Deal allocation',
    paths: ['/deals/:id/allocation', '/deals/:id/*'],
    summary:
      'How a deal\'s hold is split across our funds, and everything else about the deal in tabs: the IC memo, syndicate, funding, closing, servicing, financials, performance, compliance, collateral, and the written reports on the Narrative tab.',
    tasks: [
      {
        title: 'Allocate a deal',
        steps: [
          'Open the Allocation tab. The allocation grid shows each portfolio against each tranche, as the allocation engine proposed it.',
          'Select a portfolio to see its liquidity, its limits and how much room it has before each one.',
          'To change a figure, use Override amount on a cell, or Exclude from tranche or Exclude entirely for a portfolio. Then Apply adjustment.',
          'Re-run allocation asks the engine again with your adjustments. Restore saved throws away unsaved changes.',
          'While Allocation engine running shows above the grid, the grid is dimmed and its amounts, adjustments and Commit allocation wait for the result.',
        ],
      },
      {
        title: 'Check compliance before saving',
        steps: [
          'The side panel\'s Compliance with this allocation lists the rules this deal would move for the selected fund, with the figure now, with the deal, and the room left.',
          'Already outside the limit lists rules the fund breaks on its own book. This deal does not change them.',
          'The Compliance tab is the Results grid from Tools > Compliance for the funds the deal is allocated or offered to, read from the deal\'s pre-trade score: each fund\'s book with the saved allocation in. Until an allocation is saved, it shows the funds it is offered to on their books as they stand. Recalculate in a test\'s working scores the deal again.',
          'For a full before-and-after test of every rule, open the Compliance tab and start a Hypo run. A Hypo run never saves the allocation.',
        ],
      },
      {
        title: 'Plan how each fund funds the deal',
        steps: [
          'Open the Funding tab. Each fund\'s funding lists its amount split into From cash, From line and From call, its status and whether it is Ready; right-click Ready for the checks.',
          'Steps to the close counts each step back from the close in business days: approve the funding plan, send the capital call notice (the fund\'s Capital Call Notice (days)), send the line draw notice (its Line Draw Notice (days)) and instruct the payment. A step marked No notice term has no date until the term is set on the fund.',
          'Each fund\'s free cash around the close shows free cash before and after the close and the lowest point over the next eight weeks, with the deal and without it. Takes it below buffer means this deal is what breaks the fund\'s minimum buffer.',
        ],
      },
      {
        title: 'Move a deal to another pipeline stage',
        steps: [
          'Click the stage chip beside the deal\'s name (for example Diligence), or the stage dots under the description. The Deal stage panel opens.',
          'Under Move to, choose the stage. The move takes effect from your As Of date; earlier dates keep their stage. Add a Reason if you like, then choose Move to and the stage name.',
          'IC approved and later stages are checked against the IC memo. When the memo is not Approved and the votes do not show approval, the stage reads IC not approved and the move needs a reason. You can still go ahead.',
          'Moving to Closing or Funded books the saved allocation into the funds\' positions, as Confirm allocation does. Moving back to Allocation or earlier, or to Cancelled, takes it back out.',
          'History lists each stage the deal was at, from and to which dates, who set it, when and why, as known at your Known date. Committee shows whether the committee has approved; right-click it for the memo status and each vote.',
          'With Known set to a past date, or on a certified allocation, the panel shows the stage and its history but does not move it.',
        ],
      },
      {
        title: 'Certify the allocation',
        steps: ['When the allocation is final, choose Certify allocation and add a note.', 'The page then keeps showing what you certified. Reopen it, with a reason, to change it.'],
      },
      {
        title: 'See each saved version of an allocation',
        steps: [
          'Ask the assistant for the saved versions of this allocation.',
          'Each Commit allocation is one saved version, newest first, with who saved it, when, and the tranche and portfolio amounts it changed from the version before. A version that was certified says which certification was made on it.',
          'If your firm asks for a certification before confirming, Confirm allocation stays off until the allocation is certified; hover it to see why.',
        ],
      },
      {
        title: 'Confirm the allocation into the funds\' positions',
        steps: [
          'Commit allocation first. Then choose Confirm allocation above the grid. The deal moves to Closing, and each fund\'s saved amount in each tranche is booked into its position in the tranche\'s security: the position is created when the fund holds none, and the amount is added to it when it does.',
          'The hold box then reads Confirmed: booked into positions, with the total and the date. Right-click the total to see each fund\'s booked amount.',
          'Changing the stage to Closing or Funded on the deal record, or through the assistant, books the same way. Committing a changed allocation while confirmed books only the difference.',
          'A deal already at Closing or Funded with nothing booked shows Book into positions instead. It books the saved allocation without changing the stage. A fund whose position already holds the deal is left as it is.',
          'While confirmed, the deal\'s headroom and compliance figures leave its booked amounts out of the positions, so they are not counted twice.',
          'To undo it, choose Step back to Allocation. The deal returns to Allocation and the booked amounts are taken back out of the positions. Setting the stage to Allocation or earlier, or Cancelled, on the record does the same.',
        ],
      },
      {
        title: 'Write a narrative report on the deal',
        steps: [
          'Open the Narrative tab. The Narratives list on the left shows every narrative designed for deals, such as Deal credit update (IC), with the date of its latest report on this deal; pick one to open it.',
          'The report reads like a memo: its sections in order, each under its own heading. Sections, under the list, jumps to one. The line under the title gives the As Of date, who wrote it and how long ago; right-click any of them for how it was chosen.',
          'Generate writes the report for the As Of date you have set; Run again writes a fresh one. It takes a few minutes and keeps every earlier report, which the Earlier runs list reopens. Re-run section rewrites one section.',
          'Publish marks the report everyone sees for that date. Check consistency has a second reader check the figures and the writing; Fix rewrites the section it names.',
          'Generate also corrects what that review finds before the report is finished: wrong figures, sections that disagree and internal wording are changed, and the review is run again. The review panel lists each change under Corrected before it was finished (right-click a row for why), and anything it could not correct stays flagged with its reason. Correct flagged issues runs one more round.',
        ],
      },
      {
        title: 'Schedule a narrative',
        steps: [
          'On the Narrative tab, open the narrative and choose Schedule.',
          'Pick how often it Runs (every day, weekday, week, month or quarter), the day and the hour (At), and the As of date each run is written for: the day it runs, the last month end or the last quarter end. Then Add schedule.',
          'Each scheduled report is written for you, from the data you can see, and kept with the others; it shows as written by a schedule. A schedule stops if you lose access to the deal.',
          'Pause, Resume and Remove change a schedule. Reports it has written stay.',
        ],
      },
      {
        title: 'Compare a borrower with our underwritten case',
        steps: [
          'Open the Financials tab. Show sets what the statements hold: Actual is what the borrower reported; Underwritten is our underwritten case; Against underwriting sets each reported period the case covers beside the case.',
          'The first column is the last twelve months (LTM), then the latest period, then each one before it going right. Forecast is Off at first; turn it On to add the borrower\'s forecast (or, under Underwritten, the case\'s later quarters) left of LTM, furthest first, so the row runs back in time.',
          'Against underwriting, each figure is actual less underwritten, with the percent under it. On the income statement a positive figure is better than the case; margins are in points. The first column is the last twelve months. Statement shows those twelve months as Actual, Underwritten, Variance and Variance %, and the boxes at the top add the percent against the case.',
          'The case shown is the latest one in force at the Known date: set Known earlier to see the case as it stood then. The line under the title names the day the case was set.',
          'Right-click a variance for how it is worked out; each side opens its own sources.',
          'To load a case, run the Borrower financials workflow on the underwriting model and set its columns\' basis to Underwritten. A column headed Underwriting case, IC case or Base case is read that way.',
        ],
      },
      {
        title: 'Start the twelve months from a reported LTM',
        steps: [
          'Open the Financials tab. The LTM column is the four latest actual quarters added up. With fewer than four on file its heading says Partial, and the LTM figures at the top are blank.',
          'Choose Enter LTM. Set the Period end, pick Last twelve months or Full year, and Actual or Underwritten. Under Source say where the figures come from, such as the CIM page. Type each figure in dollars, costs as positive amounts, then Save twelve months.',
          'The LTM column then reads Pro forma: the twelve months you entered, plus each quarter reported since, less the same quarter a year before. Where that quarter is not on file, a quarter of the entered figure is taken off. Once four quarters are on file it is their sum again.',
          'Right-click an LTM figure to see each step, each opening its own sources. Covenant tests at that quarter end use the same twelve months.',
          'A file loaded with the Borrower financials workflow that has an LTM or full-year column loads that column as a twelve-month statement too.',
        ],
      },
      {
        title: 'Read the operating statement of a property',
        steps: [
          'On a real estate credit deal, open the Property financials tab. The figures at the top add up every property.',
          'Under them, pick the property under Property when the deal has more than one.',
          'Show Against underwriting sets the latest twelve months beside underwriting, with the difference and whether it is favorable, and the year to date beside the budget for the same months. Show Trend lists each twelve months in turn.',
          'Right-click a line for its source, or a total, a ratio or a difference for how it is worked out. A note under the statement says when a reported total does not match its lines.',
        ],
      },
      {
        title: 'Read a deal\'s capital structure',
        steps: [
          'Open the Capital structure tab of a deal, credit or private equity. The top strip shows enterprise value, LTM EBITDA, total debt, leverage and equity cushion, with Period and Drawn / Fully drawn; the stacked bars and the matrix under Over time show how the stack moved period by period.',
          'Use the lens toggle. Credit lens shows commitment, outstanding, attach/detach, cushion below and leverage through each level; Equity lens shows units or balance, fully diluted share, cost and value at the mark, with expandable holder rows for our funds and everyone else.',
          'On a private equity deal the Equity lens opens first, and Ownership by holder and Waterfall at the mark appear under the stack whenever our funds hold equity, preferred or incentive units. Before closing, our proposed amounts are shown as if the deal closed on the target close date.',
          'Right-click any value to see its sources or how it is worked out. Exit, Waterfall (each class at book against what the waterfall pays it now, then cash down the stack at each planned event) and Equity cashflows on a private equity deal tell the rest of the company\'s story.',
        ],
      },
      {
        title: 'Run a private equity exit sensitivity',
        steps: [
          'Open the Exit tab of a private equity deal. Exit multiple (x), Exit EBITDA, Exit date and, when the plan has one, Partial sale (%) start at the plan line\'s values; change them and choose Run the plan. Reset inputs goes back to the plan on file. Nothing is saved, and the other private equity tabs on the deal run at the same inputs.',
          'At the exit shows the exit enterprise value and who it pays, ours first. Next to Paid at exit are Interim proceeds, Cost / basis and Total MOIC: cost basis is cost on file plus planned calls, and Total MOIC = (interim proceeds + paid at exit) ÷ cost basis. Right-click a holder figure for its workings.',
          'Exit multiple sensitivity runs the whole plan again at each exit multiple. Equity MOIC and Equity IRR match the KPI strip and count only our funds\' equity and bridge stakes, every flow made and planned; All-funds MOIC and All-funds IRR add our credit funds\' debt positions, and To our funds at exit includes every class we hold.',
          'Choose Multiple × EBITDA for a grid across exit multiples and exit EBITDA levels (base +/- 10% and 20%). Each cell shows Equity MOIC and Equity IRR; right-click a cell for the all-funds returns.',
          'On the Waterfall at the exit, a badge on a debt class such as Term Loan B names any planned bridge takeout that adds to its balance, with the amount and month.',
        ],
      },
      {
        title: 'Check a deal or tranche IRR in Excel',
        steps: [
          'Open the Performance tab and find Actual returns.',
          'Right-click an IRR or MOIC. For Inception to date the Calculation view lists every cash flow it is solved from; for another period the list opens with the value on the start date.',
          'Select Copy for Excel, paste into cell A1, then enter the formula shown above the list.',
        ],
      },
    ],
    terms: [
      { term: 'Portfolio', meaning: 'A top-level fund. Its sub-portfolios are its sleeves and add up to it.' },
      { term: 'Target hold', meaning: 'How much of the deal we mean to keep across all our funds.' },
      { term: 'Headroom', meaning: 'How much more a fund can take before it reaches a compliance limit. A highlighted cell was stopped at that limit.' },
      { term: 'Over limit / At limit', meaning: 'The fund would be past, or within half a percent of, a limit with this allocation.' },
      { term: 'Over capacity', meaning: 'A red cell and an Over by tag: the fund takes more than its available capital or the room under a compliance limit, usually from an override. Right-click the tag for which limit.' },
    ],
  },
  {
    id: 'fund-surface',
    title: 'Fund surface',
    paths: ['/fund-surface', '/funds/:id/overview'],
    summary: 'One fund\'s story in tabs: what it is worth, what it holds, how it is performing and whether it is within its limits. The Narrative tab holds the written reports on the fund, such as the Fund review.',
    tasks: [
      { title: 'Choose a fund', steps: ['Pick the fund in the list or tree on the left.', 'The open fund and tab are in the address, so you can share a link to them.'] },
      { title: 'Read a figure', steps: ['Right-click any figure to see its sources or how it is worked out.', 'Each tab\'s explanation is in this guide under On this page.'] },
      {
        title: 'See every position across funds',
        steps: [
          'Open the All positions tab. It mounts the saved view All positions by fund: every position across every fund, grouped by fund with all groups open, 100 grid rows to a page. Choose Rows per page above the grid to show fewer or more, up to All, and use the page controls at the bottom of the grid to move between pages.',
          'Use the filter tree on the left to search each field\'s values and tick a subset. When every value is selected, the field action says Clear Values and deselects them all; once any is deselected it says All Values and selects them all again. Choose Clear all to reset every field. The grid and conditional columns follow the rows that remain; the KPI cards stay over every row the view returns for its population filter, across all pages.',
          'Click a position row or its chevron to expand its dashboard directly beneath the row; click the row or chevron again to collapse it. The dashboard is chosen from the position\'s facts at your As Of and Known dates and loads only when the row is expanded. It shows cards for that product type: entry vs current metrics for private equity, credit or deal metrics otherwise, terms, collateral, properties or class ownership, valuation, and other exposure to the issuer.',
        ],
      },
      { title: 'Check the fund\'s compliance', steps: ['Open the Compliance tab. It is the Results grid from Tools > Compliance, showing only this fund and the funds under it, at your As Of and Knowledge dates.', 'Select a test, or right-click any value on it, to open its working under the row. Edit Test, Warning or Limit in the grid; Recalculate in the working scores the fund again.'] },
      {
        title: 'Write a fund review',
        steps: [
          'Open the Narrative tab. The Narratives list on the left shows every narrative designed for funds, such as Fund review, with the date of its latest report on this fund; pick one to open it.',
          'The Fund review is the full rundown: Bottom line, NAV and returns, Portfolio and concentration, Positions to watch, Capital deployment, Liquidity and leverage, Investors, NAV review and controls, Market backdrop, and Outlook and actions. Sections, under the list, jumps to one.',
          'Generate writes the report for the As Of date you have set; Run again writes a fresh one. It takes several minutes and is written in the background: you can leave the page, and anyone who opens the record meanwhile sees it being written. Every earlier report is kept, which the Earlier runs list reopens. Re-run section rewrites one section while you wait on the page.',
          'Right-click a figure in the report to see which section wrote it and whether the figure check found it in the data. Publish marks the report everyone sees for that date.',
          'Before the report is finished, a second reader checks its figures and writing and the report is corrected: the review panel lists each change under Corrected before it was finished, and anything not corrected stays flagged with its reason. Correct flagged issues runs one more round.',
        ],
      },
      {
        title: 'Schedule a fund review',
        steps: [
          'On the Narrative tab, open the narrative and choose Schedule.',
          'Pick how often it Runs, the day and the hour (At), and the As of date each run is written for: the day it runs, the last month end or the last quarter end. Then Add schedule.',
          'Each scheduled report is written for you, from the data you can see, and shows as written by a schedule. Pause, Resume and Remove change a schedule; reports it has written stay.',
        ],
      },
    ],
  },
  {
    id: 'security-surface',
    title: 'Security surface',
    paths: ['/securities/:id/surface', '/records/:id/linked'],
    summary: 'One security on the surface for its asset class: a loan, a bond, an equity or an interest in another fund. It shows every attribute, which funds hold it and what it is worth, its risk and its returns; an interest in a fund adds the fund\'s NAV statements, look-through holdings and commitment.',
    tasks: [
      { title: 'Open a security on its surface', steps: ['Open the security from Securities or a fund\'s positions. A loan, bond, equity or fund interest opens here; any other security opens its record page.', 'Record in the top bar, or Open record in the header, opens the record page with every source and conflict.'] },
      { title: 'Open a capital stack tranche', steps: ['Open a tranche from a deal\'s Capital structure tab, a list or search. A tranche that is one of the deal\'s securities opens here, on that security\'s surface.', 'A tranche with no security, such as the sponsor\'s equity or an outside lender\'s loan, opens its record page.', 'To see the tranche\'s own record, add ?view=record to its address.'] },
      { title: 'Read a figure', steps: ['Right-click a value to see its sources, or a worked-out figure to see how it is worked out.', 'Each tab\'s explanation is in this guide under On this page.'] },
      { title: 'Change which securities open here', steps: ['An administrator changes it under Record surfaces for the Security type, or turns it off for the client.', 'Which surface a security opens on follows its asset class, instrument type and template, as the security surface rules set them.'] },
    ],
  },
  {
    id: 'merge',
    title: 'Entity resolution',
    paths: ['/merge'],
    summary: 'Records of the same type that may be one record entered twice, scored by how alike they are, so you can merge the true duplicates. Records of different types, such as a position and its security, are never paired or merged. A record that belongs to a parent, such as a deal\'s open item or a position\'s cash flow, is only compared with records under the same parent, and two records whose identifiers differ (a due date, a security) are never paired. The older record is kept.',
    tasks: [
      {
        title: 'Merge duplicates',
        steps: [
          'Pick a record type in the Record type list on the left, and search by name if you need to.',
          'Choose Very likely or Possible. Very likely pairs share an identifier or an identical name.',
          'Read each pair: under each name is the record it belongs to, Why it matched lists what was compared, and the table shows each fact for the record kept and the one merged in, with differences marked. Right-click a fact to see its sources.',
          'Choose Merge for a pair that is the same record, or Not the same to dismiss it. Swap which record is kept if the newer one should stay.',
          'Or choose Merge exact matches, review the rest to merge the exact ones and keep the close ones in your queue.',
        ],
      },
      {
        title: 'Decide what happens to children',
        steps: ['When the merged records have children, choose to move them, send child matches to review, or leave new duplicates in place. Nothing below the parent merges until you confirm.'],
      },
      {
        title: 'Set how files match names',
        steps: [
          'Choose How matches are scored, then the rule.',
          'In Scores names for, list the record types whose names a loaded file is scored against, such as FUND, ISSUER, INVESTOR. Blank scores none, so those types match only on an exact name, an alias or an identifier.',
          'Set Auto-match score: a name scoring this or more, well ahead of the next record, is matched without asking. Blank is 97. Between Minimum score and it, the record is suggested for a person to accept.',
          'Choose Save rule.',
        ],
      },
    ],
    terms: [
      { term: 'Exact / Very likely / Possible', meaning: 'How closely the names and identifiers match. How matches are scored explains the methods.' },
      { term: 'Auto-match score', meaning: 'The score from which a name in a file is matched to a record on its own. Values on a list are never matched on a score, only suggested.' },
    ],
  },
  {
    id: 'record-reviews',
    title: 'Record reviews',
    paths: ['/reconcile', '/reconcile/:runId'],
    summary: 'Compare records from a source against the golden records and review where they differ.',
    tasks: [{ title: 'Review a run', steps: ['Choose a run under Recent reviews.', 'Go through each difference: Keep source takes the source\'s value, Accept golden keeps the golden one.'] }],
  },
  {
    id: 'data-fabric',
    title: 'Data Fabric',
    paths: ['/data-fabric'],
    summary: 'How the client\'s entity types, the relationships between them, the sources behind their values and time fit together: first as the tables a conventional design would need, then as one 3D graph. It uses your As Of and Known dates.',
    tasks: [
      {
        title: 'See the model as tables',
        steps: [
          'Open the Table schema tab. The Entity relationship diagram draws a box for each entity type and a line for each relationship.',
          'Drag the diagram to move it, scroll or use + and − to zoom, and choose Fit to see it all. Relationships flow left to right, from the many side to the one side.',
          'Show opens on the busiest entity types; choose a group or all of them instead.',
          'Choose a box to hide every unrelated entity type and see only it and the types it relates to. Choose Clear selection, or click empty space, to bring the rest back.',
          'Choose a line to read what it says, such as "Many Position records belong to one Fund", and how a table design would store it.',
          'Below the diagram, Tables lists every table and its columns, How each relationship is stored lists the relationships, and The same question in SQL shows the query it takes to list everything linked to one record.',
        ],
      },
      {
        title: 'Explore the 3D graph',
        steps: [
          'Open the Data Fabric tab. Each shape is an entity type and each line a relationship type; size shows how many records the type holds.',
          'In the Relationships view each translucent sphere is a parent entity type with the types listed under it in its category, or the rest of that category, so a busy category reads as smaller groups. Colour and shape still follow the category.',
          'In the View box choose Relationships, Sources or Time: the types laid out by what they connect to, standing on the plane of the source behind most of their values, or at the height of the date their first link began.',
          'Under Show, untick Group labels to hide the names and counts above the spheres, or Names on entity types to hide the type names.',
          'Under Show, Show entity types opens on All entity types; choose the busiest entity types or one category and what it links to instead. Choosing an entity type on the graph shows only it and what it relates to; clear the selection to return to that filter.',
          'Drag to turn the graph, right-drag to move it, scroll to zoom. Choose Controls or Details to hide either side panel.',
          'Choose a type to hide every unrelated entity type and see only it and the types it relates to, with its sources, relationships and dates on the right. Choose Clear selection, or click empty space, to bring the rest back. The Open button goes to its records.',
          'Choose a line to see what the relationship says and how many links it holds over time.',
        ],
      },
      {
        title: 'See it on another date',
        steps: [
          'Drag the slider along the bottom, or choose Play, to step through the last eight quarters to your As Of date.',
          'Choose What changed to mark relationship types that began (green) or ended (amber) since the stop before.',
          'Set Known at the top to see the model as it was understood on that date.',
        ],
      },
      { title: 'See how a figure is worked out', steps: ['Right-click an entity type, a relationship, or any figure on either tab.'] },
    ],
    terms: [
      { term: 'Entity type', meaning: 'A kind of record, such as Fund, Position or Security. The graph draws the types, not the individual records.' },
      { term: 'Relationship type', meaning: 'A kind of link between two entity types, such as a position held in a fund.' },
      { term: 'Parent entity type', meaning: 'The entity type a type is listed under in its category in the catalog (its display parent), not a relationship between records. Each parent that has child types gets its own sphere in the graph.' },
      { term: 'Bridge table', meaning: 'A table of its own that a table design needs when a relationship can be many to many.' },
      { term: 'Sampled', meaning: 'Which source supplies an entity type is read from a sample of its busiest records, so shares are indicative, not exact.' },
    ],
    related: ['record', 'data-quality'],
  },
  {
    id: 'data-quality',
    title: 'Data quality',
    paths: ['/quality'],
    summary: 'How complete and correct the data is (the Dashboard tab: which rules fail, which values are missing or stale, and what changed), the rules that check it (the Rules tab), and what looks wrong in data no rule checks yet (the Patterns tab).',
    tasks: [
      {
        title: 'Work the exceptions',
        steps: [
          'On the Dashboard tab, open Exceptions, or choose a rule under Data quality by rule.',
          'For each failing record, correct the value, or mark it Not an issue with a reason.',
          'A corrected value is saved as an override until the source sends the right one.',
        ],
      },
      { title: 'Find missing values', steps: ['Open Availability. Each attribute shows how many records that require it have a value.'] },
      { title: 'See values saved elsewhere', steps: ['The page rereads its figures every two minutes while it is open, and when you come back to it, so a value saved on a record page or by the assistant shows up without a reload.'] },
      { title: 'Show only your records', steps: ['Turn on My Records beside View. Every figure then covers only the records you are accountable for. Turn it off to see all records.'] },
      {
        title: 'Resolve a source conflict',
        steps: [
          'Open Consensus, then open an attribute. Choose Entity under View to work record by record.',
          'A record of a child type, such as a covenant or an open item, shows the records above it under its name (its deal, or an issuer and period), each a link, then the fields that tell apart records with the same name under it, such as a due date. Search entities matches those too.',
          'Choose Resolve on a row to see the value each source holds.',
          'Under Keep, pick a source or Custom value, set Reason and Resolution note, then choose Keep this value.',
          'Keeping the golden value accepts the variance. Any other value is saved as a manual override.',
        ],
      },
      { title: 'Confirm a stale value', steps: ['Open Freshness, open an attribute and choose Mark received on the row.'] },
      {
        title: 'Decide the reviewer\'s suggestions',
        steps: [
          'A row with a suggestion from the Data quality reviewer carries a ✦ marker with how many are waiting. Choose Suggested beside Exceptions to list only those rows.',
          'The cards and rows show only suggestions for the records in view. Change Domain or turn off My Records to see those for other records.',
          'Open the row. On Availability the records are listed under each kind of suggestion: one value for one reason, such as Set to US Dollar with Why: SOFR-priced line, so USD. The heading shows the reason once and how many records it covers; the same value for another reason is a separate heading. Tick Select all on that heading, or tick records one by one, then choose Approve selected or Reject selected.',
          'Each suggestion also sits beside the record it would change: choose Approve or Reject, or Open in run to see it with the rest of the run.',
          'The Quality card counts the two kinds apart: value fixes for records failing a rule, and rule changes. Changes to rules are listed under Rule suggestions at the top of Quality.',
          'Your choices are kept on the run\'s review. When every change has one, choose Reviewer at the top of the page, then Finish review. Nothing changes until then.',
        ],
      },
      {
        title: 'Review values held at the gate',
        steps: [
          'A rule with Gate golden values on checks each source value before it can become golden. A value that fails is held, and the next source in order wins instead. The Quality card says how many values are held and from how many sources, and reads Attention while any are held.',
          'Open Quality and choose Gated beside Exceptions, Suggested and All. Each gating rule is listed under its entity type with Held, Source, Won instead and Change.',
          'Open a rule to see each held value beside the golden value that won instead.',
          'Choose Accept held value to save it as a manual value, with a reason; Keep golden to close the hold, with a reason; or Raise with source to mark it as taken up with the sender.',
          "A record's Sources panel marks a held value HELD and names the rule it fails.",
        ],
      },
      { title: 'Release an override', steps: ['Open Handoff, open an attribute and choose Clear override on a ready row, then Confirm clear.'] },
      { title: 'See what changed in a period', steps: ['Open Changes and set From. Comparing the prior date shows each value that moved.'] },
      {
        title: 'Ask the reviewer to look at what is failing',
        steps: [
          'Choose Reviewer at the top of the Dashboard tab. It shows how many reviews are waiting, and opens the reviewer in place of the cards\' results; choose it again, or any card, to go back.',
          'The first time, choose Set up the reviewer.',
          'Under Review plan, tick the groups it should decide. A group is one rule failing on one type of record, or one required attribute missing on a type; the ones worth most come first and are ticked for you. The line beside Ask the reviewer says how many records that covers and roughly what it costs.',
          'Say what it should look at, or leave the box empty, and choose Ask the reviewer.',
          'It decides each group once. A decision that covers many records shows on Availability as one heading over them, and on the records a rule fails as One decision for N records, with Approve all and Reject all. Show records opens the records that decision covers, each with its current and proposed value; Reject on one record leaves it out of Approve all.',
          'Choose Show reviews, then Review the proposals. Nothing changes until a person approves it.',
          'To have it work through every group rather than the ones ticked, choose Review everything under Full pass. It works out what is new since the reviewer last looked, says how many groups, records and runs that is and roughly what it costs, and starts only when you choose Start. The runs go on in the background; the Full pass line says how far they have got, and each run\'s proposals wait under Show reviews.',
          'A full pass leaves out records the reviewer has already seen as they are now, and groups in a review already open. Choose Look again at everything to send them all.',
          'Tick Review new failures automatically to have records that begin failing reviewed after each data quality scan.',
          'After an upgrade, choose Update the reviewer to publish its workflow again from the latest template.',
        ],
      },
      {
        title: 'See or change the rules',
        steps: [
          'Choose the Rules tab. It lists the shared rules and this client\'s own, grouped by the entity type each checks, with Name first, then Description, Code, Type, Attribute, Severity, Owner and Status. The top of the page counts how many are in force.',
          'Narrow it with the search box and the Type, Severity, Owner and Status lists. Owner can show only Shared, off here, or This client\'s copies whose Shared rule changed.',
          'Select a rule to open it. Choose + New Rule to add one.',
        ],
      },
      {
        title: 'Find what looks wrong where no rule checks',
        steps: [
          'Choose the Patterns tab. It lists what the latest data profile found in attributes no rule measures: values far outside the usual range, off the usual format, a value that belongs to another kind of record (such as a fixed-rate security with a floating spread), values missing where their kind has them, breaks of industry norms, big moves since the quarter before, and attributes something reads that nothing checks.',
          'Choose Profile the data to profile every attribute of every record type at the As Of and Known dates in the top bar. It runs in the background and the page reads it again when it finishes. The line at the top says which dates the list was profiled at.',
          'Pick a record type in the tree on the left, then an attribute, to narrow the list. Candidate rule is a rule that would catch what was found; the reviewer previews it before it suggests it.',
          'Choose Normal for this data on a finding, say why, and choose Save to set it aside. It comes back only if more records show it. Choose Marked normal to see those, and Open again to undo.',
          'The reviewer works open findings too: each is a group in its Review plan, and a full pass includes them.',
        ],
      },
    ],
    terms: [
      { term: 'Data pattern', meaning: 'Something the data profile found that looks wrong in values no rule checks yet. It is not a failure until a rule is filed for it.' },
      { term: 'Consensus', meaning: 'How much the sources agree about a value. Low consensus means sources disagree.' },
      { term: 'Stale', meaning: 'No source has sent a value newer than the rule allows.' },
      { term: 'Held at the gate', meaning: 'A source value a gating rule kept out of the golden record because it fails the rule. The next source won instead; when every source is held, the field is blank.' },
    ],
    related: ['resolve'],
  },
  {
    id: 'resolve',
    title: 'Resolve conflicts',
    paths: ['/resolve'],
    summary: 'Values where sources of the same rank disagree, so a person picks which value is golden.',
    tasks: [
      {
        title: 'Settle a conflict',
        steps: ['Choose a record under Records waiting.', 'Pick the value that should win, or Enter a value, and write a Resolution note.', 'The choice is a manual override. Clear the manual override to hand the value back to the sources.'],
      },
    ],
  },
  {
    id: 'value-lists',
    title: 'Value lists',
    paths: ['/lists', '/lists/:listCode'],
    summary: 'The standard values a field may take, such as currencies or sectors, the synonyms that map source spellings onto them, and the dated properties each value carries, such as a rating\'s Moody\'s rating factor.',
    tasks: [
      { title: 'Add a value or synonym', steps: ['Open the list.', 'Choose Add value for a new standard value, or add Synonyms to a value so a source\'s spelling (such as Sr. Sec.) maps onto it.'] },
      { title: 'Give a list\'s values a property', steps: ['Open the list and choose the Properties tab.', 'Fill in Code, Name, Type and Description, then choose Add property. A rating scale carries rating_factor, ordinal and ccc_bucket this way.'] },
      { title: 'Change a value\'s property from a date', steps: ['On the Properties tab, choose the cell under the property.', 'Set Value, From and Reason, then choose Save value. Calculations that read it, such as each security\'s rating factor and CCC flag, are worked out again.', 'Choose History on the value to see every dated version and when it was on file.'] },
    ],
  },
  {
    id: 'intersections',
    title: 'Composite entities',
    paths: ['/intersections', '/positions/:id'],
    summary: 'Records that exist only as a combination of others, such as a position (a fund holding a security).',
    tasks: [{ title: 'Find a composite record', steps: ['Search by either side, such as the fund or the security.'] }],
  },
  {
    id: 'load-data',
    title: 'Load data',
    paths: ['/imports', '/load'],
    summary: 'Turn a spreadsheet or file into records: map its columns to fields, check it, and load it.',
    tasks: [
      {
        title: 'Load a file',
        steps: [
          'Drop the file on the page or choose it.',
          'Under Map the file to records, the tree on the left lists each record type the file fills, in load order, with its parents above it. Pick one to see its map.',
          'The Columns tab shows each column beside the field it fills, under Identity, Links to other records and Fields. Use Change on any that is wrong, and open a row to see why it was placed there and its values.',
          'A column the match is unsure of shows "to decide". Choose Decide, then the suggested field, Choose a different field or Don\'t load this column, then Confirm choice.',
          'The Records tab shows the records of that type the file makes, one line each, with the values after clean up.',
          'Pick the as-of date to stamp on everything you load.',
          'Answer anything else under Needs your decision, such as a row that matches more than one record.',
          'Load. A confirmed column map is reused for the same columns next time.',
        ],
      },
      {
        title: 'Change a column the saved map places',
        steps: [
          'Use Change on the column and pick its field.',
          'The screen lists the columns placed differently from the saved map. Choose Update the saved map and say why, or This file only to leave the map as it is.',
          'Choose Save choice, then load. Open map shows the saved map on Import maps.',
        ],
      },
      { title: 'Undo a load', steps: ['Open the file under Files and choose Undo. The load is reverted.'] },
      {
        title: 'Check what a load closes because the file leaves it out',
        steps: [
          'Stage and check the file. Under Not in this file, open The records to see each record the map is complete for that the file leaves out, and what closing it changes.',
          'A record that is still held: choose Keep open, say why, and choose Keep open again. Close it after all puts it back.',
          'If a check held the closures, the rows in the file still load. To close the missing records too, type a Reason to close them anyway before you promote.',
          'After a promote, type a Reason to close them now and choose Close held records as of the date. Revert this batch takes the closures back with everything else.',
        ],
      },
    ],
    terms: [
      { term: 'Not in this file', meaning: 'Records the import map is complete for, under a fund or facility the file names, that the file leaves out. Closed as of the file\'s As Of when the batch is promoted.' },
      { term: 'Staged', meaning: 'Checked and held, not yet written to live records. Write straight to live records skips staging; the load can still be reverted.' }],
    tips: ['Keep very large files to a few thousand rows per load.'],
  },
  {
    id: 'import-maps',
    title: 'Import maps',
    paths: ['/maps'],
    summary: 'The saved maps files are read with: where each column goes, how list values are read, the files loaded with each map, and every version of it with who changed it and why. Financial extraction maps show how each borrower\'s financial files are read, from the page to the field. New fields lists wordings from files that match no field, for a reviewer to keep as an alias, make a new field, or set aside.',
    tasks: [
      {
        title: 'Change where a column goes',
        steps: [
          'Choose the map in the tree on the left. Load data has a link here, and a file that matches a saved map has Open map.',
          'On the Columns tab, pick where the column goes under Goes to, and how it is cleaned up under Clean up.',
          'Type why the map is changing and choose Save changes. Later loads read the new version; files already loaded are not changed.',
        ],
      },
      {
        title: 'Change how a value in a file is read',
        steps: ['Open the Values tab. Values in the latest file that match nothing are marked and listed first.', 'Pick the list value it means under Stored as, then say why and choose Save changes.'],
      },
      {
        title: 'Change a shared map',
        steps: ['A shared map is read by every client. Choose Make a copy for this client, then change the copy. Later files of this client read the copy.'],
      },
      {
        title: 'Undo a change to a map',
        steps: ['Open the History tab. Each version says who changed it, why and which columns.', 'Choose Restore this version on the one to go back to, say why, and choose Restore. It is written back as a new version; nothing is removed.'],
      },
      {
        title: 'See which files were read with an earlier version',
        steps: ['Open the Files tab. A file read with an earlier version is marked earlier. Choose the file name to open it on Load data.'],
      },
      {
        title: 'Make a load close records its file leaves out',
        steps: [
          'Choose the map, then the Completeness tab. A shared map needs Make a copy for this client first.',
          'For the record type, pick Each FUND in the file (or the parent the file is complete for) under A file is complete for. When a record is left out says what closing it changes.',
          'Set the limits under Hold the closures for a person when, type why the map is changing, and choose Save.',
          'Later loads list what they close under Not in this file on Load data. Latest loads on this tab counts what each load closed, kept open or held.',
        ],
      },      {
        title: 'See how a borrower\'s financial file is read',
        steps: [
          'Under Financial extraction maps in the tree, open the borrower and choose the map. A borrower\'s package or data workbook gets one when it is first read, and the next file of the same layout is read with it.',
          'On the Extraction tab, choose the Statement, then a figure: its page, table, column, line and field are shown in a row, and the file beside it boxes where the figure is printed.',
        ],
      },
      {
        title: 'Send a line of a borrower\'s file to another field, or leave it out',
        steps: [
          'Open the Lines tab. Lines with no field are listed first.',
          'Under Goes to, pick the field, or Left out on purpose. Tick Flip to reverse the line\'s sign.',
          'Type why the map is changing and choose Save changes. The next file of this layout is read the new way; files already loaded keep their figures.',
        ],
      },
      {
        title: 'Skip a table, rescale it, or change how a column is read',
        steps: ['Open the Periods tab. Under Tables, untick a table to skip it, or pick its Statement or Scale. Under Columns, pick the Basis or what it is Used as.', 'Type why and choose Save changes.'],
      },
      {
        title: 'Decide a new field from a file',
        steps: [
          'Under New fields in the tree, open the record type and choose the wording. A column or line that matched no field shows here, open ones first, with the field it looks like.',
          'On the Match tab, read the Suggestion and the Closest fields. Choose Check again to run the duplicate check again.',
          'Under Decision, choose what This wording is: Alias of a field, New field, Worked out, This file only or Ignore always. Pick the Field, or give the new field its Code, Name and Type. If the check says it is the same as a field, say How it differs.',
          'Leave Scope on This client, or choose Shared (platform staff only), and choose Save decision.',
        ],
      },
      {
        title: 'Undo a new field decision, fill it from past files, or share it',
        steps: [
          'Choose the wording under New fields. On the Match tab, under Decision, choose Undo to reopen it; the alias it added stops but stays on record.',
          'Choose Fill from past files to load the files listed on the Files tab again with only this field, each at its own As Of.',
          'Platform staff can choose Make shared to move a client\'s field and alias into the shared catalog.',
        ],
      },
    ],
    terms: [
      { term: 'Core column', meaning: 'A column a file must have for the map to be used.' },
      { term: 'Extraction map', meaning: 'How a borrower\'s financial file of one layout is read: which tables are statements, each column\'s period and basis, and the field each line goes to, with a person\'s overrides.' },
      { term: 'Version', meaning: 'Each change to where a column goes, how it is cleaned up or how its values are read. A version with no person was saved by a load on its own.' },
      { term: 'This file only', meaning: 'A load whose column choices were kept off the saved map.' },
    ],
    related: ['load-data'],
  },
  {
    id: 'documents',
    title: 'Documents',
    paths: ['/documents'],
    summary: 'Agreements, statements and reports read into their sections, tagged to the records they are about. Library browses them by type, record, date or name; Ask answers a question across them with the passages it rests on; Compare sets analyzed agreements side by side.',
    tasks: [
      {
        title: 'Find a document',
        steps: ['Open the Library tab.', 'Under Group by, choose Type, Record, Date or Name. The tree on the left lists the groups with how many documents each holds.', 'Choose a group to list its documents, newest first, or type in Find a document or group to narrow the tree.', 'Choose a document to see what it is, the records it is about and its sections. Open document opens it in full.'],
      },
      {
        title: 'Narrow the list',
        steps: ['Above the table, choose All, Ready, Waiting or Could not be read.', 'Where the documents carry tags, choose one under Tagged.', 'Documents added after the Known date in the top bar, or dated after its As Of date, are left out; the line under the tabs says how many.'],
      },
      {
        title: 'Add a document',
        steps: ['Choose Add a document in the ribbon.', 'Choose the file and its Document type. Title, date and tags are optional; the title is taken from the document when left blank.', 'Under Records it is about, search for each record and choose what it is to the document.', 'Choose Add document. It is read, tagged and made searchable in the background; its status shows Waiting until it is ready.'],
      },
      {
        title: 'Ask the documents a question',
        steps: ['Open the Ask tab, or choose Ask beside a document or Ask about these above a group.', 'Under Asking across, choose all documents, a document type or a record.', 'Type the question and press Enter. Answer with sources gives a short answer and the numbered passages it rests on; Passages only gives the passages without a summary.', 'Each source shows the document, section and page, quoted in the document\'s own words. Choose Open at page to open the document at that spot.', 'To search only some kinds of passage, choose Narrow by tag and pick the tags.'],
      },
      {
        title: 'Ask one document a question',
        steps: ['Open the document and stay on Sections and passages.', 'Type the question in the search box and choose Ask. Typing alone only narrows the section list by name.', 'Your question shows in a bubble, with the answer in a card under it and the sections it rests on as numbered Sources. The same numbers mark those sections in the Sections list.', 'Choose Show in the document under a source to read it in place, or Back to the passages to leave the answer. Clear empties the question.'],
      },
      {
        title: 'Read a document again or delete it',
        steps: ['Choose the document in the tree.', 'At the foot of its card, choose Read again to read the file again, or Delete to remove it with its sections and passages.'],
      },
      {
        title: 'Compare agreements across deals',
        steps: [
          'Open the Compare tab.',
          'Under Documents to compare, tick up to 12 analyzed documents, or type in Find a document or family to narrow the list. A family has one box: it is shown as its agreement in force at the As Of date. Documents of one type are compared at a time; Clear unticks them all.',
          'The Comparison shows a column per deal: the Summary rows first (score, house score, downside and net variance, leakage, caps), then each criterion by pillar, then each field by domain, with the Spread (low / mid / high) of each figure.',
          'Under Rows, choose All, Criteria, Fields or Only differences. Rows that differ across the deals have an amber edge; a Material drift badge marks a deal short of the house on a criterion.',
          'Right-click a value for the words it was read from, or a score for how it is worked out. Choose a deal\'s title to open its document.',
        ],
      },
    ],
    terms: [
      { term: 'Passage', meaning: 'A piece of a document\'s text that search reads; each sits under one heading.' },
      { term: 'Date', meaning: 'The date written on the document, given when it was added; a document with none is filed under the day it was added.' },
      { term: 'Source', meaning: 'A passage an answer rests on, numbered, in the document\'s own words. The answer above it is a summary and is not quoted from the document.' },
    ],
    related: ['document'],
  },
  {
    id: 'reports',
    title: 'Reports',
    paths: ['/reports'],
    summary: 'Report templates, each belonging to a type of record, previewed for one record exactly as the PDF prints, checked, and run to keep the PDF.',
    tasks: [
      {
        title: 'Preview a report for a record',
        steps: ['Choose the report in the tree on the left.', 'Choose the record under Record (type in the search box to narrow the list).', 'The Preview tab shows the report laid out as it prints, at the As Of and Knowledge dates in the top bar.'],
      },
      {
        title: 'See where a figure comes from',
        steps: ['Right-click the figure on the page.', 'A figure read from a record opens its sources: the record, the attribute, the winning source and when it was known.', 'A figure worked out from others opens how it is worked out and the figures behind it; choose one to open its sources.'],
      },
      {
        title: 'Check the report ties out',
        steps: ['Open the Checks tab. Each check says whether it ties, and Problems lists any query or formula that could not be worked out.'],
      },
      {
        title: 'Run a report and keep the PDF',
        steps: [
          'Open the Runs tab and choose Run and keep the PDF (for a deck, Run and keep the PowerPoint and PDF; for a workbook, Run and keep the Excel and PDF).',
          'The run is kept with the template version and the exact dates it read at. Choose PDF, PowerPoint or Excel on its row to download the file.',
          "A deck's PowerPoint has editable text and native, editable charts with their data. Its text is in the fonts the theme names; Carlito and Arimo are written as Calibri and Arial, so the file opens in any PowerPoint with the same line breaks.",
        ],
      },
      {
        title: 'Change a formula (report designers)',
        steps: [
          'On the Preview tab, click the figure. Its formula opens above the page, and the figures it is worked out from are marked.',
          'Edit the formula and choose Preview change to see the report with it.',
          'In the bar that appears above the page, choose Save draft to keep the change without affecting runs, or Publish to make it the version new runs use. Discard changes drops it.',
          'The Data tab shows the whole definition; designers can edit it there and choose Preview this definition.',
        ],
      },
      {
        title: 'Lay out a report in the designer (report designers)',
        steps: [
          'Open the Design tab. On the left, Outline lists the template and its blocks; the page in the middle is the report as it prints; the selected block\'s properties are on the right.',
          'To add a block, drag it from Insert onto the page or into the Outline, or click it to add it after the selected block. Choose from Heading, Text, Figure cards, Table, Statement, Column chart, Bar chart, Line chart, Waterfall, Check, Only when…, For each row… and Page break.',
          'To move a block, drag its row in the Outline, or select it and use ↑ and ↓. Drop it on "Shown when it holds" or "For each row" to put it inside one of those blocks. Duplicate and Delete are beside the block\'s name.',
          'Choose Undo or Redo above the page to step back and forward. Then use Save draft or Publish in the bar above the tabs.',
        ],
      },
      {
        title: 'Drag fields into a report (report designers)',
        steps: [
          'On the Design tab, choose Fields on the left. In this report lists the fields the template\'s queries read, its named formulas, its parameters and the run\'s own values. From the entity tree walks the relationships from the template\'s record type, such as Fund, then Positions, then Security, then Issuer.',
          'Drag a field onto a block on the page. A table gets a column, a chart a series, figure cards a card, and a heading or text gets the field as {{ formula }}. Dropped between blocks, a field becomes a figure card.',
          'Drag a field onto a formula, a text, or a list such as Columns or Series, or click into a formula first and then click the field.',
          'A field from the entity tree that no query reads yet is added to a query with that path, or to a new one, and the note above the page names the query.',
        ],
      },
      {
        title: 'Build a formula with the expression builder',
        steps: [
          'Choose ƒx beside any formula, or Insert a worked-out figure… under a text.',
          'Click fields and functions to put them at the cursor, or use the operator buttons. Search narrows both lists.',
          'The builder says whether the formula reads as you type. Choose Try it for this record to see the figure it works out to for the previewed record.',
          'Choose a format if offered, then Use this formula.',
        ],
      },
      {
        title: 'Build a table',
        steps: [
          'Select the table. On Columns, drag a field onto the list to add a column, drag a column\'s ⋮⋮ handle to reorder, and drag the dividers in the width strip to size the columns. Fit the columns to the page width spreads them across the margins.',
          'Each column has a Header, a Value in each row, a Format, Align, Width (pt) and what it shows In subtotals and the total.',
          'On Rows, choose Rows of, Only rows where, Sort by, the most rows to show, what to print when there are no rows, and whether to leave out empty columns.',
          'On Groups and totals, tick Group the rows to set Group by, the group order and Subtotal rows, and tick Print a total row.',
        ],
      },
      {
        title: 'Build a chart',
        steps: [
          'Select the chart and choose Column, Bar, Line or Waterfall at the top.',
          'On Categories, choose Rows of and the Category of each row, how categories are ordered, and Keep the largest to draw the rest as one category.',
          'On Series, drag a field onto the list to add a series, and set each one\'s Label, Value over a category\'s rows, Format and Colour. With several series, choose Side by side or Stacked.',
          'A waterfall has Steps instead: each a Label and a Figure that draws from zero (a start or a total) or as a change from the running total.',
          'On Look, choose whether each figure is printed on its mark, the Axis format and the Height (pt).',
        ],
      },
      {
        title: 'Set the fonts, styles, colours and page',
        steps: [
          'In the Outline, choose Page and theme (Slides and theme in a deck).',
          'On Fonts and styles, choose the Font for the whole report, then set any style\'s Font, Weight, Size, Line height and Colour. Reset returns a style to the house theme.',
          'On Colours, set the theme\'s colours and the chart series colours. On Size, choose the Page size and the margins in points, or for a deck the Slide size.',
          'Header and footer (Footer in a deck), Named formulas and Checks are the other entries under Template in the Outline.',
        ],
      },
      {
        title: 'Make a new template',
        steps: [
          'Under the template tree, choose New template.',
          'Under Start from, choose Blank document, Blank deck, Blank workbook, or a copy of a shipped example (Copy of Report to investors, Copy of Fund backing book, Copy of Company tear sheet, Copy of Investment Committee deck).',
          'Give it a Name; the Code fills in from it. Choose who it is For each (a copy of an example keeps its own record type), then choose Make the template.',
          'The template opens on the Design tab. It belongs to your client; runs use it as soon as it is made, and each Publish after that makes a new version.',
        ],
      },
      {
        title: 'Lay out a workbook (report designers)',
        steps: [
          'In a workbook, Insert offers Sheet, then the blocks a sheet can hold: Heading, Text, Figure cards, Table, Statement, Column chart, Bar chart, Line chart, Check, Only when… and For each row…. Charts are written as native Excel charts; waterfalls are not offered on a sheet.',
          'To put a chart in the space beside a short block such as a Statement, select the chart, open Look and tick Beside the block above.',
          'Drag a block onto a sheet in the Outline or onto its page; it goes down the sheet in order with a blank row between. Put a sheet inside For each row… for one sheet per row, named from a field such as {{ entity_name }}.',
          "Select a sheet to set its Sheet name, whether the first table's header stays in view when scrolling, and its Tab colour.",
          "A table's totals and its columns worked out from other columns of the row (such as Fair value less Cost) are written as Excel formulas over the sheet's cells, each with the figure the report worked out, so the file opens with numbers and recalculates in Excel to the same figures.",
          'Under Workbook and theme, Write figures read from records as =TAP formulas is ticked for a new workbook, so the Tapestrai add-in keeps it up to date. Cards, statement lines and charts worked out from figures on any sheet are written as formulas over those cells, so they follow.',
          'A live workbook has a Live settings sheet. Change As of or Known there and refresh in the add-in to read every figure at another date; a blank Known reads what Tapestrai knows now. Rows and text stay as the report ran; a new quarter or position needs a new run.',
          "To run any workbook template in Excel, open the Tapestrai add-in. Under Report, pick the report (the list is grouped by the entity type each report is for), search for the Record, set As of and Known (today and what Tapestrai knows now unless you change them) and click Run for it. A workbook with no report gets the report's sheets; a workbook that already holds the same report has its sheets replaced (click Run twice to confirm; your own sheets stay); a workbook holding another report opens the run as a new workbook.",
          'A workbook that follows its record (such as the Company tear sheet) has Record on Live settings. Type another record\'s name or code there and every figure, table and chart reads that record; tables keep room for more rows and leave the rest blank. A table with groups or its own filter keeps the run\'s records and says so under it.',
        ],
      },
      {
        title: 'Lay out a deck (report designers)',
        steps: [
          'In a deck, Insert offers Slide, Title slide and Section slide, then the blocks. Drag a slide into the Outline, or click it to add it after the selected slide.',
          'Drag a block onto a slide to put it in a new frame where you drop it, or click it to add it to the selected slide. Drop a field on a frame to add it to what the frame holds, or on the slide for a figure card.',
          'Select a frame on the slide, then drag it to move it or drag a handle on its edge to size it. Positions snap to 4 pt, and the slide label shows the frame\'s place and size while you drag.',
          'The frame\'s properties set Left, Top, Width and Height exactly, and When it does not fit: shrink the text (never below 9 pt), continue a table onto another slide titled (continued), or count it on the Checks tab. Send back and Bring forward change which frame draws on top.',
          'Select a slide to set its Title and Layout: Content, Title, Section or Blank. Put slides inside For each row… to repeat them for every row of a query, such as three slides for every deal.',
        ],
      },
    ],
    terms: [
      { term: 'Template', meaning: 'The definition of a report: the record type it belongs to, what it reads, what it works out and how it prints. Templates are data, so changing one needs no code.' },
      { term: 'Draft', meaning: 'A designer\'s saved, unpublished change to a template. Previews can show it; runs always use the published version.' },
      { term: 'Run', meaning: 'One report printed for one record and kept: its PDF, every figure it printed, the template version and the dates it read at.' },
      { term: 'Check', meaning: 'A tie-out the template defines, such as assets less liabilities equal net assets. It ties when the difference is within its tolerance.' },
      { term: 'Block', meaning: 'One piece of a report in the Outline: a heading, text, figure cards, a table, a statement, a chart, a check, a page break, or an "Only when" or "For each row" block that holds others.' },
      { term: 'Field', meaning: 'A value a formula can name: a field a query reads (statement.NAV), a named formula, a parameter, or a value of the run such as AS_OF. In text it is written {{ formula | format }}.' },
      { term: 'Report font', meaning: 'Inter, Source Serif 4, IBM Plex Mono, Carlito or Arimo. They ship with the app, so the preview and every file are measured and drawn with the same font files. Carlito has exactly the widths of Calibri and Arimo of Arial, so a deck in them breaks its lines the same way in PowerPoint.' },
      { term: 'Deck', meaning: 'A template laid out as slides rather than flowing pages. Each slide has a layout (Content, Title, Section or Blank) and frames, each a block at an exact place. Runs keep it as PowerPoint and PDF.' },
      { term: 'Workbook', meaning: "A template written as an Excel file of sheets, each a sheet's blocks placed down it, with live Excel formulas for totals. Runs keep it as Excel and as a PDF of its sheets." },
      { term: 'Frame', meaning: "A box at an exact position on a slide, in points from the top left, holding one block: text, figure cards, a table, a statement, a chart or a check." },
    ],
    tips: [
      'A record\'s own page lists the reports for its type on its Reports tab, beside its dashboards and narratives.',
      'The page in the Design tab is laid out on the server after each change, so what you see is what prints. Right-click still opens a figure\'s sources there.',
      'Sizes are in points (72 to the inch). No text style goes below 9 pt.',
    ],
    related: ['document'],
  },
  {
    id: 'document',
    title: 'A document',
    paths: ['/documents/:id'],
    summary: 'One document: its headings and text, and which records it is about. A type with a framework (credit agreements) is also read into canonical fields and scored: Scorecard, Terms, Versions, and Negotiation for what would strengthen it.',
    tasks: [
      { title: 'Read a section', steps: ['Open Sections and passages and choose a heading to show its passages.'] },
      { title: 'Link it to a record', steps: ['Open Details and add the record it is about under its records, then Save.'] },
      {
        title: 'Analyze an agreement',
        steps: [
          'Open the Scorecard tab and choose Analyze (Analyze again once it has a reading). The document must have finished being read; the reading runs in the background and the tab updates when it is done.',
          'The strip gives the score after hard caps out of 100, the raw score and any binding cap, the house score, net and downside variance with its band, material drifts, and day-one leakage in turns of EBITDA with where EBITDA came from.',
          'Pillars, Criteria and Day-one leakage break it down. Right-click a criterion\'s tier for the tests that decided it, or any figure for how it is worked out.',
        ],
      },
      {
        title: 'Check what the agreement says',
        steps: [
          'Open the Terms tab. Choose a domain under Domain, or All.',
          'Each field shows its Value, Status, Where it was read (choose it to open the passage) and whether the quote was Verified word for word. From names the amendment that set a value.',
          'Right-click a value for the document\'s own words, the page, the note and the defined terms behind it.',
        ],
      },
      {
        title: 'Correct a field',
        steps: [
          'On Terms, choose Correct on the field\'s row.',
          'Set its Status, its Value and a Note, then Save correction. The reading\'s answer is kept, superseded, and yours is used from now on, also after the document is analyzed again.',
          'A value set by another document of the family says so; correct it on that document.',
        ],
      },
      {
        title: 'Track amendments and drafts',
        steps: [
          'Open the Versions tab. To start a family, give it a Family name and Effective date and choose Start a family; to join one, choose the Family, Role, Label and Effective date and choose Join the family.',
          'In a family, choose Add a document to add an amendment, side letter, draft or term sheet with its Role and Effective date, then Add to the family. Edit or Remove a member on its row.',
          'Score drift shows the score of the agreement in force after each member, and of each draft on its own, with the criteria that moved; Readings of this document shows how each reading of this document scored.',
          'Under Differences, choose Before and After to class every field and criterion as Exact match, Favorable variance, Minor deviation or Material drift. Show matches lists the fields that did not change too.',
        ],
      },
      {
        title: 'Strengthen the agreement',
        steps: [
          'Open the Negotiation tab. The strip gives the Score now and what it would be If every change to the house is made, with the downside variance and caps left then.',
          'Recommended changes lists each change that lifts a criterion, best first: the field changes, the score after, caps lifted, and Reaches house or Clears drift. These come from the rubric, not a model. Choose one.',
          'This agreement now shows its own words for the criterion. Precedents shows where the stronger term has been used: Your deal (choose Open the deal), Your model clause, or Public filing (choose Open the source), with the tier it would reach here.',
          'Under Drafted language, choose Draft language. A model drafts the language from the agreement\'s clauses and the best precedents, then it is read back and scored: Reaches <tier> means it earns the tier; Reads as means it does not. Copy takes the text. A draft is a starting point for counsel, not the agreement\'s words.',
        ],
      },
    ],
    terms: [
      { term: 'Score', meaning: 'The rubric\'s points out of 100, held under every hard cap that applies. The raw score is before the caps.' },
      { term: 'Downside variance', meaning: 'The points the agreement is short of the house playbook, adding only the shortfalls, read against the playbook\'s bands.' },
      { term: 'Material drift', meaning: 'A criterion short of the house by at least the playbook\'s material share of its points, or a figure that moved against the lender by at least its material change.' },
      { term: 'Day-one leakage', meaning: 'Free-and-clear debt, unrestricted subsidiary capacity and day-one restricted payments over EBITDA.' },
      { term: 'Agreement in force', meaning: 'The last original or amended and restated agreement in force at the As Of date, with every later amendment laid over it.' },
    ],
    related: ['documents', 'admin-document-templates'],
  },
  {
    id: 'assistant',
    title: 'Assistant',
    paths: ['/assistant', '/chat'],
    summary: 'Your conversations with the assistant and what it can reach.',
    tasks: [{ title: 'Pick up an old conversation', steps: ['Choose it in the history. It reopens with its messages.'] }, { title: 'Use the assistant on its own', steps: ['Open /chat. The assistant fills the screen, on a phone or in the iOS app. Right-click or long-press a value in an answer to open its sources.'] }, { title: 'See what the assistant did', steps: ['While it works, a line shows what it is doing now: what it is thinking about (in italics) or a step it is taking, such as Searching entities or Reading surface, with the time so far.', 'Choose Show all … steps to see every step so far, and Latest only to go back.', 'Once it answers, choose Worked for … above the reply to open those lines again. A step marked waiting for your confirmation is a change it held for you to confirm below the reply.'] }],
  },
  {
    id: 'workflows',
    title: 'Workflows',
    paths: ['/workflows'],
    summary: 'Multi-step automations: an agent proposes, a person approves, a fixed step applies. Inbox holds what waits on you, Runs every run, Workflows the workflows set up, and Templates starts a new one.',
    tasks: [
      { title: 'Start a run', steps: ['Open the Workflows tab.', 'Choose Start run on the row of the workflow and answer what it asks.'] },
      { title: 'Approve a review', steps: ['Open the Inbox tab, or the review from Tasks.', 'Choose Review on its row. Read what the agent proposes and why, then approve or reject it. Approved changes are signed with your name.', 'Choose Everyone to see reviews waiting on other people.'] },
      { title: 'Find a run', steps: ['Open the Runs tab.', 'Type in the search box, or choose Running, Waiting, Failed or Finished to narrow the list. Each column also has its own filter.', 'Choose a row to open the run.'] },
      { title: 'Build a workflow', steps: ['Choose New workflow on the Workflows tab, or open the Templates tab.', 'Choose a template. It opens as a draft.', 'Publish this version when it is ready. Drafts never run.'] },
      { title: 'Bring in a workflow from another environment', steps: ['Open the Templates tab and choose Import from file.', 'Pick the exported file. It opens here as a new, unpublished workflow.'] },
      { title: 'Change where review notices go', steps: ['On the Inbox tab, choose the Notices button.', 'Tick email or paste a Slack incoming webhook, then Save.'] },
    ],
    terms: [
      { term: 'Agent step', meaning: 'A model reads with the tools the step lists and proposes changes. It cannot change data itself.' },
      { term: 'Human step', meaning: 'The run stops until a person approves, answers a form or works through a screen.' },
      { term: 'Newer draft', meaning: 'A later version is saved but not published; runs still use the published version.' },
    ],
    related: ['workflow-run'],
  },
  {
    id: 'workflow-run',
    title: 'A workflow run',
    paths: ['/workflows/runs', '/workflows/runs/:id'],
    summary: 'What one run did step by step, and the decisions it needs from people, in order.',
    tasks: [
      { title: 'Decide the open step', steps: ['The checklist numbers every decision. The open one is highlighted with its screen beside it.', 'Decide it; the run carries on.'] },
      {
        title: 'See where a held report\'s figures were read',
        steps: [
          'The report fills the left side, every page in one window. Scroll it, or pick a number in Page to jump there.',
          'Each value the reader took is outlined on the page. Choose one to open its statement on the right with the line it went to marked.',
          'On the right, choose a figure to box the cells it was read from; a figure that adds up several lines boxes each one. Each line under From the report shows its page, and choosing it boxes that line.',
          'Show the table shows the rows as they were read instead of the page.',
        ],
      },
      {
        title: 'Accept a close match on a held report',
        steps: [
          'Under Close matches, each wording not on file shows the closest fund, position or list value and how close it is.',
          'Choose Accept to store the wording as an alias of that record or a synonym of that value. The report is read again and matches it exactly, now and next quarter.',
          'Leave a suggestion that is wrong; a schedule row you do not accept loads as a new position when you load the report.',
        ],
      },
    ],
  },
  {
    id: 'workflow-design',
    title: 'Designing a workflow',
    paths: ['/workflows/:id', '/workflows/analytics'],
    summary: 'The steps of one workflow and how its runs have gone.',
    tasks: [
      { title: 'Change a step', steps: ['Choose the step on the canvas and edit it.', 'Publish this version. Runs already started keep the version they began with.'] },
      {
        title: 'Ask someone outside the firm for documents',
        steps: [
          'Add an Ask for information step and give it a field of type file.',
          'Tick Send it to someone outside the firm and enter Their email.',
          'Tick Sign-in required. The link then opens only after they type a code emailed to that address, and their uploads are filed as documents.',
        ],
      },
    ],
  },
  {
    id: 'profile',
    title: 'Profile',
    paths: ['/profile'],
    summary: 'Your account, sign-in security and how the assistant talks to you.',
    tasks: [{ title: 'Change how the assistant answers', steps: ['Set its voice and add standing instructions. They apply to every conversation.'] }],
  },
  {
    id: 'surface',
    title: 'A surface',
    paths: ['/s/:surface', '/experiences/:code/:id'],
    summary: 'A page built for one kind of work. Pick the item in its tree or list and the view in its tabs.',
    tasks: [{ title: 'Understand a tab', steps: ['Each tab\'s purpose and how to read it are under On this page in this guide.', 'Right-click a value to see its sources.'] }],
  },
  // Admin
  {
    id: 'admin-entities',
    title: 'Entity management',
    paths: ['/admin/entities', '/admin/entities/:domainCode'],
    summary: 'The kinds of record the platform holds, their fields and how they relate.',
    tasks: [
      {
        title: 'See how the types connect',
        steps: [
          'Open Entity Management. Table schema draws the types as tables and relationships; Data Fabric shows the same types as a 3D graph.',
          'Pick Relationships, Sources or Time to change what the 3D graph shows, and drag the time slider to read another date. The Entity types tab goes back to the list.',
        ],
      },
      { title: 'Add a field to a type', steps: ['Open the type.', 'Add the attribute, give it a data type and say whether it is required.'] },
      {
        title: 'Merge a duplicate field into another',
        steps: [
          'Open the type. On the Attributes tab, choose Merge on the client\'s own field that should stop being a field. A shared field cannot be merged away; merge the client\'s field into it instead.',
          'Under Keep, choose the field to keep: a shared field or another of this client\'s fields, on the same type and holding the same kind of value.',
          'Read what moves and anything that stops the merge, such as a calculation or compliance rule naming the field, or a staged load.',
          'Choose whose value stands where both fields hold one for the same dates, say why if you like, and choose Merge fields. Values keep their As Of dates and are known from now; reports as Known before the merge read both fields as they were. The field\'s words become this client\'s aliases of the kept field, and saved maps send its column to the kept field.',
        ],
      },
      {
        title: 'Rename a type for one client',
        steps: [
          'Work in the client, open the type and choose Edit.',
          'Type the client\'s name in "<client> calls it" and choose Save Changes. Only that client sees it; leave it blank to use the catalog name.',
          'Domain Name is the shared catalog name every client sees. Only a platform admin who is not working in a client can change it.',
        ],
      },
    ],
  },
  {
    id: 'admin-sources',
    title: 'Data sources',
    paths: ['/admin/sources'],
    summary: 'The systems that send data, and how they rank against each other when they disagree.',
    tasks: [{ title: 'Change which source wins', steps: ['Change the source\'s rank. The highest-ranked active value becomes the golden value.'] }],
  },
  {
    id: 'admin-attributes',
    title: 'Attributes',
    paths: ['/admin/attributes'],
    summary: 'Every field across every record type, with its data type, list and calculation.',
    tasks: [{ title: 'Make a calculated field', steps: ['Open the attribute and give it an expression. Its value is then worked out, and right-click shows how.'] }],
  },
  {
    id: 'admin-templates',
    title: 'Templates',
    paths: ['/admin/templates', '/admin/templates/:templateId/precedence', '/admin/templates/studio'],
    summary: 'Which fields each kind of record shows and requires, and in what order. Statement Studio lays out financial statements.',
    tasks: [{ title: 'Require a field', steps: ['Open the template and mark the field required. Records without it then fail data quality.'] }],
  },
  {
    id: 'admin-dq-rules',
    title: 'DQ rules',
    paths: ['/admin/dq-rules', '/admin/dq-rules/new', '/admin/dq-rules/:ruleCode'],
    summary: 'The checks data quality runs: required, in range, fresh, consistent with another field.',
    tasks: [{ title: 'Add a rule', steps: ['Choose + New Rule, say which records it applies to and what must be true.', 'Its exceptions appear on Data quality.'] }],
  },
  {
    id: 'views',
    title: 'Views',
    paths: ['/views'],
    summary: 'One place to build the three ways records are narrowed and shown: Views (saved tables of one entity type), Population filters (saved conditions that select records) and Scope filters (view scopes: certified populations that narrow everyone\'s lists by default). Choose the tab at the top. Only the entity types your client uses are offered.',
    tasks: [
      {
        title: 'Make a view',
        steps: [
          'The tree lists each entity type that has saved views, with its views under it. Choose a view to open it, or its pencil icon to edit it. To design a new view, choose an entity in the tree, then choose + New view at the top of the tree. Type the view name at the top of the editor.',
          'On the Columns tab, find a field in Add fields: search or expand Position or a related record, then click the field to add it as a column. Click an added field to select it.',
          'In Column settings on the right, set Column header, Section heading, Source and Pin; use Remove column to take it out. Drag the grip to reorder columns.',
          'On the Grouping and order tab, use + Add ordering under Order rows by, + Add grouping under Group rows by, and choose the Table type and Population filter it opens with.',
          'On the Filters tab, add the fields shown in the tree beside the grid with + Add field. Choose the population filter it Opens with.',
          'On the KPI cards tab choose + KPI card and set Label, Field, Total, Format, Weighted by and Count only rows where.',
          'On the Row detail tab choose + Detail section, give it a Title and a Kind, and set its Applies to rows where conditions.',
          'Choose Copy to duplicate the view as a new unsaved view, or Delete to remove a saved view. Choose Preview grid to see the unsaved view, then Save view. Cancel returns without saving.',
        ],
      },
      {
        title: 'Shape columns, rows and detail by record type',
        steps: [
          'On Tools, Views, open a view and choose Edit. On the Columns tab select a column and use Shown in: choose Core for always shown, or Only when… and add its Condition. Type a Column set to group related conditional columns; with it left blank the set is named from the first condition value.',
          'On the Filters tab, add fields under Filter tree with + Add field. Above the grid, choose Filters to expand or collapse the filter panel; it starts collapsed to give the view more space. Beneath the Filters heading in the same panel, the Filter dropdown chooses the saved population filter the view uses, or No filter. The tree below lists each field\'s distinct values and row counts over the rows left by the other filter fields. Expand or collapse a field, search its values, or tick a subset. When every value is selected, the field action says Clear Values and deselects them all; once any is deselected it says All Values and resets them all to selected. Clear all resets every field. The visible records narrow as you filter, and the Applicable column set then shows only conditional columns whose conditions match those rows.',
          'Choose a named column set or All columns above the grid to override Applicable.',
          'Above the grid, choose Rows per page to set how many grid rows show on a page; it starts at 100 and remembers your choice in this browser, and All shows every loaded row. The controls at the bottom of the grid move between pages and show the page number and row range.',
          'For a records view grouped by a column such as Fund, open Grouping and order and use + Add grouping under Group rows by, up to four columns. Each group name spans its full group row, while the grouped columns still show their values on the record rows; tick Hide grouped columns above the grid to hide those columns and make room for the others. The records stay separate expandable rows inside their group nodes, and all groups open.',
          'On the Columns tab, tick a column under Filter tree to list its values in the tree.',
          'On the KPI cards tab choose + KPI card, or use + KPI card from this column in Column settings. Above the grid each card answers right-click with how it is worked out; cards aggregate every row the view returns for its population filter, across all pages, not only the filtered or visible rows.',
          'In Column settings, use Highlights to add a + Highlight rule for the selected column, choosing its Tone, Badge and conditions. Other highlights on removed columns are listed under Other highlights.',
          'On the Row detail tab choose + Detail section, give it a Title and a Kind: Dashboard (chosen by the row\'s values), fields of the row, a before/after comparison, related records through a view lookup, or other records sharing a field. Add Applies to rows where conditions so each record type opens its own sections.',
          'For a Dashboard section, enter its Dashboard family (such as POSITION_DETAIL) or an exact Or dashboard code, and optionally choose a Subject record through a view lookup; blank uses the row\'s own record. A dashboard in the family qualifies from the subject record\'s facts at your As Of and Known dates; the lowest priority wins, with an unconditional dashboard as the fallback. Only the expanded row\'s dashboard is loaded.',
        ],
      },
      {
        title: 'Group records and total them',
        steps: [
          'Choose an entity in the tree, then New view at the top of the tree, or Edit on a view. On the Whole view or Grouping and order tab, set Table type to Summary.',
          'On the Columns tab select a column and set Summarize to Group by, or a total such as Sum, Average, Weighted average, Minimum, Maximum, Count or Distinct count. The totals offered depend on what the attribute holds.',
          'Rows group by the Group by columns, first to last. Use + another total in Column settings to total one attribute a second way.',
          'On Grouping and order, + Add ordering can order by a group, a total or Records, the number of records in a row.',
          'Choose Save view. The totals are worked out over every record, and the bottom row covers them all.',
          'Right-click any figure to see the records behind it.',
        ],
      },
      {
        title: 'Open the records behind summary rows',
        steps: [
          'In a summary view, tick one or more rows.',
          'Beside Open in, choose Records behind these rows or another view of the same type, then choose Open. Double-clicking a row opens its records.',
          'The view opens narrowed to those rows, and to the filter that was in use where you chose them. Its own filter applies as well.',
          'If it is a summary too, tick rows to narrow further. Choose × on a From label to remove that filter, or Back to return.',
        ],
      },
      {
        title: 'Find a filter',
        steps: ['Choose Population filters at the top. Type in Search filters, or open an entity type in the tree. Each filter shows Certified or Not certified.', 'Choose the filter to open it.'],
      },
      {
        title: 'Make a filter',
        steps: [
          'Choose Population filters at the top, then + New filter, and pick the Entity type it selects from.',
          'Give it a Name, a Code and a Description, and add its conditions under Conditions.',
          'Choose Save filter.',
        ],
      },
      {
        title: 'Change, certify or delete a filter',
        steps: [
          'Open the filter. On Definition, change the Name, Code, Description or Conditions and choose Save changes. Changing the conditions withdraws a certification.',
          'Choose Certify to certify it (it needs a Code and a Description); add a Certification note if you like. Withdraw certification undoes it.',
          'Choose Delete filter to delete it. Its views then show every record. A filter a view scope uses cannot be deleted until it is taken out of the scope.',
        ],
      },
      {
        title: 'See which records a filter selects, and what uses it',
        steps: ['Open the filter and choose Records: the records it selects as of your As Of and Known dates. Show more lists more.', 'Choose Used by for the saved views that open with it and the view scopes that narrow by it.'],
      },
      {
        title: 'Show a team only its own book, such as direct lending deals',
        steps: [
          'Make a population for each entity type the team works in: under Population filters choose + New filter, then certify it. Only a certified population can join a scope.',
          'Choose Scope filters at the top. If you work in more than one client, choose the Client above the list. Then choose + New scope. Give it a Name and Code, and under Entity type and Population add one population per type. Choose Save scope. Changing scopes needs the right to manage roles.',
          'Choose Role defaults and set the team\'s role to open with the scope. Set a role that sees everything, such as operations, to Every record. A person who stars a favorite under Scope opens with that instead.',
        ],
      },
    ],
    terms: [
      { term: 'View', meaning: 'A saved table of one record type: either a list of records, or a summary that groups them and totals their attributes. A view can also carry a filter tree, conditional column sets, KPI cards, cell highlight rules, row grouping and row detail sections.' },
      { term: 'Summary', meaning: 'A view with one row for each combination of its Group by values. A record counts once in a row and once in the total. A record with related records in two groups is in both rows, so rows can add up to more than the total.' },
      { term: 'Conditional column', meaning: 'A column shown only when every visible row meets its conditions. Core columns have no conditions and always show. The Applicable column set follows the visible rows after the filter tree and search: a set switches on when the rows narrow to that kind, and stays off while several kinds are mixed.' },
      { term: 'Column section', meaning: 'A heading above columns that share the same Section value, such as Security Details or Position Details. Columns with the same section stay together under the heading at the first position of the section; Lock left columns stay ungrouped on the left.' },
      { term: 'Filter tree', meaning: 'The collapsible panel beside a view, opened with Filters above the grid and collapsed by default. It has one branch per filter field, listing each field\'s distinct values and record counts over the rows left by the other filter fields. Values can be searched and ticked as a subset. When every value is selected, the field action says Clear Values and deselects them all; when any is deselected it says All Values and resets every value to selected. Within a field the selected values are ORed; across fields they are ANDed. It narrows the visible records, and therefore which conditional columns apply; KPI cards stay over every row the view returns for its population filter.' },
      { term: 'Row grouping', meaning: 'The Group rows by columns of a records view. Each group name spans the full group row, and the grouped columns still show their values on the record rows; Hide grouped columns above the grid hides those columns to save width. Rows stay their underlying records, shown under group nodes, and click a row to expand its detail; all groups open. Unlike a summary, the rows are not aggregated.' },
      { term: 'KPI card', meaning: 'A figure above the grid worked out over the rows the filters leave. Count counts records once; a missing value is shown as "—", never zero. Right-click a card for how it is worked out.' },
      { term: 'Row detail', meaning: 'Sections shown directly beneath a record row when it is expanded. Click the row or its chevron to expand it, and click again to collapse it; one row\'s detail stays open at a time. A section with Applies to rows where conditions opens only for rows that match, so each record type can show its own drill-down. A Dashboard section names a dashboard family or dashboard code; the dashboard is selected from the subject record\'s facts at the As Of and Known dates by applicability rules and qualification priority, and is loaded only when the row is expanded.' },
      { term: 'Certified', meaning: 'An administrator has checked the filter\'s definition. Only a certified filter can join a view scope, and the assistant can ask for it by its code.' },
      { term: 'Scope filter', meaning: 'A view scope: which records a person\'s lists show by default, such as direct lending only. It narrows lists of the entity types it names; a record\'s own page, totals and compliance still count every record. Anyone can switch scope, or Every record, with Scope in the top bar.' },
    ],
    related: ['entity-list', 'admin-tenancy'],
  },
  {
    id: 'quality-rules',
    title: 'Data quality rules',
    paths: ['/quality/rules/new', '/quality/rules/:ruleCode'],
    summary: "One data quality rule: a shared rule every client uses, or the client's own. The list is the Rules tab of Data quality.",
    tasks: [
      {
        title: 'Add a rule for this client',
        steps: [
          'On Data quality, choose the Rules tab, then + New Rule.',
          "Under Who this rule checks, choose This client's records only.",
          "Choose its Domain: any entity type this client has on, a shared one or the client's own. A type that is off for the client is refused; turn it on under Admin > Clients, Users & Roles > Features & Entities first.",
          'Give it a Name and a Code, say when an exception is raised under Conditions, and choose Create rule.',
        ],
      },
      {
        title: 'Switch a shared rule off for this client',
        steps: [
          'Open the shared rule.',
          'Fill in Why it does not suit this client and choose Switch off for this client. It then checks none of this client\'s records, with nothing in its place.',
          'To undo it, choose Switch it back on for this client.',
        ],
      },
      {
        title: 'Make our own copy of a shared rule',
        steps: [
          'Open the shared rule, fill in Why it does not suit this client and choose Make our own copy.',
          'The copy opens as this client\'s own rule, with the code ending _OWN and the same conditions. Change it and save. The shared rule is switched off for this client with your reason.',
          'A client has one copy of each shared rule. The shared rule then names it under This client checks its records with its own copy.',
          'The copy does not follow later changes to the shared rule. When the shared rule changes, the copy says so, and Owner on the Rules tab shows Shared rule changed since. Open the shared rule to compare.',
        ],
      },
      {
        title: 'Stop a bad source value becoming golden',
        steps: [
          'Open a rule that names the attribute it checks.',
          'Under Gate golden values, tick Hold a source value that fails this rule, and take the next source instead. It saves at once and decides every record the rule checks again.',
          'Held values are listed on Data quality, Quality, under Gated. A manual value is never held.',
          'Untick it to stop gating: the held values become eligible again and their holds clear.',
        ],
      },
    ],
    terms: [
      { term: 'Shared', meaning: "A rule that checks every client's records. Only a tenant admin changes it." },
      { term: 'Shared, off here', meaning: 'A shared rule this client has switched off for its own records, with a reason.' },
      { term: 'Copy', meaning: "A client's own rule made from a shared rule with Make our own copy. It replaces the shared rule for this client and does not follow its later changes." },
      { term: 'Gate golden values', meaning: 'A rule that also checks each source value before it becomes golden. A value that fails is held, and the next source in order wins.' },
    ],
    related: ['data-quality'],
  },
  {
    id: 'compliance',
    title: 'Compliance',
    paths: ['/compliance', '/compliance/:ruleCode'],
    summary: 'Compliance for one entity type at a time: on Results, each entity\'s tests with their numerator, denominator, limits, result and capacity, and the limits it sets; on Rules, the rule book. Open it from Tools.',
    tasks: [
      { title: 'Choose which kind of entity to look at', steps: ['Choose the entity type (Fund, Deal, Credit Facility and so on) beside the Compliance title. Every tab then shows that type only.'] },
      { title: 'See each entity\'s tests', steps: ['Open the Results tab. Each entity is a group with one row per rule it is scored for. A rule measured by group (issuer, sector, security) shows once: its line is its tightest group, with that group\'s name and values, and its other groups follow on the lines under it.', 'Choose Active rules for the rules each entity uses, or All rules to see every rule of the type.'] },
      { title: 'Change an entity\'s limit', steps: ['On Results, click the Limit (or Warning) cell of a rule with one limit, type the new level and press Enter. Click Test to choose Max or Min. Every limit is set on the entity; a rule has no limit of its own. A rule whose limits are set by group or by rank is edited under the row instead.', 'Tick or clear Applies to start or stop scoring the entity for the rule.', 'Select the row and choose Recalculate under it to score the entity against the new limit.'] },
      { title: 'See what makes up a test', steps: ['On Results, select the row, or right-click any value on it. The working opens under the row with the formula and the records behind each amount. On the numerator, Of result is each record\'s part of the result, so they add up to it.', 'Select the row again, or Collapse, to close it. Sorting, searching or switching Active rules and All rules closes it too.'] },
      { title: 'Review a borrower\'s quarter from all its files', steps: ['Start the Financial review workflow on the borrower with the quarter end.', 'On Choose the borrower\'s files, tick every file the borrower sent (or upload them), put them in load order with Earlier and Later, and choose Use these files.', 'On Check how each file was read, open a file\'s extraction map to change how it is read, then choose Read the files again. Choose Confirm the reading when each file reads as it should.', 'On Check the staged files, correct any failing value in each file\'s tab, then approve all the files to make them live.', 'When the run ends, open the Narrative tab on the borrower\'s deal: Borrower financial review opens with how complete the quarter\'s load is, then the quarter, the covenants and what is left to do.'] },
      { title: 'Score a borrower\'s new quarter', steps: ['Load the borrower\'s statements or compliance certificate with the Borrower financials workflow, or choose Recalculate on a covenant\'s Test tab. Each statement period then gets its covenant limits from the covenant level in force on its quarter end, so you do not type them. A restated certificate changes them; a quarter before the first test gets none.', 'Choose the statement period type beside the Compliance title and open Results. A quarter is scored once its quarter end has passed.'] },
      { title: 'Limit one group, or the largest groups', steps: ['On Results, select the row of a rule whose limits are set by group or by rank for the entity.', 'Under Limits by in the working, a rule set by group asks for the group name with its limits (choose Add); a rule set by rank asks for the From and To ranks (choose Add band). Save or Remove changes one already set. A rule with one limit has no such editor; set it in the grid.'] },
      { title: 'Ask the assistant about one test', steps: ['On Results, select the row to open its working, then choose Ask Assistant. The assistant opens with the test as Selected: and the row is tagged In chat.', 'Show in grid under an answer scrolls back to the row.'] },
      { title: 'Open a rule\'s definition', steps: ['On Results, choose Rule ↗ beside the rule\'s name, or Open rule in the test\'s working. On Rules, choose the rule\'s name.'] },
      { title: 'Add or change a rule', steps: ['Open the Rules tab and choose New rule, or choose a rule\'s name to open and edit it.'] },
    ],
    terms: [
      { term: 'Capacity', meaning: 'How much more the numerator can grow, with the denominator unchanged, before the limit. It is 0 at or past the limit and blank for a minimum.' },
      { term: 'Group', meaning: 'What a rule measured by issuer, sector, security or another group is scored for. The Group column names each group; a rule whose limits are set by rank also shows its rank, 1 being the largest group for a maximum and the smallest for a minimum.' },
      { term: 'Limit', meaning: 'What one entity holds itself to for one rule: its own limit, a limit for one group, or a band of ranks, each set on the entity. It is the only limit there is: a rule has none of its own, and nothing is read from the entity or the rule in its place. An entity with no limit for a rule is not scored for it; one with a blank limit is scored with no limit.' },
    ],
    tips: ['Anyone with Compliance can read the rules and run them. Creating or changing a rule, its scope or a fund\'s limit is for a tenant admin; for anyone else those controls are not shown.'],
  },
  {
    id: 'admin-reports',
    title: 'Dashboards and narratives',
    paths: ['/admin/dashboards', '/admin/dashboards/:code', '/admin/narratives', '/admin/narratives/:code'],
    summary: 'Design the dashboards and written narratives that run for a kind of record.',
    tasks: [{ title: 'Design one with the assistant', steps: ['Open the designer and the assistant. Describe what you want; it proposes the draft and you keep or change it.'] }],
  },
  {
    id: 'admin-feeds',
    title: 'Feeds',
    paths: ['/admin/feeds'],
    summary: 'Files that arrive on their own (a drop folder, SFTP or email) and load through a saved map with nobody uploading them.',
    tasks: [{ title: 'Set up a feed', steps: ['Add a connection for where the files come from.', 'Add a feed on it with a file pattern and the saved map to load through.'] }],
  },
  {
    id: 'admin-tenancy',
    title: 'Clients, users and roles',
    paths: ['/admin/tenancy'],
    summary: 'Who can sign in to each client, what their roles let them do, which surfaces, tools, workflows, record types and fields the client uses, which heavy pages are kept ready for it, and how people sign in.',
    tasks: [
      { title: 'Give someone access', steps: ['Open Members & Roles and choose the client.', 'Under Invite a user, enter their email and pick the job profile that fits, such as Deal Team, Fund Accountant or Controller. The line under it says what the profile is for.', 'To give them a second duty, pick an add-on (such as Workflow Approver) or another profile with + role… on their row. Rights add up across roles.'] },
      { title: 'See what a role may do', steps: ['Open Role Profiles and choose the client.', 'Pick the role on the left: job profiles, add-ons, the client\'s own roles and service accounts. The panel lists each right it holds by area.'] },
      { title: 'Make a role for this client', steps: ['Open Role Profiles and choose + New role for this client.', 'Give it a code and a name, pick a profile under Start from… to copy its rights, and tick or clear rights by area. Then choose Create role. The code may not be a shared role\'s code.'] },
      { title: 'Choose which record types a client uses', steps: ['Open Features & Entities and find the entity type.', 'Turn the type or its fields on or off for the client.', 'A type marked Not in this client\'s modules is off for a curated client: tick it to turn it on (tenant admins).'] },
      { title: 'Turn a surface, tool or workflow on or off', steps: ['Open Features & Entities and choose the client.', 'Find it under Surfaces, Tools or Workflows, above the entity types. Data Quality and Compliance are under Tools.', 'Tick it to turn it on, or clear it to turn it off. A client on the full catalog has everything on; choose Curated experience under Client experience on the Clients tab to turn things off.'] },
      { title: 'Give a client a set of features at once', steps: ['Open Clients and go to Client experience.', 'Choose the client, tick Curated experience and the modules it should have, and choose Save experience. Items switched on or off one at a time on Features & Entities are kept.'] },
      { title: 'Choose which pages open at once for a client', steps: ['Open Kept ready and choose the client.', 'Each row is a heavy page whose answer is kept, such as the Data quality dashboard or a deal\'s Allocation tab. Under This client, pick Keep ready, Do not keep ready, or Follow shared to use the shared default (tenant admins).', 'Only what the client\'s people opened in the last 7 days is kept ready, each under that person\'s own access. A row marked Kept when opened is worked out in the app: it is kept once someone opens it, but cannot be kept ready in the background yet.'] },
      { title: 'Set up single sign-on', steps: ['Open Authentication (tenant admins only).', 'Add the identity provider, such as Microsoft Entra ID, with its metadata, and list the email domains that sign in through it.'] },
      { title: 'Close a record to everyone but some people', steps: ['Open Entity Access and find the record.', 'Assign a role to it. Only that role, and people granted it, can then open the record and every child under it.'] },
      { title: 'Show a team only its own book', steps: ['Scope filters (view scopes) are built on Tools, Views: choose Scope filters at the top.'] },
    ],
    terms: [
      { term: 'Job profile', meaning: 'A shared role for a job, such as Deal Team, Credit Analyst, Fund Accountant, Controller, Compliance, Investor Relations or Auditor. Every client has them. An add-on is stacked on a profile for one extra duty. docs/ROLES.md lists what each may do.' },
      { term: 'Approve bookings, close months', meaning: 'The accounting.approve right: approve another person\'s workflow booking or manual journal, and return, close or reopen a month. Controller and Client Administrator hold it; a Fund Accountant books and submits.' },
      { term: 'Client', meaning: 'A firm whose data is kept apart from every other firm\'s. Everything you see is for the client chosen in your user menu.' },
      { term: 'View scope', meaning: 'Which records a person\'s lists show by default, such as direct lending only. It narrows lists of the entity types it names; a record\'s own page, totals and compliance still count every record. Anyone can switch to another scope or Every record with Scope in the top bar, and star one as their favorite to open with. Scopes are built on Tools, Views, Scope filters. To keep a record from someone, use Entity Access instead.' },
      { term: 'Kept ready', meaning: 'A heavy page whose last answer is kept and worked out again in the background every minute when what it reads changes, so it opens at once. Each client chooses which pages are kept ready on Kept ready; a client with no choice follows the shared default. A page that is not kept ready is still kept for 10 minutes once someone opens it.' },
      { term: 'Needs certifying', meaning: 'A population in a scope changed after it was certified. Until it is certified again, the scope does not narrow that entity type.' },
    ],
  },
  {
    id: 'admin-responsibilities',
    title: 'Responsibilities',
    paths: ['/admin/responsibilities'],
    summary: 'Who must act on each type of record or each record. It grants no access: it decides who a workflow review goes to when the step names nobody, and what My records shows on data quality.',
    tasks: [
      { title: 'Name who is responsible', steps: ['Find the entity type, or open it in the tree and choose one record.', 'Choose A person or Anyone holding a role, and the activity it covers, or Every activity.', 'Mark someone as Backup to ask them only when nobody else named can act.'] },
    ],
  },
  {
    id: 'admin-agents',
    title: 'Agents',
    paths: ['/admin/agents'],
    summary: 'The named agents a workflow\'s agent step can run as: what each does, its charter, the kinds of work it takes, the domains it may propose changes in and the tools it may use.',
    tasks: [
      {
        title: 'Add an agent',
        steps: [
          'Choose New agent.',
          'Give it a Name and say What it does in one sentence. People, and the assistant, find agents by that sentence, so it is required.',
          'Write its Charter: how it should work and what it must not do.',
          'Tick its Kinds of work, the Domains it may propose changes in, and the Tools it may use. Then Save agent.',
        ],
      },
      {
        title: "See how people decided an agent's work",
        steps: [
          'Choose Track record on the agent. It shows, for each kind of change, how many were approved as proposed, edited or rejected.',
          'Under What people corrected, choose Add to charter to make a correction permanent.',
        ],
      },
      {
        title: "Let an agent's proven changes skip review",
        steps: [
          'Choose Track record on the agent, then Grant autonomy…',
          'Pick the Kinds of change it may make alone and the thresholds it must meet, then choose Grant autonomy.',
          'Choose Revoke to end it.',
        ],
      },
    ],
    tips: ['An agent narrows a workflow step and never widens it. It only proposes: a person approves every change, unless a person has granted it autonomy for kinds of change it has earned.'],
  },
  {
    id: 'admin-skills',
    title: 'Skills',
    paths: ['/admin/skills', '/admin/skills/:skillId'],
    summary: 'The assistant\'s guided procedures: for each skill its purpose, inputs, procedure, tools, references, checks and examples.',
    tasks: [{ title: 'Change how a skill works', steps: ['Open the skill.', 'Edit its procedure, checks or examples and save. The assistant follows the saved version.'] }],
  },
  {
    id: 'admin-assistant-connections',
    title: 'Assistant connections',
    paths: ['/admin/assistant-connections'],
    summary: 'Outside systems the assistant may call for this client (remote MCP servers), what each may do, and how the assistant finds the same record in each.',
    tasks: [
      { title: 'Connect a server', steps: ['Choose Add server.', 'Enter its Address (https) and how it signs in: a Bearer token or an API key in a header.', 'Say whether it is a Data source, and which tools may change data. A tool that changes data is always held for the person to confirm.'] },
    ],
  },
  {
    id: 'admin-agent-usage',
    title: 'Agent usage',
    paths: ['/admin/agent-usage'],
    summary: 'What the assistant, narratives and workflows spent on model calls in this client: by day, request, conversation, subject, agent, feature, person and model, down to each call.',
    tasks: [
      { title: 'Find what cost the most', steps: ['Open Subjects or Conversations; both list the costliest first.', 'Open Turns to see one request with every model call it made.'] },
      { title: 'Change the period', steps: ['Set the period at the top of the page. Days are counted in New York time.'] },
    ],
    terms: [
      { term: 'Turn', meaning: 'One request added up: a chat reply, a narrative section or a workflow step, with every model call it made.' },
      { term: 'Thinking tokens', meaning: 'Tokens the model spent reasoning before answering. They count toward the total and the cost.' },
    ],
  },
  {
    id: 'admin-jobs',
    title: 'Jobs',
    paths: ['/admin/jobs'],
    summary: 'Background work: what is queued or running, what failed, and the schedules that start jobs on a timetable.',
    tasks: [
      { title: 'Retry a failed job', steps: ['Find it in the list; Result says why it failed.', 'Choose Retry.'] },
      { title: 'Run a job on a timetable', steps: ['Under Schedules, add one: name it, choose the job, and give the Schedule (minute hour day month weekday) and any Settings (JSON).', 'Run now starts it once straight away. Run history shows each run.'] },
    ],
  },
  {
    id: 'admin-document-templates',
    title: 'Document types and templates',
    paths: ['/admin/document-templates'],
    summary: 'The kinds of document the platform reads, and for each: the Template of sections its headings are tagged to, the Framework its documents are read into and scored on, your firm\'s Playbook they are held to, and the Clause library of reference clauses.',
    tasks: [
      { title: 'Add a document type', steps: ['Choose New document type and name it.'] },
      {
        title: 'Build a template from examples',
        steps: ['Choose the type, open the Template tab and tick documents of this type under Documents of this type.', 'Choose Draw a template from the ticked documents, then adjust it: Add a section, Add a section under it, Move up or Move down.', 'Publish it. New documents of this type are tagged against it.'],
      },
      {
        title: 'Set your house playbook',
        steps: [
          'Choose the type and open the Playbook tab. It shows the playbook in force: the shared one with your firm\'s own laid over it.',
          'Under House targets, choose the tier your firm expects on each criterion. Under Scoring settings, set the share of points each tier earns, the Material shortfall and the Material change. Under Bands, set the Risk bands and Leakage bands (Add a band, Remove).',
          'Choose Save draft, then Publish. Anything that stops it is listed and Publish waits. Delete draft drops a draft. Show the playbook in force returns to it.',
        ],
      },
      {
        title: 'Change what is read and how it is scored',
        steps: [
          'Choose the type and open the Framework tab. Fields by domain, Rubric and hard caps and Leakage show the framework in force; Versions lists every version, yours and the shared one.',
          'Choose Start a draft from this (tick Shared with every client for a shared draft, tenant admins only) and edit the Definition (JSON).',
          'Choose Save draft. What stops it from being published is listed under Before it can be published. Publish it once there is nothing there; documents read after that use it.',
        ],
      },
      {
        title: 'Keep your model clauses',
        steps: [
          'Choose the type and open the Clause library tab. Narrow it with Criterion and Source (Public filings or Your model clauses). Open shows a clause in full with what it sets.',
          'Choose Add a model clause. Give its Criterion, Tier, Title and Text, the Fields it sets (for example {"serta_blocker": "ALL_LENDERS_FULL"}), and where it comes from: Source kind, Source name, Source URL, Source date, Section. Save.',
          'Your clauses are offered as precedents on every agreement\'s Negotiation tab, after your own deals. Edit changes one; Retire takes it out of what is offered from now on.',
        ],
      },
    ],
  },
  {
    id: 'admin-expression-functions',
    title: 'Expression functions',
    paths: ['/admin/expression-functions'],
    summary: 'Every function you can use in a calculated field, a data quality rule or a compliance rule, with its signature and what it returns.',
    tasks: [{ title: 'Find a function', steps: ['Search name, signature, or description, or filter by category.', 'Read its Signature and Returns before you use it.'] }],
  },
  {
    id: 'admin-experiences',
    title: 'Record experiences',
    paths: ['/admin/experiences', '/admin/experiences/:code'],
    summary: 'Working screens composed from records, their relationships and dashboards, such as the deal pipeline. They are designed here and saved for one client, or shared with every client.',
    tasks: [
      { title: 'Open an experience', steps: ['Choose its name in the list to open the designer.'] },
      {
        title: 'Design a new experience',
        steps: [
          'Choose New experience.',
          'Under Details, enter a Name and What it is for, and choose the entity type in Opens on.',
          'Under Sections, add each section with the Add buttons. Set its title and kind, what it Shows and Where, and its fields, columns or dashboard. Up, Down and Remove order and drop sections.',
          'For a board of the records by stage, choose Add a board, then the Stage field, the Stages, in order, and what is Shown on each card.',
          'Check Preview against a real record. Fix anything listed under a part, then choose Create experience.',
        ],
      },
      {
        title: 'Change or delete an experience',
        steps: ['Open it, change the draft and choose Save.', 'Delete removes it, and its records open in their default view instead.'],
      },
    ],
    tips: [
      'Changes you make to a record\'s values in Preview are saved to the record.',
      'The assistant sees the open draft and can propose changes to it. Check the preview, then save.',
    ],
  },
  {
    id: 'admin-record-surfaces',
    title: 'Record surfaces',
    paths: ['/admin/record-surfaces'],
    summary: 'The surface each entity type\'s records open on, for every client or for one. A record of that type then opens on the surface, with a button for the surface and a Record button for its own page.',
    tasks: [
      {
        title: 'Open a type\'s records on a surface',
        steps: [
          'Choose who the setting is for in Settings for, when it is offered. All clients (default) applies to every client without its own setting.',
          'Choose the entity type in the tree. Search entity types narrows it.',
          'Choose A surface, then pick it under Surface, or enter a Button name and a Surface address with {id} where the record\'s id goes.',
          'Save.',
        ],
      },
      {
        title: 'Keep one client on the record page',
        steps: ['Choose the client in Settings for and the entity type in the tree.', 'Choose The record page and Save. Choose Follow the default to undo it.'],
      },
    ],
    tips: ['Only a client administrator or platform staff can save. Platform staff set the default outside a simulation.'],
  },
  {
    id: 'admin-surfaces',
    title: 'Surface qualification',
    paths: ['/admin/surfaces'],
    summary: 'Which surface each record opens on. Each surface has rules a record must meet, and this page shows which surface a given record resolves to and why.',
    tasks: [
      { title: 'Check which surface a record opens on', steps: ['Choose the Surface, then pick a record.', 'The page shows whether the record qualifies and which rule decided it.'] },
      { title: 'Change who qualifies', steps: ['Edit the surface\'s rules and save. Records open on it the next time they are opened.'] },
    ],
  },
  {
    id: 'admin-surface-builder',
    title: 'Surface Builder',
    paths: ['/admin/surface-builder'],
    summary: 'Turn a prototype of a new screen into a build brief: what it shows, which existing fields cover each value, what must be added, its calculations, workflows and checks against the house standards.',
    tasks: [
      {
        title: 'Draft a brief from a prototype',
        steps: ['Name the surface, choose the entity type it is anchored on, say who it is for, and paste the Prototype HTML.', 'Read each tab: the concepts it found, the attributes each value maps to, New attributes to add, calculations, and Open questions.', 'Answer the open questions, then save. Save as new keeps the earlier copy.'],
      },
      { title: 'Hand it to a developer', steps: ['Choose Build in Claude Code (.zip) to download the brief with its prototype for the build.'] },
    ],
  },
  {
    id: 'admin-api-tester',
    title: 'API tester',
    paths: ['/admin/api-tester'],
    summary: 'Call one of the platform\'s queries by hand and see the request and response, such as a security\'s capacity in every fund.',
    tasks: [{ title: 'Check a security\'s capacity', steps: ['Choose the query, pick the security, and set As Of and Knowledge.', 'Run it. Capacity by fund shows each fund\'s room and binding rule; Request and response shows the raw call, which you can Copy.'] }],
  },
  {
    id: 'admin',
    title: 'Admin',
    paths: ['/admin', '/admin/*'],
    summary: 'Configuration for the client. Each admin page is listed under Admin in the sidebar.',
    tasks: [{ title: 'Find a setting', steps: ['Open Admin in the sidebar and choose the page.', 'Or ask the assistant where a setting is.'] }],
  },
  {
    id: 'support',
    title: 'Support',
    paths: ['/support'],
    summary:
      'Your requests for help and the replies to them. Platform support sees the requests of every client here and answers them.',
    tasks: [
      {
        title: 'Ask for help',
        steps: [
          'On the page you need help with, open the Guide (the ? in the top bar) and choose Ask support for help. Or choose Ask for help on this page.',
          'Choose what it is about, give it a Title and Describe it: what you were doing, what you expected and what happened.',
          'Choose How urgent? and add Screenshots or files if they help.',
          'Choose Send request. Support sees the page, the tab and the dates you had open.',
        ],
      },
      {
        title: 'Read a reply and answer it',
        steps: [
          'The Support item in the sidebar counts requests with a reply you have not read.',
          'Choose the request in the tree. The Conversation tab shows what you asked and every reply.',
          'Write in Reply, add files under Attach files if needed, and choose Send reply.',
        ],
      },
      {
        title: 'Close a request, or reopen it',
        steps: [
          'Open the request and choose Mark resolved when you have what you need.',
          'If it comes back, open it again and choose Reopen, or simply reply: a reply reopens it.',
        ],
      },
      {
        title: 'Answer requests as platform support',
        steps: [
          'The tree lists every client with its requests. Choose a request and reply on the Conversation tab.',
          'On the Details tab, under Change as support, set the Status and Priority, and paste the Pull request link when a fix is under way. Choose Save.',
        ],
      },
    ],
    terms: [
      { term: 'Answered', meaning: 'Support has replied. Reply if it did not help, and the request opens again.' },
      { term: 'Fix in progress', meaning: 'A change to the app is being made for this request. The Details tab links to it.' },
      { term: 'Who sees a request', meaning: 'The person who asked, people in the client allowed to manage support, and platform support. Other people in the client do not.' },
    ],
  },
  {
    id: 'onboarding',
    title: 'New records',
    paths: ['/onboarding'],
    summary:
      'Set up a new security, deal, fund or investor in one pass with the records it links to: each related record is picked from those on file or set up new on the spot. Required fields come first; the rest of each template waits under More fields. Check lists what will be made and what is missing before anything is written.',
    tasks: [
      {
        title: 'Set up a new security with its issuer',
        steps: [
          'Open the Security tab (or choose + New security on Securities).',
          'Give the Name, and fill in the fields marked *. Code can be left blank: one is made from the name.',
          'Under Issuer choose On file and search for it, or choose New and give the new issuer\'s name and fields marked *.',
          'Open More fields for anything else the template holds, such as identifiers or pricing.',
          'Choose Check. Records lists each record as New or On file with its values, and Links each link it will write. Checks on the right says what is missing.',
          'Choose Create security. Created links to each new record.',
        ],
      },
      {
        title: 'Set up a new deal with its company and tranches',
        steps: [
          'Open the Deal tab (or choose + New deal on Deals). Give the deal\'s Name and its fields marked *, such as the stage.',
          'Under Company pick the borrower On file or set up a New one. Sponsor and Lead fund are optional.',
          'Under Tranches fill in each tranche\'s size and rank (1 is most senior), and under Tranche security pick the security On file or set up a New one, which the deal\'s company issues. Choose Add a tranche for more.',
          'Choose Check, then Create deal. Allocate the deal to funds on the deal page afterwards.',
        ],
      },
      {
        title: 'Set up a new fund with facilities, commitments and books',
        steps: [
          'Open the Fund tab (or choose + New fund on Funds). Give the Name and fields marked *. Parent fund is optional.',
          'Under Credit facilities choose Add a credit facility for each borrowing line: its lender and commitment.',
          'Under Commitments choose Add a commitment, give the amount and date, and pick the Investor On file or set up a New one.',
          'Under Books choose Add a basis for each basis the accounting engine should keep (GAAP, Cash, IFRS, Luxembourg tax), its coverage and the day the books start.',
          'Choose Check, then Create fund.',
        ],
      },
      {
        title: 'Set up a new investor with its commitments',
        steps: [
          'Open the Investor tab (or choose + New investor on Investors). Give the Name and fields marked *.',
          'Under Commitments give each commitment\'s amount and date, and pick the Fund On file or set up a New one.',
          'Choose Check, then Create investor.',
        ],
      },
      {
        title: 'Date the new records\' values',
        steps: ['Set Values hold from beside the record\'s heading. Every value typed in holds from that day, and the links start then too. It defaults to today.'],
      },
      {
        title: 'Save a draft and come back to it',
        steps: [
          'Fill in what you have, then choose Save draft under the form. Nothing is created.',
          'Open the Unfinished tab later. Under Drafts choose the onboarding to open it on its tab with everything you filled in.',
          'Carry on, then Check and Create. Discard draft lets it go.',
        ],
      },
      {
        title: 'Create now and finish the missing fields later',
        steps: [
          'Fill in what you have and choose Check. Missing required fields, related records and links are listed under Checks as To finish later, and To finish later counts them.',
          'Choose Create with N to finish. The records are made with what you gave, and the onboarding is kept under Unfinished, Created, to finish.',
          'To finish, open it from Unfinished, or choose Finish onboarding on any of its records\' pages. The same flow opens on the records it made, each showing its values on file at your As Of and Known dates.',
          'Fill in what is missing (marked *), pick or set up any related record still missing, then Check and choose Save and finish. Save, N left to finish keeps it open if something is still missing.',
        ],
      },
    ],
    terms: [
      { term: 'Required (*)', meaning: 'A field the record\'s template marks required, or one the flow cannot do without, such as a commitment\'s amount. A required yes/no left blank is saved as No.' },
      { term: 'More fields', meaning: 'The rest of the template\'s fields, grouped by its sections. Worked-out and read-only fields are left out.' },
      { term: 'On file / New', meaning: 'A related record is one already on file, linked to and not changed, or a new one made with the rest.' },
      { term: 'To finish later', meaning: 'A required field left empty, or a required related record or link not given. It does not stop Create: the records are made and the onboarding waits under Unfinished until it is given. Counted again from the records each time, so a field filled in on the record\'s page counts.' },
      { term: 'Made earlier', meaning: 'A record this onboarding created before, shown when it is reopened. Its fields are filled in here; only values that differ from those on file are written.' },
      { term: 'Client steps', meaning: 'Steps one client adds to a flow, or fields it shows up front, stored for that client. Harbor Lite\'s New fund has a Targets step: each row is an allocation target for the new fund at one level of a hierarchy (Level is the codes from the top down joined by a slash, TOTAL for the total program), the same targets Client Management edits.' },
    ],
    tips: [
      'Which fields are required follows the client\'s template for the record type, set on Admin, Entity types.',
      'If any step of Create fails, the records it made are removed, so nothing is left half made.',
      'New loan in Accounting, Workflows uses the same Borrower picker and the facility\'s More fields.',
      'A client\'s own steps appear in the flow like any other: add rows with the Add button under the step\'s heading. Who sees which steps is set per client, not by the person.',
    ],
    related: ['accounting'],
  },
  {
    id: 'accounting',
    title: 'Accounting',
    paths: ['/accounting'],
    summary:
      'The investment ledger for the books your client accounts for, built from the position up. A book, a position and a facility each open on an Overview: the book\'s GAV story with each position\'s contribution, the position\'s value, P&L, accrual terms, key activity and trial balance, and the facility\'s economics, key activity and P&L across its holders. Behind it: each book\'s trial balance in the chart\'s order with each account\'s ledger, the fair value roll-forward of every position, the transaction listing with accruals and amortization, the daily P&L, journal and tax lots; each position\'s P&L build, accruals, amortization and cash; each tax lot\'s activity, income and relief; each facility\'s accrual terms and balances; and the chart of accounts, posting rules and lot relief and amortization policies, with days locked once they are right.',
    tasks: [
      {
        title: 'See where every fund\'s close stands',
        steps: [
          'Choose All funds at the top of the tree. The tiles count the funds Closed through the last ended month, In review, Reopened and To close.',
          'The table lists each fund with its Close status, the month it is Closed through and Where it stands: the month to work on and how many ended months are not closed.',
          'Choose the line under Where it stands to open that fund on its Close tab, where the month is submitted, closed, sent back or reopened. Choose the fund\'s name to open its Overview.',
          'This is the accounting close of each fund\'s investment book. The NAV close against the administrator is on Reconciliation, linked above the table.',
        ],
      },
      {
        title: 'Read a fund\'s story',
        steps: [
          'Choose the book in the tree. It opens on the Overview tab for the period from the From day through the As Of date in the top bar; Close, Positions, Activity, P&L, Financing, Statements and Ledger follow.',
          'The box at the top of Overview lists what changes the numbers (borrowings with no rate, flags from the last run, entries not posted, a chart with no expense accounts). Each links to the tab that shows it.',
          'NAV bridge and balance sheet takes opening NAV to closing NAV by income, gains, expenses and capital beside the balance sheet at the end day. GAV story bridges the investments alone. Portfolio lists each position; choose one to open it.',
          'Close is where the books are run, checked, locked and closed: Month-end close with the year as a timeline and each ended month (its status, who submitted it, who closed it and the net assets certified), Run the books, Lock through with Lock days, the Before you lock checklist, the flags from the last run by kind in plain words, and Coverage with Change coverage.',
          'Positions has Balances, Roll-forward, Lots and Income. Activity bridges cash and loans at cost, then lists every transaction. P&L splits income by type and month and by position, then day by day.',
          'Financing shows what is drawn, the rate, what missing terms would cost at a few rates, and leverage, then each facility with the tie to the trial balance. Ledger has Trial balance (with Ties to the other tabs), Journal, Tax lots, Prior-period adjustments, Manual journals. A fund that keeps owners, holds other entities or keeps more than the investment book also has a Fund tab with Capital, Structure and Fund book; on any other fund, Set up the fund\'s books on the Close tab opens it.',
          'A link to one of the earlier tabs still opens: Today and Coverage open Close, Roll-forward opens Positions, Transactions opens Activity, Daily P&L opens P&L, Borrowings opens Financing, and Trial balance, Journal and Tax lots open Ledger.',
        ],
      },
      {
        title: 'See how an accounting figure is worked out',
        steps: [
          'Right-click any figure on a book, position or facility tab: a balance, an accrual, P&L, GAV, a trial balance amount or a journal line. How this is worked out opens beside the page with the figure\'s inputs and the records behind it.',
          'A balance opens on its opening and each movement; a movement on its causes, holder by holder on a facility; a cause on the journal entries that booked it. Right-click a row to open it in turn, and the back link at the top returns.',
          'Interest and PIK accrued open on each accrual stretch: face x rate x day-count fraction, with the days and the day count. Right-click a stretch for its base rate, floor, spread or fixed rate and the contract each came from; right-click those for their sources.',
          'Discount accreted opens on each amortization stretch with the carrying value at each end, the method and yield, and what the lot redeems at.',
          'A trial balance amount opens on the account\'s opening, debits and credits by cause; a journal line on its entry\'s lines and the cash flow it came from.',
          'When the rows do not add up to the figure, a last row, Not in the rows above, says by how much.',
          'On Workflows, the totals on Check and in What this will book open on each leg or cash flow; a leg opens on what it moves and how its realized gain is reached.',
        ],
      },
      {
        title: 'Read a position\'s story',
        steps: [
          'Choose the fund in the tree, then the Positions tab, and choose the position; the tree stops at funds and does not list positions. It opens on Overview; Accruals, Schedule, Balances, Activity, P&L and Ledger follow, as on a facility.',
          'Overview lists what changes the numbers (ours against what is on file, accruing nothing, entries not posted), then Value and P&L, Accruing at, and Key activity and trial balance. Each section links to the tab that shows it in full.',
          'Accruals shows the terms in force, every term over the period and the commitment with what is undrawn. Balances is the roll-forward of each balance with the P&L by cause and the check against what is on file.',
          'Schedule shows the principal to come on the position\'s par, as on a facility\'s Schedule tab.',
          'Ledger has Trial balance, Journal and Tax lots, kept to the position\'s own lines. Choose a lot to open it.',
        ],
      },
      {
        title: 'Read a facility\'s story',
        steps: [
          'Choose the facility under Facilities in the tree. It opens on the Overview tab; Global, Accruals, Schedule, Positions, Activity, P&L and Ledger follow.',
          'The line under Things to resolve tells the whole facility against what we hold: the global outstanding and commitment, our par and share, what is held outside by other lenders, and our role. Holders and books adds a Held outside row so Share of global adds up to the whole.',
          'Global shows the facility for every lender: Global to held (the commitment, undrawn, funded outstanding, ours by book and the rest held outside), Who holds it with its checks, and Our share over time. Set Current Outstanding Amount, Global Commitment Amount and Facility Role on the facility record from the agent\'s register; each is dated, so the page reads them at the As Of day as known on the Knowledge date.',
          'Choose MTD, QTD, YTD or Since opening beside From to set the period; it ends at the top bar\'s As Of. Since opening starts on the first lot\'s trade date and works out the return since opening (IRR).',
          'Things to resolve, at the top of Overview, lists what keeps the facility\'s story from tying: entries not posted, par that differs from the par on file and its likely cause, a missing payment frequency or currency, an open-ended contract, a coupon on file that differs from the contract in force. Each links to the tab that shows it.',
          'Lifecycle draws the par we hold and every contract from the first lot to maturity, with today marked. Value and income takes cost to GAV step by step beside the income and cash. Returns, terms and what lies ahead, and Holders and key activity follow. Choose a holder to open its position.',
          'Accruals shows each contract on a timeline and as a card (choose one for its terms), what is accruing and the coupon worked out, the interest receivable roll-forward with the Next coupon, each holder, and every day\'s accrual.',
          'Schedule shows the principal still to come on our par from the As Of day to maturity. Schedule type says what the loan follows (bullet, amortizing by a percent a year, level payment, a fixed schedule or ad hoc) and Prepayments go says where a prepayment is applied; set either on the contract from Accruals. Principal to come lists each installment, draw and the final payment.',
          'Under Prepayments and what they change, a paydown booked ahead of the schedule is listed with the payments to come before and after it, under each treatment, with the one in force marked. To see what a prepayment would do before it is booked, enter Prepayment amount and Paid on, then choose Try a prepayment; nothing is booked. Choose Clear to take it off.',
          'Positions rolls par, amortized cost, unrealized, fair value, the receivables, GAV and P&L from opening to closing, ties each to what is on file, and shows how par got here.',
          'Activity lists every event in the period; choose a type (Cash, Accruals, PIK, Terms, Marks, Lots) to see only those. P&L shows the P&L by cause, each day and each month, and carry against the mark.',
          'Ledger has Journal, Trial balance, Tax lots and Policies. Entries are computed until their day is locked: choose Review and lock in a holder\'s book to open its Close tab and lock them. On Policies, choose Confirm for this facility to set each default policy for this facility explicitly; every holder\'s book is queued to run.',
        ],
      },
      {
        title: 'Set up a book',
        steps: [
          'Choose Set up a book, then choose the Fund.',
          'Choose the Basis, the Coverage (Shadow to keep books beside your own, Book of record when these are the books) and the day Accounting starts.',
          'Choose Save coverage. Positions held the day before accounting starts come in at their par and cost as opening balances.',
          'Open the book in the tree and choose Run the books on the Close tab.',
        ],
      },
      {
        title: 'Run the books and lock days',
        steps: [
          'Choose the book in the tree, then the Close tab. The tiles say where the book stands; Month-end close draws the year with the day locked through and a suggested lock, and lists each ended month.',
          'Choose Run the books to bring the ledger up to date with the cash flows on file. The page updates when the run finishes.',
          'Read Before you lock: each check says whether it passes. When the open days are right, enter a day in Lock through (the suggested lock is filled in when nothing blocks) and choose Lock days. Locked days are posted and never change.',
          'A change that reaches a locked day later is booked on the first open day as a prior-day adjustment naming the day it corrects.',
          'After a run, the note under Month-end close says how much it moved the P&L of days the run before had already booked, and What the last run restated lists the events recorded since that run and dated before it (a backdated paydown, a corrected payment) and each day it moved, before and after.',
        ],
      },
      {
        title: 'Close a month, send it back or reopen it',
        steps: [
          'Choose the book in the tree, then the Close tab. Month-end close lists each ended month, newest first, with its Status (Open, In review, Closed or Reopened), whether its Days are locked, who it was Submitted by and Closed by, and the Net assets at close.',
          'Months close in order. Run the books and clear any blocking flag first; the Step column says what a month is waiting on.',
          'Choose Close month to lock the month\'s days, if they are not locked yet, and certify the book for the month end under your name. Choose Submit for review instead to hand the month to a second person.',
          'A book that holds other entities waits for them: Submit for review and Close month are refused while an entity it holds is not locked through the month end or its pickup is not booked. Fund, Close order shows what is left. To go ahead anyway, say why in Note for the step.',
          'With maker-checker on (the switch on Workflows), Submit for review comes first and the person who submitted the month cannot close it. The reviewer chooses Close month, or enters a reason in Note for the step and chooses Send back.',
          'To change a closed month, enter the reason in Note for the step and choose Reopen on the latest closed month. Its days stay locked, so book the correction, choose Run the books (it lands as a prior-day adjustment), then close the month again. The Status shows the new version.',
          'Right-click Closed by for the time the close was certified. Set Known in the top bar to that time to read the books as they were closed.',
        ],
      },
      {
        title: 'Read and download a fund\'s statements',
        steps: [
          'Choose the book in the tree, the Basis and the From day, then the Statements tab. The period runs through the As Of date in the top bar.',
          'Choose Statement of assets and liabilities, Statement of operations, Statement of changes in net assets or Schedule of investments. The Period tile says whether the period is Closed, Locked, not closed or Open.',
          'Choose Download CSV for the statement shown, or Download all four. Each file carries the fund, the statement, the period, the basis and whether the period is closed, with amounts as plain numbers.',
          'Choose Download Excel pack for one workbook with a sheet per statement and amounts as numbers. Choose Print or save as PDF for the four statements a page each; pick Save as PDF in the print dialog.',
          'For a month end, set From to the first day of the month and As Of to its last. To read the statements as they were closed, set Known in the top bar to the time the close was certified (right-click Closed by on the Close tab).',
          'The first three are laid out in the same lines as the NAV statement (the NAV chart). Each line shows the accounts that add into it, beneath it; totals are worked out from the lines, and right-click shows how. An account on no line is listed at the foot, outside the totals: its line is set in Setup, Chart of accounts, Statement line.',
          'These are the investment book\'s statements: management fees, fund expenses and investor capital are not booked here, so net assets are not the fund\'s NAV.',
        ],
      },
      {
        title: 'Read the fund\'s full NAV statement',
        steps: [
          'Choose the book in the tree, then the Statements tab and NAV statement.',
          'It is the NAV statement from the Reconciliation page: the statement of assets and liabilities, operations, changes in net assets and cash flows, each line with Fund admin, Internal, Variance, Prior, Change and %. It carries management fees, fund expenses and investor capital.',
          'The period is the fund\'s close period that the As Of date falls in, from its close calendar; From does not change it. Lines marked Source variance or Unexplained drift are counted in Lines to look at.',
          'Right-click a figure for its sources, or a variance, change or % for how it is worked out. Choose Download CSV for the whole statement, or Open in Reconciliation to work its breaks.',
        ],
      },
      {
        title: 'See what changed a closed month',
        steps: [
          'Choose the book in the tree, then the Ledger tab and Prior-period adjustments.',
          'Closed months restated lists each month corrected after the fact: its P&L as closed, what was Adjusted after close, and its P&L as known now. Adjusted before close was already in the closed figure.',
          'Schedule lists the adjustments by Month corrected and the month they were Booked in, and says whether each was Recorded after the close. Entries lists each adjustment with the day it was booked on and the day it corrects.',
          'The whole history of the book is read here, not only the period above the tabs. To read the full books as they were closed, right-click Closed by on the Close tab for the time, and set Known in the top bar to it.',
        ],
      },
      {
        title: 'Build a NAV from the administrator\'s ledger',
        steps: [
          'Choose the fund in the tree, then the Fund tab and Fund book. On a fund with no Fund tab yet, choose Set up the fund\'s books on the Close tab.',
          'Under Who keeps the fund\'s books, choose a Setting: Investment book only, Administrator-fed fund book or Full fund book, or set each part (Cash and financing, Capital, Fees and expenses, Allocation to owners, Carry) to Kept here, The administrator or Off. Set From and choose Save setting. Investments are always kept here.',
          'Under Administrator\'s ledger, choose the administrator\'s general ledger detail as a CSV file: a date, an account, Debit and Credit (or one Amount) and a journal reference. The file is checked and nothing is written yet.',
          'Where the administrator sends only a trial balance, set The file is to A trial balance, give Trial balance as of, and choose the file: an account and a Balance, or Debit and Credit, adding to zero. It is loaded as one journal of each account\'s movement since what was loaded, so load trial balances in date order.',
          'Each administrator account with no mapping is listed. Choose Our account for it and choose Map; the mapping is kept for every fund. When nothing is unmapped and no problem is listed, choose Load journals, then Run the books on the Close tab.',
          'Lines on accounts the administrator keeps post to our books as written. Lines on accounts kept here do not post: our own events book them, and the journal shows them as Kept beside ours.',
          'NAV proof reads Investment book plus Fund accounts plus Left in clearing as Our NAV, against the Administrator\'s NAV. Where the difference sits lists each account kept here that the administrator has at another balance; they add up to the Difference. Right-click any figure for how it is worked out.',
          'Loading the same file again writes nothing. A corrected file changes only the journals that differ, and keeps the versions before.',
        ],
      },
      {
        title: 'See the fund structure and book an equity pickup',
        steps: [
          'Choose the fund in the tree, then the Fund tab and Structure. Set From and As Of to the period, usually a month.',
          'Entities this fund holds lists each entity held with its Method, Share held, Its net assets, what is Carried here and the period\'s Pickup. Ownership draws every entity joined to the fund, each holder above what it holds, with the share on each line; choose an entity to open its own Structure.',
          'Under Add or change a holding, choose the Entity held, a Method (Fair value, Equity pickup, Pass-through or Cost), the Share held (%) and From, then Save holding. A feeder holds its master; a fund holds a blocker or holding company. A holding that would make a loop is refused.',
          'Choose an entity\'s name to see What the pickup books: each line with its debit or credit. Equity pickup books the share of the net result as one line; Pass-through books the share of each class of income and expense on its own account; Fair value books the change in the share of net assets.',
          'Lock the entity held through the period\'s end first (its Close tab). Then choose Book pickup, and Run the books on this fund\'s Close tab. Book again after a change replaces the period\'s pickup with a new version.',
          'End holding closes a holding from today. What was booked stays booked.',
        ],
      },
      {
        title: 'Read an entity\'s cap table and plan a sell-down',
        steps: [
          'Choose the entity in the tree (a fund, a holding company or another vehicle), then the Fund tab and Cap table. Set From and As Of to the period.',
          'Capital structure lists what the entity has raised, most senior first: each facility from Financing, any other borrowings, then Equity (net assets), each with its Share of capitalization, and debt to equity on the total line.',
          'Equity by owner lists each owner with its Kind, Class, Equity, Share of equity and, for an entity that holds this one, how it is Accounted for. Its share of assets and Its share of debt are the owner\'s look-through to what the entity owns and owes. Nothing is entered here: owners come from Capital, holders from Structure and borrowings from Financing.',
          'To name a co-invest vehicle, an employee plan, the sponsor or management as an owner, add the owner under Capital and choose that Kind.',
          'Under Planned sell-downs, choose the Owner, the Part still to sell (%), Due by, who it is Meant for and whether it is Held as a Sell-down or a Bridge, then Save plan. The plan books nothing. Share after sell-down shows the owner\'s share once it is sold, and a plan past its day reads Overdue.',
          'When the sale happens, book it as a Transfer under Capital, then change the plan to what is left, or choose End plan.',
        ],
      },
      {
        title: 'Find a fund in the tree by strategy and family',
        steps: [
          'Under Funds, the tree lists each strategy with its funds. A fund with no strategy on its record is under No strategy set; with no strategy set on any fund, the funds are one list.',
          'A master is kept with its feeders and blockers: they sit indented under the fund they are joined to, under that fund\'s strategy, in two groups. Investors are the funds that hold it, each tagged with the share it holds (Holds 62%). Investments are the funds it holds, each tagged with the share it owns (80% held). Point at a fund\'s name to see how it is joined and how far it is locked.',
          'Each fund is one line: its name, and a lock when its books are locked through the As Of date in the top bar. Right-click the lock to see the day it is locked through.',
          'All funds lists the funds in the same order: each strategy as a band, and the feeders, blockers and vehicles indented under their fund with the share held beside the name.',
          'Choose a fund to open its books. Under its name, Held by and Holds list the funds and vehicles joined to it with the share; choose See the structure to open the Fund tab at Structure. Holdings are recorded there.',
        ],
      },
      {
        title: 'See a fund and the entities it controls as one set of figures',
        steps: [
          'Choose the fund in the tree, then the Fund tab and Consolidated. Set the period above the tabs.',
          'Entity added in lists the fund and each entity it controls: one a member holds more than half of, whose books are kept here. Held and left out lists the rest with the reason.',
          'Assets and liabilities and Result show each account with a column for each entity, Eliminations and Consolidated. Right-click a figure to see what was taken out and why.',
          'Belonging to outside owners is the part of each entity the fund does not own. The badge says whether the fund\'s owners\' part agrees to the fund\'s own net assets.',
          'Choose Download CSV for the figures as a file. Nothing here is booked: each entity keeps its own books.',
        ],
      },
      {
        title: 'Feed a general ledger kept elsewhere',
        steps: [
          'Choose the fund in the tree, then the Ledger tab and GL feed. Under The other ledger, give its Code and Name, choose what A batch holds (Every journal line, or Summed by account and day) and choose Save ledger.',
          'Give This book\'s entity code there and choose Set entity code. To check mappings against their accounts, load Their chart of accounts (CSV): a file with a column named Account or Code and, if you have it, one named Name.',
          'Waiting and mappings lists each of our accounts with locked journal lines not yet in a batch. Where Account in the ledger reads Not mapped, type their account and choose Map. To change a mapping from a day on, use Our account, Their account, From and Set mapping: earlier days keep the old mapping.',
          'Lock the book through the day you want to send (its Close tab). When nothing stands in the way, choose Build the batch through that day. A batch carries locked days only, balances to zero and is never changed afterwards.',
          'Under Batches, choose Download CSV and load the file in the other ledger. Then choose Mark sent, and Mark acknowledged when it is in. If it was refused, give the Reason and choose Reject: its days wait again for the next batch.',
        ],
      },
      {
        title: 'Give a third-party administrator the period\'s files',
        steps: [
          'Choose the fund in the tree, then the Ledger tab and Administrator pack. Set the period and the basis above the tabs: the pack is for that period.',
          'The line under the title says whether the pack is final. It is final once the book is locked through the period\'s last day (its Close tab); before that the figures can still change.',
          'The table lists the four files: Transactions, Positions and valuation, Capital accounts and Trial balance. Read from opens the tab the figures come from. Rows and the control total are there for the administrator to check against what it loaded.',
          'Choose Download CSV on a file, or Download all. Every row carries the pack\'s key, which is the same whenever the book, basis and period are the same, so a second copy can be told from a new pack.',
          'Nothing is sent from here. To feed journals to a general ledger instead, use GL feed beside it.',
        ],
      },
      {
        title: 'Close a fund with feeders, a master or blockers in the right order',
        steps: [
          'Choose any fund of the structure in the tree, then the Fund tab and Close order. Set As Of to the period\'s end.',
          'Close order lists every entity joined to the fund by holdings, the entities held first. Standing says Locked, Ready to lock, Waiting or Not kept here, and Waiting on says what must happen first.',
          'Start with the entities after Lock next. Choose an entity\'s name to open its Close tab, and lock it through the period\'s end.',
          'When Waiting on says Book the pickup, choose Book the pickups that are ready: it books every pickup whose entity held is locked, across the structure, and says which were booked and which were refused. Run each holder\'s books on its Close tab, then lock it.',
          'Work up the list until the badge reads Every entity is locked. A holding at cost needs no pickup, and an entity whose books are not kept here holds nothing up.',
        ],
      },
      {
        title: "Keep each owner's capital account and share a period's result",
        steps: [
          'Choose the fund in the tree, then the Fund tab and Capital accounts. Set From and As Of to the period, usually a month.',
          'Capital accounts lists each owner from Opening through Contributions, Distributions, Net income and gains, Management fee and Carried interest to Closing, with its Share of the fund. The badge says whether the accounts agree to the ledger\'s net assets.',
          'Choose an owner\'s name to open its Statement: the period beside Since inception, and the period by class of income. Download CSV saves it.',
          'Lock the book through the period\'s end first (its Close tab). Then, under Keep the period\'s allocation, choose Keep the allocation. It fixes each owner\'s share of the result for the days since the last period kept; it books nothing.',
          'Periods kept lists each one. To redo the newest, give a Reason for taking back and choose Take back, then keep it again. Earlier periods can be taken back only after the later ones.',
        ],
      },
      {
        title: 'Accrue the management fee and carried interest',
        steps: [
          'Choose the fund in the tree, then the Fund tab and Fees and carry. Set From and As Of to the period, usually a month.',
          'Management fee lists each owner with its Rate a year and its Fee for the period. An owner whose class has no fee, such as the general partner, bears none. Choose Book the fee to book the period\'s expense and payable.',
          'Under Carry terms, give Carry (%), Preferred return (% a year), whether it accrues Compounded or Simple, and Catch-up (%), then Save terms. 100 is a full catch-up; 0 is none.',
          'Carried interest runs the net assets of the owners who pay carry through the tiers as if paid out today: return of capital, preferred return, catch-up and the split. Carry earned on a liquidation today is what the carry receiver would get. It is the total of each investor\'s own waterfall, which the Waterfall part shows. Choose Book the carry to book the change since the last period; it is negative when carry has fallen.',
          'Accruals book only where fees and carry are kept here, set under Fund book. Where the administrator keeps them, the figures are a check against the administrator\'s. Accruals booked lists each one; booking a period again replaces it.',
        ],
      },
      {
        title: "Read a fund's waterfall, and one investor's, across its closes",
        steps: [
          'Choose the fund in the tree, then the Fund tab and Waterfall. Set As Of to the day to run it for. The waterfall is run as a liquidation of the fund\'s net assets on that day, with the carry terms saved under Fees and carry. The Fund and Investor buttons at the top switch between the two views.',
          'Fund shows the tiers added up over every investor that pays carry: Return of contributed capital, Preferred return, GP catch-up and the carry split, each with what passes Through the tier, what goes To the investors and what goes To the carry receiver. Carry earned on a liquidation today is the total, and it is the same figure as Carry earned on Fees and carry.',
          'Closes lists each investor close: the day, who it Admitted, the Commitments after, what was Paid in and Paid back to rebalance contributions, the Equalisation interest and the Fee catch-up. An earlier investor paid back at a close gets a return of capital that pays no preferred return; a later investor\'s preferred return starts on the day it paid in.',
          'By investor lists each investor with the close it Came in at, its Capital outstanding, Preferred outstanding, Share of liquidation, Carry, what goes To the investor and its Multiple. Choose an investor\'s name to open its own waterfall.',
          'Investor shows one investor, chosen in the Investor list: its tiers, and under Contributions, returns and preferred return every call and return from each close with the Days between them, the Preferred accrued, what was Paid to preferred and Paid to capital, and the Capital outstanding and Preferred outstanding after it. The last row grows the preferred return to the As Of day.',
          'An owner whose class pays no carry, such as the general partner\'s own commitment, is listed under Not in the waterfall. Where it says to set the carry terms, do that under Fees and carry first.',
        ],
      },
      {
        title: "Keep a fund's owners: classes, commitments, calls and distributions",
        steps: [
          'Choose the fund in the tree, then the Fund tab and Capital. Set From and As Of to the period.',
          'Under Record a class, an owner or a capital event, set Record to Class and give a Code, a Name, the Management fee (% a year), what the Fee is charged on and Carry, then Record. Leave the fee empty for a class that pays none, such as the general partner\'s own commitment.',
          'Set Record to Owner and give a Code, a Name, a Kind (Investor, Feeder fund, General partner, Affiliate or Other) and a Class. For a side letter, set Side letter fee to Its own rate and give Own fee (% a year).',
          'Set Record to Commitment, choose the Owner and give the Change in commitment and the Day.',
          'Set Record to Capital call and give the Total amount, the Purpose, whether it is Inside commitment or Outside commitment, and the Due day. It is shared among the owners by commitment, to the cent. Distribution works the same way, with its Character and whether it is Recallable.',
          'Set Record to Call received or Distribution paid when the cash moves: one Owner and an Amount, or every owner for all that is owed or payable.',
          'For a close after the first, record the new Owner, then set Record to Investor close. Choose the Owner, give the Commitment added and choose Add to the close, for each owner in it. Give the Equalisation rate (% a year), where the Interest goes to (The earlier owners or The fund) and whether to call the Management fee catch-up. What the close books shows each owner\'s Called before and Called after, what it Pays in or is Paid back, and the interest. Book the close records it as capital events, all or none.',
          'Transfer between owners moves the Part moved (%) of one owner\'s interest to another: commitment, calls and distributions all move.',
          'Owners shows each owner\'s Commitment, Called, Unfunded, Receivable, Distributed, Payable and Net contributed, with its management fee and its share of the result for the period, and whether the owners\' records agree to the ledger. To take an event back, give a Reason beside it under Capital events and choose Cancel event.',
          'Capital events book the ledger only where capital is kept here. Set that under Fund book; where the administrator keeps capital, the events are the owners\' record and the ledger comes from the administrator\'s entries.',
          'Capital events lists every event. On a call or a distribution, under Notices, choose Print for a notice a page per owner (save it as a PDF from the print dialog) or CSV for one row per owner. Each notice gives the owner\'s amount, its share of the total, and its unfunded commitment before and after.',
          'To load the administrator\'s capital activity instead of typing it, set Record to Capital activity file and choose the File (CSV): each row has a Date, an Investor (the owner\'s code or name), a Type and an Amount. What the file records lists the events it makes, and any problem is shown under it. Choose Record the file. Recording the same file again replaces its events, it does not add them twice.',
          'For a class whose owners hold units, set Ownership measured by to Units when you record the Class. Then set Record to Subscription for units or Redemption of units, choose the Owner, and give the Amount and the Price a unit: the units are the amount divided by the price. Capital accounts shows each unit class\'s units, net assets and value of a unit.',
        ],
      },
      {
        title: 'Book a journal by hand, approve it or void it',
        steps: [
          'Choose the book in the tree, then the Ledger tab and Manual journals. Journals in the tree does the same across every book, with templates, reversals, files, schedules and documents.',
          'Under New journal, set the Date and a Description, choose an Account on each line and enter a Debit or a Credit. Add a line adds one. Headings and control accounts are not offered: only the subledger posts to a control account.',
          'Difference must read zero. Choose Book journal. With maker-checker off the next run posts it as written; with it on, the journal shows Waiting for approval and is in no balance until a second person chooses Approve. The person who entered it cannot approve it.',
          'To take a journal out, enter a Reason and choose Reject (a waiting journal) or Void (a booked one, or your own waiting one). A voided journal stays in the list with who voided it and why.',
          'A journal dated on a locked day is booked in the first open day as a prior-day adjustment that names its day, and is listed under Prior-period adjustments.',
        ],
      },
      {
        title: 'Post a journal to any account from Journals',
        steps: [
          'Choose Journals in the tree. It opens on the Inbox tab; choose the New journal tab.',
          'Choose the Book, the Date and the Basis (All bases, or one basis only). Reverses on, when set, books the same lines turned round on that day. Give a Description.',
          'On each line choose an Account, enter a Debit or a Credit and a Memo. Add a line adds one. Currency shows the book\'s currency; the journal is in it.',
          'Under Documents and templates, Supporting documents attaches files to the journal. Start from a template fills the lines from a saved template; Save template keeps the lines under a name for every book of the client.',
          'Choose Book journal, or Save as draft to finish later (it waits on the Inbox under Drafts and recurring periods due, with Open and Discard).',
          'With maker-checker on, a journal over the client\'s amount waits for a second person. Set the amount under Maker-checker on the Inbox with Books without approval up to and Save amount.',
        ],
      },
      {
        title: 'Approve, reject, void, reverse or copy a journal',
        steps: [
          'Choose Journals in the tree. The Inbox lists under Waiting for your approval each journal, fund posting and schedule someone else entered; Yours: waiting or sent back lists your own.',
          'Choose Approve. To Reject, Void or Reverse, enter a Reason first; Reverse books the reversal on the Reverse on day.',
          'Copy opens New journal with the journal\'s lines. The History tab lists every journal with Book, Status, Kind and Account or words filters, and the fund postings decided.',
          'A capital event, investor close, fee or carry accrual, pickup or administrator file entered on a fund screen while maker-checker is on waits on the Inbox in the same way: Approve books it as entered, Reject or Withdraw books nothing.',
        ],
      },
      {
        title: 'Adjust a position\'s receivable or reclass it',
        steps: [
          'Choose Journals in the tree, then the Adjust a position tab.',
          'Choose the Book, Date and Description. On a line choose an account marked (by position), such as accrued interest or the interest reserve, then its Position; the other line is the account it moves against, or the same account on another position for a reclass.',
          'Choose Book adjustment. Cost, amortization and unrealized cannot be adjusted here: correct the trade or the mark.',
        ],
      },
      {
        title: 'Book journals from a file',
        steps: [
          'Choose Journals in the tree, then the Upload tab. Choose the Book and the File (CSV) with columns ref, date, description, account, debit, credit, and optionally memo, basis and reverses_on.',
          'What the file books lists each journal, or every problem with its row. Fix the file and choose it again until none are left, then choose Book the file. Nothing books if any journal is refused.',
        ],
      },
      {
        title: 'Set up a recurring journal or spread a prepaid amount',
        steps: [
          'Choose Journals in the tree, then the Recurring tab. Under New schedule choose the Book, a Name, the Kind (Fixed amount each period, or Spread a prepaid amount) and the Frequency.',
          'Choose the Debit and Credit accounts, the amount, Starts and Ends (a spread amount needs Ends), and optionally Stop once booked (cap) and Basis. Choose Set up schedule.',
          'Each period books on its end as a manual journal; the daily run books any that have ended, or choose Book what is due. To stop it, enter a Reason and End after, then choose End.',
        ],
      },
      {
        title: 'Receive agent notices and turn them into workflow drafts',
        steps: [
          'Choose Agent notices in the tree, then the Add notices tab. Choose Notice files (PDF with text, email .eml, HTML or text) or paste a notice under Or paste a notice, and choose Receive. Each notice is read, matched to a facility our books hold and put in the Queue; the file is also kept in Documents as an Agent notice, linked to the facility and its borrower.',
          'The Queue tab lists each notice with its Facility, Kind, Effective day, Global amount and Stage. Needs review says what is missing under To do. Choose a notice to open it.',
          'On the Notice tab, What was read lists each figure with how it was read and how sure the reader is, beside the notice with each figure outlined. Choose Correct to fix the Kind or a figure, then Save corrections.',
          'On the Facility tab, choose Confirm when the match is not sure, or Use this beside another facility, or pick one under Pick any facility we hold and choose Use this facility. A facility picked by hand is remembered for later notices with the same names.',
          'The Checks tab says whether the notice ties to the facility\'s global outstanding, its contract and its own arithmetic, and shows Our share by position. A Stop check blocks a draft.',
          'The Booking tab shows the workflow it becomes (Contract roll, Global paydown or Restructuring) and that workflow\'s preview. Choose Make a draft: it opens in Workflows to check, approve and book. Interest, PIK and fee notices have nothing to book: choose File. To Reject a notice, give Why reject it first.',
        ],
      },
      {
        title: 'Read the trial balance and an account\'s ledger',
        steps: [
          'Choose the book in the tree, then the Basis and the From day above the tabs. The period runs through the As Of date in the top bar, shown beside Through.',
          'Choose the Ledger tab, then Trial balance. Every account is listed under its heading with Opening, Debits, Credits and Closing; headings add up the accounts under them, and the totals show whether the ledger balances.',
          'Choose an account to open its ledger below: the balance brought forward, every line posted in the period and the running balance. Choose Close the ledger, or the account again, to close it.',
          'Day by day on the P&L tab shows each day by cause, with prior-day adjustments apart from the day\'s own P&L. Journal on the Ledger tab lists every entry with its lines.',
        ],
      },
      {
        title: 'Roll the investments forward and list the transactions',
        steps: [
          'Choose the book in the tree, then Positions and Roll-forward: each position from opening to closing fair value through purchases and PIK, proceeds, realized gain, amortized and change in unrealized, with its income. The book\'s roll adds them up, and Check is zero when the roll holds.',
          'Choose the Activity tab for every trade, paydown, payment, PIK, mark and manual journal in the period with its cash, cost, amortization and gain. Choose a Type to list one kind.',
          'Accrual and amortization by month adds up each position\'s daily interest, PIK and discount accreted. Lots relieved lists each lot a sale or paydown took from.',
        ],
      },
      {
        title: 'See the books as known at an earlier date',
        steps: [
          'Set As Of in the top bar to the day to read the books at. An entry counts on the day it belongs to, so a backdated booking shows on its own day once it is recorded, even when that day is locked.',
          'Set Known in the top bar to an earlier time to see the books as they stood then. The page works the books out from what was on record at that time and says so above the tabs; a booking recorded later is not in them.',
          'Clear Known, or set it to now, to run, lock or change the books. The books as known at an earlier time use the chart, posting rules and policies for every book as they are today.',
          'Books run through, above the tabs, says the last day the books were run when As Of is later.',
        ],
      },
      {
        title: 'See what needs doing before a workflow',
        steps: [
          'Choose Workflows in the tree. It opens on the Inbox tab.',
          'Needs attention lists each Awaiting your approval, Sent back, Roll due, Interest short, Interest unpaid, Negative accrual, Overlapping terms and Flags row with why it matters and when. Choose the Next step on a row: Review, Open draft, Start contract roll, Write off or reserve, Consider non-accrual, Review accruals, Fix terms or Close.',
          'Interest short or unpaid counts the positions with a payment due that came in short or not at all, and what is still owed.',
          'Drafts counts your own drafts; Awaiting approval counts bookings waiting for a second person, and says how many are yours to approve.',
          'Start a workflow has a card for New loan, Global activity, Contract roll, Cross transfer, Restructuring, Write off interest and Non-accrual. Books in scope lists each book\'s coverage, Locked through, Flags and Facilities. Recent bookings links to History.',
        ],
      },
      {
        title: 'Book a new loan, including one made in the past',
        steps: [
          'Choose Workflows in the tree, then the New loan tab.',
          'Under The loan choose the Fund. Under Borrower choose On file and search for the issuer, or New and give the new issuer\'s name and fields marked *. Open More security fields for the facility\'s other fields, such as its CUSIP. Give the Facility name (blank names it after the borrower), the day it was Funded on, the Face, the Price (%) (98 for 200 bps of OID), Matures and the Lien.',
          'Under Pricing periods choose the Base rate (Fixed rate for a fixed coupon), Floor (%), Day count and Pays. Each row is one period: From, Paid in (Cash, or PIK to add the interest to principal at the period end) and the Spread (bps) or Fixed rate (%). For a PIK toggle choose Add a period for each election: a PIK period from the day it starts, then a Cash period from the day it flips back.',
          'Under Fees and since funding choose Add a fee for an origination, closing or arrangement fee, and Add a paydown for principal repaid off schedule since funding. Leave Book past interest and PIK ticked to book each period already paid at what the books accrue: cash interest received on its pay date, PIK added to principal at its end.',
          'Choose Check. What it books lists the purchase, fees, interest, PIK and paydowns in date order, Interest contracts the contracts it writes, and the rail What this will book: Funded, OID, Fees received, Interest received, PIK capitalized, Paid down and Face today.',
          'Choose Book (or Request approval with maker-checker on). The fund\'s books run from the funding day. The loan appears under the fund, and under Facilities in the tree.',
        ],
      },
      {
        title: 'Write off or reserve interest that came in short or late',
        steps: [
          'Choose Workflows in the tree. On the Inbox, an Interest short or Interest unpaid row shows the payment and what is still owed; choose Write off or reserve. Or choose the Write off interest tab.',
          'Under Interest to write off or reserve choose the Fund, the Position and the day it is Booked on. What the position carries shows its interest receivable and reserve on each basis. Under Payments short or unpaid choose Use on a row to fill in the position and amount.',
          'Choose the Action: Write off (it will not be collected), Reserve (it may not be) or Release reserve (it was collected after all). Give the Amount and a Reason.',
          'Choose Check, then Book (or Request approval with maker-checker on). A cash basis books nothing. On the position\'s Activity, the payment reads Written off.',
        ],
      },
      {
        title: 'Put a position on non-accrual, or take it off',
        steps: [
          'Choose Workflows in the tree, then the Non-accrual tab, or choose Consider non-accrual on an Inbox row for a payment unpaid 90 days or more.',
          'Choose the Fund, the Position and the day it applies From. Choose the Action: Put on non-accrual or Take off non-accrual, and give a Reason.',
          'Choose Check. Put on shows the unpaid accrued interest it reverses on each basis. Choose Book. From that day the books stop accruing and amortizing, and interest received is taken straight to income.',
          'Take off non-accrual starts accrual again from the day you give. What was reversed is not put back; it is income when it is paid.',
        ],
      },
      {
        title: 'Post an interest payment, a principal draw, a principal payment or a fee on a facility',
        steps: [
          'Choose the facility under Facilities in the tree, then Post activity above its tabs, then Interest payment, Principal draw, Principal payment or Fee received. The posting opens in place of the tabs, with the facility already chosen. Close without posting goes back to the tabs. Agent notices, in the same menu, opens the notices read from loan agents.',
          'Give the day it is Received on (Drawn on for a draw) and the amount across the whole facility: Interest received, Draw amount, Paydown amount or Fee amount. Leave Interest received blank to book what each fund has accrued. Leave Global outstanding blank to read the facility\'s Current Outstanding Amount. A draw takes a Price (%), blank for par; a fee takes a Fee type.',
          'Funds that hold it lists each fund\'s Face, Share of our funds and Accrued interest. Each fund takes its share by face; give an Amount set by hand on a row to book that fund a different amount.',
          'Choose Check. Allocation by book lists each fund\'s share and amount, Journal entries the debits and credits each fund\'s books take on each basis, Impact by basis what each basis relieves and realizes, and the rail on the right What this will book and the Checks.',
          'Choose Book (or Request approval with maker-checker on). The page goes back to the facility\'s Activity tab, says Booked and that the books are running, and reads the ledger again when they finish.',
          'To post on one fund only, open its position and choose Post activity there: the amount is that position\'s own, with no split.',
        ],
      },
      {
        title: 'Roll a contract from its facility',
        steps: [
          'Choose the facility under Facilities in the tree, then its Accruals tab. Choose Roll on the contract. Or choose Post activity, then Contract roll.',
          'Contracts to roll lists the facility\'s floating contracts with no later contract after them, whenever they end, with the one you chose ticked. Give a New fixing (%), or leave it blank to read the base rate curve. Change New period ends if the period is not one reset.',
          'To change the new version\'s terms, choose Change terms and fill in Spread (bps), Floor (%), PIK rate (%) or Base rate. Blank keeps the old contract\'s value.',
          'Choose Check, look over New contract versions and the Checks, then choose Book. The old contract is marked Rolled and the facility\'s Accruals tab shows the new version once the books have run.',
        ],
      },
      {
        title: 'Find the operational tools for a fund or a position',
        steps: [
          'Choose the fund in the tree, then Post activity above its tabs. New loan and Cross transfer open in Workflows with the fund chosen. Capital call or distribution opens Fund, Capital; Management fee and carry opens Fund, Fees and carry; New journal opens Journals, New journal; Run the books opens Close. A fund with no books of its own yet shows Set up the fund\'s books in place of the first two.',
          'Choose a position, then Post activity. Interest payment, Principal draw, Principal payment and Fee received post on the position in place. Write off or reserve interest, Non-accrual and Cross transfer open in Workflows with the position chosen. Adjust a position opens Journals, Adjust a position.',
          'Post activity is shown to people who can manage the fund\'s books, with Known cleared.',
        ],
      },
      {
        title: 'Book global activity from Workflows',
        steps: [
          'Choose Workflows in the tree, then the Global activity tab.',
          'Under Set up choose the Facility and the Activity: Principal payment, Interest payment, Principal draw or Fee received. Fill in the day, the amount and Global outstanding as on the facility\'s own page.',
          'Choose Check. Allocation by book lists each fund\'s share and amount, Journal entries the debits and credits each fund\'s books take, Impact by basis what each basis relieves and realizes, and the rail on the right What this will book and the Checks.',
          'Choose Book. With maker-checker on, choose the Approver (or leave Anyone who can approve), add a Note to the approver and choose Request approval instead. A check marked with a cross stops it until cleared. Choose Back to set up, or Edit, to change what you filled in. The booking is listed on the Booked step.',
        ],
      },
      {
        title: 'Roll contracts to the next period',
        steps: [
          'Choose Workflows, then the Contract roll tab. The Roll calendar shows today and each contract ending in the window; change Ending from, Ending through or Books and choose Show contracts.',
          'Under Up for roll tick the contracts to roll. Give a New fixing (%) for each, or leave it blank to read the base rate curve. Change New period ends if the period is not one reset.',
          'To change the new version\'s terms, choose Change terms and fill in Spread (bps), Floor (%), PIK rate (%) or Base rate. Blank keeps the old contract\'s value.',
          'Choose Check, look over New contract versions and the Checks, then choose Book. The old contracts are marked Rolled.',
        ],
      },
      {
        title: 'Transfer positions to another fund',
        steps: [
          'Choose Workflows, then the Cross transfer tab.',
          'Choose the From fund, the To fund and the Transfer date. Tick the positions to move; give Face to transfer for part of one, or leave it blank for all of it. A Status of Blocked means the Inbox found a negative accrual: review it first.',
          'Choose Check. Each basis carries its own cost, unamortized discount, premium and fees, unrealized and accrued interest, with no gain.',
          'Choose Book.',
        ],
      },
      {
        title: 'Book a restructuring into new tranches',
        steps: [
          'Choose Workflows, then the Restructuring tab, then the Facility restructured and the day it was Restructured on.',
          'Choose the Method: Carry over (no gain) splits the carrying value over the tranches by face; Fair value (realize) sells the note at the tranches\' fair value.',
          'For each tranche pick its Facility on file, or leave it as New tranche and give its name. Give its Face across our funds, and a Price (%) at fair value. Choose Add a tranche for more, or Split evenly to share the note\'s face. The line under the table says whether the tranches tie to the note.',
          'Choose Check. Interest cut-off shows the note accruing through the day before and the tranches from the day. Then choose Book.',
        ],
      },
      {
        title: 'Save a workflow as a draft',
        steps: [
          'Fill in Set up on any workflow and choose Check.',
          'Choose Save as draft in the rail. Only you see your drafts; they are kept even while a check stops them.',
          'Open a draft from the Approve step under Your drafts, from Drafts on History, or from Sent back in the Inbox. Set up is filled in with what you saved and Check is worked out again from what is on file now.',
          'Choose Save draft to keep changes, or Discard draft to let it go.',
        ],
      },
      {
        title: 'Ask a second person to approve a booking (maker-checker)',
        steps: [
          'To turn maker-checker on or off, open a workflow\'s Approve step and choose Turn maker-checker on (it needs accounting.manage). While it is on, nobody books a workflow straight from Check.',
          'On Check, choose the Approver, add a Note to the approver and choose Request approval. With maker-checker off, choose Ask a second person to do the same.',
          'The approver sees it in the Inbox as Awaiting your approval and on the Approve step under Awaiting approval. They choose Review to open it on Check, then Approve and book, or give a Reason to send back and choose Send back.',
          'You cannot approve your own booking. Choose Take back to draft (or Take back on the Approve step) to change it before it is approved.',
        ],
      },
      {
        title: 'Roll back a booking or a transaction',
        steps: [
          'For a workflow booking, open the History tab under Workflows and choose the booking, or open the workflow\'s Booked step and choose Roll back on its row.',
          'A booking can be rolled back until its effective day is locked in a book it touches; after that the row says Locked.',
          'For one cash flow, open the book\'s Activity tab and choose Roll back on its row.',
          'Say why it is being rolled back and choose Roll back. The books run again; the booking stays listed as Rolled back. Choose Export on History for the bookings as a file.',
          'To book it again with changes, choose the rolled back booking on History and choose Reopen as a draft. It opens on Check with its inputs.',
        ],
      },
      {
        title: 'Have the assistant check, book or roll back a posting',
        steps: [
          'Open the assistant and say what happened in plain words, such as "we received 30,000 of interest on this facility today". It finds the fund, facility or position and works out the same Check the workflow screens show: each fund\'s share, the journal entries on each basis and the checks. Asking books nothing.',
          'Read what it shows and tell it to go ahead. A card under its reply lists what will be booked, the journal entries and any warning. Choose Confirm to book it; nothing is booked until you do.',
          'With maker-checker on, Confirm sends the booking to a second person instead, who approves it in the Inbox under Workflows.',
          'The same way it can roll a booking back with your reason, run a fund\'s books and post a manual journal: it says what will change, and you choose Confirm on the card.',
          'It books as you, so it needs your accounting.manage permission on the fund. Approving a booking or a journal, closing a month, capital calls and distributions, fee accruals and recurring journals stay on their screens.',
        ],
      },
      {
        title: 'Find accounting figures on a position',
        steps: [
          'Open the record of the position. The Accounting section lists, for each basis, the cost, amortized cost, unamortized discount, accrued interest, realized and unrealized gain, funded par and mode, from source Accounting engine.',
          'Each figure is kept for every day it held and is rewritten from the day a booking moves it, so As Of and Known read it as the books stood. A paydown or draw reaches the figures within a minute or two of being recorded.',
          'An election for one fund, position or security (lot relief, paydown relief, amortization, amortization recast, trade recognition or valuation) is a dated attribute in the same section. Set it on Setup, Policies, with Applies to one book, or on the facility.',
        ],
      },
      {
        title: 'Look at tax lots and how they are relieved',
        steps: [
          'Choose Ledger, then Tax lots, on a book or on a position. Relief and amortization in force names the methods each sale and paydown use.',
          'Each lot shows how long it has been held and its term, its face, cost, amortization, amortized cost, yield and maturity.',
          'Choose a lot in the Tax lots table to open it; the tree stops at funds and lists neither positions nor lots. Activity lists everything applied to the lot since it opened, Income what it earned in the period, and Relief where it falls in the order a sale would take lots and every relief from it.',
        ],
      },
      {
        title: 'Look at the chart of accounts and set a policy',
        steps: [
          'Choose Setup in the tree.',
          'Chart of accounts lists each account under its heading with its type, the statement it reports on, its Statement line (the NAV chart line it adds into on the Statements tab) and the roles posted to it. Posting rules shows the lines each event type posts on the Basis chosen.',
          'On Policies, under Set a policy, choose the Basis, the Policy (Lot relief on a sale, Lot relief on a paydown, Discount and premium amortization, Amortization when cash flows change, Trade recognition or Carrying investments at value), the Choice, what it Applies to (every book or one) and From, and choose Save policy.',
          'Run the books for the change to restate open days. Methods describes every choice.',
        ],
      },
      {
        title: 'Keep an IFRS or a Luxembourg tax ledger for a fund',
        steps: [
          'Open the book and choose the Close tab. Under the coverage table choose Change coverage, choose IFRS or Luxembourg tax as the Basis, the Coverage and the day Accounting starts, and choose Save coverage. Each basis is a ledger of its own from the same events, beside GAAP and Cash.',
          'Choose the basis above the tabs to read that ledger. IFRS starts on the same posting rules and policies as GAAP. Luxembourg tax starts with Carrying investments at value set to Lower of cost and value: a mark below cost writes the investment down, a later mark writes it back no further than cost, and a gain is booked only when it is realized.',
          'To change what either does, choose Setup, then Policies, and set a policy with that Basis; Posting rules shows its rules. The starting choices are a starting point to confirm with your auditor or tax adviser, not advice.',
          'On these ledgers the Fair value column is what the books carry (amortized cost plus what marks have posted), so on the tax ledger it can differ from the value on file.',
        ],
      },
      {
        title: 'Turn the accounting engine on or off, and make cash wait for the bank',
        steps: [
          'Choose Setup in the tree and choose the Engine tab. It says whether the engine is On or Off for the client, since when and why, how cash posts, what it runs and the history of every change.',
          'Under Turn it off, or change how cash posts (Turn it on while it is off), choose Engine On or Off and give a Reason.',
          'To post cash only once the bank confirms it, choose Cash waits for the bank Yes, from a day, and the From day. Cash flows dated that day or later post their cash to Cash awaiting bank; approving a pair on the cash reconciliation moves it to Cash on the bank\'s date, with any difference to Bank and cash differences.',
          'Choose Save engine setting. Off cancels queued runs and stops the watch and the daily run; every Accounting screen then says the engine is off, with Open Setup > Engine. On queues a run of every book.',
        ],
      },
      {
        title: 'See every position and its share of the P&L',
        steps: [
          'Choose the book in the tree and choose the Positions tab.',
          'Each row is a position: par, amortized cost, interest receivable and fair value at the As Of date, its P&L by cause and its share of the book\'s P&L. Ties says whether its roll-forward ties.',
          'Positions tie to the books compares the positions added up with the trial balance, account by account.',
          'Choose a position, in the table or under the book in the tree, to open it. Each position is named by the security it holds, and the tree shows the security\'s lien, coupon and maturity under its name.',
        ],
      },
      {
        title: 'Drill into a position',
        steps: [
          'Choose the position under its book in the tree, or from the book\'s Positions or Overview tab.',
          'Balances shows each balance from opening to closing with its movements, the P&L by cause, and the check that ties them. Against what is on file compares ours with the values loaded for the position.',
          'Accruals shows the rate in force and every term over the period, with where it came from. Choose Manage on the facility to change the terms.',
          'Below the terms, Accruals shows the commitment, what is drawn and what is undrawn at the end day against the unfunded commitment on file, and the unfunded fee accrued on the undrawn. Choose Set the unfunded rate on the facility to change the fee.',
          'Activity lists each accrual stretch, each amortization stretch and each trade, payment and mark in date order, with the interest receivable after each. Tax lots shows each lot with its amortized cost, holding period and reliefs.',
          'Interest due and received, on Activity, sets each payment\'s accrued interest against what was received for it: Settled, Owed back when a backdated paydown means more was received than the principal now earns, Short or Unpaid when less came in, Not yet due before the pay date, No rate on file when the position has no rate for it. A receipt above its own payment pays earlier ones still short first.',
        ],
      },
      {
        title: 'Read the books for one position or one facility',
        steps: [
          'Choose the position under its book in the tree. P&L, and Trial balance and Journal on Ledger, are the book\'s views kept to the position\'s own lines: its P&L each day by cause, only the accounts it posts to with the balance brought forward, and every entry with a line on it. Choose an account on Trial balance for the position\'s lines in it.',
          'Choose the facility under Facilities in the tree. Positions, Activity, P&L and Ledger (Journal, Trial balance and Tax lots) are the book\'s figures across every holder of the facility, added up over their books. Choose a holder on Overview, or a lot on Tax lots, to open it in its own book.',
          'With more than five holders, each day\'s accrual in a book is one line per account added up across the holders, so a single holder\'s share of it is on its own position.',
        ],
      },
      {
        title: 'Manage a facility\'s accrual terms',
        steps: [
          'Choose the facility under Facilities in the tree.',
          'Accruals shows the facility\'s total accrual and receivable, by holder and by contract.',
          'On Accruals, under Terms in play and interest contracts, choose Add a contract, or choose a contract and Change terms, fill in the Label, Kind, dates, Currency, Rate type, Base rate and Fixing (%), Spread (bps), Floor (%), PIK rate (%), PIK election, Unfunded rate (%), Exit fee (%), Day count, Resets, Frequency, Roll day, Interest day, Pays on, Principal every, Principal day, Rate set, Lookback (days) and Lookback counts, and choose Add the contract or Save the change. Every holder\'s book is queued to run.',
          'For a loan that resets monthly and pays quarterly, set Resets to Monthly and Frequency to Quarterly: each month is an interest period at its own rate, and the three are paid together. Interest day 15 pays on the 15th after the quarter ends; Principal every Monthly with Principal day 25 makes scheduled principal due on the 25th of each month, apart from interest.',
          'For a PIK toggle, add one contract per interest period at the rate the agreement sets for the election made: Fixed rate (%) 13 with PIK election Cash for a cash-pay period, Fixed rate (%) 16 with PIK election Full PIK for a PIK-pay period. Leave Ends blank on the current one.',
          'For a fee on what the borrower has not drawn, add a contract with Kind Unfunded (or Delayed draw), the Effective date, Unfunded rate (%) a year (0.5 for 50 basis points) and its Day count. It accrues no interest itself.',
          'For an exit (back-end) fee, enter the Exit fee (%) on the contract (2 for 2 percent of the principal repaid). On GAAP each lot accretes to face plus the fee over its life, and a repayment takes the fee into its proceeds. With no Exit fee (%) on file, the fee is income when it is received.',
          'For a multicurrency facility, give each contract its Currency (an ISO code such as EUR). Contracts in different currencies run side by side, and each lot accrues on the contracts in its own currency.',
          'For default interest, a covenant step-up or a pricing grid step, add a contract with Kind Rate adjustment, its Effective date and Ends, Rate added (bps), Adjustment for, Adjustment on (All principal, or Overdue amounts for default interest on interest past its pay date) and Adjustment paid (With the period or On demand); PIK election Full PIK pays it in kind. It adds to the rate for its days without starting a new interest period, so the fixing and pay dates stay.',
          'To set how scheduled principal is worked out, choose Change terms on the facility\'s contract and set Principal method (Fixed schedule, Percent of original, Percent of outstanding, Level payment or Bullet), Amortization (% a year) for the percent methods, and Prepayments (Inverse order, Direct order, or Pro rata to recast every installment). Adjustments, principal and discount shows what is in force.',
          'To amortize this facility\'s discount and premium differently from the book, under Adjustments, principal and discount choose the Basis, Discount and premium and When cash flows change (Prospective, or Retrospective to catch up to the re-solved yield), and choose Set for this facility. Every holder\'s book is queued to run.',
          'Positions starts with Global to held: the global commitment and outstanding, our par and share, the share held outside and each of our books. Par from global to held rolls each of them from opening to closing; Our balances rolls our books\' balances; under Tie-out and items to clear are our figures against what is on file and the open items: unfunded commitments, interest received ahead of accrual, differences from on file and holders accruing nothing.',
        ],
      },
      {
        title: 'Hold a piece of a split unitranche',
        steps: [
          'On the security, enter First-Out Share (60 for 60 percent) and First-Out Spread in basis points, or First-Out Fixed Rate for a fixed-rate loan, under Agreement Among Lenders. Enter Waterfall Trigger Date when a payment or bankruptcy default takes effect.',
          'On each position that holds a piece, set Unitranche Piece to First out or Last out. A deal tranche takes the same Unitranche Piece for its projected flows.',
          'Choose Run the books. The first-out accrues at its own spread or fixed rate with no PIK; the last-out accrues the rest of the borrower\'s interest on its share and all the PIK.',
          'Choose the facility under Facilities in the tree. Accruals shows Split under the agreement among lenders beside the chosen contract, and By holder the Piece each holder holds.',
        ],
      },
      {
        title: 'Accrue a bond on its coupon dates and book accrued interest on its trades',
        steps: [
          'On the security, under Coupon Terms, enter Interest Payment Frequency, Day Count Convention and the bond\'s Dated Date. Enter First Coupon Date when the first coupon is short or long, Penultimate Coupon Date when the last one is, and set End-of-Month Coupons when maturity is a month end and every coupon falls on one. Under Trading, enter Settlement Cycle Days (2 for T+2).',
          'With any of Dated Date, First Coupon Date or Penultimate Coupon Date on file, every holder accrues on the coupon periods, worked back from maturity, instead of calendar period ends. An odd period on Actual/Actual ICMA is measured against the regular periods it would have had.',
          'On a purchase or sale cash flow, enter Settle Date when it is not the trade\'s date (else the security\'s Settlement Cycle Days after it), Face Amount when it is not the amount paid, and Accrued Interest as the trade confirm states it. Accrued interest paid or received as its own cash flow takes the type Accrued interest bought or Accrued interest sold.',
          'Choose Run the books. A purchase between coupons adds the interest bought to interest receivable and the holder accrues from the settle date, so the coupon clears both; a sale takes the interest sold off it. With no accrued interest on file, the engine works it out from the coupon schedule and flags it; a stated amount that differs is flagged too.',
          'Choose the facility under Facilities in the tree. Accruals shows Coupon schedule beside the chosen contract: the dates on file, the Settlement cycle, the Coupon period the end day is in and the Coming coupons. Activity on the position shows Accrued interest bought or sold with the trade.',
        ],
      },
      {
        title: 'Read what the book owes on its credit facilities',
        steps: [
          'Link the credit facility to the fund (Facility of fund). Its draws, repayments and interest and fees paid are its Facility movements; only Settled ones are booked. Its rate is its own contract (Facility contracts) when it has one, else its pricing on file.',
          'Choose Run the books. What was drawn when the books start comes in as opening borrowings, and interest and the unused fee accrue each day on GAAP.',
          'Choose the book in the tree and choose the Financing tab. What is owed rolls each facility from opening to closing with what was drawn and repaid, the Commitment, Undrawn, what interest is Charged on and the Rate.',
          'Interest, fees and the sweep shows the interest and unused fee accrued and paid, what is Payable and the Expense; past the facility\'s reinvestment end, Sweep due is principal collected on the loans pledged to it less what was repaid. Tied to the trial balance compares the facilities with accounts 2200 and 2210.',
        ],
      },
      {
        title: 'Book up-front fees and positions in other currencies',
        steps: [
          'Load an up-front fee (OID, origination, closing or arrangement fee) as a cash flow of that type on the position, and choose Run the books. On GAAP it goes into the lot\'s cost and accretes to face over the life; on the Cash basis it is fee income when received.',
          'A fee received before the loan funds waits in deferred fee income and goes into the first lot bought. A position\'s Balances tab shows it under Deferred fee income until then.',
          'A position in another currency is accounted for in the book\'s currency at each day\'s exchange rate on file (FX rates). Load the spot rates for each day the position moves and for each month end, then choose Run the books.',
          'FX gain (loss) on a position\'s Balances tab and the book\'s Positions tab is the exchange gain realized when amounts settle or lots are relieved, and the month-end revaluation of what is still held. Activity shows each entry\'s Local cash and FX; Tax lots shows each lot\'s currency and the FX realized on its reliefs.',
          'A day with no exchange rate on file leaves the position out of the run and blocks Lock days until a rate is loaded. A rate more than a week old is used and flagged.',
        ],
      },
      {
        title: 'Change what is accounted for',
        steps: [
          'Open the book and choose the Close tab. Coverage is the last section.',
          'Under the coverage table choose Change coverage. In the dialog choose the Basis, Coverage and Accounting starts, and choose Save coverage.',
          'Once a day is locked the start day cannot move; the coverage can still change.',
        ],
      },
    ],
    terms: [
      { term: 'Reported only', meaning: 'The book\'s figures come from what is loaded. The engine does not keep its ledger.' },
      { term: 'Shadow', meaning: 'The engine keeps a ledger beside the books you keep elsewhere, to compare.' },
      { term: 'Book of record', meaning: 'The engine\'s ledger is the books.' },
      { term: 'Computed and posted', meaning: 'Entries in open days are computed and replaced on every run. Locking a day posts them.' },
      { term: 'Roll-forward', meaning: 'A balance from its opening to its closing, with each movement in between by cause: brought in, purchases and PIK, sales and paydowns, amortized, accrued, received, revalued.' },
      { term: 'Amortized cost', meaning: 'Cost plus the discount accreted, or less the premium amortized. It reaches face at maturity, and a gain is proceeds less the amortized cost relieved.' },
      { term: 'Effective interest', meaning: 'Amortization at one yield on amortized cost, less the coupon accrued (cash and PIK): slow at first and faster near maturity. The GAAP default.' },
      { term: 'Lot relief', meaning: 'Which tax lots a sale or paydown comes out of: first in first out, last in first out, highest or lowest cost, average, pro rata, specific lots or lowest tax.' },
      { term: 'Long-term', meaning: 'A lot held more than 365 days.' },
      { term: 'Up-front fee', meaning: 'A fee received when a loan is made (OID, origination, closing). On a basis that amortizes it lowers the lot\'s cost and accretes to face over the life, as interest.' },
      { term: 'Exit fee', meaning: 'A fee due on repayment, set by Exit fee (%) on the contract. On a basis that amortizes the lot accretes to face plus the fee, so a repayment at maturity has no gain or loss.' },
      { term: 'FX gain (loss)', meaning: 'For a position in another currency: realized when amounts settle or lots are relieved at a different exchange rate than they were booked at, and unrealized on what is still held, revalued at each month end.' },
      { term: 'Ties', meaning: 'P&L equals the change in what the position holds (cost, unrealized, receivables), less what was brought in, plus net cash.' },
      { term: 'Facility', meaning: 'The security a position is linked to. Every fund holding it accrues on its interest contracts.' },
      { term: 'Undrawn', meaning: 'What the borrower may still draw: the commitment less the face drawn. Repayments of a revolver can be drawn again; those of a term loan cannot.' },
      { term: 'Loan-funded interest', meaning: 'Interest the borrower pays by drawing on its commitment: new face at par that settles the interest receivable and uses the undrawn, where PIK adds face without using it.' },
      { term: 'Rate adjustment', meaning: 'A contract that adds a rate for its days (default interest, a covenant step-up, a pricing grid step) on all principal or only on interest overdue, without starting a new interest period.' },
      { term: 'Interest true-up', meaning: 'Each interest payment, accrued against received: what a backdated paydown or a short payment leaves owed back or still owed.' },
      { term: 'Restated by', meaning: 'How much the latest run moved the P&L of days the run before had already booked, with the backdated events that moved it.' },
      { term: 'Retrospective catch-up', meaning: 'When a lot\'s cash flows change, effective interest re-solves the yield from the lot\'s start and books the difference in carrying value at once, instead of spreading it over the life left (prospective).' },
      { term: 'Borrowings', meaning: 'What the book owes on the credit facilities it borrows on: a liability, with interest expense and unused fees accrued into Interest and fees payable on GAAP.' },
      { term: 'Charged on', meaning: 'What a facility charges interest on: what is drawn, or the minimum use times the commitment once the ramp ends, whichever is more.' },
      { term: 'Sweep due', meaning: 'After a facility\'s reinvestment end, principal collected on the loans pledged to it (or the whole book when none are linked) less what was repaid on it: what the waterfall still owes the lender.' },
      { term: 'First-out and last-out', meaning: 'The two pieces of a unitranche split under an agreement among lenders. The borrower pays one rate; the first-out earns a lower rate and is repaid first after a trigger, the last-out earns the rest.' },
      { term: 'Global outstanding', meaning: 'What the borrower owes every lender on a facility, ours and others. Global activity (an interest payment, a draw, a principal payment or a fee) is split by each fund\'s face over it, so our funds take only their part.' },
      { term: 'Carry over', meaning: 'Moving a holding at carrying value, with no gain: each basis moves its cost, unamortized discount, premium and fees, unrealized and accrued interest, and the lots keep their trade dates. A cross transfer always carries over; a restructuring may.' },
      { term: 'Roll back', meaning: 'Undoing a booking without deleting it: its cash flows are marked Rolled back and its contracts cancelled, as current knowledge. The books as known before still show it.' },
      { term: 'Blocking flag', meaning: 'An event the engine could not post: no account mapped, no posting rule, not in balance, or an unknown event type. It stops the next lock.' },
    ],
    tips: [
      'Changing coverage, running the books and locking days need the accounting.manage permission and write access to the fund.',
      'Booking or rolling back a workflow needs the accounting.manage permission and write access to every fund it touches. Booking works the plan out again from what is on file, so check the Preview first.',
      'Setting a policy needs the accounting.manage permission. The page sets a policy for every book or one book.',
      'Turning the accounting engine on or off needs the accounting.manage permission. While it is off nothing posts for the client: runs, manual journals, workflow bookings, capital events, locks, closes and GL batches are refused, and figures already posted stay as they were.',
      'The engine keeps the Cash and GAAP ledgers. On GAAP, interest accrues daily on each lot\'s face from the facility\'s terms, discount and premium amortize to maturity, and marks post unrealized. The general ledger feed and month close come next (docs/INVESTMENT_ACCOUNTING.md).',
      'A floating rate with no fixing or curve on file accrues nothing. Set the Fixing (%) on the facility\'s contract.',
      'PIK election: Cash pays the rate in cash; Full PIK pays the rate plus any PIK rate in kind; Partial pays the PIK rate (%) in kind out of the rate; Mandatory pays the PIK rate (%) in kind on top.',
      'The rate is set once for each interest period: at the contract\'s Resets (else its Frequency, else the facility\'s), ending on calendar period ends unless the contract has a Roll day, and cut at each contract\'s start and end. Frequency is how often interest is paid, and Interest day the day of the month it is paid.',
      'Rate set: In advance reads a term rate the lookback before the period starts. Lookback, Observation shift, Lockout and Payment delay compound the daily rate (SOFR, SONIA) on its own calendar and day basis. Lookback (days) counts business days of the index unless Lookback counts is Calendar days.',
      'PIK accrued in a period is added to principal at the period\'s end. When no PIK capitalization is booked for it, the engine adds it and flags it; book the PIK cash flow and the next run uses that instead.',
      'Book a commitment fee received as Cash flow type Commitment fee (it settles the fee receivable), interest paid by a draw as Loan-funded interest, and an amendment or termination of the commitment as Commitment increase or Commitment decrease. A draw is a Purchase.',
    ],
  },
];

/**
 * Guides that live with their feature instead of in this file: a mounted surface's
 * guide is in its manifest (SurfaceManifest.guide), and the web app registers it here
 * so the Guide panel, the chat prompt and get_app_guide read it like any other.
 */
const registered = new Map<string, PageGuide>();

/** Adds guides, replacing any registered before with the same id. */
export function registerPageGuides(guides: readonly PageGuide[]): void {
  for (const guide of guides) registered.set(guide.id, guide);
}

/** Every page guide: those written here, then those registered by features. */
export function pageGuides(): PageGuide[] {
  return [...PAGE_GUIDES, ...registered.values()];
}

const allGuides = () => [...pageGuides(), BASICS_GUIDE];

function segments(path: string): string[] {
  return (path.split('?')[0] || '/').split('/').filter(Boolean);
}

/** How well a pattern fits the path: a literal segment counts more than a wildcard. Null when it does not. */
function matchScore(pattern: string, pathParts: string[]): number | null {
  const parts = segments(pattern);
  const rest = parts[parts.length - 1] === '*';
  const fixed = rest ? parts.slice(0, -1) : parts;
  // A trailing '/*' needs at least one more segment; otherwise the lengths must agree.
  if (rest ? pathParts.length <= fixed.length : pathParts.length !== fixed.length) return null;
  let score = rest ? 0 : 1;
  for (let i = 0; i < fixed.length; i++) {
    if (fixed[i].startsWith(':')) score += 1;
    else if (fixed[i] === pathParts[i]) score += 4;
    else return null;
  }
  return score;
}

/** The guide for the page at this path, or null when none covers it. */
export function guideForPath(path: string | null | undefined): PageGuide | null {
  if (!path) return null;
  const parts = segments(path);
  let best: { guide: PageGuide; score: number } | null = null;
  for (const guide of pageGuides()) {
    for (const pattern of guide.paths) {
      const score = matchScore(pattern, parts);
      if (score !== null && (!best || score > best.score)) best = { guide, score };
    }
  }
  return best?.guide ?? null;
}

export function guideById(id: string): PageGuide | null {
  return allGuides().find((guide) => guide.id === id) ?? null;
}

function guideText(guide: PageGuide): string {
  return [
    guide.title,
    guide.summary,
    ...guide.tasks.flatMap((task) => [task.title, ...task.steps]),
    ...(guide.terms || []).flatMap((term) => [term.term, term.meaning]),
    ...(guide.tips || []),
  ].join(' ').toLowerCase();
}

/**
 * Guides that mention the topic's words, best first. The guide for `currentPath`, the
 * page the person is on, comes first whenever it mentions the topic at all: a question
 * asked on a page is about that page unless it names another.
 */
export function searchGuides(topic: string, limit = 3, currentPath?: string | null): PageGuide[] {
  const words = topic.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2);
  if (!words.length) return [];
  const current = guideForPath(currentPath)?.id;
  return allGuides()
    .map((guide) => {
      const text = guideText(guide);
      const title = guide.title.toLowerCase();
      const score = words.reduce((sum, word) => sum + (text.includes(word) ? 1 : 0) + (title.includes(word) ? 2 : 0), 0);
      return { guide, score: score > 0 && guide.id === current ? score + 1000 : score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.guide);
}

/** Where a guide's page is, for a link. Null when its first path has a wildcard. */
export function guideHref(guide: PageGuide): string | null {
  const first = guide.paths[0];
  return first && !first.includes(':') && !first.includes('*') ? first : null;
}

/** A guide as plain text for a model to read. */
export function guideAsText(guide: PageGuide): string {
  const lines = [`### ${guide.title}`, guide.summary];
  for (const task of guide.tasks) {
    lines.push(`- ${task.title}: ${task.steps.map((step, index) => `(${index + 1}) ${step}`).join(' ')}`);
  }
  if (guide.terms?.length) lines.push(`Terms: ${guide.terms.map((term) => `${term.term} = ${term.meaning}`).join(' | ')}`);
  if (guide.tips?.length) lines.push(`Tips: ${guide.tips.join(' ')}`);
  return lines.join('\n');
}

/** One line per guide: what each page is for and where it is. */
export function guideIndex(): Array<{ id: string; title: string; path: string | null; summary: string }> {
  return allGuides().map((guide) => ({ id: guide.id, title: guide.title, path: guideHref(guide), summary: guide.summary }));
}

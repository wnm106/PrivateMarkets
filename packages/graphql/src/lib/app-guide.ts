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
      title: 'Look at the data as it was on another date',
      steps: [
        'Set As Of at the top of the page to the date the data should be true for.',
        'Leave Known blank to use everything known today, or set it to see only what had been recorded by then, before later corrections.',
        'The status pill changes from Live to Historical while either date is in the past. The reset button returns As Of to today.',
        'Every screen and every assistant answer use these dates until you change them.',
      ],
    },
    {
      title: 'Find a record',
      steps: [
        'Type a name, code or identifier in the search box at the top.',
        'Choose a result to open its record.',
        'Or open its type in the sidebar and use the search above the list.',
      ],
    },
    {
      title: 'Ask the assistant',
      steps: [
        'Open the assistant with the button at the top right.',
        'It already sees the page you are on, every tab of it, and your dates, so you can ask about what is on screen without copying anything.',
        'Ask how to do something on any page and it answers from this guide.',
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
        'Choose a client under Client. Your home page and saved views are kept per client.',
        'If you belong to more than one client and none is chosen, for example after support mode runs out, No client chosen shows under the top bar. Choose Work in and the client, or Keep both to see both clients together for the rest of this sign-in.',
        'While both are shown, screens made for one client, the switch between a record and its surface, follows and your brief are off.',
      ],
    },
    {
      title: 'See only my book, or every record',
      steps: [
        'Scope at the top shows which records your lists show. It turns blue, with a filter mark, whenever a scope other than Every record narrows them.',
        'Open Scope and choose another scope, or Every record, to change your lists until you reload the app.',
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
    { term: 'Surface', meaning: 'A page built for one kind of work on one kind of record, such as the deal allocation or a fund close, with its views in tabs.' },
    { term: 'Certified', meaning: 'Signed off at a point in time. A certified page keeps showing what was signed off, even when data changes later, until it is reopened.' },
  ],
};

export const PAGE_GUIDES: PageGuide[] = [
  {
    id: 'home',
    title: 'Home',
    paths: ['/'],
    summary: 'Your briefing: what is waiting on you, what your agents and feeds did, and where to go next.',
    tasks: [
      {
        title: 'Choose what my home shows',
        steps: ['Choose Customize.', 'Turn sections on or off and pin the surfaces you work in.', 'Reset to default puts it back as it was.'],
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
  },
  {
    id: 'entity-list',
    title: 'Records of one type',
    paths: ['/:domain', '/funds', '/issuers', '/securities', '/investors', '/positions', '/deals'],
    summary: 'Every record of one type, such as funds or securities, with saved views, dashboards and data quality for that type.',
    tasks: [
      {
        title: 'Open a record',
        steps: ['Search or filter the list.', 'Choose a row, then Open record.'],
      },
      {
        title: 'Make a view',
        steps: [
          'Open the Views tab and choose New view. Give it a Name.',
          'Choose an entity under Entities, then tick the attributes to show. Related records are listed under the entity type they belong to.',
          'Under Columns, drag to change the order, set an Alias or a Source, or tick Lock left.',
          'Beside Order by, choose Add ordering for each column to order by. Rows that tie on the first are ordered by the next; the arrow moves an ordering earlier.',
          'Choose Save view.',
        ],
      },
      {
        title: 'Group records and total them',
        steps: [
          'On the Views tab, choose New view, or Edit on a view. Set Table type to Summary.',
          'Under Columns, set Summarize on each one: Group by, or a total such as Sum, Average, Weighted average, Minimum, Maximum, Count or Distinct count. The totals offered depend on what the attribute holds.',
          'Rows group by the Group by columns, first to last. Use + total to total one attribute a second way.',
          'Add ordering can order by a group, a total or Records, the number of records in a row.',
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
        title: 'Follow records and see only what you follow',
        steps: [
          'Press the bell in the Follow column to follow a record. A filled bell means you follow it; press it again to stop.',
          'In the box under the Follow heading, choose Following to list only what you follow, or Not following for the rest.',
          'Choose All in that box, or Clear above the list, to show every record again.',
        ],
      },
      {
        title: 'Add a record',
        steps: ['Choose + New Record at the top of the list.', 'Fill in the required fields and save. What you enter is kept as a manual source.'],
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
    terms: [
      { term: 'View', meaning: 'A saved table of one record type: either a list of records, or a summary that groups them and totals their attributes.' },
      { term: 'Summary', meaning: 'A view with one row for each combination of its Group by values. A record counts once in a row and once in the total. A record with related records in two groups is in both rows, so rows can add up to more than the total.' },
    ],
    related: ['record', 'data-quality'],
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
        title: 'See what changed',
        steps: ['Open the Activity tab for every change to the record, newest first, with who or what made it.', 'View Lineage shows the full history of every value.', 'Change As Of or Known at the top to see the record as it was.'],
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
      'How a deal\'s hold is split across our funds, and everything else about the deal in tabs: the IC memo, syndicate, closing, servicing, financials, performance, compliance and collateral.',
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
          'For a full before-and-after test of every rule, open the Compliance tab and start a Hypo run. A Hypo run never saves the allocation.',
        ],
      },
      {
        title: 'Certify the allocation',
        steps: ['When the allocation is final, choose Certify allocation and add a note.', 'The page then keeps showing what you certified. Reopen it, with a reason, to change it.'],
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
        title: 'Read the operating statement of a property',
        steps: [
          'On a real estate credit deal, open the Property financials tab. The figures at the top add up every property.',
          'Under them, pick the property under Property when the deal has more than one.',
          'Show Against underwriting sets the latest twelve months beside underwriting, with the difference and whether it is favorable, and the year to date beside the budget for the same months. Show Trend lists each twelve months in turn.',
          'Right-click a line for its source, or a total, a ratio or a difference for how it is worked out. A note under the statement says when a reported total does not match its lines.',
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
    summary: 'One fund\'s story in tabs: what it is worth, what it holds, how it is performing and whether it is within its limits.',
    tasks: [
      { title: 'Choose a fund', steps: ['Pick the fund in the list or tree on the left.', 'The open fund and tab are in the address, so you can share a link to them.'] },
      { title: 'Read a figure', steps: ['Right-click any figure to see its sources or how it is worked out.', 'Each tab\'s explanation is in this guide under On this page.'] },
    ],
  },
  {
    id: 'fund-rec-board',
    title: 'Reconciliation',
    paths: ['/fund-rec'],
    summary: 'Every fund\'s period close: whether its NAV ties to the administrator, what still blocks it and when it is due to be certified.',
    tasks: [
      { title: 'Open a fund\'s close', steps: ['Find the fund under Current closes. At risk and Blocked closes sort first.', 'Choose it to open its reconciliation.'] },
    ],
    related: ['fund-rec'],
  },
  {
    id: 'fund-rec',
    title: 'A fund\'s NAV close',
    paths: ['/fund-rec/:fundId'],
    summary: 'Reconcile one fund\'s period NAV against the administrator\'s pack, clear what breaks, and certify the close.',
    tasks: [
      {
        title: 'Close a period',
        steps: [
          'Start on Close status: it lists the steps to certify, who owns each, and what blocks certification.',
          'Open Breaks for everything between the NAV and sign-off in one list: checks that break, checks with a figure missing, review items still open and inputs not on file.',
          'Work each break in the tab it belongs to (positions, cash, fees, marks). Each says its cause and next step.',
          'When nothing blocks, choose Certify NAV and add a note.',
        ],
      },
      {
        title: 'Decide a difference',
        steps: ['Open the break in its tab, such as Positions vs administrator.', 'Agree accepts the administrator\'s figure; otherwise record why it differs. Your decision is kept in the close\'s notes.'],
      },
      {
        title: 'Reopen a certified close',
        steps: ['Choose Reopen and give a reason. The certification is kept in history with who reopened it and why.'],
      },
    ],
    terms: [
      { term: 'NAV pack', meaning: 'The administrator\'s quarter-end package: NAV bridge, trial balance, statements, investors\' capital accounts, fees, carry, valuations, capital activity, commitments and FX.' },
      { term: 'Ties / Breaks', meaning: 'Two figures that must agree do, or do not.' },
      { term: 'Partial', meaning: 'A part of the pack is on file but a figure or the notes are missing.' },
      { term: 'Blocks certification', meaning: 'A break that must be cleared or decided before the close can be certified.' },
    ],
  },
  {
    id: 'merge',
    title: 'Entity resolution',
    paths: ['/merge'],
    summary: 'Records of the same type that look like the same entity, scored by how alike they are, so you can merge the true duplicates. Records of different types, such as a position and its security, are never paired or merged. The older record is kept.',
    tasks: [
      {
        title: 'Merge duplicates',
        steps: [
          'Pick a type, or leave All types, and search by name if you need to.',
          'Review each pair. Very likely pairs are the closest matches.',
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
    id: 'data-quality',
    title: 'Data quality',
    paths: ['/quality'],
    summary: 'How complete and correct the data is: which rules fail, which values are missing or stale, and what changed.',
    tasks: [
      {
        title: 'Work the exceptions',
        steps: [
          'Open Exceptions, or choose a rule under Data quality by rule.',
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
          'Open the row. On Availability the records are listed under each kind of suggestion, such as Set to US Dollar, with how many records it covers. Tick Select all on that heading, or tick records one by one, then choose Approve selected or Reject selected.',
          'Each suggestion also sits beside the record it would change: choose Approve or Reject, or Open in run to see it with the rest of the run.',
          'Changes to rules are listed under Rule suggestions at the top of Quality.',
          'Your choices are kept on the run\'s review. When every change has one, choose Reviewer at the top of the page, then Finish review. Nothing changes until then.',
        ],
      },
      { title: 'Release an override', steps: ['Open Handoff, open an attribute and choose Clear override on a ready row, then Confirm clear.'] },
      { title: 'See what changed in a period', steps: ['Open Changes and set From. Comparing the prior date shows each value that moved.'] },
      {
        title: 'Ask the reviewer to look at what is failing',
        steps: [
          'Choose Reviewer at the top of the page, beside Rules. It shows how many reviews are waiting, and opens the reviewer in place of the cards\' results; choose it again, or any card, to go back.',
          'The first time, choose Set up the reviewer.',
          'Under Review plan, tick the groups it should decide. A group is one rule failing on one type of record, or one required attribute missing on a type; the ones worth most come first and are ticked for you. The line beside Ask the reviewer says how many records that covers and roughly what it costs.',
          'Say what it should look at, or leave the box empty, and choose Ask the reviewer.',
          'It decides each group once. A decision that covers many records shows on Availability as one heading over them, and on the records a rule fails as One decision for N records, with Approve all and Reject all.',
          'Choose Show reviews, then Review the proposals. Nothing changes until a person approves it.',
          'Tick Review new failures automatically to have records that begin failing reviewed after each data quality scan.',
          'After an upgrade, choose Update the reviewer to publish its workflow again from the latest template.',
        ],
      },
      { title: 'See or change the rules', steps: ['Choose Rules.'] },
    ],
    terms: [
      { term: 'Consensus', meaning: 'How much the sources agree about a value. Low consensus means sources disagree.' },
      { term: 'Stale', meaning: 'No source has sent a value newer than the rule allows.' },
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
    summary: 'The standard values a field may take, such as currencies or sectors, and the synonyms that map source spellings onto them.',
    tasks: [{ title: 'Add a value or synonym', steps: ['Open the list.', 'Choose Add value for a new standard value, or add Synonyms to a value so a source\'s spelling (such as Sr. Sec.) maps onto it.'] }],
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
          'Confirm the record type the rows are, then Confirm where each column goes. Columns matched with high confidence are already placed; check them and use Change on any that is wrong.',
          'Only a column the match is unsure of is marked Needs your decision. Choose the suggested field, Choose a different field or Don\'t load this column, then Confirm choice.',
          'Pick the as-of date to stamp on everything you load.',
          'Answer anything else under Needs your decision, such as a row that matches more than one record.',
          'Load. A confirmed column map is reused for the same columns next time.',
        ],
      },
      { title: 'Undo a load', steps: ['Open the file under Files and choose Undo. The load is reverted.'] },
    ],
    terms: [{ term: 'Staged', meaning: 'Checked and held, not yet written to live records. Write straight to live records skips staging; the load can still be reverted.' }],
    tips: ['Keep very large files to a few thousand rows per load.'],
  },
  {
    id: 'documents',
    title: 'Documents',
    paths: ['/documents'],
    summary: 'Agreements and reports read into their sections, tagged to the records they are about, and searchable by meaning.',
    tasks: [
      {
        title: 'Add a document',
        steps: ['Choose Add a document.', 'Choose the file and its Document type. Title, date and tags are optional; the title is taken from the document when left blank.', 'It is read, tagged and made searchable in the background. Status shows when it is ready.'],
      },
      {
        title: 'Ask the documents a question',
        steps: ['Type the question in the box, such as "what are the financial covenants?"', 'The answer cites the passages it came from; choose a citation to open the page.'],
      },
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
          'Under Start from, choose Blank document, Blank deck, Blank workbook, or a copy of a shipped example (Copy of Report to investors, Copy of Fund backing book, Copy of Investment Committee deck).',
          'Give it a Name; the Code fills in from it. Choose who it is For each (a copy of an example keeps its own record type), then choose Make the template.',
          'The template opens on the Design tab. It belongs to your client; runs use it as soon as it is made, and each Publish after that makes a new version.',
        ],
      },
      {
        title: 'Lay out a workbook (report designers)',
        steps: [
          'In a workbook, Insert offers Sheet, then the blocks a sheet can hold: Heading, Text, Figure cards, Table, Statement, Check, Only when… and For each row…. Charts are not written to Excel yet.',
          'Drag a block onto a sheet in the Outline or onto its page; it goes down the sheet in order with a blank row between. Put a sheet inside For each row… for one sheet per row, named from a field such as {{ entity_name }}.',
          "Select a sheet to set its Sheet name, whether the first table's header stays in view when scrolling, and its Tab colour.",
          "A table's totals and its columns worked out from other columns of the row (such as Fair value less Cost) are written as Excel formulas over the sheet's cells, each with the figure the report worked out, so the file opens with numbers and recalculates in Excel to the same figures.",
          'Under Workbook and theme, tick Write figures read from records as =TAP formulas for a workbook the Tapestry add-in keeps up to date.',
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
    summary: 'One document: its headings and text, and which records it is about.',
    tasks: [
      { title: 'Read a section', steps: ['Choose a heading in the outline to show its passages.'] },
      { title: 'Link it to a record', steps: ['Open About and add the record it is about.'] },
    ],
  },
  {
    id: 'assistant',
    title: 'Assistant',
    paths: ['/assistant', '/chat'],
    summary: 'Your conversations with the assistant and what it can reach.',
    tasks: [{ title: 'Pick up an old conversation', steps: ['Choose it in the history. It reopens with its messages.'] }, { title: 'Use the assistant on its own', steps: ['Open /chat. The assistant fills the screen, on a phone or in the iOS app. Right-click or long-press a value in an answer to open its sources.'] }],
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
    tasks: [{ title: 'Change a step', steps: ['Choose the step on the canvas and edit it.', 'Publish this version. Runs already started keep the version they began with.'] }],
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
      { title: 'Add a field to a type', steps: ['Open the type.', 'Add the attribute, give it a data type and say whether it is required.'] },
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
    id: 'admin-filters',
    title: 'Filters',
    paths: ['/admin/filters'],
    summary: 'Every saved population filter of this client, by entity type, in one place: what each selects, the records it selects now, and what uses it. Filters are also built and picked on each entity type\'s Views tab.',
    tasks: [
      {
        title: 'Find a filter',
        steps: ['Type in Search filters, or open an entity type in the tree. Each filter shows Certified or Not certified.', 'Choose the filter to open it.'],
      },
      {
        title: 'Make a filter',
        steps: [
          'Choose + New filter, then pick the Entity type it selects from.',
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
    ],
    terms: [
      { term: 'Certified', meaning: 'An administrator has checked the filter\'s definition. Only a certified filter can join a view scope, and the assistant can ask for it by its code.' },
    ],
  },
  {
    id: 'quality-rules',
    title: 'Data quality rules',
    paths: ['/quality/rules', '/quality/rules/new', '/quality/rules/:ruleCode'],
    summary: "The checks run on this client's records: the shared rules every client uses, and the client's own.",
    tasks: [
      {
        title: 'Add a rule for this client',
        steps: [
          'Choose + New Rule.',
          "Under Who this rule checks, choose This client's records only.",
          "Choose its Domain: any entity type this client has on, a shared one or the client's own. A type that is off for the client is refused; turn it on under Admin > Clients, Users & Roles > Features & Entities first.",
          'Give it a Name and a Code, say when an exception is raised under Conditions, and choose Create rule.',
        ],
      },
      {
        title: 'Switch a shared rule off for this client',
        steps: [
          'Open the shared rule.',
          'Fill in Why it does not suit this client and choose Switch off for this client. Choose Make our own rule to replace it.',
          'To undo it, choose Switch it back on for this client.',
        ],
      },
    ],
    terms: [
      { term: 'Shared', meaning: "A rule that checks every client's records. Only a tenant admin changes it." },
      { term: 'Shared, off here', meaning: 'A shared rule this client has switched off for its own records, with a reason.' },
    ],
    related: ['data-quality'],
  },
  {
    id: 'admin-compliance',
    title: 'Compliance rules',
    paths: ['/admin/compliance', '/admin/compliance/:ruleCode', '/admin/compliance/funds'],
    summary: 'The rule book every fund is tested against, the limit each fund applies, and where each rule stands now.',
    tasks: [
      { title: 'Change a fund\'s limit', steps: ['Open Fund Thresholds.', 'Set the limit for that fund and rule. Deals and capacity read it at once.'] },
      { title: 'See why a rule is near its limit', steps: ['Open the rule\'s result and choose it to see what contributes to it.'] },
    ],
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
    summary: 'Who can sign in to each client, what their roles let them do, which surfaces, tools, workflows, record types and fields the client uses, and how people sign in.',
    tasks: [
      { title: 'Give someone access', steps: ['Open Members & Roles and choose the client.', 'Choose Invite a user, enter their email and give them a role.'] },
      { title: 'Make a role for this client', steps: ['Open Members & Roles.', 'Choose New custom role for this client, name it and tick what it may do.'] },
      { title: 'Choose which record types a client uses', steps: ['Open Features & Entities and find the entity type.', 'Turn the type or its fields on or off for the client.', 'A type marked Not in this client\'s modules is off for a curated client: tick it to turn it on (tenant admins).'] },
      { title: 'Turn a surface, tool or workflow on or off', steps: ['Open Features & Entities and choose the client.', 'Find it under Surfaces, Tools or Workflows, above the entity types. Data Quality and Compliance are under Tools.', 'Tick it to turn it on, or clear it to turn it off. A client on the full catalog has everything on; choose Curated experience under Client experience on the Clients tab to turn things off.'] },
      { title: 'Give a client a set of features at once', steps: ['Open Clients and go to Client experience.', 'Choose the client, tick Curated experience and the modules it should have, and choose Save experience. Items switched on or off one at a time on Features & Entities are kept.'] },
      { title: 'Set up single sign-on', steps: ['Open Authentication (tenant admins only).', 'Add the identity provider, such as Microsoft Entra ID, with its metadata, and list the email domains that sign in through it.'] },
      { title: 'Close a record to everyone but some people', steps: ['Open Entity Access and find the record.', 'Assign a role to it. Only that role, and people granted it, can then open the record and every child under it.'] },
      {
        title: 'Show a team only its own book, such as direct lending deals',
        steps: [
          'Make a population for each entity type the team works in: on Admin, Filters choose + New filter (or on that type\'s Views tab use Filter and Save as new filter), then certify it. Only a certified population can join a scope.',
          'Open View Scopes, choose + New scope, give it a Name and Code, and under Entity type and Population add one population per type. Choose Save scope.',
          'Choose Role defaults and set the team\'s role to open with the scope. Set a role that sees everything, such as operations, to Every record. A person who stars a favorite under Scope opens with that instead.',
        ],
      },
    ],
    terms: [
      { term: 'Client', meaning: 'A firm whose data is kept apart from every other firm\'s. Everything you see is for the client chosen in your user menu.' },
      { term: 'View scope', meaning: 'Which records a person\'s lists show by default, such as direct lending only. It narrows lists of the entity types it names; a record\'s own page, totals and compliance still count every record. Anyone can switch to another scope or Every record with Scope in the top bar, and star one as their favorite to open with. To keep a record from someone, use Entity Access instead.' },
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
    summary: 'What the assistant, narratives and workflows spent on model calls: by day, request, conversation, subject, agent, feature, person and model, down to each call.',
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
    summary: 'The kinds of document the platform reads, and for each the template of sections its headings are tagged to.',
    tasks: [
      { title: 'Add a document type', steps: ['Choose New document type and name it.'] },
      {
        title: 'Build a template from examples',
        steps: ['Open the type and tick documents of this type under Documents of this type.', 'Choose Draw a template from the ticked documents, then adjust it: Add a section, Add a section under it, Move up or Move down.', 'Publish it. New documents of this type are tagged against it.'],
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

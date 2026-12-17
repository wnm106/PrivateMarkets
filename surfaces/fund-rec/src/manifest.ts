import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/**
 * Server-safe: no React, so the host can read it without loading the surface.
 *
 * Fund reconciliation reads the client's own NAV schema (statement lines, close and disposition
 * records), so it is a surface, switched on per client in the catalog.
 * It is open to every client that has it switched on: no `clients` list.
 */
export const manifest: SurfaceManifest = {
  code: 'fund-rec',
  title: 'Reconciliation',
  description: 'Each fund\'s close as a work queue: the agent reviews the administrator\'s pack, a controller decides what needs a person, and an approver certifies the NAV, in four sign-off points.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['FUND', 'FUND_CLOSE', 'REC_DISPOSITION', 'NAV_STATEMENT', 'NAV_LINE', 'POSITION', 'CASH_FLOW', 'BANK_TRANSACTION', 'CASH_MATCH', 'CASH_MATCH_RULE', 'CASH_ADJUSTMENT'],
  guide: {
    summary: 'The close work queue: every fund\'s period close by who has it now. The reconciling agent reads the administrator\'s pack, writes up each break and open item with a suggested decision, looks behind the ties and raises what the checks cannot see. A controller decides what needs a person on the Decision desk and submits the review; an approver certifies the NAV. My funds lists the funds that name you as controller or approver.',
    tasks: [
      {
        title: 'See what needs you across your funds',
        steps: [
          'Open Reconciliation. My funds lists the funds that name you as Fund Controller or NAV Approver; All funds lists every fund. Needs a person, With the administrator and Certified narrow the queue.',
          'Funds a person has to act on come first, the most NAV at stake at the top. With says who has the close now: Controller, Approver, Administrator or Agent.',
          'Needs you counts what you decide; Confirm what can be confirmed as the agent suggested; With admin what waits on the administrator; Verified the ties the agent looked behind. Largest open names the biggest thing waiting.',
          'Choose the button under Next (such as Decide 3, Confirm 7, Submit the review or Certify) to open the fund where that is done.',
        ],
      },
      {
        title: 'Get a queue of your own',
        steps: ['On the fund record, set Fund Controller to the sign-in email of the person accountable for the close and NAV Approver to the person who certifies.', 'Set Second Person Certifies when whoever submits the review must not be the one who certifies.', 'My funds then appears on the queue for each of them.'],
      },
      {
        title: 'Work a fund through its four sign-off points',
        steps: [
          'The bar across the top shows the four points: Pack in, Agent review, Controller review and Certify, each with who has it and when it is due. Choose a point to open its tabs; Next and Back move between points.',
          'Pack in opens Rec inputs: what is on file. A gap is a record to load, a pack to chase or a value to fill in by hand, not a break.',
          'Agent review shows Raised beyond the checks, Suggested decisions, Checked and found sound, and The agent\'s notes. The agent decides nothing.',
          'Controller review opens the Decision desk, with the evidence tabs beside it (NAV statement, Statement integrity, NAV pack, Fees, Positions vs administrator, Marks and accruals, Position roll-forward, Period drift).',
          'Certify opens Certification: Can the NAV be certified, What was decided and the Close calendar.',
        ],
      },
      {
        title: 'Submit the administrator\'s pack and start the review',
        steps: [
          'Open the fund and choose Pack in, which opens Rec inputs. Submit the administrator\'s pack is at the top.',
          'Choose the file under Pack file (PDF, Excel, CSV, Word or web page, up to 20 MB). Period end is the period now closing; clear it to take the pack\'s own latest balance sheet date.',
          'Choose Submit pack and start the review. The file is stored in Load data and the workflow named under the button starts on this fund: it reads the pack, loads it, reconciles it and hands it to the reconciling agent.',
          'Where a report trigger starts that workflow on its own, the pack is stored and left to the trigger so it is not reviewed twice. If no run appears, choose Start the review now.',
          'Review runs on this fund lists each run with its Status and Where it stands. Open the run shows every step; a run that Needs a person says Open the run to act. The reconciliation is read again when a run finishes.',
        ],
      },
      {
        title: 'See the file a review run processed',
        steps: [
          'Open Rec inputs. Under Review runs on this fund, the Pack column names the file each run processed.',
          'Choose the file name to open it under the runs. A PDF shows as sent (The file as sent); What was read shows each table the loader read from it, 50 rows at a time, with Previous and Next.',
          'Download saves the original file. Open in Load data opens the file\'s full load review. Close hides it.',
        ],
      },
      {
        title: 'Fill in a value the pack left out',
        steps: [
          'Open Rec inputs. Under Reconciliation inputs, an input with values missing shows Fill in and the number missing (for example Fill in 1 on Administrator and agent marks). On the Decision desk, a Not on file entry shows Fill in by hand.',
          'Choose Fill in. Each missing value is listed by record with How to enter it. Type the values you have under Enter.',
          'Give the Reason and where the figure comes from, then choose Save values. Each value is saved on its record as entered by hand, a source of its own, dated at the period end (As Of) and known from when you save (Known), with your name and reason. Nothing the files loaded is changed.',
          'The input then reads On file, by hand, and Marks and accruals marks the value by hand. Right-click it for who entered it, when and why.',
          'If the file later sends the value, the close uses the file\'s, and the entry shows Replaced by the file\'s value; a different figure becomes a review item. Choose the input\'s entered by hand button and Withdraw to take an entry back: it stays in the history at earlier Known dates.',
        ],
      },
      {
        title: 'Decide what needs you',
        steps: [
          'On the Decision desk, Needs you lists what a person decides: what the agent raised first, then the largest NAV at stake. Entries one finding explains sit under it.',
          'Pick an entry. The panel shows its figures, the Write-up and what the agent Suggests, the Cause and next step, and the controls.',
          'To take the suggestion, choose Record the suggestion. Or decide it yourself: Accept, Adjust or Query admin on a review item; Explain on a break, with why it is acceptable; Accept as noted, Adjust or Query admin on an agent finding, each with a note.',
          'An entry marked Held by a fix is not decided on its own: the cause is in our own load, so fix the load and reload. If you disagree, choose Set aside on the finding with a note.',
          'Choose the decision again (Undo, or Reopen for a break) to take it back. Next and Previous move through what is left.',
        ],
      },
      {
        title: 'Audit a finding or a suggestion from the data',
        steps: [
          'On the Decision desk pick the entry. Under the Write-up, Evidence: the rows this rests on lists each row the agent cited, what it shows and its figures. Right-click a figure for its sources; choose the row\'s name to open the tab that holds it.',
          'On the evidence tabs, a row carries a marker where something was said about it: Finding, Item, Break or Verified by the agent. Hover for what was said; choose it to go to the Decision desk, or to Agent review for a verified tie.',
          'So you can also start from the data: read Positions vs administrator, NAV statement, Statement integrity or Marks and accruals top to bottom and see what the agent and reviewers said on each row.',
        ],
      },
      {
        title: 'Compare our roll-forward with the administrator\'s',
        steps: [
          'Open Position roll-forward. Built from our transactions lists every position with its Result: Ties, Differs, Ending not built, No transactions or No administrator roll-forward, and the column Furthest apart.',
          'Click a position\'s name to open it under its row: both build-ups line by line (From our transactions, Administrator, as presented, and Ours less the administrator\'s), then the transactions on file for the period. Click the name again to close it.',
          'Right-click any figure of a roll-forward to see it worked out in the assistant panel: the beginning value, each movement signed as it moves the value, the ending value as their total, and what it is held against. Each amount opens its own sources.',
          'Ending not built means our transactions are on file but our accrued interest at period end is not (in our book or on the period\'s roll-forward), so our ending value cannot be worked out: it is never counted as a tie.',
          'Our side is built only from the transactions loaded on the position, whichever ledger they came from. A position with No transactions has nothing of ours to compare: load the period\'s transactions. A transaction marked In no column is of a type the roll-forward does not know.',
          'Not reached in our book is what our transactions leave of our own ending value: a transaction that was never loaded.',
          'A position that Differs is a review item on the Decision desk, named for the position with "period activity".',
        ],
      },
      {
        title: 'Confirm the agent\'s suggestions in a batch',
        steps: ['On the Decision desk choose Confirm in a batch. It lists entries below materiality whose suggestion a second source confirms and that move nothing in NAV.', 'Open any one to decide it yourself instead.', 'Choose Confirm as suggested (the button says how many). Each is recorded as its own decision, in your name.'],
      },
      {
        title: 'Submit the review and certify',
        steps: [
          'When nothing is left, choose Submit for certification, on the ribbon or on Certification. It records who submitted and when. Changing any decision afterwards takes the submission back; Take back the submission does it by hand.',
          'The approver opens Certification and reads Can the NAV be certified (each thing the standard asks, Met, Not met or To note) and What was decided.',
          'Choose Certify NAV and add a note. Where the fund has Second Person Certifies set, whoever submitted the review cannot certify it.',
        ],
      },
      { title: 'Look at another period', steps: ['Choose it under Period in the toolbar.'] },
      {
        title: 'Reopen a certified close',
        steps: ['Choose Reopen and give a reason. The certification is kept in history with who reopened it and why, and the review has to be submitted again.'],
      },
      { title: 'See where a figure comes from', steps: ['Right-click it. A figure read from several records lists them first; a count on the queue lists the funds or entries it counts.'] },
    ],
    terms: [
      { term: 'Sign-off point', meaning: 'One of the four places a close is signed off: Pack in and Agent review by the agent, Controller review and Certify by a person.' },
      { term: 'Needs you', meaning: 'An entry a person has to decide: an agent finding, a break, or a review item that is material, not confirmed by a second source, or that the agent suggests adjusting or querying.' },
      { term: 'Confirm in a batch', meaning: 'Entries below materiality whose suggested decision a second source confirms and that move nothing in NAV. A person still confirms them; each is recorded as its own decision.' },
      { term: 'Agent finding', meaning: 'Something the agent raised that no check or review item carries, such as a mark unchanged since an old valuation, or the one cause behind several entries. It holds certification until a person decides it.' },
      { term: 'Held by a fix', meaning: 'An entry whose cause is in our own load. It clears when the load is fixed and is not adjusted or accepted on its own.' },
      { term: 'Verified by the agent', meaning: 'A tie the agent looked behind and found sound, with what it compared it with. Nothing is asked of a person.' },
      { term: 'Submitted', meaning: 'The controller\'s sign-off: the review sent for certification, with who and when. Certification needs it.' },
      { term: 'NAV pack', meaning: 'The administrator\'s quarter-end package: NAV bridge, trial balance, statements, investors\' capital accounts, fees, carry, valuations, capital activity, commitments and FX.' },
      { term: 'Ties / Breaks', meaning: 'Two figures that must agree do, or do not.' },
      { term: 'With admin', meaning: 'Queried with the administrator; the close waits on their answer.' },
      { term: 'Write-up', meaning: 'What the agent found about a break or item: the cause, the evidence on file and the decision it suggests. It decides nothing until a person records it.' },
      { term: 'Explained', meaning: 'A break a person cleared with a note saying why it breaks and why that is acceptable. It stops blocking certification until its difference moves, and then it is open again.' },
      { term: 'Materiality', meaning: 'The size of difference that holds up certification: the larger of $5,000 and a number of basis points of reported NAV, 5 unless the fund sets its own.' },
    ],
    tips: ['The fund, the open tab, the entry picked and the queue filter are in the address, so a link opens the same view.'],
  },
};

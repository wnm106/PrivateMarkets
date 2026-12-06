import { SURFACE_SDK_VERSION, type SurfaceManifest } from '@tapestrai/surface-sdk';

/**
 * Server-safe: no React, so the host can read it without loading the surface.
 *
 * Fund reconciliation reads the client's own NAV schema (statement lines, close and disposition
 * records, cash matching records), so it is a surface, switched on per client in the catalog.
 * It is open to every client that has it switched on: no `clients` list.
 */
export const manifest: SurfaceManifest = {
  code: 'fund-rec',
  title: 'Reconciliation',
  description: 'Each fund\'s close: NAV, positions, roll-forward and cash against the administrator, worked in six stages to a certified NAV.',
  sdkVersion: SURFACE_SDK_VERSION,
  version: '1.0.0',
  domains: ['FUND', 'FUND_CLOSE', 'REC_DISPOSITION', 'NAV_STATEMENT', 'NAV_LINE', 'POSITION', 'CASH_FLOW', 'BANK_TRANSACTION', 'CASH_MATCH', 'CASH_MATCH_RULE', 'CASH_ADJUSTMENT'],
  guide: {
    summary: 'Every fund\'s period close: whether its NAV ties to the administrator, what still blocks it and when it is due to be certified. Open a fund to reconcile its period NAV against the administrator\'s pack, clear what breaks, and certify the close. The Funds tree beside it lists every fund in the close, so you can clear one fund\'s breaks and pick the next.',
    tasks: [
      { title: 'Open a fund\'s close', steps: ['Find the fund under Current closes. At risk and Blocked closes sort first.', 'Choose it to open its reconciliation. The Funds tree there lists every fund, so you can move from one to the next without coming back.', 'All funds goes back to the board.'] },
      {
        title: 'Clear the breaks of several funds',
        steps: [
          'The Funds tree on the left groups the funds in the close: To clear, Ready to certify, Awaiting the pack and Certified. The number beside a fund is its breaks not explained and items not decided. Type in Find a fund to narrow it.',
          'Choose a fund. Its reconciliation opens on Breaks, with the first thing to clear picked.',
          'The list To clear, largest first shows each break and open item with the agent\'s write-up. Use the filter above it to show To clear, With a suggestion, Explained or queried, or All.',
          'The panel beside the list shows the one picked: its figures, the Write-up and what it Suggests, the Cause and next step from the checks, and the controls to clear it. Choose Next and Previous to move through what is left.',
          'When the fund\'s list is clear, choose the next fund in the tree.',
        ],
      },
      {
        title: 'Clear a break or decide an item',
        steps: [
          'Pick it in the list on Breaks. Read the Write-up: the cause, the evidence and what the agent suggests, with its confidence.',
          'To take the suggestion, choose Record the suggestion. It is not recorded until you do.',
          'Or decide it yourself. For a review item, choose Accept, Adjust or Query admin; Adjust and Query admin need a note. For a break, write why it breaks and why that is acceptable, then choose Explain. An explained break stops blocking certification until its difference moves.',
          'Choose the decision again (Undo, or Reopen for a break) to take it back.',
        ],
      },
      {
        title: 'Close a period',
        steps: [
          'Work the stages in order: Inputs, NAV, Positions, Roll-forward, Cash, Sign-off. Each stage says the question it answers and opens its own tabs; Next and Back move between stages.',
          'Open Breaks. It leads with the verdict: whether the period can be certified, at the reconciliation\'s materiality. Checks that tie are a count; choose List them to see them.',
          'Work the list To clear, largest first, from the top. Each says where it stands, its write-up and who takes it. In the panel, Open on its tab opens the tab it belongs to.',
          'Reported NAV to proposed walks the reported NAV through each material item booked at our figure.',
          'When nothing blocks, choose Certify NAV and add a note.',
        ],
      },
      {
        title: 'Decide a difference',
        steps: ['Open the break in its tab, such as Positions vs administrator.', 'The review queue beside it lists the largest NAV effect first. Material marks an item at or above materiality, and Next says what settles it.', 'Accept takes the administrator\'s figure, Adjust proposes ours, and Query admin asks the administrator. Your decision is kept in the close\'s notes.'],
      },
      { title: 'Look at another period', steps: ['Choose it under Period in the toolbar.'] },
      { title: 'Match cash to the bank', steps: ['Open the Cash stage. Approve a proposed pair, or pick a bank transaction and the cash flows that make it up and pair them.', 'Book an adjustment, with a reason, for anything left.'] },
      {
        title: 'Reopen a certified close',
        steps: ['Choose Reopen and give a reason. The certification is kept in history with who reopened it and why.'],
      },
      { title: 'See where a figure comes from', steps: ['Right-click it. A figure read from several records lists them first; a count on the board lists the funds it counts.'] },
    ],
    terms: [
      { term: 'NAV pack', meaning: 'The administrator\'s quarter-end package: NAV bridge, trial balance, statements, investors\' capital accounts, fees, carry, valuations, capital activity, commitments and FX.' },
      { term: 'Ties / Breaks', meaning: 'Two figures that must agree do, or do not.' },
      { term: 'Partial', meaning: 'A part of the pack is on file but a figure or the notes are missing.' },
      { term: 'Blocks certification', meaning: 'A break that must be cleared or decided before the close can be certified.' },
      { term: 'With admin', meaning: 'A review item queried with the administrator; the stage waits on their answer.' },
      { term: 'Write-up', meaning: 'What the NAV workflow\'s agent found about a break or item: the cause, the evidence on file and the decision it suggests. It decides nothing until a person records it.' },
      { term: 'Explained', meaning: 'A break a person cleared with a note saying why it breaks and why that is acceptable. It stops blocking certification until its difference moves, and then it is open again.' },
      { term: 'Materiality', meaning: 'The size of difference that holds up certification: the larger of $5,000 and a number of basis points of reported NAV, 5 unless the fund sets its own.' },
      { term: 'Capital and operations', meaning: 'The NAV change split into what investors put in or took out (calls, distributions, other capital) and the rest, which is the fund\'s performance.' },
    ],
    tips: ['The fund, the open tab and the break picked are in the address, so a link opens the same close, tab and break.'],
  },
};

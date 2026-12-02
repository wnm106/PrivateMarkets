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
    summary: 'Every fund\'s period close: whether its NAV ties to the administrator, what still blocks it and when it is due to be certified. Open a fund to reconcile its period NAV against the administrator\'s pack, clear what breaks, and certify the close.',
    tasks: [
      { title: 'Open a fund\'s close', steps: ['Find the fund under Current closes. At risk and Blocked closes sort first.', 'Choose it, or its Continue button, to open its reconciliation on the first stage with something to settle.', 'All funds goes back to the board.'] },
      {
        title: 'Close a period',
        steps: [
          'Work the stages in order: Inputs, NAV, Positions, Roll-forward, Cash, Sign-off. Each stage says the question it answers and opens its own tabs; Next and Back move between stages.',
          'Open Breaks (in Sign-off) for everything between the NAV and sign-off in one list: checks that break, checks with a figure missing, review items still open and inputs not on file.',
          'Work each break in the tab it belongs to (positions, cash, fees, marks). Each says its cause and next step.',
          'When nothing blocks, choose Certify NAV (or Certify with proposed adjustments).',
        ],
      },
      {
        title: 'Decide a difference',
        steps: ['Find it in the Review queue beside the tab.', 'Choose Accept, Adjust or Query admin, and add a Note for the file. Show all lists every item, not only the stage\'s.'],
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
    ],
    tips: ['The fund and the open tab are in the address, so a link opens the same close and tab.'],
  },
};

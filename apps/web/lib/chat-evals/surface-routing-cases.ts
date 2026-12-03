import type { SurfaceRoutingCase } from './surface-routing';

/**
 * The questions the surface routing eval asks, each from the home page. Records are named as
 * they are on the hosted project's client with data (BILL_MCMahON). Change them here when the
 * data changes; the runner resolves each name to its id and fails a case whose record is gone.
 */
export const SURFACE_ROUTING_CASES: SurfaceRoutingCase[] = [
  {
    name: 'fund',
    question: 'What stands out on Halyard Senior Credit Fund II right now? Any liquidity or concentration concerns?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Fund surface',
  },
  {
    name: 'clo',
    question: 'Anything worrying on Granite Peak CLO 2023-1?',
    recordName: 'Granite Peak CLO 2023-1',
    expectSurface: true,
    surfaceName: 'CLO Manager',
  },
  {
    name: 'deal',
    question: 'How is syndication going on Project Halyard? How much is still to place?',
    recordName: 'Project Halyard',
    expectSurface: true,
    // The deal's surface definition (DEAL_PIPELINE), as surface_definitions names it.
    surfaceName: 'Deal record',
  },
  {
    // The Allocation tab's booking: whether the saved allocation is booked into the funds' positions.
    name: 'deal booked positions',
    question: 'Is the allocation on Project Halyard confirmed, and how much of it is booked into the funds\' positions?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Servicing tab's projected cash flows and rate build, from the cashflow engine.
    name: 'deal servicing',
    question: 'When is the next projected payment on Project Halyard, how much is it, and what rate is the term loan accruing at?',
    recordName: 'Project Halyard',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // The Financials tab: reported quarters, then the borrower's forecast plans after the last one reported.
    name: 'deal financials',
    question: 'What does Cormorant Supply forecast for revenue over the next four quarters on Project Cormorant, and how does that compare with the last quarter it reported?',
    recordName: 'Project Cormorant',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    // A real estate credit deal's Property financials tab: the full operating statement against underwriting.
    name: 'deal property financials',
    question: 'On Harborview Medical Office, how do the medical office building\'s real estate taxes and NOI for the latest twelve months compare with underwriting, and what is DSCR on NOI and on net cash flow?',
    recordName: 'Harborview Medical Office',
    expectSurface: true,
    surfaceName: 'Deal record',
  },
  {
    name: 'ocio',
    question: 'Is the Commonwealth Teachers’ Retirement program on track against its mandate targets and deployment pace?',
    recordName: 'Commonwealth Teachers\' Retirement',
    expectSurface: true,
    // No surface rule opens a client program on it: read_surface lists it under alsoOn.
    surfaceName: 'Client Management',
  },
  {
    // A credit facility opens on no surface of its own: read_surface lists the Operations hub under alsoOn.
    name: 'operations facility',
    question: 'How much headroom is left in the borrowing base on the Funding I senior secured revolver, and is any concentration limit breached?',
    recordName: 'Funding I senior secured revolver',
    expectSurface: true,
    surfaceName: 'Operations',
  },
  {
    name: 'ocio pipeline',
    question: 'For Project Lantern in the commitment pipeline, how much of our hold is staged and does it need attention?',
    recordName: 'Project Lantern',
    expectSurface: true,
    // The deal opens on its own deal record; read_surface lists Commitment Pipeline under alsoOn.
    surfaceName: 'Commitment Pipeline',
  },
  {
    // The open deal's sleeves: a withdrawn plan (previousPlan) and whether Stage again can resubmit it.
    name: 'ocio pipeline withdrawn plan',
    question: 'On Project Lantern in the commitment pipeline, has any sleeve withdrawn its funding plan, and can it be staged again?',
    recordName: 'Project Lantern',
    expectSurface: true,
    surfaceName: 'Commitment Pipeline',
  },
  {
    name: 'report',
    question: 'Does the report to investors for Halyard Senior Credit Fund II tie out, and what are its headline figures?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    // A standalone surface: a fund with a report template set up is covered, listed under alsoOn.
    surfaceName: 'Reports',
  },
  {
    // The Design tab: the template's blocks, charts, queries and theme, from the same tab builder.
    name: 'report design',
    question: 'How is the report to investors for Halyard Senior Credit Fund II laid out: which charts and tables does it have, and what font does it use?',
    recordName: 'Halyard Senior Credit Fund II',
    expectSurface: true,
    surfaceName: 'Reports',
  },
  {
    name: 'many records',
    question: 'How many active funds do we have, by strategy?',
    expectSurface: false,
  },
];

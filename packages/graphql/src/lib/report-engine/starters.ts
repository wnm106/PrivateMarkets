/**
 * What a new template can start from: a blank document, a blank deck, or a copy of a
 * shipped example (templates/*.json). A copy is the client's own template from then
 * on; the shipped one is left as it is. Pure, so the Reports page lists the same
 * starters the server makes.
 */
import type { ReportDefinition } from './definition';
import { blankDeck, blankDocument, blankWorkbook } from './edit';
import companyTearSheet from './templates/COMPANY_TEAR_SHEET.json';
import fundBackingBook from './templates/FUND_BACKING_BOOK.json';
import fundInvestorReport from './templates/FUND_INVESTOR_REPORT.json';
import icDeck from './templates/IC_DECK.json';

export interface ReportStarter {
  key: string;
  label: string;
  canvas: 'document' | 'deck' | 'workbook';
  hint: string;
  /** The record type a copy of an example belongs to; a blank template takes the one chosen. */
  domainCode?: string;
  make: (code: string, name: string, domainCode: string) => ReportDefinition;
}

const copy = (source: unknown) => (code: string, name: string): ReportDefinition => ({ ...(JSON.parse(JSON.stringify(source)) as ReportDefinition), code, name });

export const REPORT_STARTERS: ReportStarter[] = [
  { key: 'BLANK_DOCUMENT', label: 'Blank document', canvas: 'document', hint: 'Pages that flow: a PDF, with tables that continue over pages.', make: blankDocument },
  { key: 'BLANK_DECK', label: 'Blank deck', canvas: 'deck', hint: 'Slides with frames at exact positions: PowerPoint and PDF.', make: blankDeck },
  { key: 'BLANK_WORKBOOK', label: 'Blank workbook', canvas: 'workbook', hint: 'Sheets of tables and figures with live Excel totals: Excel and PDF.', make: blankWorkbook },
  { key: 'FUND_INVESTOR_REPORT', label: 'Copy of Report to investors', canvas: 'document', domainCode: 'FUND', hint: "A fund's quarterly report: statements with tie-outs, portfolio, commitments and capital.", make: copy(fundInvestorReport) },
  { key: 'FUND_BACKING_BOOK', label: 'Copy of Fund backing book', canvas: 'workbook', domainCode: 'FUND', hint: "A fund's figures in Excel: statements, holdings by industry, commitments, partners' capital and activity.", make: copy(fundBackingBook) },
  { key: 'COMPANY_TEAR_SHEET', label: 'Copy of Company tear sheet', canvas: 'workbook', domainCode: 'ISSUER', hint: 'A portfolio company on one sheet: profile, credit figures, facilities and our hold, then quarterly results, covenant tests and our positions by fund.', make: copy(companyTearSheet) },
  { key: 'IC_DECK', label: 'Copy of Investment Committee deck', canvas: 'deck', domainCode: 'DEAL', hint: "A deal's IC review: summary, thesis, risks, financials, structure, our position and approvals.", make: copy(icDeck) },
];

export const starter = (key: string) => REPORT_STARTERS.find((s) => s.key === key);

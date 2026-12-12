import type { ExcelAuth } from './auth';
import { SignedOutError } from './auth';

export { readReportStamp, SETTINGS_SHEET_NAME, type ReportStamp } from '@tapestrai/graphql/src/lib/report-workbook-stamp';

/**
 * Run for another record (docs/EXCEL_ADDIN.md): a report workbook carries the template
 * and record it was built from on its Live settings sheet. The pane asks the server to
 * build the same template for another record, and swaps the report's sheets for the
 * new ones, leaving the person's own sheets alone. Pure, apart from the request.
 */

export interface WorkbookFile {
  subject: { id: string; code: string; name: string; domain: string };
  asOfDate: string;
  fileName: string;
  xlsx: string;
  sheets: string[];
}

export interface SheetSwap {
  /** The report's sheets now in the workbook, to delete. */
  remove: string[];
  /** Where the new sheets go: where the old report's first sheet was. */
  position: { type: 'Beginning' } | { type: 'After'; relativeTo: string };
  /** Excel keeps at least one sheet: add a placeholder while the report has every sheet. */
  needsPlaceholder: boolean;
  /** New sheets whose names a sheet of the person's own already has. */
  clashes: string[];
}

const lower = (name: string) => name.toLowerCase();

/** How to swap the old report's sheets for the new report's, given the workbook's sheets in order. */
export function planSheetSwap(existing: string[], oldReport: string[], newReport: string[]): SheetSwap {
  const old = new Set(oldReport.map(lower));
  const remove = existing.filter((name) => old.has(lower(name)));
  const kept = existing.filter((name) => !old.has(lower(name)));
  const keptLower = new Set(kept.map(lower));
  const clashes = newReport.filter((name) => keptLower.has(lower(name)));
  const first = existing.findIndex((name) => old.has(lower(name)));
  let before: string | null = null;
  if (first > 0) {
    for (let i = first - 1; i >= 0; i -= 1) {
      if (!old.has(lower(existing[i]))) { before = existing[i]; break; }
    }
  } else if (first < 0 && kept.length) {
    before = kept[kept.length - 1];
  }
  return {
    remove,
    position: before ? { type: 'After', relativeTo: before } : { type: 'Beginning' },
    needsPlaceholder: kept.length === 0,
    clashes,
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The report routes, as the signed-in person. */
export class ReportsClient {
  constructor(
    private readonly endpoint: string,
    private readonly auth: Pick<ExcelAuth, 'getAccessToken'>,
    private readonly fetchImpl: Fetch = (input, init) => fetch(input, init),
  ) {}

  async buildWorkbook(input: { templateId: string; entityId: string; asOfDate: string }): Promise<WorkbookFile> {
    let token = await this.auth.getAccessToken();
    if (!token) throw new SignedOutError();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ action: 'workbook', ...input }),
        });
      } catch {
        throw new Error('Tapestry could not be reached.');
      }
      if (response.status === 401 && attempt === 0) {
        token = await this.auth.getAccessToken(true);
        if (!token) break;
        continue;
      }
      const body = await response.json().catch(() => null) as (WorkbookFile & { error?: string }) | null;
      if (!response.ok || !body?.xlsx) throw new Error(body?.error || `Tapestry returned ${response.status}.`);
      return body;
    }
    throw new SignedOutError('Your Tapestry sign-in has ended. Open the Tapestry pane and sign in again.');
  }
}

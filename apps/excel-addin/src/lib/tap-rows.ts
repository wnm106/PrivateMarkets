import { Batcher, sendByKnown } from './batcher';
import { isoDateToSerial, parseAsOf, parseKnown } from './excel-date';
import type { GraphQLClient } from './graphql';
import { errorResult, type CellResult } from './tap-client';

/**
 * The table functions (docs/EXCEL_ADDIN.md, "Tables that follow a record"): a query of a
 * published report template, run for the record in a cell.
 *
 *   =TAPESTRAI.ALLROWS(query, field, record, as_of, template, [across], [known])  every row's field, spilled
 *   =TAPESTRAI.ROWFIELD(query, field, n, record, as_of, template, [known])        the nth row's field, "" past the end
 *   =TAPESTRAI.ROWCOUNT(query, record, as_of, template, [known])                  how many rows the query matched
 *
 * Known is the date Tapestrai's knowledge is read as at; blank is what it knows now.
 * Every cell naming the same query, record and dates shares one read.
 */

export interface TapRowsRequest {
  templateId: string;
  query: string;
  record: string;
  asOfDate: string | null;
  /** The Known date, YYYY-MM-DD; null or absent reads what Tapestrai knows now. */
  knowledgeDate?: string | null;
}

export interface TapRowsAnswer {
  ok: boolean;
  error: string | null;
  message: string | null;
  rows: Array<Record<string, unknown>> | null;
  total: number;
  /** The fields each row can have. A field left blank in every row is still one of them. */
  fields?: string[] | null;
  recordName: string | null;
}

export const TAP_ROWS_QUERY = `query TapRows($requests: [TapRowsRequestInput!]!, $knowledgeDate: DateTime) {
  tapRows(requests: $requests, knowledgeDate: $knowledgeDate) { ok error message rows total fields recordName }
}`;

/** The server takes at most 50 distinct queries at once. */
const MAX_BATCH = 50;

type Scalar = number | string | boolean;
export type MatrixResult = { ok: true; value: Scalar[][] } | { ok: false; error: 'value' | 'na'; message: string };

const text = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** A field's value for a cell: dates as Excel dates, blanks as "". */
export function excelValue(value: unknown): Scalar {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' && ISO.test(value)) return isoDateToSerial(value) ?? value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') return value;
  return JSON.stringify(value);
}

export function rowsRequest(query: unknown, record: unknown, asOf: unknown, template: unknown, known?: unknown): { ok: true; request: TapRowsRequest } | { ok: false; result: { ok: false; error: 'value' | 'na'; message: string } } {
  const q = text(query);
  const r = text(record);
  const t = text(template);
  if (!q) return { ok: false, result: { ok: false, error: 'value', message: 'Name one of the template’s queries, such as "tranches".' } };
  if (!r) return { ok: false, result: { ok: false, error: 'na', message: 'Pick a record.' } };
  if (!t) return { ok: false, result: { ok: false, error: 'value', message: 'Point at the Template id cell on Live settings.' } };
  const date = parseAsOf(asOf);
  if (!date.ok) return { ok: false, result: { ok: false, error: 'value', message: date.message } };
  const knownDate = parseKnown(known);
  if (!knownDate.ok) return { ok: false, result: { ok: false, error: 'value', message: knownDate.message } };
  const request: TapRowsRequest = { templateId: t, query: q, record: r, asOfDate: date.date };
  if (knownDate.date) request.knowledgeDate = knownDate.date;
  return { ok: true, request };
}

function failure(answer: TapRowsAnswer): { ok: false; error: 'value' | 'na'; message: string } | null {
  if (answer.ok && answer.rows) return null;
  return { ok: false, error: answer.error === 'value' ? 'value' : 'na', message: answer.message || 'The rows could not be read.' };
}

function hasField(answer: TapRowsAnswer, field: string): boolean {
  if (answer.fields?.length) return answer.fields.includes(field);
  // No list of fields: only a field no row has, when there are rows, is unknown.
  return !answer.rows?.length || answer.rows.some((row) => Object.prototype.hasOwnProperty.call(row, field));
}
const noField = (answer: TapRowsAnswer, name: string) => ({ ok: false as const, error: 'value' as const, message: `The query has no field "${name}". It has ${(answer.fields?.length ? answer.fields : Object.keys(answer.rows?.[0] ?? {})).join(', ')}.` });

/** Every row's field as one column, or one row when `across`. No rows is one blank cell, so nothing spills. */
export function columnOf(answer: TapRowsAnswer, field: unknown, across: unknown): MatrixResult {
  const failed = failure(answer);
  if (failed) return failed;
  const name = text(field);
  if (!name) return { ok: false, error: 'value', message: 'Name a field, such as "TRANCHE_SIZE".' };
  const rows = answer.rows!;
  if (!hasField(answer, name)) return noField(answer, name);
  const values = rows.map((row) => excelValue(row[name]));
  if (!values.length) values.push('');
  return { ok: true, value: across === true || text(across).toUpperCase() === 'TRUE' ? [values] : values.map((v) => [v]) };
}

/** The nth row's field (from 1), or "" when the query has fewer rows: a table with room for more rows shows blanks. */
export function fieldAt(answer: TapRowsAnswer, field: unknown, n: unknown): CellResult {
  const failed = failure(answer);
  if (failed) return failed;
  const name = text(field);
  const index = typeof n === 'number' ? n : Number(text(n));
  if (!name) return { ok: false, error: 'value', message: 'Name a field, such as "TRANCHE_SIZE".' };
  if (!Number.isInteger(index) || index < 1) return { ok: false, error: 'value', message: 'n is the row number, from 1.' };
  const rows = answer.rows!;
  if (!hasField(answer, name)) return noField(answer, name);
  return { ok: true, value: index <= rows.length ? excelValue(rows[index - 1][name]) : '' };
}

export function requestKey(request: TapRowsRequest): string {
  return [request.templateId, request.query, request.record.toLowerCase(), request.asOfDate ?? '', request.knowledgeDate ?? ''].join('\u0000');
}

/** Batches the table functions' reads into tapRows requests. */
export class TapRowsClient {
  private readonly batcher: Batcher<TapRowsRequest, TapRowsAnswer>;

  constructor(graphql: Pick<GraphQLClient, 'request'>) {
    this.batcher = new Batcher(
      (requests) => sendByKnown(requests, async (group, knowledgeDate) =>
        (await graphql.request<{ tapRows: TapRowsAnswer[] }>(TAP_ROWS_QUERY, knowledgeDate ? { requests: group, knowledgeDate } : { requests: group })).tapRows),
      { key: requestKey, maxBatch: MAX_BATCH, delayMs: 40 },
    );
  }

  private async answer(query: unknown, record: unknown, asOf: unknown, template: unknown, known?: unknown): Promise<TapRowsAnswer | { ok: false; error: 'value' | 'na'; message: string }> {
    const parsed = rowsRequest(query, record, asOf, template, known);
    if (!parsed.ok) return parsed.result;
    try {
      return await this.batcher.request(parsed.request);
    } catch (error) {
      const result = errorResult(error);
      return result.ok ? { ok: false, error: 'na', message: 'The rows could not be read.' } : { ok: false, error: 'na', message: result.message };
    }
  }

  async rows(query: unknown, field: unknown, record: unknown, asOf: unknown, template: unknown, across: unknown, known?: unknown): Promise<MatrixResult> {
    const answer = await this.answer(query, record, asOf, template, known);
    return 'rows' in answer ? columnOf(answer, field, across) : answer;
  }

  async field(query: unknown, field: unknown, n: unknown, record: unknown, asOf: unknown, template: unknown, known?: unknown): Promise<CellResult> {
    const answer = await this.answer(query, record, asOf, template, known);
    return 'rows' in answer ? fieldAt(answer, field, n) : answer;
  }

  async count(query: unknown, record: unknown, asOf: unknown, template: unknown, known?: unknown): Promise<CellResult> {
    const answer = await this.answer(query, record, asOf, template, known);
    if (!('rows' in answer)) return answer;
    const failed = failure(answer);
    return failed ?? { ok: true, value: answer.total };
  }
}

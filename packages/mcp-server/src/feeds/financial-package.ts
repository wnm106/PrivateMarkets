/**
 * A stored borrower package read into statements, and a stored compliance
 * certificate read into covenants, whatever their layout.
 *
 * A PDF with a text layer is read here, page by page, into its lines and the
 * tables they form (page-lines.ts, page-tables.ts): nothing leaves the server,
 * and every figure keeps its box on the page. A file read by an outside reader
 * (LlamaParse, Azure) or a spreadsheet is read from the tables stored with it.
 * Either way the tables go through the same reader (statement-reading.ts).
 *
 * The statements become one table on the stored file, "Statements by period",
 * with a hint on each column saying where it goes; the file import's own
 * screens map, stage, check and promote it. "Lines in the file" lists every
 * line, what it was read as, and the lines the data model has no field for.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { extractPdfFragments } from '@tapestrai/graphql/src/lib/import-intake';
import {
  LINES_TABLE_ID,
  compareWithFile,
  figurePaths,
  fingerprintOf,
  mapReading,
  LOAD_TABLE_ID,
  hasPeriodHeadings,
  labelMatcher,
  linesTable,
  nameFromFileName,
  namesInDocument,
  pageLines,
  readCertificate,
  readPageTables,
  readStatements,
  readingTableFromGrid,
  readingTableFromPage,
  scaleTextOf,
  statementCode,
  statementLoadTable,
  statementName,
  READ_PERIOD_TYPE,
  type StatementPeriodType,
  type CatalogLine,
  type CertificateReading,
  type GridTable,
  type PageLine,
  type PeriodBasis,
  type ReadingTable,
  type StatementReading,
  type ReviewFigure,
} from '@tapestrai/graphql/src/lib/financial-package';
import type { RegisterAttribute } from '@tapestrai/graphql/src/lib/statement-book';
import type { StatementOnFile } from '@tapestrai/graphql/src/lib/financial-package-store';
import { assertLocalSupabase, localSupabase } from './feed-loader';
import { importFileBytes, importRows, STORED_FILE_COLUMNS, type StoredFileRow } from './import-file-store';
import { selectImportTable } from './import-instances';
import { parseWorkbook } from './parse-table';
import { chooseExtractionMap, createExtractionMap, stampExtractionRead } from './extraction-maps';
import { noteStatementSightings } from './new-fields';
import { STATEMENT_DOMAIN } from '@tapestrai/graphql/src/lib/borrower-financials-store';
import type { ColumnHint } from './suggest';

/** Tables this reader adds to a stored file. They are replaced, never read back as the file's own. */
const GENERATED_TABLES = new Set([LOAD_TABLE_ID, LINES_TABLE_ID]);

function useClient(client?: SupabaseClient): SupabaseClient {
  const db = client || localSupabase();
  assertLocalSupabase(db);
  return db;
}

interface StoredTable {
  id: string;
  name: string;
  headers: string[];
  rows: Record<string, string>[];
  locations?: unknown[][];
  pages?: Array<{ page: number; width: number; height: number }>;
  hints?: ColumnHint[];
}

interface InstanceRow extends StoredFileRow {
  id: string;
  file_name: string;
  media_type: string | null;
  headers: string[] | null;
  tables: StoredTable[] | null;
  table_id: string | null;
  intake_method: string | null;
  received_at: string | null;
}

export interface FileReading {
  instanceId: string;
  fileName: string;
  /** The PDF's lines, when it has a text layer. */
  lines: PageLine[];
  /** Every table, read from the pages or from what was stored. */
  tables: ReadingTable[];
  /** Tables as stored, for a reader that wants their rows as they are (a spreadsheet certificate). */
  grids: GridTable[];
  pages: Array<{ page: number; width: number; height: number }>;
  readFrom: 'pages' | 'stored tables';
  storedTables: StoredTable[];
}

async function instanceOf(db: SupabaseClient, id: string, clientId: string): Promise<InstanceRow> {
  const row = await db
    .schema('entity_instances')
    .from('import_instances')
    .select(`id, file_name, media_type, headers, tables, table_id, intake_method, received_at, ${STORED_FILE_COLUMNS}`)
    .eq('id', id)
    .eq('client_id', clientId)
    .maybeSingle();
  if (row.error) throw new Error(row.error.message);
  if (!row.data) throw new Error('That file is not stored for this client.');
  return row.data as InstanceRow;
}

/** The document type a file of borrower statements is filed under. */
const FINANCIAL_STATEMENT_TYPE = 'FINANCIAL_STATEMENT';
const isWorkbook = (fileName: string) => /\.(xlsx|xlsm|xls)$/i.test(fileName);
const isPdf = (fileName: string, bytes: Buffer | null) => fileName.toLowerCase().endsWith('.pdf') || Boolean(bytes && bytes.subarray(0, 5).toString() === '%PDF-');

/** A stored file's lines and tables. */
export async function readStoredFile(id: string, clientId: string, client?: SupabaseClient): Promise<FileReading> {
  const db = useClient(client);
  const instance = await instanceOf(db, id, clientId);
  const stored = (Array.isArray(instance.tables) ? instance.tables : []).filter((table) => !GENERATED_TABLES.has(table.id));
  let lines: PageLine[] = [];
  let pages: FileReading['pages'] = [];
  const bytes = await importFileBytes(db, instance).catch(() => null);
  if (bytes && isPdf(instance.file_name, bytes)) {
    try {
      const fragments = await extractPdfFragments(new Uint8Array(bytes));
      pages = fragments.map((page) => ({ page: page.page, width: page.width, height: page.height }));
      lines = pageLines(fragments);
    } catch {
      lines = [];
    }
  }
  const grids: GridTable[] = stored.map((table) => ({
    id: table.id,
    name: table.name,
    headers: table.headers,
    rows: table.rows,
    locations: table.locations as GridTable['locations'],
  }));
  // A workbook keeps its statements on several sheets, and the upload keeps only the sheet it maps, so
  // every sheet is read from the file itself.
  if (!grids.length && bytes && isWorkbook(instance.file_name)) {
    try {
      for (const sheet of parseWorkbook(bytes)) grids.push({ id: sheet.id, name: sheet.name, headers: sheet.table.headers, rows: sheet.table.rows });
    } catch {
      // An unreadable workbook falls back to the rows the upload kept.
    }
  }
  if (!grids.length && instance.headers?.length) {
    const rows = instance.rows_stored ? await importRows(db, instance) : [];
    grids.push({ id: 'file', name: instance.file_name, headers: instance.headers, rows: rows as Record<string, string>[] });
  }
  const pageTables = lines.length ? readPageTables(lines).map(readingTableFromPage) : [];
  const tables = pageTables.length ? pageTables : grids.map(readingTableFromGrid);
  return { instanceId: id, fileName: instance.file_name, lines, tables, grids, pages, readFrom: pageTables.length ? 'pages' : 'stored tables', storedTables: stored };
}

/* ------------------------------------------------------------ statements */

export interface PackageInput {
  catalog: CatalogLine[];
  register: RegisterAttribute[];
  /** The borrower, once it is known. Before then the statements are read and the borrower's name is offered for the search. */
  issuer: { id: string; code: string; name: string } | null;
  /** The borrower's statements on file, so each quarter loads onto its own record. */
  statements: StatementOnFile[];
  periodEnd?: string | null;
  /** The extraction map to read with: its id or code, 'new' for a map of its own, or left out for the best match. */
  extractionMap?: string | null;
  /** Who is reading, for a new map's first version. */
  actorId?: string | null;
  /** Return every figure loaded, for a review that sets files side by side. */
  withFigures?: boolean;
}

/** How many figure paths a map keeps for the page to draw. */
const PATHS_KEPT = 600;

const fileKindOf = (fileName: string) => (isWorkbook(fileName) || /\.csv$/i.test(fileName) ? 'DATA_WORKBOOK' : 'PACKAGE') as 'DATA_WORKBOOK' | 'PACKAGE';

/** A new map's name: the borrower and what the file is. */
function mapNameFor(issuerName: string | null, fileName: string, kind: 'DATA_WORKBOOK' | 'PACKAGE'): string {
  const borrowerWords = new Set((issuerName || '').toLowerCase().split(/\W+/).filter(Boolean));
  const stem = fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').replace(/\b(19|20)\d{2}\b|\b[1-4]q\d{2}\b|\bq[1-4]\s*\d{2,4}\b/gi, '').replace(/\s+/g, ' ').trim();
  const kept = stem.split(' ').filter((word) => !borrowerWords.has(word.toLowerCase())).join(' ').trim();
  const what = kind === 'DATA_WORKBOOK' ? 'data workbook' : 'financial package';
  if (issuerName) return `${issuerName} · ${what}${kept && !/^(financial )?(package|statements?|financials?)$/i.test(kept) ? ` (${kept.slice(0, 60)})` : ''}`;
  return `${what}${stem ? ` (${stem.slice(0, 60)})` : ''}`;
}

export interface OpenItem {
  title: string;
  action: string;
  owner: string;
  blocking?: boolean;
}

const OWNER = 'The reviewer';

/** The open items a reading leaves for a person, for the run's page. */
function openItems(reading: StatementReading): OpenItem[] {
  const items: OpenItem[] = [];
  for (const finding of reading.findings) {
    if (finding.severity === 'info') continue;
    if (finding.kind === 'not_in_model') items.push({ title: finding.title, action: 'Add a statement field for it, or note that it is not needed. It is not loaded until then.', owner: OWNER });
    else if (finding.kind === 'renamed') items.push({ title: finding.title, action: `Confirm it on the mapping screen, and keep "${finding.label}" as an alias of ${finding.codeName}.`, owner: OWNER });
    else items.push({ title: finding.title, action: finding.detail, owner: OWNER, blocking: finding.kind === 'conflict' });
  }
  return items;
}

/**
 * The record each statement loads onto, for the person approving the load to see: the issuer's own with the same key
 * (period end, period type and basis), or a new one shaped like them. The import decides the match on the key itself
 * (STATEMENT_KEY); this only names the record. A statement on file dated a few days off in the same month is offered
 * too, by its code, so a quarter end the borrower moved is restated rather than filed twice.
 */
function recordPlan(input: PackageInput) {
  const issuer = input.issuer;
  const reportedCodes = input.statements.filter((statement) => statement.basis === 'ACTUAL').map((statement) => statement.code);
  return (end: string, basis: PeriodBasis, periodType: StatementPeriodType = READ_PERIOD_TYPE) => {
    const sameKey = (statement: StatementOnFile) => statement.basis === basis && (statement.periodType || 'QUARTER') === periodType;
    const found = input.statements.find((statement) => sameKey(statement) && statement.end.slice(0, 10) === end.slice(0, 10))
      || input.statements.find((statement) => sameKey(statement) && statement.end.slice(0, 7) === end.slice(0, 7));
    if (found) return { code: found.code, name: found.name, existing: true };
    const issuerCode = issuer?.code || 'NEW';
    return { code: statementCode(reportedCodes, issuerCode, end, basis, periodType), name: statementName(issuer?.name || 'Borrower', end, basis, periodType), existing: false };
  };
}

/** Every figure a statement loads: the fields the platform stores, and the lines it calculates, as reported. */
function loadedCount(statement: StatementReading['statements'][number]): number {
  return Object.keys({ ...statement.calculated, ...statement.figures }).length;
}

function figureCount(reading: StatementReading) {
  return reading.statements.reduce((total, statement) => total + loadedCount(statement), 0);
}

function calculatedCount(reading: StatementReading) {
  return reading.statements.reduce((total, statement) => total + Object.keys(statement.calculated).filter((code) => !(code in statement.figures)).length, 0);
}

/**
 * Read a stored package into statements and keep them on the file as a table
 * to load. The table is selected, so the import's screens show it.
 */
export async function readFinancialPackage(id: string, clientId: string, input: PackageInput, client?: SupabaseClient) {
  const db = useClient(client);
  const file = await readStoredFile(id, clientId, db);
  const statementTables = file.tables.filter((table) => hasPeriodHeadings(table));
  const documentScaleText = file.lines.map((line) => scaleTextOf(line.text)).find(Boolean) || null;
  // The file's extraction map: the one named, or the most alike layout (the borrower's own first). A layout
  // no map reads gets a map of its own once the borrower is known, made from the reader's own reading.
  const fingerprint = fingerprintOf(statementTables);
  const fileKind = fileKindOf(file.fileName);
  const wantNew = input.extractionMap === 'new';
  const choice = statementTables.length
    ? await chooseExtractionMap(db, clientId, { fingerprint, issuerId: input.issuer?.id ?? null, mapId: wantNew ? null : input.extractionMap || null, fileKind })
    : { chosen: null, similarity: 0, alternatives: [] };
  const map = wantNew ? null : choice.chosen;
  const read = readStatements(statementTables, input.catalog, { register: input.register, periodEnd: input.periodEnd || null, documentScaleText, rules: map?.rules });
  // Once the borrower is known, each figure is set against what its statements hold, for the person who
  // approves the load. Every figure is loaded either way.
  const compared = input.issuer ? compareWithFile(read, input.statements, input.catalog) : null;
  const reading = compared ? compared.reading : read;
  // A file whose pages never name the borrower (most spreadsheets) is searched by the name its file name gives.
  const named = file.lines.length ? namesInDocument(file.lines) : [];
  const fromFileName = nameFromFileName(file.fileName);
  const names = named.length ? named : fromFileName ? [fromFileName] : [];

  const plan = recordPlan(input);
  const borrower = input.issuer ? { code: input.issuer.code, name: input.issuer.code } : { code: '', name: names[0] || '' };
  const load = statementLoadTable(reading, { issuer: borrower, recordFor: plan, catalog: input.catalog, pages: file.pages });
  if (!input.issuer) {
    // Until the borrower is settled its column only carries the name the document gives, for the issuer
    // search. It links nothing yet, so the mapping does not wait on an issuer the file would have to load.
    load.hints = load.hints.filter((hint) => hint.role !== 'parent');
  } else {
    // The borrower is known: its code links each statement to the stored record.
    for (const hint of load.hints) if (hint.role === 'parent') (hint as ColumnHint).parentExisting = true;
    for (const row of load.rows) {
      const record = row['Statement'];
      const statement = reading.statements.find((one) => plan(one.end, one.basis).code === record);
      if (statement) row['Statement name'] = plan(statement.end, statement.basis).name;
    }
  }
  const lines = linesTable(reading, file.pages);
  const statementsRead = reading.statements.filter((statement) => loadedCount(statement) > 0);

  // The map as this read applied it, kept on the map for the Import maps page, and stamped on the file.
  const fieldNames = new Map(input.catalog.map((line) => [line.code, line.name]));
  const view = { ...mapReading(read, statementTables, map?.rules), fileName: file.fileName, instanceId: id, readAt: new Date().toISOString(), pages: file.pages, paths: figurePaths(read, statementTables, fieldNames).slice(0, PATHS_KEPT) };
  let extraction: { id: string; mapCode: string; name: string; version: number; created: boolean; similarity: number } | null = map
    ? { id: map.id, mapCode: map.mapCode, name: map.name, version: map.version, created: false, similarity: choice.similarity }
    : null;
  if (input.issuer && statementTables.length) {
    if (!extraction) {
      const made = await createExtractionMap(clientId, { name: mapNameFor(input.issuer.name, file.fileName, fileKind), issuerId: input.issuer.id, fileKind, fingerprint, reading: view }, { actorId: input.actorId ?? null }, db);
      extraction = { id: made.id, mapCode: made.mapCode, name: mapNameFor(input.issuer.name, file.fileName, fileKind), version: made.version, created: true, similarity: 1 };
    }
    extraction.version = await stampExtractionRead(db, clientId, { instanceId: id, mapId: extraction.id, reading: view });
  }

  // Once the borrower is known the table is always replaced, so a table read before the borrower was settled
  // can never load quarters onto new statements.
  if (statementsRead.length || compared) {
    const tables: StoredTable[] = [
      ...file.storedTables,
      { id: load.id, name: load.name, headers: load.headers, rows: load.rows, locations: load.locations, pages: load.pages, hints: load.hints as ColumnHint[] },
      { id: lines.id, name: lines.name, headers: lines.headers, rows: lines.rows, locations: lines.locations, pages: lines.pages },
    ];
    const saved = await db.schema('entity_instances').from('import_instances').update({ tables }).eq('id', id).eq('client_id', clientId);
    if (saved.error) throw new Error(saved.error.message);
    await selectImportTable(id, clientId, LOAD_TABLE_ID, db);
  }

  // Lines no field holds, and lines matched only by another name, go to the New fields review. Never stops a read.
  if (input.issuer) {
    try {
      await noteStatementSightings(db, clientId, {
        domainCode: STATEMENT_DOMAIN,
        instanceId: id,
        fileName: file.fileName,
        mapCode: extraction?.mapCode ?? null,
        issuerId: input.issuer.id,
        periodEnd: reading.periodEnd,
        reading,
        fieldIds: new Map(input.register.filter((row) => (row as { id?: string }).id).map((row) => [row.attributeCode, (row as { id?: string }).id as string])),
        fieldNames: new Map(input.catalog.map((line) => [line.code, line.name])),
      });
    } catch (error) {
      console.warn('New fields: the lines of this file were not noted.', error instanceof Error ? error.message : error);
    }
  }

  const findings = reading.findings;
  const count = (kind: string) => findings.filter((finding) => finding.kind === kind).length;
  const checks = reading.checks;
  const failing = checks.filter((check) => !check.ties).length;
  const allRead = read.statements.filter((statement) => loadedCount(statement) > 0);
  const reported = allRead.filter((statement) => statement.basis === 'ACTUAL');
  const plans = allRead.filter((statement) => statement.basis !== 'ACTUAL');
  const onFileWords = compared
    ? ` Against the statements on file: ${compared.same} match (received again), ${compared.rounded.length} are the stored figure rounded, ${compared.restated.length} restated, ${compared.added} new${compared.redated.length ? `; ${compared.redated.length} quarter${compared.redated.length === 1 ? ' is' : 's are'} dated differently` : ''}. All are loaded.`
    : '';
  const headline = allRead.length
    ? `Read ${reported.length} reported quarter${reported.length === 1 ? '' : 's'}${plans.length ? ` and ${plans.length} budget or forecast quarter${plans.length === 1 ? '' : 's'}` : ''} from ${file.fileName}, ${figureCount(read)} figures in all${calculatedCount(read) ? `, ${calculatedCount(read)} of them lines the platform calculates, kept as reported beside its calculation` : ''}. ${count('not_in_model')} line${count('not_in_model') === 1 ? ' has' : 's have'} no field in the data model and ${count('renamed')} ${count('renamed') === 1 ? 'is' : 'are'} named differently from the platform; ${checks.length - failing} of ${checks.length} of the file's own totals tie.${onFileWords}`
    : `No statement was read from ${file.fileName}: no table in it has periods in its headings.`;

  return {
    headline,
    instanceId: id,
    fileName: file.fileName,
    readFrom: file.readFrom,
    tableId: statementsRead.length || compared ? LOAD_TABLE_ID : null,
    // What the file is, as far as statements go: a financial statement when any were read in it.
    documentTypeCode: allRead.length ? FINANCIAL_STATEMENT_TYPE : null,
    borrowerNames: names,
    issuer: input.issuer ? { id: input.issuer.id, code: input.issuer.code, name: input.issuer.name } : null,
    periodEnd: reading.periodEnd,
    statements: allRead.map((statement) => {
      const record = plan(statement.end, statement.basis);
      return {
        periodEnd: statement.end,
        basis: statement.basis,
        statement: record.code,
        onFile: record.existing,
        lines: loadedCount(statement),
        rounded: compared ? compared.rounded.filter((one) => one.statement === record.code && one.end === statement.end).length : 0,
        restated: compared ? compared.restated.filter((one) => one.statement === record.code && one.end === statement.end).length : 0,
        checked: Object.keys(statement.calculated).length,
      };
    }),
    restatements: compared?.restated ?? [],
    rounded: compared?.rounded ?? [],
    tables: reading.tables,
    counts: {
      tables: reading.tables.length,
      lines: reading.lines.length,
      figures: figureCount(read),
      calculatedAsReported: calculatedCount(read),
      matchOnFile: compared?.same ?? 0,
      roundedOnFile: compared?.rounded.length ?? 0,
      restated: compared?.restated.length ?? 0,
      new: compared?.added ?? 0,
      notInModel: count('not_in_model'),
      renamed: count('renamed'),
      knownAliases: count('known_alias'),
      checks: checks.length,
      checksFailing: failing,
      conflicts: count('conflict'),
    },
    findings: findings.map((finding) => ({ ...finding, figures: finding.figures?.slice(0, 6) })),
    aliasProposals: findings
      .filter((finding) => finding.kind === 'renamed' && finding.code && finding.label)
      .map((finding) => ({ attributeCode: finding.code!, attributeName: finding.codeName, aliasLabel: finding.label! })),
    fieldProposals: findings
      .filter((finding) => finding.kind === 'not_in_model' && finding.label)
      .map((finding) => ({ label: finding.label!, figures: finding.figures || [], pages: [...new Set(finding.where.map((place) => place.page).filter((page) => page != null))] })),
    entries: openItems(reading),
    figures: input.withFigures
      ? read.statements.flatMap((statement) => Object.values(statement.figures).map((figure): ReviewFigure => ({ periodEnd: statement.end, basis: statement.basis, code: figure.code, value: figure.value, step: figure.step, page: figure.page, box: figure.box })))
      : undefined,
    // The extraction map that read the file, and how it read it. Null before the borrower is known when no map matched.
    extractionMap: extraction
      ? { ...extraction, overrides: view.counts.overrides, counts: view.counts, alternatives: choice.alternatives.filter((one) => one.id !== extraction!.id) }
      : { id: null, created: false, counts: view.counts, alternatives: choice.alternatives, note: 'No map reads this layout yet. One is made from this reading once the borrower is known.' },
  };
}

/* ------------------------------------------------------------ certificates */

export interface CertificateFound {
  instanceId: string;
  fileName: string;
  reading: CertificateReading;
  tables: ReadingTable[];
}

function mentions(file: FileReading, names: string[]): boolean {
  const text = file.lines.length
    ? file.lines.map((line) => line.text).join(' ').toLowerCase()
    : file.grids.flatMap((grid) => grid.rows.flatMap((row) => Object.values(row))).join(' ').toLowerCase();
  return names.some((name) => name && text.includes(name.toLowerCase()));
}

/** A stored file read as a compliance certificate. */
export async function readCertificateFile(id: string, clientId: string, catalog: CatalogLine[], periodEnd: string | null, client?: SupabaseClient): Promise<CertificateFound & { file: FileReading }> {
  const file = await readStoredFile(id, clientId, client);
  const match = labelMatcher(catalog);
  const rollups = new Map(catalog.map((line) => [line.code, line.rollup]));
  const reading = readCertificate({
    lines: file.lines,
    tables: file.tables,
    grids: file.lines.length ? [] : file.grids,
    match: (label, unit) => match(label, unit),
    rollup: (code) => rollups.get(code) ?? null,
    periodEnd,
    documentScaleText: file.lines.map((line) => scaleTextOf(line.text)).find(Boolean) || null,
  });
  return { instanceId: id, fileName: file.fileName, reading, tables: file.tables, file };
}

/**
 * The borrower's compliance certificate among the stored files: the file the
 * run names, or the newest stored file that reads as a certificate, names the
 * borrower, and tests the quarter. Files named like a certificate are read first.
 */
export async function findCertificate(
  clientId: string,
  input: { names: string[]; periodEnd: string | null; instanceId?: string | null; excludeIds?: string[]; catalog: CatalogLine[] },
  client?: SupabaseClient,
): Promise<{ found: CertificateFound | null; looked: Array<{ instanceId: string; fileName: string; why: string }> }> {
  const db = useClient(client);
  const looked: Array<{ instanceId: string; fileName: string; why: string }> = [];
  let candidates: Array<{ id: string; file_name: string }> = [];
  if (input.instanceId) {
    candidates = [{ id: input.instanceId, file_name: '' }];
  } else {
    const recent = await db
      .schema('entity_instances')
      .from('import_instances')
      .select('id, file_name, received_at')
      .eq('client_id', clientId)
      .order('received_at', { ascending: false })
      .limit(30);
    if (recent.error) throw new Error(recent.error.message);
    const rows = ((recent.data || []) as Array<{ id: string; file_name: string }>).filter((row) => !(input.excludeIds || []).includes(row.id));
    const named = rows.filter((row) => /certif|complian|covenant/i.test(row.file_name));
    candidates = [...named, ...rows.filter((row) => !named.includes(row))].slice(0, 12);
  }
  for (const candidate of candidates) {
    let read: Awaited<ReturnType<typeof readCertificateFile>>;
    try {
      read = await readCertificateFile(candidate.id, clientId, input.catalog, input.periodEnd, db);
    } catch (error) {
      looked.push({ instanceId: candidate.id, fileName: candidate.file_name, why: error instanceof Error ? error.message : 'It could not be read.' });
      continue;
    }
    const name = read.fileName;
    if (!read.reading.isCertificate) {
      looked.push({ instanceId: candidate.id, fileName: name, why: 'It does not certify a covenant.' });
      continue;
    }
    if (!input.instanceId && input.names.length && !mentions(read.file, input.names)) {
      looked.push({ instanceId: candidate.id, fileName: name, why: 'It does not name the borrower.' });
      continue;
    }
    if (!input.instanceId && input.periodEnd && read.reading.testDate && read.reading.testDate.slice(0, 7) !== input.periodEnd.slice(0, 7)) {
      looked.push({ instanceId: candidate.id, fileName: name, why: `It tests ${read.reading.testDate}, not ${input.periodEnd}.` });
      continue;
    }
    return { found: { instanceId: read.instanceId, fileName: name, reading: read.reading, tables: read.tables }, looked };
  }
  return { found: null, looked };
}

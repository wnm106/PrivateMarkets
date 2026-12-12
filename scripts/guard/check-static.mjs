#!/usr/bin/env node
/**
 * Fast guardrail check on what changed. No database needed, so agent hooks
 * and pull requests can run it on every change.
 *
 *   node scripts/guard/check-static.mjs                 # changes since origin/master (or HEAD), plus uncommitted and untracked
 *   node scripts/guard/check-static.mjs --base <ref>    # changes since <ref>
 *
 * Rules (docs/GUARDRAILS.md):
 *   1. A database function names no client, entity or rule by code. Client
 *      differences live in data: thresholds, rule metadata, client flags.
 *   2. Application code does not decide behaviour by comparing a rule code or
 *      client code to a literal.
 *   3. A migration changes schema and functions. Records (entities, attribute
 *      values, relationships) belong in supabase/seed. A migration that must
 *      move data says why with a line: -- guard: data-migration <reason>
 *   4. An applied migration is never edited. Add a new one.
 *   5. A chart is not stretched to fit (docs/CHARTS.md): no preserveAspectRatio="none".
 * The database check (check-db.ts) is the complete version of rule 1.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const baseArg = args.includes('--base') ? args[args.indexOf('--base') + 1] : null;
// --hook: run as a Claude Code Stop hook. Problems block the agent from
// finishing (exit 2, shown to the agent) the first time; if it stops again
// with problems left, they are reported to the person instead of looping.
const asHook = args.includes('--hook');
let hookRetry = false;
if (asHook) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
    hookRetry = Boolean(input.stop_hook_active);
  } catch { /* no input */ }
}

function git(...argv) {
  return execFileSync('git', argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}
function tryGit(...argv) {
  try { return git(...argv); } catch { return null; }
}

const base = baseArg
  || tryGit('merge-base', 'HEAD', 'origin/master')
  || tryGit('merge-base', 'HEAD', 'origin/main')
  || 'HEAD';

/** path -> status (A added, M modified) for committed, staged, unstaged and untracked changes since base. */
const changed = new Map();
for (const line of (tryGit('diff', '--name-status', '--no-renames', base) || '').split('\n')) {
  const [status, path] = line.split('\t');
  if (path && status !== 'D') changed.set(path, status[0]);
}
for (const path of (tryGit('ls-files', '--others', '--exclude-standard') || '').split('\n')) {
  if (path) changed.set(path, 'A');
}

/** Lines added since base for one file (all lines for a new file). */
function addedLines(path, status) {
  // cat-file -e prints nothing when the file exists, so test for null, not falsy.
  if (status === 'A' || tryGit('cat-file', '-e', `${base}:${path}`) === null) {
    return readFileSync(path, 'utf8').split('\n').map((text, index) => ({ line: index + 1, text }));
  }
  const diff = tryGit('diff', '-U0', base, '--', path) || '';
  const out = [];
  let next = 0;
  for (const row of diff.split('\n')) {
    const hunk = row.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (hunk) { next = Number(hunk[1]); continue; }
    if (row.startsWith('+') && !row.startsWith('+++')) { out.push({ line: next, text: row.slice(1) }); next += 1; }
    else if (!row.startsWith('-')) next += 1;
  }
  return out;
}

const problems = [];
const report = (path, line, message) => problems.push(`${path}:${line}  ${message}`);

/** Each function body in a SQL file, with the line it starts on. */
function functionBodies(sql) {
  const bodies = [];
  const head = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION[\s\S]*?\bAS\s+(\$[A-Za-z_]*\$)/gi;
  let match;
  while ((match = head.exec(sql))) {
    const tag = match[1];
    const start = match.index + match[0].length;
    const end = sql.indexOf(tag, start);
    if (end < 0) break;
    bodies.push({ text: sql.slice(start, end), line: sql.slice(0, start).split('\n').length });
    head.lastIndex = end + tag.length;
  }
  return bodies;
}

const ENTITY_CODE = /'([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)'/g;
// A to_char or to_date pattern such as 'YYYY-MM-DD' reads like a code but names nothing.
const DATE_FORMAT = /^(?:YYYY|IYYY|YY|MM|MON|MONTH|DD|DY|HH24|HH12|HH|MI|SS|Q|IW|WW)(?:-(?:YYYY|IYYY|YY|MM|MON|MONTH|DD|DY|HH24|HH12|HH|MI|SS|Q|IW|WW))+$/;
const CODE_COMPARE = /\b(client_code|rule_code|entity_code)\s*(?:=|<>|!=|IN\s*\()\s*'/i;
const DATA_TABLES = /\b(INSERT\s+INTO|UPDATE)\s+(entity_instances\.master_entities|golden_master\.entity_attribute_values|entity_instances\.entity_relationships)\b/i;

// 7. Expand, then contract (docs/SCALING.md 4.5). The app deploys once and talks to
//    every database, and during a release some databases are a version behind. So a
//    migration only adds; a removal or rename waits until no code uses the old shape,
//    and says so with: -- guard: contract <the release or PR that stopped using it>
const CONTRACT_MARK = /--\s*guard:\s*contract\s+\S/;

/** The SQL with comments blanked, line numbers kept. */
function withoutComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, (text) => text.replace(/[^\n]/g, ' ')).replace(/--[^\n]*/g, (text) => ' '.repeat(text.length));
}

/** Each statement of the SQL, with the line it starts on. Function bodies must already be blanked. */
function statements(sql) {
  const out = [];
  let start = 0;
  const text = withoutComments(sql);
  for (let index = 0; index <= text.length; index += 1) {
    if (index === text.length || text[index] === ';') {
      const body = text.slice(start, index);
      const lead = body.length - body.trimStart().length;
      if (body.trim()) out.push({ text: body.trim().replace(/\s+/g, ' '), line: text.slice(0, start + lead).split('\n').length });
      start = index + 1;
    }
  }
  return out;
}

const NAME = String.raw`((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\.(?:"[^"]+"|[A-Za-z_][\w$]*))?)`;
const qualified = (name) => {
  const plain = name.replace(/"/g, '').toLowerCase();
  return plain.includes('.') ? plain : `public.${plain}`;
};

/** The top-level comma-separated parts of a parameter list. */
function splitParams(list) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of list) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) { parts.push(current); current = ''; } else current += char;
  }
  if (current.trim()) parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** The text between the parenthesis at `open` and its match. */
function inParens(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')') { depth -= 1; if (depth === 0) return text.slice(open + 1, index); }
  }
  return null;
}

const TYPE_START = new Set(['double', 'character', 'char', 'varchar', 'timestamp', 'timestamptz', 'time', 'timetz', 'bit', 'interval', 'national', 'numeric', 'decimal', 'int', 'int2', 'int4', 'int8', 'integer', 'bigint', 'smallint', 'text', 'uuid', 'boolean', 'bool', 'date', 'jsonb', 'json', 'real', 'float4', 'float8', 'bytea', 'regclass', 'name', 'inet', 'anyelement', 'anyarray', 'record', 'void', 'tsvector', 'vector']);
const TYPE_ALIASES = [
  [/\bint4\b|\bint\b/g, 'integer'], [/\bint8\b/g, 'bigint'], [/\bint2\b/g, 'smallint'], [/\bbool\b/g, 'boolean'],
  [/\btimestamptz\b/g, 'timestamp with time zone'], [/\btimetz\b/g, 'time with time zone'],
  [/\bvarchar\b/g, 'character varying'], [/\bfloat8\b/g, 'double precision'], [/\bfloat4\b/g, 'real'], [/\bdecimal\b/g, 'numeric'],
];

/** One parameter as its type and whether it has a default. */
function paramShape(param) {
  let text = param.replace(/^(IN|OUT|INOUT|VARIADIC)\s+/i, '');
  const hasDefault = /\s(DEFAULT|=)\s/i.test(` ${text} `);
  text = text.replace(/\s+(DEFAULT|=)\s[\s\S]*$/i, '').trim();
  const words = text.split(/\s+/);
  if (words.length > 1 && !TYPE_START.has(words[0].toLowerCase().replace(/\W.*$/, ''))) words.shift();
  let type = words.join(' ').toLowerCase().replace(/\(\s*[\d\s,]+\)/g, '').replace(/\b(pg_catalog|public)\./g, '').replace(/\s+/g, ' ').trim();
  for (const [from, to] of TYPE_ALIASES) type = type.replace(from, to);
  return { type, hasDefault, out: /^OUT\s/i.test(param) };
}

/** The removals and renames in a migration that a running app could still depend on. */
function contractChanges(sql) {
  const found = [];
  const all = statements(sql);
  const created = (kind, name) => all.some(({ text }) => {
    const match = text.match(new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?${kind}\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'i'));
    return match && qualified(match[1]) === name;
  });
  const createdSignatures = (name) => all.flatMap(({ text }) => {
    const match = text.match(new RegExp(String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+${NAME}\s*\(`, 'i'));
    if (!match || qualified(match[1]) !== name) return [];
    const list = inParens(text, match.index + match[0].length - 1);
    return list === null ? [] : [splitParams(list).map(paramShape).filter((param) => !param.out)];
  });
  for (const { text, line } of all) {
    if (/^ALTER\s+TABLE\b/i.test(text) && /\bDROP\s+COLUMN\b/i.test(text)) {
      found.push({ line, what: `A column is dropped (${text.slice(0, 120)})` });
    } else if (/^ALTER\s+(TABLE|VIEW|MATERIALIZED\s+VIEW|FUNCTION|PROCEDURE|SCHEMA|TYPE|SEQUENCE)\b/i.test(text) && /\sRENAME\s(?!CONSTRAINT\b)/i.test(text)) {
      found.push({ line, what: `Something is renamed (${text.slice(0, 120)})` });
    } else if (/^DROP\s+(TABLE|SCHEMA|TYPE)\b/i.test(text)) {
      found.push({ line, what: `Something is dropped (${text.slice(0, 120)})` });
    } else {
      const view = text.match(new RegExp(String.raw`^DROP\s+(MATERIALIZED\s+)?VIEW\s+(?:IF\s+EXISTS\s+)?${NAME}`, 'i'));
      if (view && !created('VIEW', qualified(view[2]))) found.push({ line, what: `A view is dropped and not created again (${qualified(view[2])})` });
      const fn = text.match(new RegExp(String.raw`^DROP\s+(FUNCTION|PROCEDURE)\s+(?:IF\s+EXISTS\s+)?${NAME}\s*(\()?`, 'i'));
      if (fn) {
        const name = qualified(fn[2]);
        const kept = createdSignatures(name);
        // Dropped and created again taking the same arguments, plus new ones with a
        // default, is an expand: every call that worked before still works.
        const list = fn[3] ? inParens(text, fn.index + fn[0].length - 1) : null;
        const dropped = list === null ? null : splitParams(list).map(paramShape).filter((param) => !param.out);
        const compatible = kept.some((params) => dropped === null
          || (params.length >= dropped.length
            && dropped.every((param, index) => param.type === params[index].type)
            && params.slice(dropped.length).every((param) => param.hasDefault)));
        if (!compatible) found.push({ line, what: `The function ${name}${list === null ? '' : `(${list})`} is dropped${kept.length ? ' and created again with arguments an older call would not match' : ' and not created again'}` });
      }
    }
  }
  return found;
}

// 8. Every table has a class for moving a client between databases (docs/SCALING.md 4.6).
const TABLES_FILE = 'scripts/cells/tables.json';
const TABLE_CLASSES = existsSync(TABLES_FILE)
  ? new Set(Object.keys(JSON.parse(readFileSync(TABLES_FILE, 'utf8')).tables))
  : null;

/** The tables a migration creates (not partitions or temporary tables). */
function createdTables(sql) {
  return statements(sql).flatMap(({ text, line }) => {
    const match = text.match(new RegExp(String.raw`^CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'i'));
    if (!match || /\sPARTITION\s+OF\s/i.test(text)) return [];
    return [{ line, name: qualified(match[1]) }];
  });
}

for (const [path, status] of changed) {
  if (!existsSync(path)) continue;

  if (/^supabase\/migrations\/[^/]+\.sql$/.test(path)) {
    const sql = readFileSync(path, 'utf8');
    if (status !== 'A' && tryGit('cat-file', '-e', `${base}:${path}`) !== null) {
      report(path, 1, 'An applied migration was edited. Put the change in a new migration.');
      continue;
    }
    for (const body of functionBodies(sql)) {
      body.text.split('\n').forEach((text, offset) => {
        const line = body.line + offset;
        if (/^\s*--/.test(text)) return;
        if (CODE_COMPARE.test(text)) report(path, line, 'A function compares a client, rule or entity code to a literal. Decide from data (a flag, rule metadata, a threshold) or take the id as an argument.');
        for (const found of text.matchAll(ENTITY_CODE)) if (!DATE_FORMAT.test(found[1])) report(path, line, `A function names the record ${found[1]}. Pass ids in, or find the record by a flag.`);
      });
    }
    // Statements outside function bodies: a function that writes records at run time is fine.
    let outside = sql;
    for (const body of functionBodies(sql)) outside = outside.replace(body.text, body.text.replace(/[^\n]/g, ' '));
    if (DATA_TABLES.test(outside) && !/--\s*guard:\s*data-migration\s+\S/.test(sql)) {
      const line = outside.split('\n').findIndex((text) => DATA_TABLES.test(text)) + 1;
      report(path, line, 'A migration writes records. Sample and client data go in supabase/seed. If this data move is needed, add: -- guard: data-migration <reason>');
    }
    if (!CONTRACT_MARK.test(sql)) {
      for (const { line, what } of contractChanges(outside)) {
        report(path, line, `${what}. During a release some databases run the code before this migration, so a removal waits until no code uses it (docs/SCALING.md 4.5). If none does, add: -- guard: contract <the release or PR that stopped using it>`);
      }
    }
    if (TABLE_CLASSES) {
      for (const { line, name } of createdTables(outside)) {
        if (!TABLE_CLASSES.has(name)) report(path, line, `The table ${name} has no class in ${TABLES_FILE}. Add it as client, child:<parent table>.<column>, catalog or platform (scripts/cells/README.md).`);
      }
    }
    continue;
  }

  if (/^(apps|packages|surfaces)\/.+\.(ts|tsx|mjs|js)$/.test(path) && !/\.test\.|\/__tests__\/|node_modules|\.d\.ts$/.test(path)) {
    for (const { line, text } of addedLines(path, status)) {
      if (/^\s*(\/\/|\*)/.test(text)) continue;
      if (/\b(rule_?code|ruleCode|client_?code|clientCode)\s*(===|!==|==|!=)\s*['"`]/.test(text)
        || /\.(eq|neq)\(\s*['"](rule_code|client_code)['"]\s*,\s*['"`]/.test(text)
        || /\.in\(\s*['"](rule_code|client_code)['"]/.test(text)) {
        report(path, line, 'Behaviour keyed to a rule or client code. Read it from the rule (metadata, version) or the client record instead.');
      }
      if (/\.[jt]sx$/.test(path) && /preserveAspectRatio\s*[=:]\s*\{?\s*['"`]none['"`]/.test(text) && !/guard:\s*stretch-ok\s+\S/.test(text)) {
        report(path, line, 'An SVG is stretched to fit (preserveAspectRatio="none"), which distorts its labels and lines. Draw the chart in ChartFrame from @tapestrai/ui at the size it is shown (docs/CHARTS.md).');
      }
      // A prefix, suffix or substring test on a code is the same thing: entity_code.startsWith('BENCH-').
      if (/\b(rule_?code|ruleCode|client_?code|clientCode|entity_?code|entityCode)\)?\s*\.\s*(startsWith|endsWith|includes)\(\s*['"`]/.test(text)) {
        report(path, line, 'Behaviour keyed to part of a rule, client or record code. Decide from a flag or metadata on the record instead.');
      }
    }
  }
}

// 5. Direct reads of the entity attribute tables (docs/PROVISIONAL_RECORDS.md).
//    scripts/guard/direct-reads.txt lists the ones not yet on the shared
//    readers. It only shrinks: no new line, no new unlisted read, and no line
//    that no longer matches. npm run guard:db checks its db lines.
const DIRECT_READS = 'scripts/guard/direct-reads.txt';
const DIRECT_READ = /\.from\(\s*['"`](entity_attribute_values|entity_relationships|master_entities)['"`]\s*\)\s*\.select\(/g;
const isAppCode = (path) => /^(apps|packages|surfaces)\/.+\.(ts|tsx|mjs|js)$/.test(path) && !/\.test\.|\/__tests__\/|node_modules|\.d\.ts$/.test(path);
const isListLine = (text) => /^\s*(db|ts)\s+\S+\s+\S+\s*$/.test(text);
if (existsSync(DIRECT_READS)) {
  const listLines = readFileSync(DIRECT_READS, 'utf8').split(/\r?\n/);
  const listedTs = new Map();
  listLines.forEach((text, index) => {
    const [kind, path, table] = text.trim().split(/\s+/);
    if (kind === 'ts') listedTs.set(`${path} ${table}`, index + 1);
  });
  // The reads that may be added to the list.
  // A value writer needs its record's client before it inserts, because the value
  // table is partitioned by client and Postgres picks the partition before any
  // trigger runs (supabase/migrations/20261128100000_value_writers_pass_client.sql).
  // Three set-based functions written for speed read the same tables as listed
  // functions they stand beside (evaluate_rule, walk_relationship and
  // readable_entity_ids). No shared reader for records or links exists yet
  // (docs/PROVISIONAL_RECORDS.md, build step 3); approved to be listed on 2026-11-29.
  // They leave the list when they move onto those readers.
  // The accounting readers name each book (its entity_name), and followed_entity_ids
  // needs each followed record's domain; no shared reader gives either yet. Approved to
  // be listed on 2026-12-04, until entity_instances.records exists.
  // The gate's hold list names each held record (code, name and entity type) and
  // narrows to the caller's clients, as dq_availability_detail does; no shared
  // reader gives those yet. Added with golden-source gating (2026-12-07), to be
  // confirmed in its pull request; it leaves when entity_instances.records exists.
  const SANCTIONED_READS = new Set([
    // Sanctioned by Bill 2026-12-07 (PR 85): change detection and covenant lookups read raw rows by design.
    'db compliance.detect_changes entity_attribute_values',
    'db compliance.detect_changes entity_relationships',
    'db compliance.detect_changes master_entities',
    'db compliance.mark_rule_dirty master_entities',
    'db compliance.reach_anchors entity_relationships',
    'db compliance.reach_anchors master_entities',
    'db compliance.rule_stale_watermarks entity_attribute_values',
    'db compliance.write_targets_from_record master_entities',
    'db public.narrative_schedule_save master_entities',
    'db public.recalculate_covenant master_entities',
    'db data_quality.readable_gate_holds master_entities',
    'db entity_instances.record_client_id master_entities',
    'db compliance.evaluate_rules_for_funds master_entities',
    'db compliance.hop_each entity_relationships',
    'db tenancy.readable_among master_entities',
    'db public.accounting_book master_entities',
    'db public.accounting_books master_entities',
    'db public.accounting_rollforward master_entities',
    'db public.accounting_setup master_entities',
    'db public.followed_entity_ids master_entities',
    // Sanctioned by Bill 2026-12-12 (PR 120): merging a field moves every raw value row of it, as merge_entities does.
    'db metadata_register.attribute_merge_preview entity_attribute_values',
    'db metadata_register.merge_attributes entity_attribute_values',
  ]);
  if (changed.has(DIRECT_READS) && tryGit('cat-file', '-e', `${base}:${DIRECT_READS}`) !== null) {
    for (const { line, text } of addedLines(DIRECT_READS, changed.get(DIRECT_READS))) {
      if (isListLine(text) && !SANCTIONED_READS.has(text.trim().split(/\s+/).join(' '))) report(DIRECT_READS, line, 'A direct read was added to the list. The list only shrinks: read through the shared readers instead.');
    }
  }
  const readsIn = (path) => {
    const text = readFileSync(path, 'utf8');
    return [...text.matchAll(DIRECT_READ)].map((found) => ({ table: found[1], line: text.slice(0, found.index).split('\n').length }));
  };
  for (const [path] of changed) {
    if (!existsSync(path) || !isAppCode(path)) continue;
    for (const { table, line } of readsIn(path)) {
      if (!listedTs.has(`${path} ${table}`)) report(path, line, `Reads ${table} directly. Read it through the shared readers (docs/PROVISIONAL_RECORDS.md) so provisional scopes can see it.`);
    }
  }
  for (const [key, line] of listedTs) {
    const [path, table] = key.split(' ');
    if (!existsSync(path) || !readsIn(path).some((found) => found.table === table)) {
      report(DIRECT_READS, line, `"ts ${key}" no longer matches a direct read; remove the line.`);
    }
  }
}

// 6. Every page carries its training guide (docs/APP_GUIDE.md). A page added to the
//    app is named in a guide's paths, so the Guide panel and the assistant can explain
//    it. packages/graphql/src/lib/app-guide.test.ts checks every page, not only new ones.
const GUIDE_FILE = 'packages/graphql/src/lib/app-guide.ts';
const OUTSIDE_THE_APP = /^apps\/web\/app\/(login|welcome|no-access|choose-client|portal|excel|oauth|api)(\/|$)/;
if (existsSync(GUIDE_FILE)) {
  const shape = (pattern) => pattern.replace(/:[^/]+/g, ':');
  const guided = new Set([...readFileSync(GUIDE_FILE, 'utf8').matchAll(/'(\/[^']*)'/g)].map((found) => shape(found[1])));
  for (const [path, status] of changed) {
    if (status !== 'A' || !/^apps\/web\/app\/(.+\/)?page\.tsx$/.test(path) || OUTSIDE_THE_APP.test(path) || !existsSync(path)) continue;
    if (/^\s*redirect\(/m.test(readFileSync(path, 'utf8'))) continue;
    const route = `/${path.replace(/^apps\/web\/app\/?/, '').replace(/\/?page\.tsx$/, '').split('/').filter((part) => part && !/^\(.*\)$/.test(part)).map((part) => part.replace(/^\[(.+)\]$/, ':$1')).join('/')}`;
    if (!guided.has(shape(route === '/' ? '/' : route.replace(/\/$/, '')))) {
      report(path, 1, `The page ${route} has no training guide. Add it to a guide's paths in ${GUIDE_FILE}, or write a guide for it (docs/APP_GUIDE.md).`);
    }
  }
  // A mounted surface's guide is required by the SDK type (SurfaceManifest.guide), so tsc catches a surface without one.
}

if (problems.length) {
  console.error(`Guardrails: ${problems.length} problem(s) since ${base.slice(0, 12)}. See docs/GUARDRAILS.md.\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  if (asHook && hookRetry) {
    console.error('\nThe agent is stopping with these left. Fix them or explain them in the pull request.');
    process.exit(1);
  }
  process.exit(2);
}
console.log(`Guardrails: no problems in ${changed.size} changed file(s) since ${base.slice(0, 12)}.`);

/**
 * The brief personas and focus areas one client has.
 *
 * The platform ships a set (brief-personas.ts, brief-focus.ts). A client
 * changes it with rows in ops.brief_personas and ops.brief_focus_areas, one
 * per code (supabase/migrations/20261201180000_brief_client_config.sql):
 *   - a new code adds a persona or area, after the shipped ones;
 *   - a shipped code replaces the shipped one, whole, in its place;
 *   - a hidden row removes it.
 * A row that is not hidden but is incomplete or malformed is passed over, and
 * the shipped definition (if any) stays. A client with no rows gets exactly the
 * shipped set.
 *
 * This is the one reader of those rows: the worker (brief-writer.ts), the
 * GraphQL resolver and the Assistant page all go through it. No client is
 * named here.
 */

import { FOCUS_AREAS, FOCUS_COMPARES, FOCUS_PASSES, type FocusArea, type FocusCompare, type FocusDefault, type FocusPassCode } from './brief-focus';
import { BRIEF_PERSONAS, BRIEF_WINDOWS, DEFAULT_BRIEF_PERSONA, type BriefPersona, type BriefTheme } from './brief-personas';

export type BriefOrigin = 'SHIPPED' | 'REPLACED' | 'ADDED';

export interface BriefConfig {
  /** Every persona the client offers, in order. Never empty. */
  personas: BriefPersona[];
  /** Every focus area the client has, by code, in order. */
  focusAreas: Record<string, FocusArea>;
  /** The persona a person gets when nothing else applies. */
  defaultPersona: string;
  /** Where each persona and area came from. */
  personaOrigin: Record<string, BriefOrigin>;
  areaOrigin: Record<string, BriefOrigin>;
  /** Rows that were passed over, and why: for the admin page, never shown in a brief. */
  problems: string[];
}

/** The rows ops.brief_config_rows returns. Anything else reads as no rows. */
export interface BriefConfigRows {
  personas?: unknown;
  focusAreas?: unknown;
}

const CODE = /^[A-Z][A-Z0-9_]{1,31}$/;

type Row = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const texts = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : null;
const number = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? value.filter((item): item is Row => !!item && typeof item === 'object' && !Array.isArray(item)) : []);

function themesOf(value: unknown): BriefTheme[] | null {
  if (!Array.isArray(value)) return null;
  const themes: BriefTheme[] = [];
  for (const item of rowsOf(value)) {
    const label = text(item.label);
    const ask = text(item.ask);
    if (!label || !ask) return null;
    themes.push({ label, ask, domains: texts(item.domains) || [] });
  }
  return themes;
}

function focusOf(value: unknown): FocusDefault[] | null {
  if (!Array.isArray(value)) return null;
  const out: FocusDefault[] = [];
  for (const item of rowsOf(value)) {
    const area = text(item.area);
    if (!area) return null;
    out.push(item.pinned === true ? { area, pinned: true } : { area });
  }
  return out;
}

/** A persona row as a persona, or the reason it cannot be one. */
export function personaFromRow(row: Row): BriefPersona | string {
  const code = String(row.code || '');
  const name = text(row.name);
  const audience = text(row.audience);
  const description = text(row.description);
  const voice = text(row.voice);
  const windowDays = number(row.windowDays);
  const domains = texts(row.domains);
  const themes = themesOf(row.themes);
  const focus = focusOf(row.focus);
  if (!name || !audience || !description || !voice) return `Persona ${code} needs a name, audience, description and voice.`;
  if (windowDays === null || !(BRIEF_WINDOWS as readonly number[]).includes(windowDays)) return `Persona ${code} looks back 1, 7 or 30 days.`;
  if (!domains) return `Persona ${code} needs the kinds of record it scans.`;
  if (!themes) return `Persona ${code} has a theme with no label or ask.`;
  if (!focus) return `Persona ${code} has a focus area with no code.`;
  return { code, name, audience, description, voice, windowDays, domains, themes, focus };
}

/** A focus area row as an area, or the reason it cannot be one. */
export function areaFromRow(row: Row): FocusArea | string {
  const code = String(row.code || '');
  const name = text(row.name);
  const description = text(row.description);
  const surfaceTabs = texts(row.surfaceTabs);
  const sections = texts(row.sections);
  const domains = texts(row.domains);
  const minChangePct = number(row.minChangePct);
  const minChangePoints = number(row.minChangePoints);
  const compare = texts(row.compare);
  const passes = texts(row.passes);
  if (!name || !description) return `Focus area ${code} needs a name and description.`;
  if (!surfaceTabs || !sections || !domains) return `Focus area ${code} needs its surface tabs, sections and kinds of record (each may be empty).`;
  if (minChangePct === null || minChangePoints === null || minChangePct < 0 || minChangePct > 100 || minChangePoints < 0 || minChangePoints > 100) {
    return `Focus area ${code} needs thresholds between 0 and 100.`;
  }
  if (!compare || compare.some((item) => !FOCUS_COMPARES.includes(item as FocusCompare))) return `Focus area ${code} compares against WINDOW, QUARTER or YEAR.`;
  if (!passes || passes.some((item) => !FOCUS_PASSES.includes(item as FocusPassCode))) return `Focus area ${code} has an unknown pass.`;
  return { code, name, description, surfaceTabs, sections, domains, minChangePct, minChangePoints, compare: compare as FocusCompare[], passes: passes as FocusPassCode[] };
}

/** Shipped entries overlaid with a client's rows. */
function overlay<T extends { code: string }>(
  shipped: T[],
  rows: Row[],
  parse: (row: Row) => T | string,
  problems: string[],
): { items: T[]; origin: Record<string, BriefOrigin> } {
  const shippedCodes = new Set(shipped.map((item) => item.code));
  const hidden = new Set<string>();
  const replaced = new Map<string, T>();
  const added: T[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const code = String(row.code || '');
    if (!CODE.test(code) || seen.has(code)) continue;
    seen.add(code);
    if (row.hidden === true) {
      hidden.add(code);
      continue;
    }
    const parsed = parse(row);
    if (typeof parsed === 'string') {
      problems.push(parsed);
      continue;
    }
    if (shippedCodes.has(code)) replaced.set(code, parsed);
    else added.push(parsed);
  }
  const origin: Record<string, BriefOrigin> = {};
  const items: T[] = [];
  for (const item of shipped) {
    if (hidden.has(item.code)) continue;
    const own = replaced.get(item.code);
    items.push(own || item);
    origin[item.code] = own ? 'REPLACED' : 'SHIPPED';
  }
  for (const item of added) {
    items.push(item);
    origin[item.code] = 'ADDED';
  }
  return { items, origin };
}

/** The client's personas and focus areas: the shipped set with the client's rows over it. */
export function briefConfig(rows: BriefConfigRows | null | undefined): BriefConfig {
  const problems: string[] = [];
  const data = rows && typeof rows === 'object' ? rows : {};
  const personas = overlay(Object.values(BRIEF_PERSONAS), rowsOf(data.personas), personaFromRow, problems);
  const areas = overlay(Object.values(FOCUS_AREAS), rowsOf(data.focusAreas), areaFromRow, problems);
  // A client that hid every persona still has one to write for.
  const list = personas.items.length > 0 ? personas.items : [BRIEF_PERSONAS[DEFAULT_BRIEF_PERSONA]];
  if (personas.items.length === 0) personas.origin[DEFAULT_BRIEF_PERSONA] = 'SHIPPED';
  return {
    personas: list,
    focusAreas: Object.fromEntries(areas.items.map((area) => [area.code, area])),
    defaultPersona: list.some((persona) => persona.code === DEFAULT_BRIEF_PERSONA) ? DEFAULT_BRIEF_PERSONA : list[0].code,
    personaOrigin: personas.origin,
    areaOrigin: areas.origin,
    problems,
  };
}

/** The persona with this code in the client's set, or the client's default. */
export function personaIn(config: BriefConfig, code: unknown): BriefPersona {
  const wanted = typeof code === 'string' ? code.trim().toUpperCase() : '';
  return config.personas.find((persona) => persona.code === wanted) || config.personas.find((persona) => persona.code === config.defaultPersona) || config.personas[0];
}

/** True when the client offers a persona with this code. */
export function hasPersona(config: BriefConfig, code: string): boolean {
  return config.personas.some((persona) => persona.code === code);
}

/**
 * Portfolio overrides: a manager's own value for an issuer's attribute (its Moody's industry), in this CLO only.
 * The compliance engine reads them where it reads the global value (`cloOverrides`, `cloSetOverride`,
 * `cloClearOverride`: packages/graphql/src/lib/portfolio-overrides.ts), so a test, a pro forma and a report all
 * agree with them. The surface lists them and sends changes; nothing is worked out here.
 */
import type { SurfaceHost } from '@tapestrai/surface-sdk';
import { knowledgeArg } from './data';

/** An attribute open to override, with the values it accepts when it is a list. */
export interface OverrideAttribute { code: string; name: string; options: Array<{ code: string; label: string }> }

/** One override in force: this CLO reads `value` for the record's attribute in place of the global value. */
export interface PortfolioOverride {
  id: string; fundId: string; entityId: string; entityName: string | null;
  attributeCode: string; attributeName: string;
  value: string; valueLabel: string;
  reason: string; validFrom: string; validTo: string | null;
  by: string | null; since: string;
}

export interface OverridesData { fundId: string; asOfDate: string; knowledgeDate: string; attributes: OverrideAttribute[]; overrides: PortfolioOverride[] }

const LIST = `query CloOverrides($fundId: ID!, $asOfDate: Date, $knowledgeDate: DateTime) { cloOverrides(fundId: $fundId, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const SET = `mutation CloSetOverride($fundId: ID!, $entityId: ID!, $attributeCode: String!, $value: String!, $reason: String!, $validFrom: Date!, $asOfDate: Date, $knowledgeDate: DateTime) { cloSetOverride(fundId: $fundId, entityId: $entityId, attributeCode: $attributeCode, value: $value, reason: $reason, validFrom: $validFrom, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;
const CLEAR = `mutation CloClearOverride($fundId: ID!, $entityId: ID!, $attributeCode: String!, $from: Date!, $asOfDate: Date, $knowledgeDate: DateTime) { cloClearOverride(fundId: $fundId, entityId: $entityId, attributeCode: $attributeCode, from: $from, asOfDate: $asOfDate, knowledgeDate: $knowledgeDate) }`;

const dates = (host: SurfaceHost) => ({ asOfDate: host.asOfDate || null, knowledgeDate: knowledgeArg(host.knowledgeDate) });
type Reply = { data?: { [k: string]: OverridesData } | null; error?: { message: string } | null };
const answer = (r: Reply, key: string): { data: OverridesData | null; error: string | null } =>
  r.error ? { data: null, error: r.error.message } : r.data?.[key] ? { data: r.data[key], error: null } : { data: null, error: 'Nothing came back.' };

export async function loadOverrides(host: SurfaceHost, fundId: string) {
  return answer(await host.query<{ cloOverrides: OverridesData }>(LIST, { fundId, ...dates(host) }, 'network-only') as Reply, 'cloOverrides');
}

/** Set a value for a record's attribute from a date. The engine reads it from then, as of every date after. */
export async function setOverride(host: SurfaceHost, args: { fundId: string; entityId: string; attributeCode: string; value: string; reason: string; validFrom: string }) {
  return answer(await host.mutate<{ cloSetOverride: OverridesData }>(SET, { ...args, ...dates(host) }) as Reply, 'cloSetOverride');
}

/** End an override from a date: the global value reads again from then. */
export async function clearOverride(host: SurfaceHost, args: { fundId: string; entityId: string; attributeCode: string; from: string }) {
  return answer(await host.mutate<{ cloClearOverride: OverridesData }>(CLEAR, { ...args, ...dates(host) }) as Reply, 'cloClearOverride');
}

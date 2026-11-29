/**
 * Who can take a deal: each sleeve's standing for one deal, before it is allocated.
 *
 * - Out of mandate: the sleeve's targets do not want this deal. It has no target for the
 *   deal's profile, its investment period has ended, the profile is fully deployed, it is not
 *   allocation-eligible, or a person left it out.
 * - Constrained by compliance: the mandate wants it, but the rules stop it. The compliance
 *   engine allows nothing more, a target maximum has no headroom, or an attestation failed.
 *   A constrained sleeve is given no capacity, so the allocation passes it by.
 * - Eligible: it takes its share. An attestation that is pending or not yet taken does not stop
 *   it; it is flagged as awaiting attestation, and the plan cannot be approved until it clears.
 *
 * The surface does not evaluate rules: capacity comes from the engine. The pre-trade check runs
 * on the amounts allocated, so it is shown beside the standing, not folded into it.
 */
import { ATTEST, type AttestKey } from './data';
import type { Attestations } from './types';
import type { Profile } from './sharing';
import type { CapacityQuote } from './compliance';

export type Standing = 'eligible' | 'out' | 'constrained';

export const STANDING: Record<Standing, { label: string; tone: string }> = {
  eligible: { label: 'Eligible', tone: 'ok' },
  out: { label: 'Out of mandate', tone: 'na' },
  constrained: { label: 'Constrained by compliance', tone: 'breach' },
};

export type AttestState = 'ok' | 'pending' | 'missing' | 'fail';

export function attestState(key: AttestKey, value: string | null | undefined): AttestState {
  const def = ATTEST.find((a) => a.key === key)!;
  if (!value) return 'missing';
  if ((def.ok as readonly string[]).includes(value)) return 'ok';
  if ((def.fail as readonly string[]).includes(value)) return 'fail';
  return 'pending';
}

export interface StandingResult {
  standing: Standing;
  /** Why it is out or constrained, in words; empty when eligible. */
  reasons: string[];
  /** Attestations not yet cleared (pending or not taken), by label. */
  awaiting: string[];
  /** Attestations that failed, by label. */
  failed: string[];
}

export function standingOf(args: {
  allocationEligible: boolean;
  profile: Profile;
  quote: CapacityQuote | undefined;
  headroom: { cap: number; basis: string } | null;
  attest: Attestations | null;
}): StandingResult {
  const { allocationEligible, profile, quote, headroom, attest } = args;
  const failed: string[] = [];
  const awaiting: string[] = [];
  for (const a of ATTEST) {
    const st = attestState(a.key, attest?.[a.key]);
    if (st === 'fail') failed.push(a.label);
    else if (st !== 'ok') awaiting.push(a.label);
  }
  const out: string[] = [];
  if (!allocationEligible) out.push('Not eligible for allocations');
  if (profile.reason) out.push(profile.reason);
  if (out.length) return { standing: 'out', reasons: out, awaiting, failed };

  const held: string[] = [];
  if (quote && quote.capacity != null && quote.capacity <= 0.5) held.push(`No capacity under ${quote.bindingRule || 'a hard limit'}`);
  if (headroom && headroom.cap <= 0.5) held.push(`No headroom under the ${headroom.basis}`);
  failed.forEach((label) => held.push(`${label} failed`));
  if (held.length) return { standing: 'constrained', reasons: held, awaiting, failed };
  return { standing: 'eligible', reasons: [], awaiting, failed };
}

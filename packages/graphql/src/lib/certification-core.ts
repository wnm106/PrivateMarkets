/**
 * The parts of a certification that need neither React nor a browser: its shape, the query that reads a
 * record's history, and which version stands. The web app's certification module re-exports them, and
 * the surface reader uses them to read a certified close off its page. docs/CERTIFICATION.md.
 */

export type FigureValue = number | string | boolean | null;
/** The key figures a person saw when certifying, by key. */
export type Figures = Record<string, { label: string; value: FigureValue }>;

/** A certification another one was read against, as it stands now. */
export interface CertificationDependency {
  id: string;
  processCode: string;
  periodEnd: string | null;
  version: number;
  certifiedAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

export interface Certification {
  id: string;
  processCode: string;
  subjectEntityId: string;
  periodEnd: string | null;
  asOfDate: string;
  knowledgeAt: string;
  figures: Figures;
  fingerprint: string;
  note: string | null;
  certifiedBy: string | null;
  certifiedAt: string;
  /** 1 for the first certification of a record and period, then one more for each re-certification. */
  version: number;
  supersedesId: string | null;
  dependsOn: string[];
  dependencies?: CertificationDependency[];
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
}

/** Whether the surface shows what was certified, or what is known now. */
export type CertificationView = 'certified' | 'current';

const DEPENDENCY_FIELDS = 'id processCode periodEnd version certifiedAt revokedAt revokedBy revokeReason';
export const CERTIFICATION_FIELDS = `id processCode subjectEntityId periodEnd asOfDate knowledgeAt figures fingerprint note certifiedBy certifiedAt version supersedesId dependsOn dependencies { ${DEPENDENCY_FIELDS} } revokedAt revokedBy revokeReason`;

export const CERTIFICATION_HISTORY_QUERY = `
  query CertificationHistory($subjectEntityId: ID!, $processCode: String) {
    certificationHistory(subjectEntityId: $subjectEntityId, processCode: $processCode) { ${CERTIFICATION_FIELDS} }
  }
`;

const day = (value: string | null | undefined) => String(value ?? '').slice(0, 10);

/** The versions for one period (or the record, when the process has no period), newest first. */
export function versionsFor(history: Certification[], periodEnd: string | null | undefined): Certification[] {
  const wanted = day(periodEnd);
  return history
    .filter((item) => day(item.periodEnd) === wanted)
    .sort((left, right) => right.version - left.version || right.certifiedAt.localeCompare(left.certifiedAt));
}

/** The certification in force, and the reopened one a re-certification would replace. */
export function standing(versions: Certification[]): { active: Certification | null; reopened: Certification | null } {
  const latest = versions[0] ?? null;
  if (!latest) return { active: null, reopened: null };
  return latest.revokedAt ? { active: null, reopened: latest } : { active: latest, reopened: null };
}

/** The certifications this one was read against that have been reopened since: it was certified against a replaced version. */
export function replacedDependencies(certification: Certification | null | undefined): CertificationDependency[] {
  return (certification?.dependencies || []).filter((item) => Boolean(item.revokedAt));
}

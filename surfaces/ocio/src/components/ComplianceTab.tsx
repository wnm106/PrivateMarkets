'use client';

import type { SurfaceComplianceResults } from '@tapestrai/surface-sdk';
import { useSurfaceHost } from '@tapestrai/surface-sdk/react';
import type { Fund } from '../lib/types';
import type { BandIssue } from '../lib/summary';
import { LENS_INFO } from '../lib/tree';

/**
 * The Compliance tab: Tools > Compliance's Results grid for the open client's sleeves or the
 * open sleeve (drawn by the platform), and the typed target bands that are breached.
 */
export function ComplianceTab({ fund, compliance, bandIssues }: {
  fund: Fund;
  compliance: SurfaceComplianceResults;
  bandIssues: BandIssue[];
}) {
  const host = useSurfaceHost();
  return (
    <>
      <host.ComplianceResults
        results={compliance}
        intro={fund.kind === 'client'
          ? `${fund.name}'s sleeves, as on Tools > Compliance: each rule they are scored for, the newest result at your As Of and Knowledge dates.`
          : `${fund.name}, as on Tools > Compliance: each rule it is scored for, the newest result at your As Of and Knowledge dates.`}
      />
      <section className="da-sec">
        <div className="da-sechead">
          <div>
            <h2>Target bands</h2>
            <p>Levels whose typed band is breached. These come from the targets on the Strategy, Region and Structure tabs, not from the rule book.</p>
          </div>
        </div>
        {bandIssues.length === 0 ? <p className="da-note">Every typed band is met.</p> : (
          <div className="da-gridwrap x-gridwrap">
            <table className="da-grid fit">
              <thead><tr><th>Hierarchy</th><th>Level</th><th>Measure</th><th>Status</th></tr></thead>
              <tbody>
                {bandIssues.slice(0, 40).map((b) => (
                  <tr key={`${b.lens}:${b.key}:${b.measure}`}>
                    <td>{LENS_INFO[b.lens].label}</td>
                    <td>{b.label}</td>
                    <td>{b.measure}</td>
                    <td><span className="da-st breach">{b.text}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

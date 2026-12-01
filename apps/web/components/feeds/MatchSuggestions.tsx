'use client';

import { useState, type CSSProperties } from 'react';
import { ADD_VALUE_SYNONYMS_MUTATION, graphqlMutation } from '@/lib/graphql';
import type { MatchSuggestion } from '@tapestrai/graphql/src/lib/entity-resolution/resolve';

/** Where accepting a suggestion stores the file's wording: as a synonym of a list value, or an alias of a record. */
export type SuggestionTarget = { kind: 'list'; listCode: string } | { kind: 'record'; domainCode: string };

export interface CloseMatch {
  key: string;
  /** What the file says. */
  wording: string;
  /** Where it was read: "Fund", "Schedule row", "POSITION_TYPE". */
  where: string;
  target: SuggestionTarget;
  suggestions: MatchSuggestion[];
}

export interface MadeMatch {
  key: string;
  wording: string;
  where: string;
  name: string;
  by: string;
  confidence: number;
}

const SAVE_ALIAS = `
  mutation SaveEntityAlias($input: SaveEntityAliasInput!) {
    saveEntityAlias(input: $input) {
      alias { id }
      errors { message }
    }
  }
`;

const row: CSSProperties = { display: 'grid', gap: 4, padding: '6px 0', borderBottom: '1px solid var(--line)', fontSize: 13 };
const quiet: CSSProperties = { color: 'var(--ink-3)', fontSize: 12 };

/** "alias", "a close name, 91%". */
function howMatched(by: string, confidence: number): string {
  if (by === 'alias') return 'by an alias';
  if (by === 'identifier') return 'by an identifier';
  if (by === 'fuzzy') return `by a close name, ${Math.round(confidence)}%`;
  return 'by name';
}

/**
 * Wording in a file that is close to a list value or a record but not the same, with Accept for each suggestion.
 * Accepting stores the wording as a synonym of the list value or an alias of the record, so this file and the
 * next match it exactly. Below, what was matched on an alias or a close name, so a person can see how.
 */
export function MatchSuggestions({ close, made, disabled, onAccepted }: {
  close: CloseMatch[];
  made: MadeMatch[];
  disabled?: boolean;
  /** Called with the accepted suggestion after the wording is stored. */
  onAccepted: (match: CloseMatch, suggestion: MatchSuggestion) => void;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!close.length && !made.length) return null;

  async function accept(match: CloseMatch, suggestion: MatchSuggestion) {
    setSaving(`${match.key}|${suggestion.id}`);
    setError(null);
    try {
      if (match.target.kind === 'list') {
        const result = await graphqlMutation<{ addValueSynonyms: { errors: Array<{ message: string }> } }, { input: { valueId: string; synonyms: string[] } }>(
          ADD_VALUE_SYNONYMS_MUTATION, { input: { valueId: suggestion.id, synonyms: [match.wording] } });
        const failed = result.error?.message || result.data?.addValueSynonyms?.errors?.[0]?.message;
        if (failed) throw new Error(failed);
      } else {
        const result = await graphqlMutation<{ saveEntityAlias: { alias: { id: string } | null; errors: Array<{ message: string }> } }, { input: { entityId: string; aliasLabel: string } }>(
          SAVE_ALIAS, { input: { entityId: suggestion.id, aliasLabel: match.wording } });
        const saved = result.data?.saveEntityAlias;
        const failed = result.error?.message || saved?.errors?.[0]?.message || (!saved?.alias ? 'The name could not be saved' : null);
        if (failed) throw new Error(failed);
      }
      onAccepted(match, suggestion);
    } catch (err: any) {
      setError(err.message || 'That could not be saved');
    } finally {
      setSaving(null);
    }
  }

  return (
    <div style={{ display: 'grid', gap: 4 }}>
      {error && <div role="alert" style={{ color: 'var(--red)', fontSize: 13 }}>{error}</div>}
      {close.map((match) => (
        <div key={match.key} style={row}>
          <span>
            <b>{match.where}</b>: “{match.wording}” is not on file. Closest:
          </span>
          {match.suggestions.map((suggestion) => {
            const busy = saving === `${match.key}|${suggestion.id}`;
            return (
              <span key={suggestion.id} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span>
                  {suggestion.name}{suggestion.code && suggestion.code !== suggestion.name ? ` (${suggestion.code})` : ''}
                  <span style={quiet}> · {Math.round(suggestion.confidence)}%{suggestion.matchedOn && suggestion.matchedOn !== suggestion.name ? ` to “${suggestion.matchedOn}”` : ''}</span>
                </span>
                <button type="button" className="load-btn sec" disabled={disabled || Boolean(saving)} onClick={() => void accept(match, suggestion)}
                  title={match.target.kind === 'list' ? `Adds “${match.wording}” as a synonym of ${suggestion.name}` : `Adds “${match.wording}” as another name of ${suggestion.name}`}>
                  {busy ? 'Saving…' : 'Accept'}
                </button>
              </span>
            );
          })}
          <span style={quiet}>Accepting remembers the wording, so this file and the next match it exactly.</span>
        </div>
      ))}
      {made.length > 0 && (
        <div style={{ display: 'grid', gap: 2, paddingTop: 4 }}>
          <span style={quiet}>Matched on something other than the exact name:</span>
          {made.map((match) => (
            <span key={match.key} style={{ fontSize: 12 }}>
              {match.where}: “{match.wording}” is {match.name}, {howMatched(match.by, match.confidence)}.
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Runs the duplicate check (check.ts) against the catalog a client sees: its
 * own fields and the shared ones of the wording's record type, with every alias
 * in force. The meaning test embeds each field's card once and again only when
 * the card changes; it runs only when an embedding key is set (VOYAGE_API_KEY),
 * since the card text leaves for that service. The model is passed in by the
 * caller, so this module calls no model itself. docs/NEW_FIELDS.md.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { embedBatch, embedConfigFromEnv, vectorLiteral, type EmbedConfig } from '../document-content/embed';
import {
  cardHash,
  cardText,
  combine,
  figuresTest,
  judgePrompt,
  parseJudge,
  wordingText,
  wordsTest,
  type CandidateInput,
  type FieldCard,
  type ModelAnswer,
  type Recommendation,
} from './check';

type Db = Pick<SupabaseClient, 'schema'>;

/** A model call: the prompt in, the answer text out, or null when no model is at hand. */
export type Judge = (prompt: string) => Promise<string | null>;

/** The fields of one record type that a client sees, each with its aliases in force now. */
export async function loadFieldCards(db: Db, clientId: string | null, domainCode: string): Promise<FieldCard[]> {
  const register = db.schema('metadata_register');
  let query = register
    .from('attribute_register')
    .select('id, attribute_code, attribute_name, domain_code, data_type, unit_of_measure, description, display_section, client_id')
    .eq('domain_code', domainCode)
    .limit(2000);
  query = clientId ? query.or(`client_id.is.null,client_id.eq.${clientId}`) : query.is('client_id', null);
  const [fields, aliases] = await Promise.all([
    query,
    register.rpc('attribute_aliases_known', { p_client_id: clientId, p_known: null, p_domain_code: domainCode }),
  ]);
  if (fields.error) throw new Error(fields.error.message);
  const byField = new Map<string, string[]>();
  for (const row of ((aliases.error ? [] : aliases.data) || []) as Array<{ attribute_id: string; alias_label: string }>) {
    byField.set(row.attribute_id, [...(byField.get(row.attribute_id) || []), row.alias_label]);
  }
  return ((fields.data || []) as Array<Record<string, string | null>>).map((row) => ({
    attributeId: String(row.id),
    attributeCode: String(row.attribute_code),
    attributeName: String(row.attribute_name),
    domainCode: row.domain_code,
    dataType: row.data_type,
    unit: row.unit_of_measure,
    description: row.description,
    section: row.display_section,
    aliases: byField.get(String(row.id)) || [],
    clientOwned: Boolean(row.client_id),
  }));
}

/** Most cards embedded in one check. A large record type is finished over a few checks. */
const CARDS_PER_CHECK = 240;

/** Embed the cards that are new or changed, then find the fields closest to the wording. */
export async function meaningTest(
  db: Db,
  clientId: string | null,
  input: CandidateInput,
  cards: FieldCard[],
  config: EmbedConfig | null = embedConfigFromEnv(),
): Promise<{ meaning: Map<string, number> | null; note: string | null }> {
  if (!config) return { meaning: null, note: 'Not run: no embedding key is set.' };
  if (cards.length === 0) return { meaning: new Map(), note: null };
  const register = db.schema('metadata_register');
  const stored = new Map<string, string>();
  for (let at = 0; at < cards.length; at += 200) {
    const ids = cards.slice(at, at + 200).map((card) => card.attributeId);
    const { data } = await register.from('attribute_cards').select('attribute_id, card_hash, embedding_model').in('attribute_id', ids);
    for (const row of (data || []) as Array<{ attribute_id: string; card_hash: string; embedding_model: string | null }>) {
      if (row.embedding_model === config.model) stored.set(row.attribute_id, row.card_hash);
    }
  }
  const stale = cards
    .map((card) => ({ card, text: cardText(card) }))
    .map((item) => ({ ...item, hash: cardHash(item.text) }))
    .filter((item) => stored.get(item.card.attributeId) !== item.hash)
    .slice(0, CARDS_PER_CHECK);
  for (let at = 0; at < stale.length; at += 48) {
    const batch = stale.slice(at, at + 48);
    const vectors = await embedBatch(batch.map((item) => item.text), 'document', config);
    const saved = await register.rpc('save_attribute_cards', {
      p_cards: batch.map((item, index) => ({ attribute_id: item.card.attributeId, text: item.text, hash: item.hash, embedding: vectorLiteral(vectors[index]) })),
      p_model: config.model,
    });
    if (saved.error) throw new Error(saved.error.message);
  }
  const [query] = await embedBatch([wordingText(input)], 'query', config);
  const nearest = await register.rpc('nearest_attribute_cards', {
    p_embedding: vectorLiteral(query),
    p_domain_code: input.domainCode,
    p_client_id: clientId,
    p_limit: 10,
  });
  if (nearest.error) throw new Error(nearest.error.message);
  const meaning = new Map<string, number>();
  for (const row of (nearest.data || []) as Array<{ attribute_id: string; similarity: number }>) {
    meaning.set(row.attribute_id, Math.round(Number(row.similarity) * 100) / 100);
  }
  const left = cards.length - stored.size - stale.length;
  return { meaning, note: left > 0 ? `${left} field cards are still to embed; the next check adds them.` : null };
}

/** All four tests for one wording, put together. Each test that cannot run says why. */
export async function checkWording(
  db: Db,
  clientId: string | null,
  input: CandidateInput,
  options: { judge?: Judge | null; embed?: EmbedConfig | null; cards?: FieldCard[] } = {},
): Promise<Recommendation> {
  const cards = options.cards ?? await loadFieldCards(db, clientId, input.domainCode);
  const words = wordsTest(input, cards);
  const figures = figuresTest(input.figures);
  let meaning: Map<string, number> | null = null;
  let meaningNote: string | null = null;
  try {
    ({ meaning, note: meaningNote } = await meaningTest(db, clientId, input, cards, options.embed === undefined ? embedConfigFromEnv() : options.embed));
  } catch (error) {
    meaningNote = `Not run: ${error instanceof Error ? error.message : 'the embedding service failed'}.`;
  }
  // The model sees the closest fields by any test.
  const shown = [...words].sort((a, b) => Math.max(b.words, meaning?.get(b.attributeId) ?? 0) - Math.max(a.words, meaning?.get(a.attributeId) ?? 0));
  for (const n of shown) n.meaning = meaning?.get(n.attributeId) ?? null;
  let model: ModelAnswer | null = null;
  let modelNote: string | null = 'Not run: no model is set for this check.';
  if (options.judge) {
    try {
      const text = await options.judge(judgePrompt(input, shown, cards, figures));
      model = text ? parseJudge(text, shown.slice(0, 8)) : null;
      modelNote = model ? null : 'Not run: the model gave no usable answer.';
    } catch (error) {
      modelNote = `Not run: ${error instanceof Error ? error.message : 'the model call failed'}.`;
    }
  }
  return combine(input, { words, meaning, meaningNote, figures, model, modelNote });
}

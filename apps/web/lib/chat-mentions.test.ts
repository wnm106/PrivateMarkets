import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  activeMentionQuery,
  encodeMentions,
  mentionPlainText,
  mentionResearchBlock,
  mentionToken,
  mentionsStillInText,
  parseMentions,
  type ChatMention,
} from './chat-mentions';

const fund: ChatMention = { kind: 'entity', id: '6f1c2d4e-0000-4000-8000-000000000001', label: 'Harbor Fund II', domainCode: 'FUND', domainName: 'Fund' };
const fundOne: ChatMention = { kind: 'entity', id: '6f1c2d4e-0000-4000-8000-000000000002', label: 'Harbor Fund', domainCode: 'FUND', domainName: 'Fund' };
const nav: ChatMention = { kind: 'attribute', id: 'NAV', label: 'Net Asset Value', domainCode: 'FUND', domainName: 'Fund', detail: 'number' };
const person: ChatMention = { kind: 'user', id: '6f1c2d4e-0000-4000-8000-000000000003', label: 'Dana Reyes', detail: 'dana@example.com' };

describe('chat mentions', () => {
  it('round-trips a token with its type and detail', () => {
    const [back] = parseMentions(`see ${mentionToken(nav)} now`);
    assert.deepEqual(back, nav);
  });

  it('keeps brackets and pipes in a label from breaking the token', () => {
    const odd: ChatMention = { kind: 'entity', id: 'x1', label: 'Fund [A] (B) | C' };
    const [back] = parseMentions(mentionToken(odd));
    assert.equal(back.id, 'x1');
    assert.equal(back.label, 'Fund A B | C');
  });

  it('encodes each pick still in the text and drops one that was deleted', () => {
    const { text, mentions } = encodeMentions('How is @Harbor Fund II doing on @Net Asset Value?', [fund, nav, person]);
    assert.deepEqual(mentions, [fund, nav]);
    assert.equal(mentionPlainText(text), 'How is @Harbor Fund II doing on @Net Asset Value?');
    assert.deepEqual(parseMentions(text).map((m) => m.id), [fund.id, 'NAV']);
  });

  it('does not let a shorter label catch a longer one', () => {
    const { text } = encodeMentions('Compare @Harbor Fund II with @Harbor Fund', [fundOne, fund]);
    assert.deepEqual(parseMentions(text).map((m) => m.id), [fund.id, fundOne.id]);
  });

  it('lists a mention named twice once', () => {
    const token = mentionToken(fund);
    assert.equal(parseMentions(`${token} and again ${token}`).length, 1);
  });

  it('keeps only picks whose @Label is still typed', () => {
    assert.deepEqual(mentionsStillInText('about @Dana Reyes', [fund, person]), [person]);
  });

  it('finds the query being typed after @ at the caret', () => {
    assert.deepEqual(activeMentionQuery('ask @harb', 9), { start: 4, query: 'harb' });
    assert.deepEqual(activeMentionQuery('@', 1), { start: 0, query: '' });
    assert.deepEqual(activeMentionQuery('ask @harbor fu', 14), { start: 4, query: 'harbor fu' });
  });

  it('does not open for an email address or past a line break', () => {
    assert.equal(activeMentionQuery('mail dana@exam', 14), null);
    assert.equal(activeMentionQuery('@harb\nnext', 10), null);
    assert.equal(activeMentionQuery('no at sign', 5), null);
  });

  it('tells the assistant to research each pick by its id, and together when there are several', () => {
    const one = mentionResearchBlock([fund]);
    assert.match(one, /get_entity \(entityId 6f1c2d4e-0000-4000-8000-000000000001\)/);
    assert.doesNotMatch(one, /named together/);
    const many = mentionResearchBlock([fund, nav, person]);
    assert.match(many, /named together/);
    assert.match(many, /attributeCode NAV, on Fund/);
    assert.match(many, /userId 6f1c2d4e-0000-4000-8000-000000000003/);
    assert.equal(mentionResearchBlock([]), '');
  });
});

import { describe, expect, it } from 'vitest';
import { briefLeaks, parseDecision, statusAfter } from './support-triage';

const client = { code: 'ACME', name: 'Acme Capital Partners', alsoNames: ['Harbor Credit Fund II'] };
const GOOD = '<p>Open <strong>Funds</strong> and choose the fund, then press Save.</p>';
const SUMMARY = 'Read the request and the guide; the steps match the Funds page.';

describe('parseDecision', () => {
  it('accepts a confident reply and cleans its HTML', () => {
    const parsed = parseDecision('reply_to_client', { message_html: GOOD + '<script>x()</script>', summary: SUMMARY, confidence: 'HIGH' }, client);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.decision.outcome).toBe('REPLIED');
      expect(parsed.decision.messageHtml).not.toContain('script');
      expect(parsed.decision.messageText).toContain('press Save');
    }
  });

  it('refuses a low-confidence reply and points at asking or escalating', () => {
    const parsed = parseDecision('reply_to_client', { message_html: GOOD, summary: SUMMARY, confidence: 'LOW' }, client);
    expect(parsed).toMatchObject({ ok: false });
    if (!parsed.ok) expect(parsed.problem).toMatch(/ask_client/);
  });

  it('needs an actual question to ask', () => {
    const no = parseDecision('ask_client', { message_html: '<p>Please tell me more about this issue.</p>', summary: SUMMARY }, client);
    expect(no.ok).toBe(false);
    const yes = parseDecision('ask_client', { message_html: '<p>Which fund were you looking at when this happened?</p>', summary: SUMMARY }, client);
    expect(yes.ok && yes.decision.outcome).toBe('ASKED');
  });

  it('needs a summary for the team and a message for the person', () => {
    expect(parseDecision('escalate_to_support', { message_html: GOOD, summary: 'x' }, client).ok).toBe(false);
    expect(parseDecision('escalate_to_support', { message_html: '', summary: SUMMARY }, client).ok).toBe(false);
    const ok = parseDecision('escalate_to_support', { message_html: GOOD, summary: SUMMARY }, client);
    expect(ok.ok && ok.decision.outcome).toBe('ESCALATED');
  });

  const brief =
    'On the Funds page, Positions tab, choosing a fund with two share classes and pressing Save drops the second class. Expected: both are kept. Seen: the save handler sends only the first class id.';

  it('logs a bug as a work item', () => {
    const parsed = parseDecision(
      'log_work_item',
      { kind: 'bug', title: 'Saving a fund drops its second share class', engineering_brief: brief, message_html: GOOD, summary: SUMMARY },
      client,
    );
    expect(parsed.ok && parsed.decision.outcome).toBe('BUG_LOGGED');
    expect(parsed.ok && parsed.decision.workItem?.kind).toBe('BUG');
  });

  it('refuses a brief that names the client, an entity, an id, an email or the reference', () => {
    const attempts = [
      brief + ' Reported by Acme Capital Partners.',
      brief + ' It is ACME.',
      brief + ' The fund Harbor Credit Fund II shows it.',
      brief + ' Record 3f2b8c1e-8d1a-4a3b-9c55-0a1b2c3d4e5f.',
      brief + ' Contact jo@example.com.',
      brief + ' See SR-00012.',
    ];
    for (const text of attempts) {
      const parsed = parseDecision('log_work_item', { kind: 'BUG', title: 'Saving a fund drops a class', engineering_brief: text, message_html: GOOD, summary: SUMMARY }, client);
      expect(parsed.ok).toBe(false);
    }
  });

  it('refuses a client name in the title', () => {
    const parsed = parseDecision('log_work_item', { kind: 'BUG', title: 'Acme cannot save a fund', engineering_brief: brief, message_html: GOOD, summary: SUMMARY }, client);
    expect(parsed.ok).toBe(false);
  });

  it('does not mistake ordinary words for a client name', () => {
    expect(briefLeaks('A fund with two share classes', { code: 'FUN', name: 'Fun', alsoNames: ['ab'] })).toEqual([]);
    expect(briefLeaks('A fundamental change', { code: 'FUND', name: 'Other' })).toEqual([]);
  });

  it('refuses a thin brief and an unknown tool', () => {
    expect(parseDecision('log_work_item', { kind: 'BUG', title: 'Saving drops a class', engineering_brief: 'It is broken.', message_html: GOOD, summary: SUMMARY }, client).ok).toBe(false);
    expect(parseDecision('merge_pr', {}, client).ok).toBe(false);
  });
});

describe('statusAfter', () => {
  it('maps each outcome to where the request stands', () => {
    expect(statusAfter('REPLIED')).toBe('ANSWERED');
    expect(statusAfter('ASKED')).toBe('WAITING_ON_CLIENT');
    expect(statusAfter('ESCALATED')).toBe('IN_PROGRESS');
    expect(statusAfter('BUG_LOGGED')).toBe('FIX_IN_PROGRESS');
    expect(statusAfter('FAILED')).toBeNull();
  });
});

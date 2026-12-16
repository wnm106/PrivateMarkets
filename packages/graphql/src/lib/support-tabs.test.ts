import { describe, expect, it } from 'vitest';
import { supportTabs, type SupportRequestView } from './support-tabs';

const base: SupportRequestView = {
  ref: 'SR-00001',
  clientName: 'A client',
  title: 'Cannot save',
  body: 'Saving fails.',
  kind: 'PROBLEM',
  status: 'FIX_IN_PROGRESS',
  priority: 'NORMAL',
  messages: [],
  attachments: [],
};

describe('supportTabs', () => {
  it('publishes both tabs, with data null while the request loads', () => {
    const tabs = supportTabs(null);
    expect(Object.keys(tabs)).toEqual(['conversation', 'details']);
    expect(tabs.conversation.data).toBeNull();
    expect(tabs.details.data).toBeNull();
  });

  it('tells staff what the support agent decided, and who is handling the request', () => {
    const tabs = supportTabs({
      ...base,
      agentMode: 'HUMAN',
      triage: [
        { status: 'DONE', outcome: 'BUG_LOGGED', confidence: 'HIGH', summary: 'Reproduced from the steps.', workItemKind: 'BUG', workItemStatus: 'ISSUE_OPEN', issueUrl: 'https://github.example/o/r/issues/1', startedAt: '2027-01-01', filesRead: [{ fileName: 'shot.png', how: 'image' }, { fileName: 'old.xls', how: 'refused', note: 'old format' }] },
        { status: 'FAILED', outcome: null, summary: 'model down' },
      ],
    });
    const agent = (tabs.details.data as { agent?: { handling: string; passes: Array<{ outcome: string; engineering: unknown }> } }).agent!;
    expect(agent.handling).toMatch(/support team/);
    expect(agent.passes[0]).toMatchObject({ outcome: 'Logged a bug for engineering', engineering: { kind: 'BUG', status: 'ISSUE_OPEN' } });
    expect(agent.passes[1].outcome).toBe('Failed');
    expect((agent.passes[0] as { filesRead?: string[] }).filesRead).toEqual(['shot.png: shown as a picture', 'old.xls: not read (old format)']);
  });

  it('leaves the agent block out when there is nothing to show, as for a person in the client', () => {
    expect(supportTabs({ ...base, triage: [] }).details.data).not.toHaveProperty('agent');
    expect(supportTabs(base).details.data).not.toHaveProperty('agent');
  });
});

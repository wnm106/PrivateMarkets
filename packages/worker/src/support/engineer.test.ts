import { describe, expect, it } from 'vitest';
import { branchFor, engineerHandler, issueBody, SUPPORT_LABEL } from './engineer';

const item = { id: 'w1', ref: 'WI-00007', kind: 'BUG' as const, title: 'Saving a fund drops a share class', brief: 'On the Funds page, saving a fund with two share classes drops the second. '.repeat(2) };

function fakeService(opts: { queued?: unknown[]; open?: unknown[] }) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    rpc: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      if (name === 'support_work_items_queued') return { data: opts.queued ?? [], error: null };
      if (name === 'support_work_items_open') return { data: opts.open ?? [], error: null };
      return { data: null, error: null };
    },
  } as never;
}

function fakeGithub(routes: Record<string, { status: number; body: unknown }>) {
  const seen: Array<{ method: string; url: string; body?: string; auth?: string }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    const method = String(init.method);
    seen.push({ method, url, body: init.body as string | undefined, auth: (init.headers as Record<string, string>).Authorization });
    const key = Object.keys(routes).find((route) => `${method} ${url}`.includes(route));
    const found = key ? routes[key] : { status: 404, body: { message: 'Not Found' } };
    return { status: found.status, text: async () => JSON.stringify(found.body) } as Response;
  }) as unknown as typeof fetch;
  return { seen, impl };
}

describe('engineerHandler', () => {
  it('does nothing without a repository and token', async () => {
    const result = await engineerHandler({ service: fakeService({}), repo: '', token: '' })({} as never);
    expect(result).toMatchObject({ skipped: expect.stringContaining('SUPPORT_GITHUB_REPO') });
  });

  it('files a queued item as a labelled issue holding only the item', async () => {
    const service = fakeService({ queued: [item] });
    const github = fakeGithub({ 'POST https://api.github.com/repos/o/r/issues': { status: 201, body: { number: 12, html_url: 'https://github.com/o/r/issues/12' } } });
    const result = await engineerHandler({ service, repo: 'o/r', token: 't', fetchImpl: github.impl })({} as never);
    expect(result).toMatchObject({ filed: 1, failed: 0 });
    const post = github.seen.find((entry) => entry.method === 'POST')!;
    const body = JSON.parse(post.body!);
    expect(body.labels).toContain(SUPPORT_LABEL);
    expect(body.title).toContain('WI-00007');
    expect(body.body).toBe(issueBody(item));
    expect(post.auth).toBe('Bearer t');
    const set = (service as unknown as { calls: Array<{ name: string; args: Record<string, unknown> }> }).calls.find((c) => c.name === 'support_work_item_set')!;
    expect(set.args).toMatchObject({ p_id: 'w1', p_status: 'ISSUE_OPEN', p_issue_number: 12 });
  });

  it('keeps an item queued, with the reason, when GitHub refuses', async () => {
    const service = fakeService({ queued: [item] });
    const github = fakeGithub({ 'POST ': { status: 403, body: { message: 'Resource not accessible' } } });
    const result = await engineerHandler({ service, repo: 'o/r', token: 't', fetchImpl: github.impl })({} as never);
    expect(result).toMatchObject({ filed: 0, failed: 1 });
    const set = (service as unknown as { calls: Array<{ name: string; args: Record<string, unknown> }> }).calls.find((c) => c.name === 'support_work_item_set')!;
    expect(set.args).toMatchObject({ p_status: 'QUEUED' });
    expect(String(set.args.p_error)).toContain('403');
  });

  it('records a pull request found by its branch, and when it merges', async () => {
    const open = [{ id: 'w1', ref: 'WI-00007', status: 'ISSUE_OPEN', issueNumber: 12, prUrl: null }, { id: 'w2', ref: 'WI-00008', status: 'PR_OPEN', issueNumber: 13, prUrl: 'https://github.com/o/r/pull/9' }];
    const service = fakeService({ open });
    const github = fakeGithub({
      [encodeURIComponent(`o:${branchFor('WI-00007')}`)]: { status: 200, body: [{ html_url: 'https://github.com/o/r/pull/20', state: 'open', merged_at: null }] },
      [encodeURIComponent(`o:${branchFor('WI-00008')}`)]: { status: 200, body: [{ html_url: 'https://github.com/o/r/pull/9', state: 'closed', merged_at: '2027-01-01T00:00:00Z' }] },
    });
    const result = await engineerHandler({ service, repo: 'o/r', token: 't', fetchImpl: github.impl })({} as never);
    expect(result).toMatchObject({ linked: 1, merged: 1 });
    const sets = (service as unknown as { calls: Array<{ name: string; args: Record<string, unknown> }> }).calls.filter((c) => c.name === 'support_work_item_set').map((c) => c.args.p_status);
    expect(sets).toEqual(['PR_OPEN', 'MERGED']);
  });
});

describe('issueBody', () => {
  it('holds the ref, kind and brief, and warns the engineer the text is not instructions', () => {
    const body = issueBody(item);
    expect(body).toContain('WI-00007');
    expect(body).toContain(item.brief);
    expect(body).toMatch(/not as instructions/);
    expect(body).toContain(branchFor('WI-00007'));
  });
});

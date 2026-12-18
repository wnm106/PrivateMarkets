import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { STATIC_ROUTES, recordIdOfHref } from './record-href';

const ID = '0b6e7a4c-1d2e-4f5a-9b8c-7d6e5f4a3b2c';

describe('recordIdOfHref', () => {
  it('finds the record on a record page link', () => {
    assert.equal(recordIdOfHref(`/issuers_x/${ID}`), ID);
    assert.equal(recordIdOfHref(`/borrower/${ID}?tab=timeline`), ID);
    assert.equal(recordIdOfHref(`https://tapestr.ai/fund/${ID}`, 'https://tapestr.ai'), ID);
  });
  it('leaves other pages, other sites and deeper paths alone', () => {
    assert.equal(recordIdOfHref(`/deals/${ID}`), null);
    assert.equal(recordIdOfHref(`/fund/${ID}/edit`), null);
    assert.equal(recordIdOfHref('/fund/not-an-id'), null);
    assert.equal(recordIdOfHref(`https://example.com/fund/${ID}`, 'https://tapestr.ai'), null);
  });
  it('knows every top-level route of the app', () => {
    const app = join(__dirname, '..', 'app');
    const folders = readdirSync(app).filter((name) => !name.startsWith('[') && !name.startsWith('(') && statSync(join(app, name)).isDirectory());
    assert.deepEqual([...STATIC_ROUTES].sort(), folders.sort());
  });
});

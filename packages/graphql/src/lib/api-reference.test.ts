import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { typeDefs } from '../schema/typeDefs';
import { apiCoverage, apiOperations, apiReferenceMarkdown, apiSchemaSdl } from './api-reference';

const published = (name: string) => readFileSync(resolve(__dirname, '../../../../docs/api', name), 'utf8');

describe('the published API reference', () => {
  it('lists an operation with its arguments, what it returns and its description', () => {
    const sample = `# File: books.graphql\ntype Query {\n  """One book."""\n  book(id: ID!, basis: String = "GAAP"): JSON\n  old: Int @deprecated(reason: "Use book.")\n}\n# File: writes.graphql\nextend type Mutation {\n  lock(id: ID!): Boolean!\n}\ntype Mutation { noop: Boolean }\n`;
    expect(apiOperations(sample)).toEqual([
      { kind: 'Query', name: 'book', signature: 'book(id: ID!, basis: String = "GAAP"): JSON', description: 'One book.', deprecated: null },
      { kind: 'Query', name: 'old', signature: 'old: Int', description: null, deprecated: 'Use book.' },
      { kind: 'Mutation', name: 'lock', signature: 'lock(id: ID!): Boolean!', description: null, deprecated: null },
      { kind: 'Mutation', name: 'noop', signature: 'noop: Boolean', description: null, deprecated: null },
    ]);
    expect(apiCoverage(apiOperations(sample))).toEqual([{ kind: 'Query', operations: 2, described: 1 }, { kind: 'Mutation', operations: 2, described: 0 }]);
  });

  it('reads every query and mutation of the schema the server runs', () => {
    const operations = apiOperations(typeDefs);
    expect(operations.filter((row) => row.kind === 'Query').length).toBeGreaterThan(100);
    expect(operations.filter((row) => row.kind === 'Mutation').length).toBeGreaterThan(100);
    expect(operations.find((row) => row.name === 'accountingBook')?.description).toBeTruthy();
  });

  it('is up to date in docs/api: run npm run docs:api after changing the schema', () => {
    expect(published('schema.graphql')).toBe(apiSchemaSdl(typeDefs));
    expect(published('REFERENCE.md')).toBe(apiReferenceMarkdown(typeDefs));
  });
});

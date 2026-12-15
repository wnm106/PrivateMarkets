/**
 * Writes the published API reference from the schema the server runs: docs/api/schema.graphql and
 * docs/api/REFERENCE.md. Run with `npm run docs:api` after changing the schema.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { typeDefs } from '../../packages/graphql/src/schema/typeDefs';
import { apiOperations, apiReferenceMarkdown, apiSchemaSdl } from '../../packages/graphql/src/lib/api-reference';

const out = resolve(__dirname, '../../docs/api');
mkdirSync(out, { recursive: true });
writeFileSync(resolve(out, 'schema.graphql'), apiSchemaSdl(typeDefs));
writeFileSync(resolve(out, 'REFERENCE.md'), apiReferenceMarkdown(typeDefs));
console.log(`API reference: ${apiOperations(typeDefs).length} operations written to docs/api.`);

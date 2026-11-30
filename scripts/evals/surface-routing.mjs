#!/usr/bin/env node
/**
 * The surface routing eval, from the command line: asks the chat each question in
 * apps/web/lib/chat-evals/surface-routing-cases.ts from the home page, and checks it answers a
 * question about one record from that record's surface, with the surface's figures.
 *
 *   TAP_EVAL_TOKEN=<access token> npm run eval:surfaces [-- deal clo]
 *
 * TAP_EVAL_TOKEN is an access token for the user to run as; their row security applies and each
 * case adds a conversation to their chat history. TAP_EVAL_URL is the running app (default
 * http://localhost:3000). The route it calls exists in development only.
 * Exit code 1 when a case fails. Each case takes up to a few minutes.
 */
const base = process.env.TAP_EVAL_URL || 'http://localhost:3000';
const token = process.env.TAP_EVAL_TOKEN;
if (!token) {
  console.error('Set TAP_EVAL_TOKEN to an access token for the user to run as.');
  process.exit(2);
}
const cases = process.argv.slice(2);

const response = await fetch(`${base}/api/evals/surface-routing`, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ cases, asOfDate: process.env.TAP_EVAL_AS_OF || undefined }),
});
if (!response.ok) {
  console.error(`The eval route answered ${response.status}: ${await response.text()}`);
  process.exit(2);
}
const report = await response.json();
for (const result of report.results) {
  console.log(`\n${result.passed ? 'PASS' : 'FAIL'}  ${result.name}  (${result.seconds}s)  tools: ${result.tools.join(' > ') || 'none'}`);
  for (const check of result.checks) console.log(`  ${check.pass ? 'ok  ' : 'FAIL'}  ${check.check}: ${check.detail}`);
}
console.log(`\n${report.results.filter((result) => result.passed).length} of ${report.results.length} cases passed (as of ${report.asOfDate}).`);
process.exit(report.passed ? 0 : 1);

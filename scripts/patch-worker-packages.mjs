// Run before the web build (apps/web "prebuild").
//
// A Cloudflare Worker has no installed files to read at run time. unicode-properties,
// which the PDF libraries use, has two builds: its Node one reads data.trie from
// disk when it is first loaded, which throws in a Worker; its browser one carries
// the same data in code. The Worker is bundled with the Node conditions, so point
// the Node build at the browser one. It fails loudly if the package changes shape.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const fromEngine = createRequire(new URL('../packages/graphql/package.json', import.meta.url));
const fromFontkit = createRequire(fromEngine.resolve('fontkit'));
const file = path.join(path.dirname(fromFontkit.resolve('unicode-properties')), 'binaryTrie.node.js');

const inCode = "export { getBinaryTrie } from './binaryTrie.browser.js';\n";
const found = readFileSync(file, 'utf8');
if (found === inCode) {
  console.log('unicode-properties already carries its data in code');
} else if (found.includes("readFileSync(new URL('./data.trie', import.meta.url))")) {
  writeFileSync(file, inCode);
  console.log('unicode-properties now carries its data in code');
} else {
  throw new Error(`${file} is not what this script expects. Check that the Worker can still load unicode-properties, then update the script.`);
}

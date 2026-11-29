// Compile contracts/AlterEgoRegistry.sol with solc-js and write
// contracts/AlterEgoRegistry.json (ABI + bytecode), which the app ships with.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const solc = require('solc');
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const source = readFileSync(path.join(root, 'contracts/AlterEgoRegistry.sol'), 'utf8');
const input = {
  language: 'Solidity',
  sources: { 'AlterEgoRegistry.sol': { content: source } },
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: 'cancun',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};

function findImports(p) {
  try {
    return { contents: readFileSync(path.join(root, 'node_modules', p), 'utf8') };
  } catch {
    return { error: 'not found: ' + p };
  }
}

const out = JSON.parse(solc.compile(JSON.stringify(input), { import: findImports }));
const errors = (out.errors || []).filter((e) => e.severity === 'error');
for (const e of out.errors || []) console.error(e.formattedMessage);
if (errors.length) process.exit(1);
const c = out.contracts['AlterEgoRegistry.sol'].AlterEgoRegistry;
writeFileSync(
  path.join(root, 'contracts/AlterEgoRegistry.json'),
  JSON.stringify({ compiler: solc.version(), abi: c.abi, bytecode: '0x' + c.evm.bytecode.object }, null, 1) + '\n',
);
console.log('compiled', solc.version(), (c.evm.bytecode.object.length / 2) | 0, 'bytes');

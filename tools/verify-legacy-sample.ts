import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { importLegacyFiles } from '../packages/legacy-import/src/index';

const directory = process.argv[2];
if (!directory) throw new Error('原本のMfgOrderフォルダを引数に指定してください。');
const { bundle, sources } = importLegacyFiles({
  name: '受注生産',
  files: ['MfgOrder.xead', 'MfgOrder.xeaf'].map((name) => ({
    name,
    base64: readFileSync(join(resolve(directory), name)).toString('base64'),
  })),
});
const [design, runtime] = bundle.documents;
assert.ok(design && runtime);
assert.equal(design.sha256, '31af1fe317c661f57c94c69285b7b3e91c7c2fcad940cd7639956aff781088a9');
assert.equal(runtime.sha256, 'f4b73b36abd8398aa25ad86ecd7570ae0334e7fd93c3ee204c5a05bddebdb754');
assert.equal(design.tables.length, 56);
assert.equal(design.functions.length, 227);
assert.equal(design.counts.Task, 62);
assert.equal(design.relationships.length, 80);
assert.equal(runtime.tables.length, 58);
assert.equal(runtime.functions.length, 203);
assert.equal(
  runtime.tables.reduce((sum, table) => sum + table.fields.length, 0),
  555,
);
assert.equal(runtime.scripts.length, 208);
assert.equal(runtime.menus.length, 8);
assert.equal(
  runtime.tables
    .find((table) => table.id === 'AT010')
    ?.fields.find((field) => field.id === 'CDBUMON')?.primaryKey,
  true,
);
assert.equal(runtime.functions.find((fn) => fn.id === 'AF010')?.type, 'XF100');
assert.deepEqual(runtime.warnings, []);
assert.ok(bundle.mappingCandidates.every((candidate) => candidate.status === 'unconfirmed'));
for (const source of sources)
  assert.ok(source.bytes.equals(readFileSync(join(resolve(directory), source.document.filename))));
console.log(
  JSON.stringify(
    {
      verifiedAt: new Date().toISOString(),
      source: 'MfgOrder160627.zip / original archive members, not the launch-configured copy',
      checks:
        'Exact source hashes and bytes, independent inventory counts, keys, explicit references and script inventory',
      documents: bundle.documents.map((document) => ({
        filename: document.filename,
        kind: document.kind,
        sha256: document.sha256,
        bytes: document.bytes,
        tables: document.tables.length,
        fields: document.tables.reduce((sum, table) => sum + table.fields.length, 0),
        functions: document.functions.length,
        menus: document.menus.length,
        scripts: document.scripts.length,
        retainedSettingKinds: document.retained.length,
        warnings: document.warnings,
      })),
      mappingCandidates: {
        tables: bundle.mappingCandidates.filter((candidate) => candidate.kind === 'table').length,
        functions: bundle.mappingCandidates.filter((candidate) => candidate.kind === 'function')
          .length,
        status: 'unconfirmed',
      },
      execution: 'unsupported',
    },
    null,
    2,
  ),
);

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '@xtea/storage';

const [definition, dataFile] = process.argv.slice(2);
if (!definition || !dataFile)
  throw new Error('Usage: tsx tools/verify-legacy-data.ts <xeaf> <export.json>');
const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-data-verify-')));
const project = store.importLegacy({
  name: '移行照合',
  files: [{ name: 'MfgOrder.xeaf', base64: readFileSync(definition).toString('base64') }],
});
const original = readFileSync(dataFile);
const { report } = store.importLegacyData(project.id, { base64: original.toString('base64') });
assert.deepEqual(
  report.tables.map((table) => [table.name, table.rowCount]),
  [
    ['AT010', 2],
    ['AT011', 1],
    ['AT020', 1],
    ['AT021', 1],
  ],
);
assert.ok(store.legacyDataOriginal(project.id).equals(original));
const reopened = new ProjectStore(store.root);
for (const table of report.tables)
  assert.equal(reopened.legacyDataPage(project.id, table.name).total, table.rowCount);
console.log(JSON.stringify(report, null, 2));

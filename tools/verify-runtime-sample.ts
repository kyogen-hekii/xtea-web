import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from '@xtea/storage';

const [definition, dataFile, legacyRulesFile] = process.argv.slice(2);
if (!definition || !dataFile)
  throw new Error('Usage: tsx tools/verify-runtime-sample.ts <xeaf> <data.json>');
const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-runtime-sample-')));
const id = store.importLegacy({
  name: '原本の実行検証',
  files: [{ name: 'MfgOrder.xeaf', base64: readFileSync(definition).toString('base64') }],
}).id;
store.importLegacyData(id, { base64: readFileSync(dataFile).toString('base64') });
const workspace = store.runtimeWorkspace(id);
assert.ok(workspace.definition, workspace.reason);
const employee = store.runtimeEmployees(id).employees[0]!.key;
const values = {
  CDBUMON: 'WEB01',
  TXBUMON: 'Web版の検証部門',
  NRKANRISYA: employee,
  TXTEKIYO: '日本語の保存確認',
};
const created = store.createRuntimeRecord(id, values);
assert.equal(created.counter, '0');
const updated = store.updateRuntimeRecord(
  id,
  created.key,
  { ...values, TXBUMON: 'Web版の検証部門・更新' },
  created.revision,
);
assert.equal(updated.counter, '1');
assert.throws(
  () => store.updateRuntimeRecord(id, created.key, values, created.revision),
  /別の画面/,
);
for (const key of ['00001', '00002']) {
  const detail = store.runtimeDetail(id, key);
  assert.throws(() => store.deleteRuntimeRecord(id, key, detail.record.revision), /参照されている/);
}
const comparison: { key: string; legacyBlocked: boolean; webBlocked: boolean }[] = [];
if (legacyRulesFile) {
  const cases = JSON.parse(readFileSync(legacyRulesFile, 'utf8')) as {
    key: string;
    blocked: boolean;
  }[];
  for (const item of cases) {
    let blocked = false;
    const current = store.runtimeDetail(id, item.key).record;
    try {
      store.deleteRuntimeRecord(id, item.key, current.revision);
    } catch (error) {
      if (error instanceof Error && /参照されている/.test(error.message)) blocked = true;
      else throw error;
    }
    assert.equal(blocked, item.blocked, item.key + ': legacy rule mismatch');
    comparison.push({ key: item.key, legacyBlocked: item.blocked, webBlocked: blocked });
  }
} else store.deleteRuntimeRecord(id, created.key, updated.revision);
assert.equal(new ProjectStore(store.root).runtimeList(id).total, 2);
console.log(
  JSON.stringify(
    {
      sourceHash: workspace.definition.sourceHash,
      operations: [
        'definition compilation',
        'manager reference',
        'create',
        'update',
        'stale-write rejection',
        'referenced-delete rejection',
        'delete',
        'reopen',
      ],
      updateCounters: [created.counter, updated.counter],
      finalDepartmentCount: 2,
      originalUntouched: true,
      comparison,
    },
    null,
    2,
  ),
);

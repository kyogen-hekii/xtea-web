import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { ProjectStore } from './index';

test('retained execution history limits its project/owner without evicting replay or blocking other owners/projects', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-run-quota-')));
  const document = newDocument('runtime', 'Quota', 'Run isolation');
  const table = newTable('Quota_Data', 'Data');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('Quota_Run', table, 'XF000');
  fn.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "instance.returnMap.put('MARKER',instance.parmMap.get('MARKER'));",
    },
  ];
  document.tables = [table];
  document.functions = [fn];
  const create = () => {
    const id = store.create({ name: 'Quota' }).id;
    store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    store.applyApplication(id, 1, document.id);
    return id;
  };
  const id = create();
  const firstInput = {
    requestId: randomUUID(),
    definitionRevision: 1,
    parameters: { MARKER: 'first' },
  };
  const first = await store.startExecution(id, fn.id, firstInput, 'owner');
  expect(first.status).toBe('completed');
  for (let index = 1; index < 100; index++) {
    const state = await store.startExecution(
      id,
      fn.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { MARKER: String(index) },
      },
      'owner',
    );
    expect(state.status).toBe('completed');
  }
  expect(() =>
    store.startExecution(
      id,
      fn.id,
      {
        ...firstInput,
        requestId: randomUUID(),
      },
      'owner',
    ),
  ).toThrow('処理履歴の上限');
  expect(await store.startExecution(id, fn.id, firstInput, 'owner')).toEqual(first);
  expect(() =>
    store.startExecution(
      id,
      fn.id,
      {
        ...firstInput,
        parameters: { MARKER: 'different' },
      },
      'owner',
    ),
  ).toThrow('異なる処理');
  expect(() => store.executionState(id, first.id, 'other-owner')).toThrow('見つかりません');
  const otherOwner = await store.startExecution(id, fn.id, firstInput, 'other-owner');
  expect(otherOwner.status).toBe('completed');
  expect(otherOwner.id).not.toBe(first.id);
  const otherProject = await store.startExecution(create(), fn.id, firstInput, 'owner');
  expect(otherProject.status).toBe('completed');
  expect(otherProject.id).not.toBe(first.id);
  // Neither new invocation evicts the original owner's still-replayable result.
  expect(await store.startExecution(id, fn.id, firstInput, 'owner')).toEqual(first);
}, 30000);

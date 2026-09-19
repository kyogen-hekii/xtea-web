import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applyFormPrompt,
  promptCall,
  promptParameters,
  promptResult,
  promptTarget,
  selectionReturn,
} from '@xtea/model';
import { promptFixture } from '../../../tests/fixtures/prompt';
import { ProjectStore } from './index';

function setup(prefix = 'LOOKUP') {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-')));
  const id = store.create({ name: prefix }).id;
  const definition = promptFixture(prefix);
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  for (const [year, code] of [
    ['2026', 'A'],
    ['2026', 'B'],
    ['2027', 'C'],
    ['2026', 'EXCLUDE'],
  ])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: year!, CODE: code!, TITLE: code + '計画' },
    });
  return { store, id, document: definition.documents[0]! };
}

test('renamed applications exchange qualified columns, hidden values, composite keys and reference display state without writing rows', () => {
  const { store, id, document } = setup('RENAMED');
  const form = document.functions.find((fn) => fn.id === 'RENAMED_TASK_EDIT')!;
  const call = promptCall(form.fields[1]!.options)!;
  const { fn, table } = promptTarget(document, call);
  const parameters = promptParameters(call, (source) =>
    source === 'RENAMED_TASK.YEAR' ? '2026' : undefined,
  );
  const result = store.applicationList(id, fn.id, { parameters: JSON.stringify(parameters) });
  expect(result.records.map((record) => record.key.CODE)).toEqual(['A', 'B']);
  expect(result.filterDefaults?.['0']).toBe('2026');
  const returned = selectionReturn(fn, table, result.records[1]!, parameters);
  expect(returned).toMatchObject({
    'RENAMED_PROJECT.TENANT': '2026',
    'RENAMED_PROJECT.CODE': 'B',
    RETURN_CODE: '00',
  });
  const mapped = promptResult(call, returned);
  const original = { YEAR: '2026', SEQ: '1', LABEL: '未保存' };
  expect(applyFormPrompt(document, document.tables[1]!, original, mapped, [])).toEqual({
    ...original,
    OWNER: 'B',
    LABEL: 'B計画',
    'project.TITLE': 'B計画',
  });
  expect(original.LABEL).toBe('未保存');
  expect(promptResult(call, { ...returned, RETURN_CODE: '99' })).toEqual({});
  expect(store.applicationList(id, form.id, {}).total).toBe(0);
});

test('call arguments initialize filters; locked conditions, fixed scope, reset, injection and unknown arguments are enforced', () => {
  const { store, id } = setup();
  const parameters = JSON.stringify({
    'LOOKUP_PROJECT.TENANT': '2026',
    'LOOKUP_PROJECT.TITLE': 'B',
  });
  const query = { parameters };
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', query).records.map((record) => record.key.CODE),
  ).toEqual(['B']);
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"A"}' }).records[0]?.key
      .CODE,
  ).toBe('A');
  expect(store.applicationList(id, 'LOOKUP_SELECT', query).records[0]?.key.CODE).toBe('B');
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"0":"2027"}' }),
  ).toThrow('変更不可');
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"EXCLUDE"}' }).total,
  ).toBe(0);
  expect(
    store.applicationList(id, 'LOOKUP_SELECT', { ...query, filters: '{"1":"\' OR 1=1 --"}' }).total,
  ).toBe(0);
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { parameters: '{"INSTANCE_MODE":"EDIT"}' }),
  ).toThrow('未対応');
  expect(() =>
    store.applicationList(id, 'LOOKUP_SELECT', { parameters: '{"LOOKUP_PROJECT.TENANT":{}}' }),
  ).toThrow('形式');
});

test('invalid or unsupported prompt definitions fail visibly, and changing an existing composite key applies no partial result', () => {
  const { document } = setup();
  expect(() =>
    promptCall('PROMPT_CALL(X),PROMPT_CALL_TO_GET(A;B),PROMPT_CALL_TO_GET_TO(C)'),
  ).toThrow('項目数');
  expect(() => promptCall('PROMPT_CALL(X),PROMPT_CALL(X)')).toThrow('指定');
  expect(() => promptCall('PROMPT_CALL_EXTRA(X)')).toThrow('指定');
  expect(() => promptTarget(document, promptCall('PROMPT_CALL(missing)')!)).toThrow('ありません');
  expect(() => promptTarget(document, promptCall('PROMPT_CALL(LOOKUP_TASK_EDIT)')!)).toThrow(
    'XF200',
  );
  const call = promptCall(
    'PROMPT_CALL(LOOKUP_SELECT),PROMPT_CALL_TO_GET(ID),PROMPT_CALL_TO_GET_TO(LOOKUP_TASK.OWNER)',
  )!;
  expect(() => promptTarget(document, call)).toThrow('返信されない');
  const values = { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: '未保存' };
  expect(() =>
    applyFormPrompt(
      document,
      document.tables[1]!,
      values,
      { 'LOOKUP_TASK.LABEL': '新名称', 'LOOKUP_TASK.OWNER': 'B' },
      ['YEAR', 'OWNER', 'SEQ'],
    ),
  ).toThrow('キー項目');
  expect(values).toEqual({ YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: '未保存' });
  const fn = document.functions.find((fn) => fn.id === 'LOOKUP_SELECT')!;
  fn.attributes.ParmType = 'KEYS';
  const record = {
    key: { TENANT: '2026', CODE: 'A' },
    revision: 'test',
    values: {
      'LOOKUP_PROJECT.TENANT': '2026',
      'LOOKUP_PROJECT.CODE': 'A',
      'LOOKUP_PROJECT.TITLE': 'A計画',
    },
  };
  expect(selectionReturn(fn, document.tables[0]!, record)).toEqual({
    TENANT: '2026',
    CODE: 'A',
    RETURN_CODE: '00',
  });
  fn.attributes.KeyFields = 'CODE';
  expect(selectionReturn(fn, document.tables[0]!, record)).toEqual({
    CODE: 'A',
    RETURN_CODE: '00',
  });
});

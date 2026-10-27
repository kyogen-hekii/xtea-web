import { expect, test } from 'vitest';
import { editFunctionAttribute, functionDefinitionProblems } from './function-definitions';
import {
  modelDocumentSchema,
  newDocument,
  newFunction,
  newTable,
  validateApplication,
} from './application';
import { definitionInspection } from './definition-diagnostics';
import { copyDefinitionNode, editDefinitionNodes } from './definition-nodes';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
} from './definition-scan';
import { FunctionPreparation } from './runtime-preparation';

function make(kind: 'runtime' | 'design' = 'runtime') {
  const document = newDocument(kind, 'AnyDocument', 'Definitions');
  const fn = newFunction('AnyProcess', newTable('', 'Process'), 'XF000');
  document.functions = [fn];
  return { document, fn };
}

test('R02 C1.2–C1.6: canonical XF000 attributes validate without a table and keep exact strings', () => {
  for (const option of [
    '',
    'CONSOLE',
    'NOW',
    '20:00',
    'LIST(00:00,08:00,08:00,23:59)',
    'REPEAT(08:00,10:00,0.001)',
    'LIST(08:00,12:00) REPEAT(09:00,18:00,300)',
  ]) {
    const { document, fn } = make();
    document.functions = [
      editFunctionAttribute(
        editFunctionAttribute(fn, 'TimerOption', option),
        'TimerMessage',
        '通知',
      ),
    ];
    const parsed = modelDocumentSchema.parse(JSON.parse(JSON.stringify(document)));
    expect(parsed.functions[0]!.attributes.TimerOption).toBe(option);
    expect(parsed.functions[0]!.attributes.TimerMessage).toBe('通知');
    expect(functionDefinitionProblems(parsed, parsed.functions[0]!)).toEqual([]);
    expect(validateApplication({ formatVersion: 2, documents: [parsed], mappings: [] })).toEqual(
      [],
    );
  }
});

test('R02 C1.7: malformed timer is visible in inspection and application validation, while raw data survives', () => {
  for (const raw of ['FUTURE_TIMER', 'LIST(08:00', 'REPEAT(8:00,10:00,60)']) {
    const { document, fn } = make();
    fn.attributes = { TimerOption: raw, TimerMessage: 'keep', Future: 'untouched' };
    expect(functionDefinitionProblems(document, fn)).toEqual([
      expect.objectContaining({
        path: 'TimerOption',
        message: expect.stringContaining('TimerOption'),
      }),
    ]);
    expect(definitionInspection(document).diagnostics).toContainEqual(
      expect.objectContaining({
        kind: 'malformed',
        path: 'TimerOption',
        location: { kind: 'function', id: fn.id },
      }),
    );
    expect(
      validateApplication({ formatVersion: 2, documents: [document], mappings: [] }),
    ).toContainEqual(
      expect.objectContaining({ target: fn.id + '/TimerOption', severity: 'error' }),
    );
    expect(
      modelDocumentSchema.parse(JSON.parse(JSON.stringify(document))).functions[0]!.attributes,
    ).toEqual(fn.attributes);
    document.functions[0] = editFunctionAttribute(fn, 'TimerOption', '09:00');
    expect(functionDefinitionProblems(document, document.functions[0]!)).toEqual([]);
    expect(document.functions[0]!.attributes).toMatchObject({
      TimerOption: '09:00',
      TimerMessage: 'keep',
      Future: 'untouched',
    });
  }
});

test('R02 C1.7: preparation, scan and bulk editing handle a pre-existing invalid timer without hiding it', () => {
  const { document, fn } = make();
  fn.name = 'Process title';
  fn.attributes.TimerOption = 'FUTURE_TIMER';
  const prepare = new FunctionPreparation(document);
  expect(prepare.prepare(fn.id)).toMatchObject({
    status: 'failed',
    message: expect.stringContaining('TimerOption'),
  });
  expect(prepare.resolve(fn.id)?.attributes.TimerOption).toBe('FUTURE_TIMER');

  const name = definitionScanEntries(document).find(
    (entry) => entry.owner === `function:${fn.id}` && entry.attribute === 'Name',
  )!;
  expect(
    editDefinitionScanEntry(document, name, 'Direct edit')?.functions[0]?.attributes.TimerOption,
  ).toBe('FUTURE_TIMER');
  const preview = previewDefinitionScan(document, 'Process title', 'Changed');
  expect(applyDefinitionScan(document, preview)?.functions[0]).toMatchObject({
    name: 'Changed',
    attributes: { TimerOption: 'FUTURE_TIMER' },
  });
  const path = JSON.stringify(['functions', 0]);
  expect(
    editDefinitionNodes(document, [path], [{ ...fn, name: 'Bulk edit' }]).functions[0]?.attributes
      .TimerOption,
  ).toBe('FUTURE_TIMER');
  expect(() => copyDefinitionNode(document, path, 'ANOTHER')).toThrow('TimerOption');
  const valid = structuredClone(document);
  valid.functions[0]!.attributes.TimerOption = '09:00';
  expect(new FunctionPreparation(valid).prepare(fn.id)).toMatchObject({ kind: 'script' });
  expect(() =>
    editDefinitionNodes(
      valid,
      [path],
      [{ ...valid.functions[0], attributes: { TimerOption: 'FUTURE_TIMER' } }],
    ),
  ).toThrow('TimerOption');
});

test('R02 C6.3: a design-only model is not made executable or invalidated by timer diagnostics', () => {
  const { document, fn } = make('design');
  fn.attributes.TimerOption = 'FUTURE_TIMER';
  expect(functionDefinitionProblems(document, fn)).toEqual([]);
  expect(validateApplication({ formatVersion: 2, documents: [document], mappings: [] })).toEqual(
    [],
  );
  expect(
    modelDocumentSchema.parse(JSON.parse(JSON.stringify(document))).functions[0]!.attributes
      .TimerOption,
  ).toBe('FUTURE_TIMER');
});

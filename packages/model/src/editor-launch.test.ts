import { expect, test } from 'vitest';
import {
  applicationSchema,
  newDocument,
  newFunction,
  newTable,
  validateApplication,
} from './application';
import { launchFunction, relatedDesigns } from './editor-launch';

function fixture() {
  const runtime = newDocument('runtime', 'run-identity', 'same name');
  const first = newDocument('design', 'design-A', 'same name');
  const second = newDocument('design', 'design-B', 'same name');
  runtime.tables = [newTable('runtime-table', 'same name')];
  first.tables = [newTable('design-table', 'same name')];
  second.tables = [newTable('other-table', 'same name')];
  runtime.functions = [newFunction('list', runtime.tables[0]!, 'XF100')];
  return {
    runtime,
    first,
    second,
    definition: {
      formatVersion: 2 as const,
      documents: [runtime, first, second],
      mappings: [
        {
          runtimeDocument: runtime.id,
          runtimeId: runtime.tables[0]!.id,
          designDocument: first.id,
          designId: first.tables[0]!.id,
          confirmed: true,
        },
        {
          runtimeDocument: runtime.id,
          runtimeId: runtime.tables[0]!.id,
          designDocument: second.id,
          designId: second.tables[0]!.id,
          confirmed: false,
        },
      ],
    },
  };
}

test('related designs resolve only explicit confirmed stable endpoints; duplicate names never select a design', () => {
  const f = fixture();
  expect(relatedDesigns({ ...f.definition, mappings: [] }, f.runtime.id)).toEqual([]);
  expect(relatedDesigns(f.definition, f.runtime.id).map((entry) => entry.status)).toEqual([
    'confirmed',
    'unconfirmed',
  ]);
  f.definition.mappings[1]!.confirmed = true;
  expect(relatedDesigns(f.definition, f.runtime.id).map((entry) => entry.design?.id)).toEqual([
    'design-A',
    'design-B',
  ]);
  f.first.tables[0]!.id = 'renamed';
  expect(relatedDesigns(f.definition, f.runtime.id)[0]!.status).toBe('missing');
  f.definition.documents.push(structuredClone(f.second));
  expect(relatedDesigns(f.definition, f.runtime.id)[1]!.status).toBe('missing');
  expect(
    validateApplication(f.definition).some((issue) => issue.message === '文書IDが重複しています。'),
  ).toBe(true);
  expect(relatedDesigns(f.definition, 'absent')).toEqual([]);
});

test('launch extension round trips with unknown imported settings, validates against that document not the draft or names', () => {
  const f = fixture();
  expect(launchFunction(f.runtime)).toEqual({ id: '' });
  f.runtime.attributes = { WebStartFunction: 'list', DriverVMOptions: '-Xmx1g', Future: 'keep' };
  const copy = applicationSchema.parse(JSON.parse(JSON.stringify(f.definition)));
  expect(copy.documents[0]!.attributes).toEqual(f.runtime.attributes);
  expect(launchFunction(copy.documents[0]!)).toEqual({ id: 'list' });
  f.runtime.attributes.WebStartFunction = 'missing';
  expect(launchFunction(f.runtime).error).toContain('missing');
  expect(
    validateApplication(f.definition).some(
      (issue) => issue.target === 'WebStartFunction' && issue.severity === 'error',
    ),
  ).toBe(true);
  expect(launchFunction(copy.documents[0]!)).toEqual({ id: 'list' });
});

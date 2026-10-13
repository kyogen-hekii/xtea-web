import { expect, test } from 'vitest';
import { applicationSchema, validateApplication, recordAutoDetailField } from '@xtea/model';
import { importLegacyFiles } from './index';
import { applicationFromLegacy } from './application';
import {
  aggregateNumberingDeleteFixture,
  aggregateNumberingDeleteXml,
} from '../../../tests/fixtures/aggregate-numbering-delete';

test('native and Web DetailRowNumberAuto share validated metadata and retain unknown table attributes', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'calendar',
    files: [
      {
        name: 'Calendar.xeaf',
        base64: Buffer.from(aggregateNumberingDeleteXml()).toString('base64'),
      },
    ],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const line = definition.documents[0]!.tables[1]!;
  expect(line.attributes).toMatchObject({ DetailRowNumberAuto: 'T', RetainedUnknown: 'opaque' });
  expect(recordAutoDetailField(line)).toBe('SLOT');
  expect(validateApplication(definition).filter((issue) => issue.severity === 'error')).toEqual([]);
  const persisted = applicationSchema.parse(JSON.parse(JSON.stringify(definition)));
  expect(persisted.documents[0]!.tables[1]!.attributes).toEqual(line.attributes);
  const authored = aggregateNumberingDeleteFixture().definition;
  expect(validateApplication(authored)).toEqual([]);
  const invalid = authored.documents[0]!.tables[1]!;
  invalid.fields.find((field) => field.id === 'POS')!.type = 'VARCHAR';
  expect(validateApplication(authored)).toContainEqual(
    expect.objectContaining({ target: 'Entries', message: expect.stringContaining('物理整数') }),
  );
  expect(invalid.attributes.RetainedUnknown).toBe('opaque');
});

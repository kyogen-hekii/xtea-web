import { expect, test } from 'vitest';
import {
  applicationSchema,
  batchConfiguration,
  batchFields,
  definitionInspection,
  validateApplication,
} from '@xtea/model';
import { applicationFromLegacy } from './application';
import { importLegacyFiles } from './index';

test('BatchTable/group fields/references/follow-up import into canonical editor model and round-trip unknown metadata', () => {
  const xml = `<System Name="Grouping"><Table ID="D"><Field ID="ID" Type="INTEGER" Size="8"/><Field ID="GROUP" Type="CHAR" Size="8"/><Field ID="BATCH" Type="BIGINT" Size="18"/><Key Type="PK" Fields="ID"/><Refer ToTable="H" TableAlias="batch" WithKeyFields="D.BATCH" ToKeyFields="ID" Fields="TEXT"/></Table><Table ID="H"><Field ID="ID" Type="BIGINT" Size="18" TypeOptions="AUTO_NUMBER(X)"/><Field ID="GROUP" Type="CHAR" Size="8"/><Field ID="TEXT" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table><Function ID="F" Type="XF110" PrimaryTable="D" BatchTable="H" BatchKeyFields="GROUP" BatchWithKeyFields="D.GROUP" BatchRecordFunction="AFTER" BatchRecordFunctionMsg="Confirm" Future="retained"><BatchField DataSource="H.TEXT" Order="20" FieldOptions="CAPTION(Text)" Unknown="preserved"/><BatchField DataSource="H.ID" Order="10" FieldOptions="HIDDEN"/><Unknown Payload="retained"/></Function><Function ID="AFTER" Type="XF000"/></System>`;
  const input = importLegacyFiles({
    name: 'Grouping',
    files: [{ name: 'group.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    input.bundle,
    Object.fromEntries(input.sources.map((source) => [source.document.id, source.tree])),
  );
  const document = applicationSchema.parse(JSON.parse(JSON.stringify(definition))).documents[0]!;
  const fn = document.functions[0]!;
  expect(fn.batchFields!.map((field) => field.source)).toEqual(['H.ID', 'H.TEXT']);
  expect(fn.batchFields![1]!.attributes!.Unknown).toBe('preserved');
  expect(fn.attributes).toMatchObject({
    BatchTable: 'H',
    BatchKeyFields: 'GROUP',
    BatchWithKeyFields: 'D.GROUP',
    BatchRecordFunction: 'AFTER',
    BatchRecordFunctionMsg: 'Confirm',
    Future: 'retained',
  });
  expect(document.sourceTree).toContain('Payload');
  expect(batchConfiguration(document, fn)!.links).toEqual([{ source: 'D.BATCH', key: 'ID' }]);
  expect(
    definitionInspection(document).usages.some(
      (usage) => usage.id === 'H.TEXT' && usage.path.includes('batchFields'),
    ),
  ).toBe(true);
  // An earlier saved document reads its retained native fields; an authored empty list wins.
  const old = { ...fn };
  delete old.batchFields;
  expect(batchFields(document, old)).toEqual(fn.batchFields);
  expect(batchFields(document, { ...fn, batchFields: [] })).toEqual([]);
  fn.batchFields![1]!.caption = 'Edited';
  fn.batchFields![1]!.options = 'WIDTH(250)';
  const saved = applicationSchema.parse(
    JSON.parse(JSON.stringify({ ...definition, documents: [document] })),
  );
  expect(saved.documents[0]!.functions[0]!.batchFields![1]!).toMatchObject({
    caption: 'Edited',
    options: 'WIDTH(250)',
    attributes: { Unknown: 'preserved' },
  });
  fn.attributes.BatchWithKeyFields = 'D.MISSING';
  expect(validateApplication(saved).filter((issue) => issue.severity === 'error')).toEqual([]);
  expect(
    validateApplication({ ...saved, documents: [document] }).some((issue) =>
      issue.message.includes('グループ項目'),
    ),
  ).toBe(true);
});

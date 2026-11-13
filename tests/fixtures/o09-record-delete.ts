import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-record-delete-1113b-reference.json';
export type RecordDeleteCase = (typeof reference.binary.recordDeleteEvents)[number];
export function o09RecordDelete(imported: boolean, item: RecordDeleteCase) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Delete event owner',
    files: [
      { name: 'record-delete.xeaf', base64: Buffer.from(item.definitionXml).toString('base64') },
    ],
  });
  const parsed = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const clean = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(clean)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => !['sourceTree', 'sourceId', 'sourceNodeId'].includes(key))
              .map(([key, v]) => [key, clean(v)]),
          )
        : value;
  const document = imported
      ? parsed
      : (Object.assign(
          newDocument('runtime', 'AuthoredDelete', 'Delete'),
          clean(parsed),
        ) as ModelDocument),
    table = document.tables.find((t) => t.id === 'DELETE_ROWS')!,
    form = document.functions.find((f) => f.id === 'DELETE_RECORD')!;
  const seed = newFunction('Delete_Seed', table, 'XF000');
  seed.table = '';
  seed.fields = [];
  seed.scripts = [
    {
      id: 'seed',
      name: 'Native rows',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var ref=instance.createTableOperator('Insert','DELETE_LOOKUP');ref.setValueOf('ID',1);ref.setValueOf('LABEL','reference');ref.execute();var row=instance.createTableOperator('Insert','DELETE_ROWS');row.setValueOf('ID',1);row.setValueOf('LOOK_ID',${item.hit ? 1 : 99});row.setValueOf('LABEL','before');row.setValueOf('UPDCOUNTER',0);row.execute();instance.commit();`,
    },
  ];
  const caller = newFunction('Delete_Caller', table, 'XF000');
  caller.table = '';
  caller.fields = [];
  caller.scripts = [
    {
      id: 'caller',
      name: 'Native pending prefix plus real child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.createTableOperator('INSERT INTO DELETE_PENDING (ID) VALUES (7)').execute();${item.checkpoint ? 'instance.commit();' : ''}instance.createTableOperator('INSERT INTO DELETE_PENDING (ID) VALUES (8)').execute();${item.callerScript}`,
    },
  ];
  document.functions.push(seed, caller);
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    form,
    seed,
    caller,
  };
}

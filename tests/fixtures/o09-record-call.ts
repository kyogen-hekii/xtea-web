import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-record-call-1113a-reference.json';
export type RecordCallCase = (typeof reference.binary.recordCalls)[number];
export function o09RecordCall(imported: boolean, item: RecordCallCase) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Retained native record',
    files: [
      { name: 'record-call.xeaf', base64: Buffer.from(item.definitionXml).toString('base64') },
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
        newDocument('runtime', 'AuthoredRetainedRecord', 'Retained record'),
        clean(parsed),
      ) as ModelDocument);
  const table = document.tables.find((t) => t.id === 'RECORD_ROWS')!,
    form = document.functions.find((f) => f.id === 'RECORD_EDIT')!;
  const seed = newFunction('Record_Call_Seed', table, 'XF000');
  seed.table = '';
  seed.fields = [];
  seed.scripts = [
    {
      id: 'seed',
      name: 'Seed exact native inputs',
      event: 'execute',
      phase: '',
      attributes: {},
      text: [
        ...['reference', 'second reference'].map(
          (label, i) =>
            `var lookup=instance.createTableOperator('Insert','RECORD_LOOKUP');lookup.setValueOf('ID',${i + 1});lookup.setValueOf('LABEL',${JSON.stringify(label)});lookup.execute();`,
        ),
        ...item.before.map(
          (row) =>
            `var row=instance.createTableOperator('Insert','RECORD_ROWS');${Object.entries(row)
              .map(
                ([key, value]) =>
                  `row.setValueOf(${JSON.stringify(key)},${JSON.stringify(value)});`,
              )
              .join('')}row.execute();`,
        ),
        'instance.commit();',
      ].join('\n'),
    },
  ];
  document.functions.push(seed);
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    form,
    seed,
  };
}

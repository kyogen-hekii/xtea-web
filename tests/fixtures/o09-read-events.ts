import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-read-events-1113a-reference.json';
export type ReadEventCase = (typeof reference.binary.rowReferenceLogs)[number];
export function o09ReadEvents(imported: boolean, item: ReadEventCase) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Original read events',
    files: [
      { name: 'read-events.xeaf', base64: Buffer.from(item.definitionXml).toString('base64') },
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
        newDocument('runtime', 'AuthoredReadEvents', 'Original read events'),
        clean(parsed),
      ) as ModelDocument);
  const table = document.tables.find((t) => t.id === 'READ_ROWS')!,
    target = document.functions[0]!;
  const seed = newFunction('Read_Seed', table, 'XF000');
  seed.table = '';
  seed.fields = [];
  seed.scripts = [
    {
      id: 'seed',
      name: 'Seed isolated inputs',
      event: 'execute',
      phase: '',
      attributes: {},
      text:
        "var lookup=instance.createTableOperator('Insert','READ_LOOKUP');lookup.setValueOf('ID',1);lookup.setValueOf('LABEL','reference');lookup.execute();" +
        item.rowsBefore
          .map(
            (row) =>
              `var row=instance.createTableOperator('Insert','READ_ROWS');${Object.entries(row)
                .map(
                  ([key, value]) =>
                    `row.setValueOf(${JSON.stringify(key)},${JSON.stringify(value)});`,
                )
                .join('')}row.execute();`,
          )
          .join('\n') +
        'instance.commit();',
    },
  ];
  document.functions.push(seed);
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    target,
    seed,
  };
}

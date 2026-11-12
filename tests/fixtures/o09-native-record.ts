import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-record-1111a-reference.json';
export type NativeRecord = (typeof reference.binary.recordLoops)[number];
export function o09NativeRecord(imported: boolean, original: NativeRecord) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Record loop',
    files: [
      { name: 'record.xeaf', base64: Buffer.from(original.definitionXml).toString('base64') },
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
          newDocument('runtime', 'AuthoredRecord', 'Native field loops'),
          clean(parsed),
        ) as ModelDocument),
    form = document.functions[0]!,
    table = document.tables.find((t) => t.id === 'RECORD_ROWS')!;
  const seed = newFunction('Record_Seed', table, 'XF000');
  seed.table = '';
  const hit = reference.binary.recordLoops.find((c) => c.case === 'read-hit')!;
  seed.scripts = [
    {
      id: 'execute',
      name: 'seed',
      event: 'execute',
      phase: '',
      attributes: {},
      text:
        `var lookup=instance.createTableOperator('Insert','RECORD_LOOKUP');lookup.setValueOf('ID',1);lookup.setValueOf('LABEL',${JSON.stringify(hit.fields['LOOK.LABEL'])});lookup.execute();` +
        hit.durable
          .map(
            (row) =>
              `var op=instance.createTableOperator('Insert','${table.id}');${Object.entries(row)
                .map(
                  ([key, value]) =>
                    `op.setValueOf(${JSON.stringify(key)},${JSON.stringify(value)});`,
                )
                .join('')}op.execute();`,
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
    form,
    seed,
  };
}

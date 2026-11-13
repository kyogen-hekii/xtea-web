import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-batch-1111a-reference.json';
export type NativeBatch = (typeof reference.binary.batchWrites)[number];
export function o09NativeBatch(
  imported: boolean,
  original: Pick<NativeBatch, 'definitionXml' | 'beforeDetails'>,
) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native batch',
    files: [{ name: 'batch.xeaf', base64: Buffer.from(original.definitionXml).toString('base64') }],
  });
  const parsed = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  // Same captured content; authored route has no source-tree/origin routing metadata.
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
        newDocument('runtime', 'AuthoredBatch', 'Original batch rules'),
        clean(parsed),
      ) as ModelDocument);
  const detail = document.tables.find((t) => t.id === 'BATCH_ROWS')!,
    header = document.tables.find((t) => t.id === 'BATCH_HEADERS')!,
    audit = document.tables.find((t) => t.id === 'BATCH_AUDIT')!,
    batch = document.functions.find((f) => f.type === 'XF110')!,
    child = document.functions.find((f) => f.type === 'XF000')!;
  // Only admission controls/seed scaffolding are new; original table/business/child scripts are retained verbatim.
  batch.buttons = newFunction(batch.id, detail, 'XF110').buttons;
  batch.attributes.OrderBy = detail.id + '.ID';
  const seed = newFunction('Batch_Seed', detail, 'XF000');
  seed.table = '';
  seed.scripts = [
    {
      id: 'execute',
      name: 'seed',
      event: 'execute',
      phase: '',
      attributes: {},
      text:
        original.beforeDetails
          .map(
            (row) =>
              `var op=instance.createTableOperator('Insert','${detail.id}');${Object.entries(row)
                .map(
                  ([key, value]) =>
                    `op.setValueOf(${JSON.stringify(key)},${JSON.stringify(value)});`,
                )
                .join('')}op.execute();`,
          )
          .join('\n') + 'instance.commit();',
    },
  ];
  const caller = newFunction('Batch_Caller', detail, 'XF000');
  caller.table = '';
  caller.scripts = [
    {
      id: 'execute',
      name: 'caller prefix',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var pending=instance.createTableOperator('Insert','BATCH_PENDING');pending.setValueOf('ID',1);pending.execute();instance.callFunction('${batch.id}');instance.rollback();`,
    },
  ];
  document.functions.push(seed, caller);
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    detail,
    header,
    audit,
    batch,
    child,
    seed,
    caller,
  };
}

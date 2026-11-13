import reference from '../../docs/inventory/driver-system-variants-1113a-reference.json';
import { newFunction } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { systemVariantsFixture } from './system-variants';
import { o09CoreOutcomes } from './o09-core-outcomes';
export { reference as systemVariantReference };
export const systemVariantOutcome = (scenario: string) => {
  const value = reference.binary.systemVariantOutcomes.find((c) => c.case === scenario);
  if (!value) throw Error('Missing native S14 outcome ' + scenario);
  return value;
};
/** Only declared fixed-width control CHAR padding is representation. NULL stays NULL. */
export function variantRows(rows: Record<string, unknown>[]) {
  return rows
    .map((row) =>
      Object.fromEntries(
        ['IDVARIANT', 'TXNAME', 'TXTYPE', 'TXVALUE', 'UPDCOUNTER'].map((key) => [
          key,
          row[key] == null
            ? row[key]
            : key === 'UPDCOUNTER'
              ? String(row[key])
              : String(row[key]).trimEnd(),
        ]),
      ),
    )
    .sort((a, b) => String(a.IDVARIANT).localeCompare(String(b.IDVARIANT)));
}
export function s14BusinessRows(rows: Record<string, unknown>[]) {
  return rows
    .map((row) => ({
      ID: row.ID,
      LABEL: row.LABEL,
      QUANTITY: String(row.QUANTITY),
      UPDCOUNTER: String(row.UPDCOUNTER),
    }))
    .sort((a, b) => String(a.ID).localeCompare(String(b.ID)));
}
export type VariantBoundary = (typeof reference.binary.systemVariantBoundaries)[number];
export type VariantGetter = 'string' | 'integer' | 'float';
export function o09VariantBoundary(imported: boolean, item: VariantBoundary, api?: VariantGetter) {
  const model = systemVariantsFixture(
    imported ? 'ImportedNativeVariants' : 'AuthoredNativeVariants',
  );
  const root = newFunction('S14_NATIVE_RUN', model.table, 'XF000');
  root.table = '';
  root.fields = [];
  let script: string;
  const id = item.case === 'missing-id' ? 'ABSENT' : 'COUNT';
  if (item.case.startsWith('insert-'))
    script = `session.setSystemVariant('${item.case === 'insert-long' ? 'ABCDEFGHIJKL' : 'NEW'}','created');`;
  else if (item.case === 'typed' || item.case === 'missing-id')
    script = `instance.returnMap.put('value',JSON.stringify({string:session.getSystemVariantString('${id}'),integer:session.getSystemVariantInteger('${id}'),float:session.getSystemVariantFloat('${item.case === 'typed' ? 'FRACTION' : id}')}));`;
  else {
    const recorded = Object.keys(item.calls).filter((kind): kind is VariantGetter =>
      ['string', 'integer', 'float'].includes(kind),
    );
    const kind = api ?? (recorded.length === 1 ? recorded[0] : undefined);
    if (!kind || !recorded.includes(kind))
      throw Error('Variant getter must be explicitly selected from the native capture call kinds');
    const method = { string: 'String', integer: 'Integer', float: 'Float' }[kind];
    script = `instance.returnMap.put('value',session.getSystemVariant${method}('COUNT'));`;
  }
  root.scripts = [
    {
      id: 'execute',
      name: 'S14 original boundary',
      event: 'execute',
      phase: '',
      text: script,
      attributes: {},
    },
  ];
  model.document.functions.push(root);
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'Variants',
          files: [
            {
              name: 'variants.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(model.document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      })()
    : model.definition;
  return { ...model, definition, document: definition.documents[0]!, root };
}
export function o09VariantRollback(imported: boolean) {
  const model = o09CoreOutcomes(
    imported,
    imported ? 'ImportedVariantRollback' : 'AuthoredVariantRollback',
  );
  const fn = model.document.functions.find((f) => f.id === model.root)!;
  // Same actual core selector operations, only stop before unrelated rate/date/number APIs.
  const marker = "instance.returnMap.put('Tax'";
  const at = fn.scripts[0]!.text.indexOf(marker);
  if (at < 0) throw Error('Core selector boundary moved');
  fn.scripts[0]!.text = fn.scripts[0]!.text.slice(0, at) + 'instance.rollback();';
  return model;
}

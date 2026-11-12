import {
  exportRuntimeFunctionsXml,
  importLegacyFiles,
  applicationFromLegacy,
} from '@xtea/legacy-import';
import { batchNumericKeysFixture } from './batch-numeric-keys';
/** Same captured values, exercised through the typed XF110 invocation rather than
 * the intentionally untyped lexical model helper. All IDs remain fixture content. */
export function o09GroupKeys(
  imported: boolean,
  rows: { ID: string; TAG: string; N: string | null }[],
) {
  const f = batchNumericKeysFixture(rows.map((r) => r.N));
  for (const table of [f.table, f.header]) {
    Object.assign(
      table.fields.find((field) => field.id === 'TENANT')!,
      { type: 'VARCHAR', size: 4 },
    );
    Object.assign(
      table.fields.find((field) => field.id === 'GROUP')!,
      { type: 'DECIMAL', size: 20, scale: 2 },
    );
  }
  f.batch.attributes.OrderBy = f.table.id + '.ID';
  const numbers = f.seed.scripts[0]!.text.slice(f.seed.scripts[0]!.text.indexOf('var n='));
  f.seed.scripts[0]!.text =
    rows
      .map(
        (r) =>
          `var row=instance.createTableOperator('Insert','${f.table.id}');row.setValueOf('TENANT',${JSON.stringify(r.TAG)});row.setValueOf('ID',${JSON.stringify(r.ID)});row.setValueOf('GROUP',${JSON.stringify(r.N)});row.setValueOf('COUNT',1);row.execute();`,
      )
      .join('\n') +
    'instance.commit();' +
    numbers;
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'ImportedNativeKeys',
          files: [
            {
              name: 'typed-groups.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      })()
    : f.definition;
  return { ...f, definition, document: definition.documents[0]! };
}

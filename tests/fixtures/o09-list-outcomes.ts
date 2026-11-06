import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { initialListingFixture } from './initial-listing';

export function o09ListOutcomes(imported: boolean, multiple: boolean) {
  const f = initialListingFixture(imported ? 'ImportedChoices' : 'AuthoredChoices', 3);
  f.selection.attributes.InitialReadCount = '1';
  f.selection.buttons = multiple ? [{ action: 'RETURN_ROWS', caption: 'Return rows' }] : [];
  f.selection.filters.push({
    source: f.table.id + '.AMOUNT',
    caption: 'Minimum amount',
    options: 'GE',
    visible: true,
  });
  f.selection.scripts[0]!.text = `
    if(Number(${f.table.id}_ID.value)===2) {
      if(instance.parmMap.get('FAIL_READ')) throw Error('O09 injected second-row failure');
      if(instance.parmMap.get('CONFLICT')) {
        var op=instance.createTableOperator('Update','${f.table.id}');op.addKeyValue('ID',1);op.setValueOf('LABEL','winning read write');op.execute();
      }
    }`;
  f.root.scripts[0]!.text +=
    "if(instance.returnMap.get('RETURN_CODE')==='99') throw Error('O09 failed list closed');";
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'Authored choices',
          files: [
            {
              name: 'choices.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        );
      })()
    : f.definition;
  return {
    definition,
    document: definition.documents[0]!,
    root: f.root.id,
    table: f.table.id,
    list: f.selection.id,
  };
}

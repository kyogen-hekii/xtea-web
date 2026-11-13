import reference from '../../docs/inventory/driver-interactive-1113a-reference.json';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import type { ModelDocument } from '@xtea/model';
import { optionDialogFixture } from './option-dialog';
import { inputDialogFixture } from './input-dialog';
export { reference as interactiveReference };
export function nativeInputGetters(phase: 'initial' | 'afterAccept' | 'afterCancel') {
  return reference.binary.inputFlows[0]![phase].map(({ parmID, getter, item, itemCount }) => ({
    parmID,
    getter: { returned: getter.returned, value: getter.value },
    item: { returned: item.returned, value: item.value },
    itemCount,
  }));
}
export function nativeInputValues(phase: 'afterAccept' | 'afterCancel') {
  // Per-getter projection, never a claim that native values() continued after
  // its empty LISTBOX exception or that the ignored ZEROFILL setter matched.
  return Object.fromEntries(
    reference.binary.inputFlows[0]![phase].filter(
      (field) => field.getter.returned && !['padded', ''].includes(field.parmID),
    ).map((field) => [field.parmID, field.getter.value]),
  );
}
function route(document: ModelDocument, imported: boolean, root: string) {
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Interactive native method inputs',
      files: [
        {
          name: 'dialogs.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    document = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ).documents[0]!;
  }
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    root,
  };
}
export function o09Option(imported: boolean, argument?: string) {
  const f = optionDialogFixture('NativeOptions');
  if (argument != null)
    f.root.scripts[0]!.text = `var d=session.getOptionDialog();d.addOption('Same');d.addOption('Same');d.addOption('Tail');instance.returnMap.put('VALUE',d.getOptionAt(${argument}));instance.returnMap.put('COUNT',d.getRowCount());`;
  return route(f.document, imported, f.root.id);
}
export function o09Input(imported: boolean) {
  const f = inputDialogFixture('NativeInputs');
  const inspect = `function inspect(){var rows=[],list=input.getFieldList();for(var i=0;i<list.size();i++){var field=list.get(i),getter,item;try{getter={returned:true,value:field.getValue()};}catch(error){getter={returned:false,value:null};}try{item={returned:true,value:field.getItem()};}catch(error){item={returned:false,value:null};}rows.push({parmID:field.getParmID(),getter:getter,item:item,itemCount:field.getItemCount()});}return rows;}`;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    'number.setValue(1.375);',
    '/* Fresh blank numeric field: separate native decimal setter reached a modal. */',
  )
    .replace(
      "var request=input.request('Typed input');",
      `${inspect}instance.returnMap.put('INITIAL',inspect());var request=input.request('Typed input');`,
    )
    .replace(
      'var first=values();',
      "var first=values();instance.returnMap.put('GETTERS_FIRST',inspect());",
    )
    .replace(
      "instance.returnMap.put('FIRST',first);",
      "instance.returnMap.put('GETTERS_LAST',inspect());instance.returnMap.put('FIRST',first);",
    );
  return route(f.document, imported, f.root.id);
}

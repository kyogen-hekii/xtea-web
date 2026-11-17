import type { ModelDocument } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import reference from '../../docs/inventory/editor-outcomes-1113b-reference.json';
import { readO09CapturedInput } from './o09-captured-input';
import { o09EditorDefinition } from './o09-editor-outcomes';
export const editorInput = () =>
  JSON.parse(readO09CapturedInput(reference, 'tests/fixtures/o09-editor-input.json')) as {
    cases: {
      id: string;
      item: string;
      imported: boolean;
      states: { kind: string; xml: string }[];
    }[];
    scripts: { id: string; script: string }[];
  };
/** Explicit dedicated native-file prerequisites, never production repair/defaulting. */
export function o09NativeEditorDefinition(imported: boolean) {
  const definition = o09EditorDefinition(imported),
    doc = definition.documents[0]!;
  doc.groups = [{ id: 'Audit', name: 'Audit' }];
  for (const table of doc.tables) table.group = 'Audit';
  for (const fn of doc.functions) {
    fn.group = 'Audit';
    for (const detail of fn.details) {
      detail.attributes.FontSize ||= '12';
      if (detail.attributes.FontID === 'body') detail.attributes.FontID = '';
    }
  }
  return definition;
}
export function importEditorXml(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native saved definition',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

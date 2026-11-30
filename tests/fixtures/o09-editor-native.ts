import type { ModelDocument, XmlNode } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles, parseXml } from '@xtea/legacy-import';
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
/** Adjust the frozen native capture only where M2 changed the Web export of the imported input. */
export function o09EditorWebCounterpart(capturedXml: string, sourceTree: string | undefined) {
  const expected = parseXml(capturedXml);
  if (!sourceTree) return expected;
  const source: XmlNode = JSON.parse(sourceTree);
  const owner = (parent: XmlNode, template: XmlNode) =>
    parent.children.find(
      (child) => child.name === template.name && child.attributes.ID === template.attributes.ID,
    )!;
  const preserveOmittedRemarks = (before: XmlNode, captured: XmlNode) => {
    // The prepared pre-M2 export supplied empty Remarks where the input omitted it.
    // G3XML preserves that omission; never ignore explicit source or nonempty remarks.
    if (before.attributes.Remarks === undefined && captured.attributes.Remarks === '')
      delete captured.attributes.Remarks;
  };
  for (const before of source.children) {
    if (before.name !== 'Table' && before.name !== 'Function') continue;
    const captured = owner(expected, before);
    preserveOmittedRemarks(before, captured);
    if (before.name === 'Table')
      for (const field of before.children.filter((child) => child.name === 'Field'))
        preserveOmittedRemarks(field, owner(captured, field));
  }
  // The old exporter supplied children in semantic order with padded indices.
  // For the three unchanged collections with valid native Order, G3XML keeps
  // the imported physical slots and lexemes instead. Keep the captured child
  // contents, including extensions, attached to their semantic positions.
  const restoreOrder = (id: string, kind: string) => {
    const before = source.children.find((node) => node.attributes.ID === id)!;
    const captured = owner(expected, before);
    const physical = before.children.filter((node) => node.name === kind);
    const nativeOrder = (node: XmlNode) => node.attributes.Order!;
    const semantic = [...physical].sort((a, b) =>
      nativeOrder(a) < nativeOrder(b) ? -1 : nativeOrder(a) > nativeOrder(b) ? 1 : 0,
    );
    const saved = captured.children.filter((node) => node.name === kind);
    if (saved.length !== semantic.length) throw new Error(`Capture changed ${id}/${kind} count`);
    const byId = new Map(semantic.map((node, index) => [node.id, saved[index]!]));
    let slot = 0;
    captured.children = captured.children.map((node) => {
      if (node.name !== kind) return node;
      const template = physical[slot++]!;
      const child = byId.get(template.id)!;
      child.attributes.Order = nativeOrder(template);
      return child;
    });
  };
  restoreOrder('F100', 'Column');
  restoreOrder('F290', 'Phrase');
  restoreOrder('F300', 'Detail');

  // The frozen capture predates this fixture's legacy-width input and G4DRIVER's
  // migration. The Web export must now retain the width under its canonical name.
  const report = source.children.find((node) => node.attributes.Type === 'XF390')!;
  const beforeDetail = report.children.find((node) => node.name === 'Detail')!;
  const capturedDetail = owner(expected, report).children.find((node) => node.name === 'Detail')!;
  const width = beforeDetail.attributes.RowNoWidth ?? beforeDetail.attributes.TableRowNoWidth;
  if (width !== undefined) capturedDetail.attributes.RowNoWidth = width;
  return expected;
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

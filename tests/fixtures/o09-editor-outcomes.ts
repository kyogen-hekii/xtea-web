import {
  changeDefinitionNodes,
  editDefinitionNodes,
  moveMenuEntry,
  moveReference,
  newDocument,
  newTable,
  type ModelDocument,
} from '@xtea/model';
import { editScriptLines } from '../../apps/web/src/script-editing';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from './function-definition-editor';

export const o09EditorItems = ['E05', 'E08', 'E09', 'E10', 'E11', 'E13'] as const;
export type O09EditorItem = (typeof o09EditorItems)[number];

/** Complete eight-type definitions, authored or imported, converge before editing/persistence. */
export function o09EditorDefinition(imported: boolean) {
  const definition = imported
    ? importedFunctionDefinitionFixture()
    : newFunctionDefinitionFixture();
  const doc = definition.documents[0]!;
  doc.menus = [
    {
      id: 'Entry',
      name: 'Before',
      functions: [doc.functions[0]!.id, doc.functions[1]!.id],
      options: [
        { functionId: doc.functions[0]!.id, index: '0' },
        { functionId: doc.functions[1]!.id, index: '1' },
      ],
    },
  ];
  doc.tables[0]!.scripts = ['first', 'second'].map((id) => ({
    id,
    name: id,
    event: 'AR',
    phase: 'AR()',
    text: 'var value=1;',
    attributes: {},
  }));
  doc.tables[1]!.references = ['one', 'two'].map((alias, index) => ({
    id: alias,
    alias,
    target: doc.tables[0]!.id,
    fields: ['OWNER'],
    targetFields: ['ID'],
    displayFields: ['VALUE'],
    enforce: false,
    attributes: { Order: String((index + 1) * 10).padStart(4, '0') },
  }));
  return definition;
}

export function o09RelatedDefinition(imported: boolean) {
  const definition = o09EditorDefinition(imported),
    runtime = definition.documents[0]!;
  const design = newDocument('design', 'related_design', 'Related design');
  design.tables = [newTable('HEADER', 'Design header')];
  definition.documents.push(design);
  definition.mappings = [
    {
      runtimeDocument: runtime.id,
      runtimeId: runtime.tables[0]!.id,
      designDocument: design.id,
      designId: design.tables[0]!.id,
      confirmed: true,
    },
  ];
  return { definition, runtime, design };
}

export function editO09Definition(document: ModelDocument, item: O09EditorItem) {
  let next = structuredClone(document);
  if (item === 'E05') {
    next.menus[0] = { ...moveMenuEntry(next.menus[0]!, 1, -1), name: 'Edited menu' };
  } else if (item === 'E08') {
    next.tables[1] = moveReference(next.tables[1]!, 1, -1);
    next.tables[1]!.references[0]!.alias = 'edited';
  } else if (item === 'E09') {
    const rule = next.tables[0]!.scripts[0]!;
    rule.text = editScriptLines(rule.text, 0, rule.text.length, 'comment').text;
    rule.name = 'Edited rule';
  } else if (item === 'E10') {
    next = changeDefinitionNodes(next, [JSON.stringify(['tables', 0, 'scripts', 1])], 'up');
    Object.assign(next.tables[0]!.scripts[0]!, { event: 'BC,BU', phase: 'AR()' });
    next.tables[0]!.scripts[0]!.attributes.Hold = 'T';
  } else if (item === 'E11') {
    for (const fn of next.functions) fn.name = 'Edited ' + fn.type;
  } else {
    const fields = next.tables[0]!.fields;
    next = editDefinitionNodes(
      next,
      fields.map((_, i) => JSON.stringify(['tables', 0, 'fields', i])),
      fields.map((field) => ({ ...field, name: 'Bulk ' + field.id })),
    );
  }
  return next;
}

export function invalidO09Definition(document: ModelDocument, item: O09EditorItem) {
  const next = structuredClone(document),
    long = 'x'.repeat(241);
  if (item === 'E05') next.menus[0]!.name = long;
  else if (item === 'E08') next.tables[1]!.references[0]!.alias = long;
  else if (item === 'E09') next.tables[0]!.scripts[0]!.name = long;
  else if (item === 'E10') next.tables[0]!.scripts[0]!.event = long;
  else if (item === 'E11') next.functions[0]!.name = long;
  else next.tables[0]!.fields[0]!.name = long;
  return next;
}

export function o09EditorProjection(doc: ModelDocument, item: O09EditorItem) {
  if (item === 'E05') return [doc.menus[0]!.name, doc.menus[0]!.functions];
  if (item === 'E08')
    return doc.tables[1]!.references.map((ref) => [
      ref.alias,
      ref.attributes.Order,
      ref.target,
      ref.fields,
      ref.targetFields,
    ]);
  if (item === 'E09' || item === 'E10')
    return doc.tables[0]!.scripts.map((rule) => [
      rule.name,
      rule.event,
      rule.phase,
      rule.text,
      rule.attributes.Hold ?? '',
    ]);
  if (item === 'E11')
    return doc.functions.map((fn) => [
      fn.type,
      fn.name,
      fn.fields.length,
      fn.details.length,
      fn.phrases?.length ?? 0,
    ]);
  return doc.tables[0]!.fields.map((field) => [field.id, field.name]);
}

import { expect, test } from 'vitest';
import {
  crudByScope,
  fieldIOUses,
  functionTableIO,
  modelerMatrix,
  saveTableIO,
  setTableIOField,
  tableIOUses,
  tableIOValues,
  type ModelerMatrixKind,
} from '@xtea/model';
import { applicationFromLegacy, exportNativeDefinitionsXml, importLegacyFiles } from './index';

const xml = `<System Name="Traces"><Subsystem ID="S"/><Subsystem ID="E"/>
<Table ID="P" Name="Parent" SubsystemID="S" SortKey="01"><TableField ID="ID"/><TableField ID="DESC"/></Table><Table ID="C" Name="Child" SubsystemID="S" SortKey="02"/>
<Function ID="F" Name="Writer" SortKey="01" SubsystemID="S"><IOTable ID="1" TableID="P" OpU="+"><IOTableField FieldID="DESC" Descriptions="write"/></IOTable><IOTable ID="2" TableID="P" OpC="+"/><IOTable ID="3" TableID="C" OpD="+"/></Function>
<Function ID="G" Name="Reader" SortKey="02" SubsystemID="E"><IOTable ID="1" TableID="P" OpR="+"/></Function>
<Task ID="T" Name="Work" SortKey="01"><TaskAction><TaskFunctionIO FunctionID="F" IOID="0"/><TaskFunctionIO FunctionID="F" IOID="1"/><TaskFunctionIO FunctionID="G" IOID="1"/></TaskAction></Task>
<Task ID="Q" Name="Unlinked" SortKey="02"/><SubjectArea ID="A" Name="Flow"><DataflowNode ID="1" Type="Process" TaskID="T"/><DataflowNode ID="2" Type="Storage" TaskID="Q"/></SubjectArea></System>`;
function imported(text = xml) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Trace',
    files: [{ name: 'trace.xead', base64: Buffer.from(text).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('field traces retain blank instructions and exact IO identity; edits and ownership recalculate after xead round-trip', () => {
  const doc = imported();
  const uses = fieldIOUses(doc, 'P', 'DESC');
  expect(uses.valid).toBe(true);
  expect(
    uses.rows.map((row) => [row.owners, row.io.attributes.ID, row.operations, row.instruction]),
  ).toEqual([
    [[0], '1', 'U', 'write'],
    [[0], '2', 'C', undefined],
    [[1], '1', 'R', undefined],
  ]);
  expect(crudByScope(uses.rows)).toEqual({ internal: 'CU', external: 'R' });
  const reader = functionTableIO(doc, 1)[0]!;
  let edited = saveTableIO(doc, 1, { ...tableIOValues(reader), SortKey: '0', OpD: '+' }, reader.id);
  edited = setTableIOField(edited, 1, reader.id, 'DESC', 'read description');
  edited = {
    ...edited,
    functions: edited.functions.map((fn) => (fn.id === 'G' ? { ...fn, group: 'S' } : fn)),
  };
  const roundtrip = imported(exportNativeDefinitionsXml(edited));
  expect(crudByScope(tableIOUses(roundtrip, 'P'))).toEqual({ internal: 'CRUD', external: '' });
  expect(fieldIOUses(roundtrip, 'P', 'DESC').rows[2]!.instruction).toBe('read description');
});

test('field traces diagnose duplicate target fields and duplicate instructions without guessing', () => {
  const duplicateField = imported(
    xml.replace('<TableField ID="DESC"/>', '<TableField ID="DESC"/><TableField ID="DESC"/>'),
  );
  expect(fieldIOUses(duplicateField, 'P', 'DESC')).toEqual({ valid: false, rows: [] });
  const duplicateInstructions = imported(
    xml.replace('</IOTable>', '<IOTableField FieldID="DESC" Descriptions="another"/></IOTable>'),
  );
  expect(fieldIOUses(duplicateInstructions, 'P', 'DESC').rows[0]).toMatchObject({
    instruction: undefined,
    ambiguousInstruction: true,
  });
});

test('all five matrices follow native axis orientation and direct links/ordered CRUD union', () => {
  const expected: Record<ModelerMatrixKind, string[][]> = {
    'flow-task': [['○'], ['○']],
    'flow-function': [['○'], ['○']],
    'task-function': [
      ['○', ''],
      ['○', ''],
    ],
    'task-table': [
      ['CRU', ''],
      ['D', ''],
    ],
    'table-function': [
      ['CU', 'D'],
      ['R', ''],
    ],
  };
  for (const doc of [imported(), imported(exportNativeDefinitionsXml(imported()))]) {
    for (const [kind, cells] of Object.entries(expected)) {
      const matrix = modelerMatrix(doc, kind as ModelerMatrixKind);
      expect(matrix.diagnostics).toEqual([]);
      expect(matrix.rows.map((row) => row.slice(4))).toEqual(cells);
    }
  }
});

test('invalid linked IDs and unknown CRUD flags visibly block the affected matrix, not unrelated reports', () => {
  const doc = imported(xml.replace('OpU="+"', 'OpU="Y"').replace('TaskID="T"', 'TaskID="UNKNOWN"'));
  expect(modelerMatrix(doc, 'flow-task').diagnostics[0]).toContain('UNKNOWN');
  expect(modelerMatrix(doc, 'flow-task').rows).toEqual([]);
  expect(modelerMatrix(doc, 'task-function').diagnostics).toEqual([]);
  expect(modelerMatrix(doc, 'task-table').diagnostics[0]).toContain('未対応');
  expect(modelerMatrix(doc, 'task-table').rows).toEqual([]);
  const duplicate = imported(xml.replace('</System>', '<Function ID="F"/></System>'));
  expect(modelerMatrix(duplicate, 'task-function').diagnostics[0]).toContain('不明・重複');
});

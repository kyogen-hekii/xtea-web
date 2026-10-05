import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  functionTableIO,
  newTableIOValues,
  saveTableIO,
  setTableIOField,
  tableIOFields,
  tableIOUses,
  newDocument,
  newTable,
  newField,
  saveDesignFunction,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

test('SQLite revision reload retains imported and Web IO on same canonical path', () => {
  const xml =
    '<System Name="IO"><Table ID="T" Name="Table"><TableField ID="1" Name="Field"/></Table><Function ID="F" Name="Function"><IOTable ID="1" TableID="T" OpR="+" Custom="keep"/></Function></System>';
  const { bundle, sources } = importLegacyFiles({
    name: 'io',
    files: [{ name: 'io.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  let doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  doc = saveTableIO(doc, 0, { ...newTableIOValues(doc, 0, 'T'), OpC: '+', OpR: '' });
  const added = functionTableIO(doc, 0)[1]!;
  doc = setTableIOField(doc, 0, added.id, '1', 'create value');
  const directory = mkdtempSync(join(tmpdir(), 'xtea-table-io-'));
  const store = new ProjectStore(directory);
  const project = store.create({ name: 'IO' });
  const saved = store.saveApplication(project.id, 0, {
    formatVersion: 2,
    documents: [doc],
    mappings: [],
  });
  const loaded = new ProjectStore(directory).application(project.id).definition.documents[0]!;
  expect(saved.definition.documents[0]!.sourceTree).toBe(doc.sourceTree);
  expect(tableIOUses(loaded, 'T').map((use) => use.operations)).toEqual(['R', 'C']);
  expect(
    tableIOFields(loaded, functionTableIO(loaded, 0)[1]!).rows[0]!.matches[0]!.attributes
      .Descriptions,
  ).toBe('create value');
  expect(exportNativeDefinitionsXml(loaded)).toContain('Custom="keep"');
});

test('Web-created table and function retain canonical IO on SQLite reload without a native source', () => {
  let doc = saveDesignFunction(newDocument('design', 'WEB', 'Web'), {
    ID: 'F',
    Name: 'Function',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
  doc = { ...doc, tables: [{ ...newTable('T', 'Table'), fields: [newField('1', 'Field')] }] };
  doc = saveTableIO(doc, 0, newTableIOValues(doc, 0, 'T'));
  doc = setTableIOField(doc, 0, functionTableIO(doc, 0)[0]!.id, '1', 'web-created instruction');
  const directory = mkdtempSync(join(tmpdir(), 'xtea-web-table-io-'));
  const store = new ProjectStore(directory);
  const project = store.create({ name: 'Web IO' });
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  const loaded = new ProjectStore(directory).application(project.id).definition.documents[0]!;
  expect(
    tableIOFields(loaded, functionTableIO(loaded, 0)[0]!).rows[0]!.matches[0]!.attributes
      .Descriptions,
  ).toBe('web-created instruction');
  expect(loaded.sourceTree).toBe('');
  // M07 + M30 integration: an entirely Web-authored table, field, function and IO
  // survive SQLite reload and native export/reimport through the shared model.
  const { bundle, sources } = importLegacyFiles({
    name: 'roundtrip',
    files: [
      {
        name: 'web.xead',
        base64: Buffer.from(exportNativeDefinitionsXml(loaded)).toString('base64'),
      },
    ],
  });
  const roundtrip = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  expect(roundtrip.tables.map((table) => table.id)).toEqual(['T']);
  expect(roundtrip.tables[0]!.fields.map((field) => field.id)).toEqual(['1']);
  expect(roundtrip.functions[0]!.id).toBe('F');
  const io = functionTableIO(roundtrip, 0)[0]!;
  expect(io.attributes.TableID).toBe('T');
  expect(tableIOFields(roundtrip, io).rows[0]!.matches[0]!.attributes.Descriptions).toBe(
    'web-created instruction',
  );
  expect(tableIOUses(roundtrip, 'T')[0]!.operations).toBe('R');
});

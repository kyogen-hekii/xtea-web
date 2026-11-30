import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';

const source = `<System Name="Source"><Role ID="56" SortKey="OPS" Name="Operations"/><Task ID="72" SortKey="EDIT" Name="Edit" RoleID="56"><TaskAction SortKey="10" Label="Open"><TaskFunctionIO FunctionID="9" IOID="P" IOIDSeq="1"/></TaskAction></Task><SubjectArea ID="8" SortKey="FLOW" Name="Editing" BoundarySetting="1" BoundaryPosition="0,0" BoundarySize="600,400"><DataflowNode ID="38" Type="Process" Position="50,100" TaskID="72"/></SubjectArea><Subsystem ID="7" SortKey="stock" Name="Stock"><SubsystemTable TableID="1" BoxPosition="125,75" ShowOnModel="true"/></Subsystem><Table ID="1" SortKey="CATALOG" Name="Catalog" SubsystemID="7"><TableField ID="3" Name="Key" Alias="code" NotNull="true"/><TableKey ID="8" Type="PK"><TableKeyField FieldID="3" SortKey="0010"/></TableKey></Table><Table ID="2" SortKey="UNSELECTED" Name="Ignored"/><Function ID="9" SortKey="UPDATE" Name="Update" SubsystemID="7"><IOTable ID="IO" TableID="1" SortKey="DATA"><IOTableField FieldID="3" Descriptions="read"/></IOTable><IOPanel ID="P" SortKey="10" ImageText="Name"><IOPanelField Name="name" Label="Name"/></IOPanel></Function></System>`;

test('owner previews legacy selections without touching project state, then uses ordinary revisioned design save', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-modeler-import-'));
  try {
    const store = new ProjectStore(root);
    const id = store.create({ name: 'Design' }).id;
    const app = ownerApp(store);
    const route = `/api/projects/${id}/modeler/import-preview`;
    const post = (data: unknown) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    const file = { name: 'source.xead', base64: Buffer.from(source).toString('base64') };
    const document = newDocument('design', 'design', 'Destination');
    const persisted = store.application(id);
    expect((await app.rawRequest(route, post({ operation: 'inspect', file }))).status).toBe(401);
    const response = await app.request(route, post({ operation: 'inspect', file }));
    expect(response.status).toBe(200);
    expect((await response.json()).options).toContainEqual({
      kind: 'table',
      index: 0,
      code: 'CATALOG',
      name: 'Catalog',
      group: 'Stock',
    });
    expect(
      (
        await app.request(
          route,
          post({ operation: 'inspect', file: { ...file, name: 'wrong.xeaf' } }),
        )
      ).status,
    ).toBe(422);
    const preview = (selection: unknown) =>
      app.request(route, post({ operation: 'merge', file, document, selection }));
    expect((await (await preview([{ kind: 'table', index: 0 }])).json()).document).toBeUndefined();
    const result = await (
      await preview([
        { kind: 'table', index: 0 },
        { kind: 'subsystem', index: 0 },
        { kind: 'function', index: 0 },
        { kind: 'role', index: 0 },
        { kind: 'task', index: 0 },
        { kind: 'flow', index: 0 },
      ])
    ).json();
    expect(result.log.filter((item: { level: string }) => item.level === 'error')).toEqual([]);
    expect(result.document.groups[0]).toMatchObject({ id: '1', sortKey: 'stock' });
    expect(result.document.tables).toHaveLength(1);
    expect(result.document.tables[0]).toMatchObject({
      code: 'CATALOG',
      group: '1',
      keys: [{ id: '1', fields: ['1'] }],
    });
    expect(result.document.tables[0].sourceNodeId).toBeUndefined();
    expect(result.document.functions[0]).toMatchObject({
      id: '1',
      table: '1',
      attributes: { SortKey: 'UPDATE' },
    });
    const [io, field] = result.document.nativeDefinitions.entries;
    expect(io).toMatchObject({
      kind: 'IOTable',
      parentId: 'function:1',
      attributes: { ID: 'IO', TableID: '1' },
    });
    expect(field).toMatchObject({
      kind: 'IOTableField',
      parentId: io.id,
      attributes: { FieldID: '1', Descriptions: 'read' },
    });
    expect(result.document.sourceTree).toBe('');
    expect(result.document.diagrams[0].nodes[0]).toMatchObject({
      table: '1',
      // Native diagram positions use the shared 1.5x / 2x Modeler projection.
      x: 187.5,
      y: 150,
      visible: true,
      attributes: { BoxPosition: '125,75' },
    });
    const native = (kind: string) =>
      result.document.nativeDefinitions.entries.find(
        (item: { kind: string }) => item.kind === kind,
      );
    expect(native('IOPanelField')).toMatchObject({
      parentId: native('IOPanel').id,
      attributes: { Name: 'name' },
    });
    expect(native('TaskFunctionIO').attributes).toMatchObject({ FunctionID: '1', IOID: 'P' });
    expect(native('DataflowNode').attributes.TaskID).toBe(native('Task').attributes.ID);
    expect(native('Task').attributes.RoleID).toBe(native('Role').attributes.ID);
    expect(store.application(id)).toEqual(persisted);
    const saved = store.saveApplication(id, persisted.revision, {
      formatVersion: 2,
      documents: [result.document],
      mappings: [],
    });
    expect(store.application(id)).toEqual(saved);
    const design = saved.definition.documents[0]!;
    expect(design.modelerMergeLog).toEqual({ format: 1, source: 'Source', entries: result.log });
    const sql = await app.request(
      route,
      post({
        operation: 'sql',
        document: design,
        input: {
          group: '1',
          domains: true,
          hideFields: 'Audit',
          text: 'CREATE TABLE Report (ID INTEGER PRIMARY KEY, Audit TIMESTAMP);',
        },
      }),
    );
    expect(sql.status).toBe(200);
    const resultSql = await sql.json();
    expect(resultSql.document.tables[1].fields[1].attributes.ShowOnModel).toBe('false');
    expect(store.application(id)).toEqual(saved);
    const sqlSaved = store.saveApplication(id, saved.revision, {
      formatVersion: 2,
      documents: [resultSql.document],
      mappings: [],
    });
    expect(store.application(id)).toEqual(sqlSaved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  editERSample,
  modelerMatrixKinds,
  newDocument,
  newNativeDefinition,
  newTable,
  sampleTimeline,
  saveDesignFunction,
  saveTableIO,
  newTableIOValues,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { readXlsx, readXlsxStrings } from '../../../tests/fixtures/read-xlsx';

test('design revision reload keeps Web ER examples; export reads exact draft, for owners only, without mutating it or the project', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-matrix-http-'));
  try {
    const store = new ProjectStore(directory);
    const { id } = store.create({ name: 'Reports' });
    const app = ownerApp(store);
    let document = newDocument('design', 'design', 'Reports');
    document.groups = [{ id: 'S', name: 'Area' }];
    document.tables = [{ ...newTable('T', '=2+2'), group: 'S' }];
    document.diagrams = [
      {
        id: 'S',
        name: 'Area',
        attributes: {},
        relations: [],
        nodes: [{ table: 'T', x: 0, y: 0, attributes: {}, visible: true, instance: '' }],
      },
    ];
    document = editERSample(document, 'S', 'T', undefined, { sortKey: '2', text: 'sqlite reload' });
    const saved = store.saveApplication(id, 0, {
      formatVersion: 2,
      documents: [document],
      mappings: [],
    });
    document = new ProjectStore(directory).application(id).definition.documents[0]!;
    expect(sampleTimeline(document, document.diagrams[0]!).tracks.get('T')?.get(2)).toBe(
      'sqlite reload',
    );
    // Preview/export are deliberately derived from the draft, not the persisted revision.
    document = saveDesignFunction(
      document,
      { ID: 'F', Name: 'Writer', Descriptions: '', DocFile: '', FunctionTypeID: '' },
      undefined,
      'S',
    );
    document = saveTableIO(document, 0, { ...newTableIOValues(document, 0, 'T'), OpC: '+' });
    const task = newNativeDefinition('Task', '$system', { ID: 'K', Name: 'Task' });
    const flow = newNativeDefinition('SubjectArea', '$system', { ID: 'A', Name: 'Flow' });
    const action = newNativeDefinition('TaskAction', task.id, { Label: 'Action' });
    document.nativeDefinitions!.entries.push(
      task,
      flow,
      action,
      newNativeDefinition('TaskFunctionIO', action.id, { FunctionID: 'F', IOID: '0' }),
      newNativeDefinition('DataflowNode', flow.id, { ID: '1', Type: 'Process', TaskID: 'K' }),
    );
    const route = `/api/projects/${id}/modeler/matrix-export`;
    const request = (input: unknown) => ({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect((await app.rawRequest(route, request({ document, kind: 'flow-task' }))).status).toBe(
      401,
    );
    for (const kind of modelerMatrixKinds) {
      const response = await app.request(route, request({ document, kind }));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="${kind}.xlsx"`,
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(readXlsxStrings(bytes).E2).toBe(
        kind.endsWith('-table') || kind === 'table-function' ? 'CR' : '○',
      );
      expect(readXlsx(bytes)['xl/worksheets/sheet1.xml']).not.toContain('<f>');
      if (kind === 'table-function') expect(readXlsxStrings(bytes).E1).toBe('=2+2 (T)');
    }
    const combined = await app.request(
      route,
      request({ document, kinds: ['table-function', 'flow-task'] }),
    );
    expect(combined.status).toBe(200);
    expect(combined.headers.get('content-disposition')).toBe(
      'attachment; filename="matrices.xlsx"',
    );
    const workbook = readXlsx(Buffer.from(await combined.arrayBuffer()));
    expect(workbook['xl/workbook.xml']).toMatch(/業務フロー＆業務.*テーブル＆機能/);
    expect(workbook['xl/workbook.xml']).toContain('_xlnm.Print_Titles');
    expect(workbook['xl/styles.xml']).toContain('textRotation="180"');
    expect(workbook['xl/worksheets/sheet2.xml']).toMatch(/ht="125".*orientation="landscape"/);
    expect(workbook['xl/worksheets/sheet3.xml']).toBeUndefined();
    expect(
      (await app.request(route, request({ document, kinds: ['flow-task', 'flow-task'] }))).status,
    ).toBe(422);
    const broken = { ...document, tables: [] };
    expect(
      (await app.request(route, request({ document: broken, kinds: ['flow-task', 'task-table'] })))
        .status,
    ).toBe(422);
    const rejected = await app.request(route, request({ document: broken, kind: 'task-table' }));
    expect(rejected.status).toBe(422);
    expect((await rejected.json()).error).toContain('テーブル入出力');
    expect((await app.request(route, request({ document, kind: 'missing' }))).status).toBe(422);
    expect(store.application(id)).toEqual(saved);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

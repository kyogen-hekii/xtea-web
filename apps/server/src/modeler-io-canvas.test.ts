import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  addCanvas,
  canvasStyles,
  formatCanvas,
  ioCanvases,
  newDocument,
  saveCanvas,
  saveCanvasField,
  saveDesignFunction,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { withNativeReaderOwner } from '../../../tests/fixtures/legacy-reader-owner';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { parseXml } from '../../../packages/legacy-import/src/xml';

test('the shared design save and xead download routes persist canvas fields, text and styles', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-io-canvas-'));
  try {
    const store = new ProjectStore(root);
    const project = store.create({ name: 'Canvas' });
    const path = `/api/projects/${project.id}/application`;
    const app = ownerApp(store);
    let doc = saveDesignFunction(newDocument('design', 'Canvas', 'Canvas'), {
      ID: 'F',
      Name: 'Owner',
      FunctionTypeID: '',
      Descriptions: '',
      DocFile: '',
    });
    doc = addCanvas(withNativeReaderOwner(doc), 0, 'IOPanel');
    doc = addCanvas(doc, 0, 'IOSpool');
    const [panel, spool] = ioCanvases(doc, 0);
    doc = saveCanvasField(doc, 0, panel!.id, { Name: 'Name', IOType: 'REQUIRED' });
    doc = saveCanvas(doc, 0, spool!.id, {}, 'one\ntwo');
    doc = formatCanvas(
      doc,
      0,
      spool!.id,
      { row: 1, column: 1, width: 3, height: 2 },
      { type: 'UL' },
    );
    const request = {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        revision: 0,
        definition: { formatVersion: 2, documents: [doc], mappings: [] },
      }),
    };
    expect((await app.request(path, request)).status).toBe(200);
    expect((await app.request(path, request)).status).toBe(409);
    const stored = await (await app.request(path)).json();
    expect(
      canvasStyles(stored.definition.documents[0], spool!.id).map(
        (entry) => entry.attributes.Value,
      ),
    ).toEqual(['0,3,UL', '4,7,UL']);
    const response = await app.request(`${path}/export/${doc.id}?encoding=utf8`);
    const output = await response.text();
    expect(response.status, output).toBe(200);
    const owner = parseXml(output).children.find((node) => node.name === 'Function')!;
    expect(
      owner.children.find((node) => node.name === 'IOPanel')!.children[0]!.attributes.IOType,
    ).toBe('REQUIRED');
    const report = owner.children.find((node) => node.name === 'IOSpool')!;
    expect(report.attributes.ImageText).toBe('one#EOL#two');
    expect(report.children.map((node) => node.attributes.Value)).toEqual(['0,3,UL', '4,7,UL']);
  } finally {
    runtimeRootRemover()(root, { recursive: true, force: true });
  }
});

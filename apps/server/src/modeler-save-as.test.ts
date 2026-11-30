import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { editScanText, newDocument, scanHits } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';

const xml = `<System Name="Original" Unknown="retained"><Subsystem ID="10" Name="Design" DatamodelDescription="before"><SubsystemTable TableID="20" BoxPosition="10,20" ExtDivLoc="600" Instance="sample"/></Subsystem><Department ID="1" Name="Section" Descriptions="before"/><TableType ID="1" Name="Category"/><DataType ID="1" Name="Text" BasicType="String" Length="005" Decimal="0"/><Table ID="20" Name="Table" SortKey="T" SubsystemID="10" TableTypeID="1"><TableField ID="30" Name="Code" Alias="C" DataTypeID="1" SortKey="0010"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="30" SortKey="0010"/></TableKey></Table><Terms ID="40" Header="Manual" HtmlFileName="manual.html"/></System>`;

test('save as publishes a selected unsaved design independently with assets and native provenance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-design-copy-'));
  try {
    const store = new ProjectStore(root);
    const source = store.importLegacy({
      name: 'Original',
      files: [{ name: 'design.xead', base64: Buffer.from(xml).toString('base64') }],
    });
    const state = store.application(source.id);
    const original = state.definition.documents[0]!;
    store.putAsset(source.id, 0, {
      path: 'manual.html',
      name: 'manual.html',
      kind: 'attachment',
      mime: 'text/html',
      metadata: {},
      base64: Buffer.from('<p>Manual</p>').toString('base64'),
    });
    const app = ownerApp(store);
    const uri = `/api/projects/${source.id}/application/save-as`;
    const hit = scanHits(original, 'before', true, ['Department'])[0]!;
    const subsystem = scanHits(original, 'before', true, ['Subsystem'])[0]!;
    const edited = editScanText(
      editScanText(original, hit.address, 'after')!,
      subsystem.address,
      'diagram doc',
    )!;
    const request = (revision: number, document = edited) =>
      app.request(uri, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Independent copy', revision, document }),
      });
    expect((await request(state.revision + 1)).status).toBe(409);
    expect((await request(state.revision, { ...edited, sourceTree: '' })).status).toBe(422);
    expect((await request(state.revision, { ...edited, kind: 'runtime' })).status).toBe(422);
    expect(store.list().projects.map((project) => project.id)).toEqual([source.id]);
    const response = await request(state.revision);
    const body = await response.text();
    expect(response.status, body).toBe(201);
    const id = JSON.parse(body).project.id as string;
    const copy = new ProjectStore(root).application(id);
    expect(copy.revision).toBe(1);
    expect(copy.activeRevision).toBeNull();
    expect(copy.definition.documents[0]).toMatchObject({
      id: edited.id,
      sourceTree: edited.sourceTree,
      diagrams: edited.diagrams,
      nativeDefinitions: edited.nativeDefinitions,
    });
    expect(store.projectAsset(id, 'manual.html').base64).toBe(
      store.projectAsset(source.id, 'manual.html').base64,
    );
    const output = await app.request(
      `/api/projects/${id}/application/export/${edited.id}?encoding=utf8`,
    );
    const text = await output.text();
    expect(output.status, text).toBe(200);
    expect(text).toContain('Unknown="retained"');
    expect(text).toContain('Descriptions="after"');
    expect(text).toContain('DatamodelDescription="diagram doc"');
    const reopened = store.importLegacy({
      name: 'Native reopen',
      files: [{ name: 'edited.xead', base64: Buffer.from(text).toString('base64') }],
    });
    const roundtrip = store.application(reopened.id).definition.documents[0]!;
    expect(roundtrip.diagrams[0]?.nodes[0]).toMatchObject({
      table: '20',
      x: 15,
      y: 40,
      instance: 'sample',
    });
    expect(scanHits(roundtrip, 'after', true, ['Department'])).toHaveLength(1);
    expect(scanHits(roundtrip, 'diagram doc', true, ['Subsystem'])).toHaveLength(1);
    expect(store.legacySource(id, original.id).bytes.toString()).toBe(xml);
    expect(store.application(source.id).definition.documents[0]).toEqual(original);
    const changed = { ...copy.definition.documents[0]!, name: 'New system' };
    store.saveApplication(id, copy.revision, { ...copy.definition, documents: [changed] });
    expect(store.application(source.id).definition.documents[0]!.name).toBe('Original');
    expect(store.legacySource(source.id, original.id).bytes.toString()).toBe(xml);
    const empty = newDocument('design', 'empty-design', 'Empty design');
    const response2 = await request(state.revision, empty);
    expect(response2.status).toBe(201);
    const blank = new ProjectStore(root).application((await response2.json()).project.id);
    expect(blank.definition.documents).toEqual([empty]);
    expect(blank.activeDocument).toBeNull();
  } finally {
    runtimeRootRemover()(root, { recursive: true, force: true });
  }
});

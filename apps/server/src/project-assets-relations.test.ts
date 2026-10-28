import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

const xml = `<System Name="Restore"><DataType ID="D" Name="Code" Type="VARCHAR" Size="20" Decimal="0"/>
<Table ID="P" Name="Parent"><TableField ID="A" Name="Parent code" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="A"/></TableKey></Table>
<Table ID="C" Name="Child"><TableField ID="B" Name="Child code" DataTypeID="D"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="B"/></TableKey></Table>
<Relationship ID="R" Type="SUBTYPE" Table1ID="P" Table2ID="C" TableKey1ID="1" TableKey2ID="1" Future="retain"/></System>`;
const request = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

for (const chunked of [false, true])
  test(`RV-INT-01: restore deleted native relationship atomically (${chunked ? 'chunks' : 'small'})`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-assets-relations-'));
    try {
      const store = new ProjectStore(root);
      const project = store.importLegacy({
        name: 'Native restore',
        files: [{ name: 'model.xead', base64: Buffer.from(xml).toString('base64') }],
      });
      store.putAsset(project.id, 0, {
        path: 'note.txt',
        name: 'note.txt',
        kind: 'attachment',
        mime: 'text/plain',
        base64: 'b3JpZ2luYWw=',
        metadata: {},
      });
      const bundle = store.exportAssets(project.id);
      const state = store.application(project.id);
      const without = structuredClone(state.definition);
      without.documents[0]!.relationships = [];
      store.saveApplication(project.id, state.revision, without);
      store.removeAsset(project.id, store.assets(project.id).revision, 'note.txt');
      const app = createApp(store, ['http://localhost']);
      const url = `/api/projects/${project.id}/assets/portable`;
      const before = store.application(project.id),
        assetsBefore = store.assets(project.id);
      // Ordinary editing cannot reintroduce native identity; restore is an explicit boundary.
      const ordinary = await app.request(
        `/api/projects/${project.id}/application`,
        request('PUT', { revision: before.revision, definition: bundle.definition }),
      );
      expect(ordinary.status).toBe(422);
      const restore = async (
        input: typeof bundle,
        revision = assetsBefore.revision,
        definitionRevision = before.revision,
      ) => {
        if (!chunked)
          return app.request(url, request('PUT', { revision, definitionRevision, bundle: input }));
        const bytes = Buffer.from(JSON.stringify(input));
        const started = await app.request(
          url + '/transfers',
          request('POST', { revision, definitionRevision, size: bytes.length }),
        );
        if (started.status !== 201) return started;
        const transfer = await started.json();
        for (let offset = 0; offset < bytes.length; offset += transfer.chunkBytes) {
          const response = await app.request(
            `${url}/transfers/${transfer.id}`,
            request('PUT', {
              offset,
              base64: bytes.subarray(offset, offset + transfer.chunkBytes).toString('base64'),
            }),
          );
          expect(response.status).toBe(200);
        }
        return app.request(`${url}/transfers/${transfer.id}/finish`, request('POST', {}));
      };
      const invalid = structuredClone(bundle);
      invalid.definition.documents[0]!.relationships[0]!.type = 'FAMILY';
      expect((await restore(invalid)).status).toBe(422);
      const forged = structuredClone(bundle);
      forged.definition.documents[0]!.relationships[0]!.sourceNodeId = 'forged';
      expect((await restore(forged)).status).toBe(422);
      const duplicate = structuredClone(bundle);
      duplicate.definition.documents[0]!.relationships.push({
        ...duplicate.definition.documents[0]!.relationships[0]!,
        id: 'copy',
      });
      expect((await restore(duplicate)).status).toBe(422);
      expect((await restore(bundle, assetsBefore.revision - 1)).status).toBe(409);
      expect(store.application(project.id)).toEqual(before);
      expect(store.assets(project.id)).toEqual(assetsBefore);
      const restored = await restore(bundle);
      expect(restored.status, await restored.text()).toBe(200);
      expect(store.exportAssets(project.id)).toEqual(bundle);
      expect((await restore(bundle)).status).toBe(409);
      expect(store.exportAssets(project.id)).toEqual(bundle);
      expect(new ProjectStore(root).exportAssets(project.id)).toEqual(bundle);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

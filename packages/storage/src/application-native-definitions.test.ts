import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  newDocument,
  newNativeDefinition,
  scanHits,
  previewScanReplacement,
  applyScanReplacement,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportNativeDefinitionsXml,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { executionFixture } from '../../../tests/fixtures/execution';
import { randomUUID } from 'node:crypto';

test.each(['web', 'imported'])(
  'native definitions persist through %s design draft save/reopen with stale-save protection',
  (kind) => {
    const directory = mkdtempSync(join(tmpdir(), 'xtea-native-'));
    const store = new ProjectStore(directory);
    const id = store.create({ name: 'native definitions' }).id;
    let document = newDocument('design', 'design', 'design');
    document.nativeDefinitions!.entries = [
      newNativeDefinition('Task', '$system', { Name: 'before', Event: 'before' }),
    ];
    if (kind === 'imported') {
      const { bundle, sources } = importLegacyFiles({
        name: 'native',
        files: [
          {
            name: 'native.xead',
            base64: Buffer.from(
              '<System><Department ID="1" Name="before" Future="keep"/><Task><TaskAction Label="before"/></Task></System>',
            ).toString('base64'),
          },
        ],
      });
      document = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      ).documents[0]!;
    }
    const initial = store.application(id);
    const saved = store.saveApplication(id, initial.revision, {
      formatVersion: 2,
      documents: [document],
      mappings: [],
    });
    const hits = scanHits(document, 'before');
    const preview = previewScanReplacement(document, 'before', 'after', hits)!;
    const changed = applyScanReplacement(document, preview, 'before', 'after')!;
    const result = store.saveApplication(id, saved.revision, {
      ...saved.definition,
      documents: [changed],
    });
    const reloaded = new ProjectStore(directory).application(id);
    expect(reloaded.definition.documents[0]!.nativeDefinitions).toEqual(changed.nativeDefinitions);
    expect(reloaded.definition.documents[0]!.sourceTree).toBe(document.sourceTree);
    expect(reloaded.activeRevision).toBeNull();
    expect(exportNativeDefinitionsXml(reloaded.definition.documents[0]!)).toBe(
      exportNativeDefinitionsXml(changed),
    );
    expect(() => store.saveApplication(id, saved.revision, saved.definition)).toThrow();
    expect(store.application(id).revision).toBe(result.revision);
    expect(scanHits(store.application(id).definition.documents[0]!, 'before')).toEqual([]);
  },
);

test('native design edits cannot save while an execution is waiting for input', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-native-busy-')));
  const id = store.create({ name: 'busy native draft' }).id;
  const runtime = executionFixture('NativeBusy');
  const design = newDocument('design', 'design', 'design');
  design.nativeDefinitions!.entries.push(
    newNativeDefinition('Department', '$system', { Name: 'before' }),
  );
  const definition = {
    ...runtime.definition,
    documents: [...runtime.definition.documents, design],
  };
  const saved = store.saveApplication(id, 0, definition);
  store.applyApplication(id, saved.revision, runtime.document.id);
  const execution = await store.startExecution(
    id,
    runtime.root.id,
    {
      requestId: randomUUID(),
      definitionRevision: saved.revision,
      parameters: {},
    },
    'native-owner',
  );
  expect(execution.status).toBe('waiting');
  const changed = structuredClone(definition);
  const department = changed.documents.at(-1)!.nativeDefinitions!.entries[0]!;
  if (department.kind !== 'Department') throw new Error('Expected Department fixture');
  department.attributes.Name = 'after';
  try {
    expect(() => store.saveApplication(id, saved.revision, changed)).toThrow();
  } finally {
    await store.replyExecution(
      id,
      execution.id,
      { stepId: execution.pending!.stepId, cancel: true, values: {} },
      'native-owner',
    );
  }
  expect(store.application(id).definition.documents.at(-1)!.nativeDefinitions).toEqual(
    design.nativeDefinitions,
  );
});

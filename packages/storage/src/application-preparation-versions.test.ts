import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';

test('C9 replacement content with the same revision and another application with identical function IDs cannot reuse stale scripts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-preload-versions-'));
  try {
    const store = new ProjectStore(directory);
    const id = store.create({ name: 'Version identity' }).id;
    const first = runtimePreloadFixture();
    store.saveApplication(id, 0, first.definition);
    store.applyApplication(id, 1, first.document.id);
    expect(store.activeApplication(id).document.functions[0]!.scripts[0]!.text).toContain(
      "'first'",
    );
    const replacement = runtimePreloadFixture('replacement');
    // Simulate restored definition content retaining the original revision numbers.
    // No business table or journal writes; the normal runtime read must detect content identity.
    const db = openDatabase(join(directory, id, 'data.sqlite3'));
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(replacement.definition),
      );
    } finally {
      db.close();
    }
    expect(
      (
        await store.startExecution(id, 'ROOT', {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        })
      ).result,
    ).toMatchObject({ VERSION: 'replacement' });
    const other = runtimePreloadFixture('other-document');
    other.document.id = 'SECOND';
    const definition = {
      ...replacement.definition,
      documents: [replacement.document, other.document],
    };
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, other.document.id);
    expect(store.activeApplication(id).document.id).toBe('SECOND');
    expect(
      (
        await store.startExecution(id, 'ROOT', {
          requestId: randomUUID(),
          definitionRevision: 2,
          parameters: {},
        })
      ).result,
    ).toMatchObject({ VERSION: 'other-document' });
    // The interpreted report definition prepared before invocation is also consumed
    // on real activation, with fresh record reads/output and no retained parameters.
    other.bad.phrases![0]!.attributes.Value = '&Text(prepared report)';
    other.bad.phrases![0]!.attributes.FontID = 'BODY';
    other.document.editorSystem!.printFonts = [
      {
        id: 'BODY',
        attributes: { PDFFontName: 'Helvetica', PDFEncoding: 'Cp1252' },
      },
    ];
    store.saveApplication(id, 2, definition);
    store.applyApplication(id, 3, other.document.id);
    expect(store.activeApplication(id).preload.prepared).toContainEqual({
      functionId: 'BAD',
      type: 'XF290',
    });
    for (const key of ['other-document', 'missing']) {
      const report = await store.startExecution(id, 'BAD', {
        requestId: randomUUID(),
        definitionRevision: 3,
        parameters: { ID: key },
      });
      expect(report.status, report.error).toBe('completed');
      expect(report.outputs?.length ?? 0).toBe(key === 'missing' ? 0 : 1);
      expect(report.result?.RETURN_CODE).toBe(key === 'missing' ? '01' : '00');
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

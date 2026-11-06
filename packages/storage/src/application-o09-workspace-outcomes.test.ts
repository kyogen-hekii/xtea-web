import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { workspaceFilesFixture, workspaceBytes } from '../../../tests/fixtures/workspace-files';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

test.each(['Web', 'imported'] as const)(
  'O09 S19 %s changed chooser offer preserves the replacement file and pending caller',
  async (route) => {
    const f = workspaceFilesFixture(
      route === 'Web' ? 'AuthoredFiles' : 'RenamedFiles',
      route === 'imported',
    );
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-files-')));
    const id = store.create({ name: route }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.putWorkspaceFile(id, 0, 'in/payload.bin', workspaceBytes.toString('base64'));
    const pending = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(pending.pending?.dialog.kind, pending.error).toBe('workspaceFile');
    const replacement = Buffer.from([5, 0, 255]);
    store.putWorkspaceFile(
      id,
      store.workspaceFiles(id).revision,
      'in/payload.bin',
      replacement.toString('base64'),
    );
    const files = store.workspaceFiles(id);
    expect(() =>
      store.replyExecution(
        id,
        pending.id,
        { stepId: pending.pending!.stepId, cancel: false, values: { path: 'in/payload.bin' } },
        'owner',
      ),
    ).toThrow('変更');
    expect(store.executionState(id, pending.id, 'owner')).toEqual(pending);
    expect(store.workspaceFiles(id)).toEqual(files);
    expect(store.readWorkspaceFile(id, 'in/payload.bin').bytes).toEqual(
      new Uint8Array(replacement),
    );
    const cancelled = await store.cancelExecution(id, pending.id, 'owner');
    expect(cancelled.status).toBe('cancelled');
    expect(store.readWorkspaceFile(id, 'before.bin').bytes).toEqual(new Uint8Array(workspaceBytes));
    expect(store.workspaceFiles(id)).toEqual(files);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      expect(
        db
          .prepare('SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)))
          .all(),
      ).toEqual([]);
      expect(db.prepare('SELECT * FROM xtea_app_history').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM xtea_app_versions').all()).toEqual([]);
    } finally {
      db.close();
    }
  },
);

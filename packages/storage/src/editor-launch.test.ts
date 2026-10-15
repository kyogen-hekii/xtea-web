import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { ProjectStore } from './index';

test('saved launch settings never replace the applied snapshot and invalid launch targets cannot be applied', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-launch-'));
  try {
    const store = new ProjectStore(directory);
    const id = store.create({ name: 'Launch' }).id;
    const document = newDocument('runtime', 'runtime-id', 'Applied name');
    const table = newTable('rows', 'Rows');
    table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    document.functions = [newFunction('find', table, 'XF100')];
    document.attributes = {
      WebStartFunction: 'find',
      FutureLaunch: 'keep',
      DriverVMOptions: '-Xmx1g',
    };
    const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const before = store.activeApplication(id);
    document.name = 'Draft name';
    document.attributes.WebStartFunction = 'not-in-this-document';
    const draft = store.saveApplication(id, 1, definition);
    expect(draft.revision).toBe(2);
    expect(draft.activeRevision).toBe(1);
    expect(draft.definition.documents[0]!.attributes.FutureLaunch).toBe('keep');
    expect(() => store.applyApplication(id, 2, document.id)).toThrow('起動機能');
    const after = store.activeApplication(id);
    expect(after.document).toEqual(before.document);
    expect(after.revision).toBe(before.revision);
    expect(after.session.id).toBe(before.session.id);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

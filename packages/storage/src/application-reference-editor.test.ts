import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { completeReferenceFixture } from '../../../tests/fixtures/reference-editor';
import { moveReference, type ModelScript } from '@xtea/model';

const rule = (phase: string, text: string): ModelScript => ({
  id: phase,
  name: phase,
  event: 'AR',
  phase,
  text,
  attributes: {},
});

for (const prefix of ['Routes', 'Unrelated'])
  test(
    prefix +
      ': ordered composite alias dependencies, conditional/optional/null references and XF200 BR initialization',
    () => {
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-references-')));
      const id = store.create({ name: prefix }).id;
      const definition = completeReferenceFixture(prefix);
      const doc = definition.documents[0]!;
      const [entry, catalog, destination] = doc.tables;
      const edit = doc.functions[0]!;
      entry!.references[1]!.enforce = true;
      edit.fields.push({
        source: 'destination.NAME',
        caption: 'Destination',
        visible: true,
        options: '',
      });
      edit.scripts.push(
        rule('BR(catalog)', "if(catalog_REGION.value!=='') throw Error('not initialized');"),
        rule('BR(destination)', "destination_NAME.value='must clear';"),
      );
      store.saveApplication(id, 0, definition);
      store.applyApplication(id, 1, doc.id);
      const create = (fn: string, values: Record<string, string | null>) =>
        store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
      create(catalog!.id + '_Edit', { SPACE: 'N', TOKEN: 'A', REGION: 'west', NUMBER: '9' });
      create(destination!.id + '_Edit', { ZONE: 'west', NO: '9', NAME: 'found', STATE: 'active' });
      create(entry!.id + '_Edit', { ID: '1', TENANT: 'N', CODE: 'A' });
      create(entry!.id + '_Edit', { ID: '2', TENANT: 'missing', CODE: 'X' });
      create(entry!.id + '_Edit', { ID: '3', TENANT: null, CODE: null });
      const read = (ID: string) => store.applicationRecord(id, edit.id, { ID });
      expect(read('1').values['destination.NAME']).toBe('found');
      const protectedRow = store.applicationRecord(id, destination!.id + '_Edit', {
        ZONE: 'west',
        NO: '9',
      });
      expect(() =>
        store.writeApplicationRecord(id, destination!.id + '_Edit', 'delete', {
          definitionRevision: 1,
          key: protectedRow.key,
          revision: protectedRow.revision,
          values: {},
        }),
      ).toThrow('参照されている');
      expect(read('2').values['destination.NAME']).toBeNull();
      expect(read('3').values['destination.NAME']).toBeNull();
      expect(
        store
          .applicationList(id, prefix + '_Browse', {})
          .records.find((record) => record.key.ID === '1')!.values['destination.NAME'],
      ).toBe('found');
      // Draft edits don't affect the active runtime; required+condition makes the same DB row missing.
      entry!.references[1]!.attributes.Optional = 'F';
      entry!.references[1]!.attributes.FixedWhere = "STATE = 'inactive'";
      store.saveApplication(id, 1, definition);
      expect(read('1').values['destination.NAME']).toBe('found');
      // O02 inspects changed constraints against existing values before publication.
      // A newly required conditional reference cannot replace this valid active revision.
      const beforeRejectedApply = read('1');
      expect(() => store.applyApplication(id, 2, doc.id)).toThrow('見つかりません');
      expect(store.application(id).activeRevision).toBe(1);
      expect(read('1')).toEqual(beforeRejectedApply);
      expect(store.applicationList(id, prefix + '_Browse', {}).records).toHaveLength(3);
      entry!.references[1]!.attributes.Optional = 'T';
      store.saveApplication(id, 2, definition);
      store.applyApplication(id, 3, doc.id);
      expect(read('1').values['destination.NAME']).toBeNull();
      store.writeApplicationRecord(id, edit.id, 'create', {
        definitionRevision: 3,
        values: { ID: '4', TENANT: 'N', CODE: 'A' },
      });
    },
  );

test('malformed/order/cycle mappings remain editable drafts but cannot replace the active revision; runtime conditions fail explicitly', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-bad-references-')));
  const id = store.create({ name: 'bad refs' }).id;
  const definition = completeReferenceFixture();
  const doc = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  doc.tables[0] = moveReference(doc.tables[0]!, 1, -1);
  store.saveApplication(id, 1, definition);
  expect(() => store.applyApplication(id, 2, doc.id)).toThrow('先行');
  expect(store.application(id).activeRevision).toBe(1);
  doc.tables[0] = moveReference(doc.tables[0]!, 0, 1);
  doc.tables[0]!.references[1]!.attributes.FixedWhere = 'STATE = (SELECT 1)';
  store.saveApplication(id, 2, definition);
  // O02 compiles predicates even with no stored rows; no null-key or empty-DB bypass.
  expect(() => store.applyApplication(id, 3, doc.id)).toThrow('固定検索条件');
  expect(store.application(id).activeRevision).toBe(1);
  expect(store.applicationList(id, 'Mappings_Browse', {}).records).toEqual([]);
  doc.tables[2]!.attributes.RangeKey = 'NO';
  doc.tables[0]!.references[1]!.attributes.FixedWhere = '';
  store.saveApplication(id, 3, definition);
  expect(() => store.applyApplication(id, 4, doc.id)).toThrow('範囲キー');
  expect(store.application(id).activeRevision).toBe(1);
  expect(store.applicationList(id, 'Mappings_Browse', {}).records).toEqual([]);
});

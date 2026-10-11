import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  definitionScanEntries,
  editDefinitionScanEntry,
  filterOperand,
  validateApplication,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

// Different names/IDs and both authoring origins use the same canonical options and runtime.
test.each([
  ['IMPORTED_ALPHA', 'XF100'],
  ['IMPORTED_BETA', 'XF100'],
  ['IMPORTED_BATCH_ALPHA', 'XF110'],
  ['IMPORTED_BATCH_BETA', 'XF110'],
])(
  'imported %s %s options edit, validate, save and reload without application-specific dispatch',
  (prefix, type) => {
    const xml = `<System Name="${prefix}"><Table ID="${prefix}" Name="Rows">
    <Field ID="ID" Name="ID" Type="INTEGER" Size="6" Nullable="F"/>
    <Field ID="AMOUNT" Name="Amount" Type="DECIMAL" Size="12" Decimal="2"/>
    <Field ID="INPUT" Name="Input" Type="VARCHAR" Size="100" TypeOptions="VIRTUAL"/>
    <Key Type="PK" Fields="ID"/></Table>
    <Function ID="${prefix}_LIST" Name="List" Type="${type}" PrimaryTable="${prefix}">
    <Column DataSource="${prefix}.ID"/><Column DataSource="${prefix}.INPUT"/>
    <Filter DataSource="${prefix}.AMOUNT" FieldOptions="IGNORE_IF_ZERO,LE,GE,VALUE(0),CAPTION(Amount)"/>
    <Filter DataSource="${prefix}.INPUT" FieldOptions="SCAN,REFLECT,VALUE(seed),CAPTION(Input)"/>
    </Function></System>`;
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [{ name: 'filters.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    const document = definition.documents[0]!;
    const fn = document.functions[0]!;
    expect(fn.type).toBe(type);
    expect(fn.filters[0]!.options).toBe('IGNORE_IF_ZERO,LE,GE,VALUE(0),CAPTION(Amount)');
    expect(filterOperand(fn.filters[0]!.options)).toBe('LE');
    expect(filterOperand(fn.filters[1]!.options)).toBe('REFLECT');
    expect(validateApplication(definition).filter((issue) => issue.severity === 'error')).toEqual(
      [],
    );
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-filter-import-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      const rows = quote(physicalTable(db, document.id, prefix));
      const insert = db.prepare('INSERT INTO ' + rows + ' (ID,AMOUNT) VALUES (?,?)');
      insert.run(1, '-1.00');
      insert.run(2, '0.00');
      insert.run(3, '1.00');
      const page = store.applicationList(id, fn.id, {});
      expect(page.records.map((row) => row.key.ID)).toEqual(['1', '2']);
      expect(page.records[0]!.values[prefix + '.INPUT']).toBe('seed');
      // The Editor's shared scan edit path changes canonical options, not retained sourceTree.
      const entry = definitionScanEntries(document).find(
        (entry) => entry.path.join('.') === 'functions.0.filters.0.options',
      )!;
      const edited = editDefinitionScanEntry(
        document,
        entry,
        'GE,IGNORE_IF_ZERO,VALUE(0),CAPTION(Updated)',
      )!;
      expect(edited.functions[0]!.filters[0]!.caption).toBe('Updated');
      store.saveApplication(id, 1, { ...definition, documents: [edited] });
      const reloaded = store.application(id);
      expect(reloaded.definition.documents[0]!.functions[0]!.filters[0]!.options).toContain(
        'GE,IGNORE_IF_ZERO',
      );
      expect(reloaded.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
      store.applyApplication(id, 2, document.id);
      expect(store.applicationList(id, fn.id, {}).records.map((row) => row.key.ID)).toEqual([
        '2',
        '3',
      ]);
      expect(() => store.applicationList(id, fn.id, { filters: '{"01":"0"}' })).toThrow('形式');
    } finally {
      db.close();
    }
  },
);

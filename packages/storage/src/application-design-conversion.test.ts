import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyDesignConversion, planDesignConversion, newFunction } from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
  parseXml,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';
import { sqlitePath } from './sqlite-path';

const xml = `<System Name="Native design"><DataType ID="D" Name="Code" BasicType="String" Length="10" SQLExpression="VARCHAR(10)"/><Table ID="internal" SortKey="Records" Name="Records"><TableField ID="code" Name="Code" Alias="CODE" DataTypeID="D" NotNull="true"/><TableField ID="label" Name="Label" Alias="LABEL" DataTypeID="D"/><TableKey ID="pk" Type="PK"><TableKeyField FieldID="code"/></TableKey></Table></System>`;

test('RV-03 existing XEAF accepts new SK/XK with reserved Web identities through save/export/reimport', async () => {
  const designXml = `<System Name="Design"><Subsystem ID="g" Name="Group" SortKey="GROUP"/><DataType ID="D" Name="Code" BasicType="String" Length="10" SQLExpression="VARCHAR(10)"/><Table ID="internal" Name="Records" SortKey="RECORDS" SubsystemID="g"><TableField ID="code" Name="Code" Alias="CODE" DataTypeID="D" NotNull="true"/><TableField ID="label" Name="Label" Alias="LABEL" DataTypeID="D"/><TableKey ID="design-pk" Type="PK"><TableKeyField FieldID="code"/></TableKey><TableKey ID="web-conversion-key-1" Type="SK"><TableKeyField FieldID="label"/></TableKey><TableKey ID="design-xk" Type="XK"><TableKeyField FieldID="label" AscDesc="D"/></TableKey></Table></System>`;
  const runtimeXml = `<System Name="Runtime"><Subsystem ID="GROUP" Name="Group"/><Table ID="RECORDS" Name="Records" SubsystemID="GROUP"><Field ID="CODE" Name="Code" Type="VARCHAR" Size="10" Nullable="F"/><Field ID="LABEL" Name="Label" Type="VARCHAR" Size="10" Nullable="T"/><Key Type="PK" Fields="CODE" Future="original"><Extension ID="web-conversion-key-2" Value="keep"/></Key></Table></System>`;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-conversion-key-id-')));
  const project = store.importLegacy({
    name: 'Keys',
    files: [
      { name: 'design.xead', base64: Buffer.from(designXml).toString('base64') },
      { name: 'runtime.xeaf', base64: Buffer.from(runtimeXml).toString('base64') },
    ],
  });
  try {
    const state = store.application(project.id);
    const design = state.definition.documents.find((doc) => doc.kind === 'design')!;
    const runtime = state.definition.documents.find((doc) => doc.kind === 'runtime')!;
    const originalKey = structuredClone(runtime.tables[0]!.keys[0]!);
    const request = {
      designDocument: design.id,
      runtimeDocument: runtime.id,
      tables: ['internal'],
    };
    const plan = planDesignConversion(state.definition, request);
    expect(plan.issues).toEqual([]);
    const converted = applyDesignConversion(state.definition, plan);
    const keys = converted.documents.find((doc) => doc.id === runtime.id)!.tables[0]!.keys;
    expect(keys[0]).toEqual(originalKey);
    expect(keys.map((key) => key.id)).toEqual([
      originalKey.id,
      'web-conversion-key-3',
      'web-conversion-key-4',
    ]);
    expect(new Set(keys.map((key) => key.id)).size).toBe(3);
    expect(
      keys.slice(1).every((key) => !design.tables[0]!.keys.some((source) => source.id === key.id)),
    ).toBe(true);
    const saved = store.saveApplication(project.id, state.revision, converted);
    const reloaded = store.application(project.id);
    const target = reloaded.definition.documents.find((doc) => doc.id === runtime.id)!;
    expect(target.tables[0]!.keys).toEqual(keys);
    expect(target.sourceTree).toBe(runtime.sourceTree);
    expect(planDesignConversion(reloaded.definition, request).differences).toEqual([]);
    expect(saved.activeRevision).toBeNull();
    const exported = exportLegacyDocumentXml(target);
    const tree = parseXml(exported);
    const pk = tree.children
      .find((node) => node.name === 'Table')!
      .children.find((node) => node.name === 'Key' && node.attributes.Type === 'PK')!;
    expect(pk.attributes.Future).toBe('original');
    expect(pk.children[0]!.attributes).toEqual({ ID: 'web-conversion-key-2', Value: 'keep' });
    const { bundle, sources } = importLegacyFiles({
      name: 'Roundtrip',
      files: [{ name: 'roundtrip.xeaf', base64: Buffer.from(exported).toString('base64') }],
    });
    const round = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    expect(round.documents[0]!.tables[0]!.keys).toMatchObject([
      { type: 'PK', fields: ['CODE'] },
      { type: 'SK', fields: ['LABEL'] },
      { type: 'XK', fields: ['LABEL'], components: [{ field: 'LABEL', ascDesc: 'D' }] },
    ]);
    const repeated = planDesignConversion(
      { formatVersion: 2, documents: [design, round.documents[0]!], mappings: [] },
      { ...request, runtimeDocument: round.documents[0]!.id },
    );
    expect(repeated.issues).toEqual([]);
    expect(repeated.definition.documents[1]!.tables[0]!.keys).toEqual(
      round.documents[0]!.tables[0]!.keys,
    );
  } finally {
    await store.closeExecutions();
  }
});

test('conversion save/reload persists provenance, draft-only behavior and immutable source; normal apply alone creates business tables', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-design-conversion-'));
  const store = new ProjectStore(root);
  const project = store.importLegacy({
    name: 'Conversion',
    files: [{ name: 'model.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  try {
    const state = store.application(project.id);
    const design = state.definition.documents[0]!;
    const request = { designDocument: design.id, runtimeDocument: 'runtime', tables: ['internal'] };
    const snapshot = structuredClone(state.definition);
    const plan = planDesignConversion(state.definition, request);
    expect(plan.issues).toEqual([]);
    expect(store.application(project.id).definition).toEqual(snapshot); // preview/cancel
    const next = applyDesignConversion(state.definition, plan);
    const runtime = next.documents[1]!;
    runtime.functions = [
      newFunction('form', runtime.tables[0]!, 'XF200'),
      newFunction('list', runtime.tables[0]!, 'XF100'),
    ];
    const saved = store.saveApplication(project.id, state.revision, next);
    expect(saved.activeRevision).toBeNull();
    const db = new DatabaseSync(sqlitePath(join(root, project.id, 'data.sqlite3')), {
      readOnly: true,
    });
    try {
      expect(
        db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='RECORDS'").all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
    const reloaded = store.application(project.id);
    expect(reloaded.definition.documents[0]).toEqual(design);
    expect(reloaded.definition.designConversions).toEqual(next.designConversions);
    expect(reloaded.definition.mappings).toEqual(next.mappings);
    expect(() => store.saveApplication(project.id, state.revision, snapshot)).toThrow();
    store.applyApplication(project.id, saved.revision, runtime.id);
    store.writeApplicationRecord(project.id, 'form', 'create', {
      definitionRevision: saved.revision,
      values: { CODE: 'A', LABEL: 'before' },
    });
    expect(store.applicationList(project.id, 'list', {}).records[0]!.values['RECORDS.LABEL']).toBe(
      'before',
    );
    const repeated = planDesignConversion(reloaded.definition, request);
    expect(repeated.issues).toEqual([]);
    expect(repeated.differences).toEqual([]);
    const again = store.saveApplication(
      project.id,
      reloaded.revision,
      applyDesignConversion(reloaded.definition, repeated),
    );
    expect(again.activeRevision).toBe(saved.revision);
    expect(store.applicationList(project.id, 'list', {}).records[0]!.values['RECORDS.LABEL']).toBe(
      'before',
    );
  } finally {
    await store.closeExecutions();
  }
});

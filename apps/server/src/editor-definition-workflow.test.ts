import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  previewXeafMerge,
  setEditorExtensionAttribute,
  type ApplicationDefinition,
  type ModelDocument,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
const rmSync = runtimeRootRemover();

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-editor-definition-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Authoring' }).id;
  const document = newDocument('runtime', 'CURRENT', 'Published');
  document.groups = [{ id: 'OWNER', name: 'Owner' }];
  const table = newTable('ITEMS', 'Items');
  table.group = 'OWNER';
  table.fields = [
    { ...newField('ID', 'Key'), nullable: false },
    newField('LOCAL', 'Destination only'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  document.functions = [newFunction('LIST', table, 'XF100')];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return {
    root,
    id,
    document,
    table,
    definition,
    store,
    app: ownerApp(store),
    base: `/api/projects/${id}`,
    close: async () => {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('active export and Driver read the same applied document, never the newer saved editing revision', async () => {
  const f = fixture();
  try {
    f.document.attributes.WebStartFunction = 'LIST';
    f.document.attributes.FormatVersion = '1.2';
    f.document.attributes.CurrencyTable = 'ITEMS';
    f.table.fields[1]!.attributes.ColumnName = 'Published column';
    const annotated = setEditorExtensionAttribute(f.document, 'x-note', 'a&b');
    expect(() => setEditorExtensionAttribute(annotated, 'FormatVersion', '9')).toThrow();
    expect(() => setEditorExtensionAttribute(annotated, 'xmlns:x', 'other')).toThrow();
    expect(f.document.attributes).not.toHaveProperty('x-note');
    f.definition.documents[0] = annotated;
    f.store.saveApplication(f.id, 0, f.definition);
    f.store.applyApplication(f.id, 1, f.document.id);
    f.definition.documents[0] = f.document;
    f.table.fields[1]!.attributes.ColumnName = 'Draft column';
    f.document.name = 'Draft name';
    f.store.saveApplication(f.id, 1, f.definition);
    const url = f.base + '/application/export/CURRENT';
    const active = await f.app.request(url + '?version=active&encoding=utf8&revision=1');
    expect(active.status).toBe(200);
    expect(active.headers.get('x-xtea-definition-revision')).toBe('1');
    const xml = await active.text();
    expect(xml).toContain('ColumnName="Published column"');
    expect(xml).toContain('FormatVersion="1.2"');
    expect(xml).toContain('CurrencyTable="ITEMS"');
    expect(xml).toContain('x-note="a&amp;b"');
    expect(xml).not.toContain('Draft column');
    expect(await (await f.app.request(url + '?revision=2')).text()).toContain(
      'ColumnName="Draft column"',
    );
    expect((await f.app.request(url + '?version=active&revision=2')).status).toBe(409);
    const launch = await f.app.request(f.base + '/execute');
    expect(launch.status).toBe(200);
    expect(await launch.json()).toMatchObject({
      revision: 1,
      document: { id: 'CURRENT', name: 'Published' },
    });
  } finally {
    await f.close();
  }
});

test('legacy-only table and rule settings save and export but cannot publish unverified behavior', async () => {
  const f = fixture();
  try {
    f.table.attributes.DeleteOperation = 'legacy & only';
    f.table.scripts.push({
      id: 'legacy-rule',
      name: 'Rule',
      event: 'BR',
      phase: '',
      text: '// retain',
      attributes: { Function: 'OLD' },
    });
    const state = f.store.saveApplication(f.id, 0, f.definition);
    expect(state.issues.map((issue) => issue.message).join('\n')).toMatch(
      /DeleteOperation[\s\S]*Function/,
    );
    const xml = await f.app.request(f.base + '/application/export/CURRENT?revision=1');
    expect(xml.status).toBe(200);
    expect(await xml.text()).toMatch(/DeleteOperation="legacy &amp; only"[\s\S]*Function="OLD"/);
    expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow();
    expect(f.store.application(f.id).activeRevision).toBeNull();
    f.table.attributes.DeleteOperation = '';
    f.table.scripts[0]!.attributes.Function = '';
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(f.store.application(f.id).activeRevision).toBe(2);
  } finally {
    await f.close();
  }
});

test('parsed xeaf preview merges only selected children, replaces functions, and leaves the saved and active definition alone until save', async () => {
  const f = fixture();
  try {
    f.table.scripts.push(
      {
        id: 'local-rule',
        name: 'Keep',
        event: 'BR',
        phase: '',
        text: '// destination only',
        attributes: {},
      },
      {
        id: 'matched-rule',
        name: 'Match',
        event: 'BR',
        phase: '',
        text: '// old rule',
        attributes: {},
      },
    );
    f.store.saveApplication(f.id, 0, f.definition);
    f.store.applyApplication(f.id, 1, f.document.id);
    const xml = `<System Name="Source"><Subsystem ID="DONOR" Name="Donor"/>
    <Table ID="ITEMS" Name="Merged" SubsystemID="DONOR"><Field ID="ID" Name="Key 2" Type="VARCHAR" Size="100" Nullable="F"/><Field ID="REMOTE" Type="VARCHAR" Size="30" Extra="keep"/><Key Type="PK" Fields="ID"/><Script Name="Match" EventP="BR" Text="// merged rule"/></Table>
    <Function ID="LIST" Name="Replacement" Type="XF100" SubsystemID="DONOR" PrimaryTable="ITEMS"><Column DataSource="ITEMS.REMOTE"/></Function>
    <Function ID="IGNORED" Name="Ignored" Type="XF000" SubsystemID="DONOR"/>
    </System>`;
    async function read(source: string) {
      const result = await f.app.request(f.base + '/application/xeaf-source', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'donor.xeaf',
          base64: Buffer.from(source).toString('base64'),
        }),
      });
      expect(result.status).toBe(200);
      return ((await result.json()) as { document: ModelDocument }).document;
    }
    const selection = { group: 'OWNER', tables: ['ITEMS'], functions: ['LIST'] };
    const state = f.store.application(f.id);
    const destination = state.definition.documents[0]!;
    const incompatible = previewXeafMerge(
      destination,
      await read(xml.replace('Fields="ID"', 'Fields="REMOTE"')),
      selection,
    );
    expect(incompatible.diagnostics.join(' ')).toContain('PK不一致');
    expect(incompatible.document).toBeUndefined();
    const rare = previewXeafMerge(
      destination,
      await read(
        xml.replace(
          '</Function>',
          '<Unprojected><Column DataSource="ITEMS.ID"/></Unprojected></Function>',
        ),
      ),
      selection,
    );
    expect(rare.diagnostics.join(' ')).toContain('Unprojected');
    expect(rare.document).toBeUndefined();
    const joined = await read(
      xml.replace(
        '</Table>',
        '<Refer ToTable="UNSELECTED" TableAlias="Ref" ToKeyFields="ID" WithKeyFields="ID" Fields="NAME"/></Table><Table ID="UNSELECTED" Name="Join target" SubsystemID="DONOR"><Field ID="ID" Name="Join key" Type="VARCHAR" Size="100" Nullable="F"/><Field ID="NAME" Name="Name" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table>',
      ),
    );
    const missingJoin = previewXeafMerge(destination, joined, selection);
    expect(missingJoin.diagnostics.join(' ')).toContain('NO_JOINNED UNSELECTED');
    expect(missingJoin.document).toBeUndefined();
    const joinTogether = previewXeafMerge(destination, joined, {
      ...selection,
      tables: ['ITEMS', 'UNSELECTED'],
    });
    expect(joinTogether.diagnostics).toEqual([]);
    expect(joinTogether.document?.tables[0]?.references.map((ref) => ref.target)).toEqual([
      'UNSELECTED',
    ]);
    const unboundPrefix = await read(xml.replace('</Table>', '<e:Meta/></Table>'));
    expect(previewXeafMerge(destination, unboundPrefix, selection).diagnostics.join(' ')).toContain(
      'e:Meta',
    );
    const donor = await read(
      xml
        .replace('<System ', '<System xmlns:e="urn:donor" ')
        .replace(
          '<Key Type="PK" Fields="ID"/>',
          '<Key Type="PK" Fields="ID"><e:Note e:tag="key"/></Key>',
        )
        .replace(
          '<Field ID="REMOTE" Type="VARCHAR" Size="30" Extra="keep"/>',
          '<Field ID="REMOTE" Type="VARCHAR" Size="30" Extra="keep"><e:Hint><![CDATA[keep nested]]></e:Hint></Field>',
        )
        .replace('</Table>', '<!-- table comment --><TableExtension Key="opaque"/></Table>')
        .replace(
          '<Column DataSource="ITEMS.REMOTE"/>',
          '<!-- before column --><Column DataSource="ITEMS.REMOTE"><NestedExtension><![CDATA[keep child]]></NestedExtension></Column>',
        )
        .replace(
          '</Function>',
          '<Unprojected><![CDATA[keep < literally]]><!-- retained --></Unprojected></Function>',
        ),
    );
    const plan = previewXeafMerge(destination, donor, selection);
    expect(plan.diagnostics).toEqual([]);
    expect(plan.document?.tables[0]?.scripts.map(({ name, text }) => [name, text])).toEqual([
      ['Keep', '// destination only'],
      ['Match', '// merged rule'],
    ]);
    expect(plan.changes.map((change) => change.path)).toEqual([
      'Table ITEMS / native extensions',
      'Table ITEMS',
      'Function LIST / native extensions',
      'Function LIST',
    ]);
    expect(plan.document?.tables[0]?.fields.map((field) => field.id)).toEqual([
      'ID',
      'LOCAL',
      'REMOTE',
    ]);
    expect(plan.document?.functions[0]?.columns.map((field) => field.source)).toEqual([
      'ITEMS.REMOTE',
    ]);
    expect(plan.document?.functions).toHaveLength(1);
    expect(f.store.application(f.id)).toEqual(state);
    f.store.saveApplication(f.id, 1, { ...state.definition, documents: [plan.document!] });
    const exported = await f.app.request(f.base + '/application/export/CURRENT?revision=2');
    expect(exported.status).toBe(200);
    const serialized = await exported.text();
    expect(serialized).toContain('Extra="keep"');
    expect(serialized).toContain('<!-- before column --><Column');
    expect(serialized).toContain(
      '<NestedExtension xmlns:e="urn:donor"><![CDATA[keep child]]></NestedExtension>',
    );
    expect(serialized).toContain('<!-- table comment --><TableExtension');
    expect(serialized).toContain('<e:Hint xmlns:e="urn:donor"><![CDATA[keep nested]]></e:Hint>');
    expect(serialized).toContain('<e:Note e:tag="key" xmlns:e="urn:donor"></e:Note>');
    expect(serialized).not.toMatch(/<System[^>]*xmlns:e=/);
    expect(serialized).toContain(
      '<Unprojected xmlns:e="urn:donor"><![CDATA[keep < literally]]><!-- retained --></Unprojected>',
    );
    expect(f.store.authorizationDefinition(f.id).document.functions[0]?.name).not.toBe(
      'Replacement',
    );
    expect(() => f.store.saveApplication(f.id, 1, state.definition)).toThrow(/最新版/);
  } finally {
    await f.close();
  }
});

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  addModelRelation,
  updateModelRelation,
  modelRelationDiagnostics,
} from '@xtea/model';
import { withNativeReaderOwner } from '../../../tests/fixtures/legacy-reader-owner';
import { nativeRelationUiFixture } from '../../../tests/fixtures/legacy-reader-ui';
import { parseXml } from '../../../packages/legacy-import/src/xml';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { ProjectStore } from '@xtea/storage';
import { ownerApp, loginOwner } from '../../../tests/fixtures/owner-auth';
import { executionFixture } from '../../../tests/fixtures/execution';
import { createApp } from './app';
import { setupOwner, createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
const rmSync = runtimeRootRemover();

const base = (id: string, document: string) => `/api/projects/${id}/application/export/${document}`;
test('owner downloads edited imports separately from original bytes, with no revision or data effects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-'));
  try {
    const store = new ProjectStore(root);
    const bytes = Buffer.from(
      '<System Name="Original"><Subsystem ID="S"/><Table ID="T" SubsystemID="S"><Field ID="F" Name="Before" Type="BYTEA" Size="0" ByteaTypeField="K" Extra="keep"/><Field ID="K" Type="VARCHAR" Size="20"/></Table><Unknown Flag="keep"/></System>',
    );
    const project = store.importLegacy({
      name: 'Import',
      files: [{ name: 'original.xeaf', base64: bytes.toString('base64') }],
    });
    const state = store.application(project.id);
    const document = state.definition.documents[0]!;
    document.tables[0]!.fields[0]!.name = 'Edited';
    document.tables[0]!.fields[0]!.type = 'BLOB';
    store.saveApplication(project.id, state.revision, state.definition);
    const before = store.application(project.id);
    const db = readFileSync(join(root, project.id, 'data.sqlite3'));
    const app = ownerApp(store);
    const response = await app.request(base(project.id, document.id));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="edited.xeaf"');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-xtea-definition-revision')).toBe(String(before.revision));
    const xml = await response.text();
    expect(xml).toContain('Name="Edited"');
    expect(xml).toContain('Type="BLOB"');
    expect(xml).toContain('Extra="keep"');
    expect(xml).toContain('<Unknown Flag="keep"');
    const parsed = importLegacyFiles({
      name: 'round',
      files: [{ name: 'round.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const round = applicationFromLegacy(
      parsed.bundle,
      Object.fromEntries(parsed.sources.map((s) => [s.document.id, s.tree])),
    );
    expect(round.documents[0]!.tables[0]!.fields[0]).toMatchObject({
      name: 'Edited',
      type: 'BLOB',
      attributes: { ByteaTypeField: 'K' },
    });
    const original = await app.request(
      `/api/projects/${project.id}/legacy/${document.id}/original`,
    );
    expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
    expect(store.application(project.id)).toEqual(before);
    expect(readFileSync(join(root, project.id, 'data.sqlite3'))).toEqual(db);
    expect((await app.request(base(project.id, 'missing'))).status).toBe(404);
    expect((await app.request(base(project.id, document.id) + '?encoding=invalid')).status).toBe(
      400,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Web-created design/runtime use the same endpoint and invalid saved definitions return JSON, not a file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-web-'));
  try {
    const store = new ProjectStore(root);
    const project = store.create({ name: 'Web' });
    const documents = ['design', 'runtime'].map((kind) => {
      const document = newDocument(kind as 'design' | 'runtime', kind, 'Web');
      const table = newTable('T', 'Table');
      table.fields = [newField('ID', 'ID')];
      document.tables = [table];
      return withNativeReaderOwner(document);
    });
    store.saveApplication(project.id, 0, { formatVersion: 2, documents, mappings: [] });
    const app = ownerApp(store);
    for (const document of documents) {
      const response = await app.request(base(project.id, document.id));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toContain(
        document.kind === 'design' ? '.xead' : '.xeaf',
      );
      const xml = await response.text();
      expect(xml).toContain('Name="Table"');
      const root = parseXml(xml);
      expect(root.attributes.FormatVersion).toBe('1.2');
      const subsystemIds = root.children
        .filter((node) => node.name === 'Subsystem')
        .map((node) => node.attributes.ID);
      for (const owner of root.children.filter((node) => ['Table', 'Function'].includes(node.name)))
        expect(subsystemIds).toContain(owner.attributes.SubsystemID);
    }
    const state = store.application(project.id);
    state.definition.documents[1]!.scripts = [
      { id: 'custom', name: 'Custom', event: 'custom', phase: '', text: 'code', attributes: {} },
    ];
    store.saveApplication(project.id, state.revision, state.definition);
    const refused = await app.request(base(project.id, 'runtime'));
    expect(refused.status).toBe(422);
    expect(refused.headers.get('content-disposition')).toBeNull();
    expect((await refused.json()).error).toContain('cannot be represented');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-04: a stored two-detail XF310 download is refused before attachment bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-multiplicity-'));
  try {
    const store = new ProjectStore(root),
      project = store.create({ name: 'Multiple details' });
    const document = newDocument('runtime', 'runtime', 'Multiple');
    const table = newTable('T', 'Table');
    table.fields = [newField('ID', 'ID')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    const fn = newFunction('F', table, 'XF310');
    fn.details = [newDetail('first', table, table), newDetail('second', table, table)];
    document.functions = [fn];
    store.saveApplication(project.id, 0, {
      formatVersion: 2,
      documents: [withNativeReaderOwner(document)],
      mappings: [],
    });
    const before = store.application(project.id);
    const response = await ownerApp(store).request(base(project.id, 'runtime'));
    expect(response.status).toBe(422);
    expect(response.headers.get('content-disposition')).toBeNull();
    expect((await response.json()).error).toContain('明細は1つ');
    expect(store.application(project.id)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  ['Number', undefined],
  ['Number', ''],
  ['Number', 'invalid'],
  ['Number', '2.5'],
  ['Number', '2147483648'],
  ['FontSize', undefined],
  ['FontSize', ''],
  ['FontSize', 'invalid'],
  ['FontSize', '12.5'],
  ['FontSize', '2147483648'],
] as const)(
  'RV-08: stored %s=%s is JSON 422, not attachment bytes; correcting it recovers export',
  async (attribute, value) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-export-integer-'));
    try {
      const store = new ProjectStore(root),
        project = store.create({ name: 'Reader integers' });
      const document = newDocument('runtime', 'runtime', 'Integers');
      const table = newTable('T', 'Table');
      table.fields = [newField('ID', 'Identifier')];
      table.keys = [{ type: 'PK', fields: ['ID'] }];
      document.tables = [table];
      const fn = newFunction('F', table, attribute === 'Number' ? 'XF100' : 'XF290');
      if (attribute === 'Number')
        fn.buttons = [
          {
            caption: 'Close',
            action: 'EXIT',
            position: 0,
            ...(value === undefined ? {} : { number: value }),
          },
        ];
      else
        fn.phrases = [
          {
            id: 'phrase',
            attributes: {
              Block: 'HEADER',
              Value: 'Text',
              ...(value === undefined ? {} : { FontSize: value }),
            },
          },
        ];
      document.functions = [fn];
      store.saveApplication(project.id, 0, {
        formatVersion: 2,
        documents: [withNativeReaderOwner(document)],
        mappings: [],
      });
      const before = store.application(project.id),
        app = ownerApp(store);
      const response = await app.request(base(project.id, 'runtime'));
      expect(response.status).toBe(422);
      expect(response.headers.get('content-disposition')).toBeNull();
      expect(response.headers.get('content-type')).toContain('application/json');
      expect((await response.json()).error).toContain(attribute);
      expect(store.application(project.id)).toEqual(before);
      const savedFunction = before.definition.documents[0]!.functions[0]!;
      if (attribute === 'Number') savedFunction.buttons[0]!.number = '2';
      else savedFunction.phrases![0]!.attributes.FontSize = '12';
      store.saveApplication(project.id, before.revision, before.definition);
      const success = await app.request(base(project.id, 'runtime'));
      expect(success.status).toBe(200);
      expect(success.headers.get('content-disposition')).toContain('.xeaf');
      expect(await success.text()).toContain(
        `${attribute}="${attribute === 'Number' ? '2' : '12'}"`,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('RV-06/07/09: invalid scoped endpoints, required design references and terminal bounds never become attachments', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-design-reader-'));
  try {
    const store = new ProjectStore(root),
      app = ownerApp(store);
    for (const [fragment, expected] of [
      ['<Role ID="1"/>', 'DepartmentID'],
      ['<Subsystem ID="1"/><Table ID="2" SubsystemID="1"/>', 'TableTypeID'],
      [
        '<SubjectArea ID="1" BoundarySetting="H"><DataflowNode ID="1" Type="Process" Position="0,0"/></SubjectArea>',
        'TaskID',
      ],
      [
        '<SubjectArea ID="1" BoundarySetting="H"><DataflowNode ID="1" Type="Subject" Position="0,0"/><DataflowLine ID="1" NodeID1="1" NodeID2="1" TerminalPosIndex1="10" TerminalPosIndex2="0"/></SubjectArea>',
        'TerminalPosIndex1',
      ],
      [
        '<SubjectArea ID="1" BoundarySetting="H"><DataflowLine ID="1" NodeID1="1" NodeID2="1" TerminalPosIndex1="0" TerminalPosIndex2="0"/></SubjectArea><SubjectArea ID="2" BoundarySetting="H"><DataflowNode ID="1" Type="Subject" Position="0,0"/></SubjectArea>',
        'NodeID1',
      ],
    ]) {
      const project = store.importLegacy({
        name: 'Invalid design',
        files: [
          {
            name: 'invalid.xead',
            base64: Buffer.from(`<System>${fragment}</System>`).toString('base64'),
          },
        ],
      });
      const before = store.application(project.id);
      const response = await app.request(base(project.id, before.definition.documents[0]!.id));
      expect(response.status).toBe(422);
      expect(response.headers.get('content-disposition')).toBeNull();
      expect((await response.json()).error).toContain(expected);
      expect(store.application(project.id)).toEqual(before);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-10: saved design menu, preload, startup and table references target emitted IDs and survive API reimport', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-design-links-'));
  try {
    const store = new ProjectStore(root),
      project = store.create({ name: 'Design links' });
    const document = newDocument('design', 'design', 'Design links');
    const table = newTable('Records', 'Records');
    table.fields = [newField('ID', 'Identifier')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    document.tables = [table];
    document.functions = [newFunction('Start', table, 'XF000')];
    document.menus = [
      {
        id: 'Main',
        name: 'Main',
        functions: ['Start'],
        attributes: { FunctionsToBeLoaded: 'Start', CrossCheckersToBeLoaded: 'Records' },
      },
    ];
    document.attributes.WebStartFunction = 'Start';
    document.attributes.NumberingTable = 'Records';
    store.saveApplication(project.id, 0, {
      formatVersion: 2,
      documents: [withNativeReaderOwner(document)],
      mappings: [],
    });
    const before = store.application(project.id),
      app = ownerApp(store);
    const response = await app.request(base(project.id, 'design'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('.xead');
    const xml = await response.text(),
      output = parseXml(xml);
    const functionId = output.children.find((node) => node.name === 'Function')!.attributes.ID;
    const tableId = output.children.find((node) => node.name === 'Table')!.attributes.ID;
    expect(functionId).toMatch(/^\d+$/);
    expect(functionId).not.toBe('Start');
    const menu = output.children.find((node) => node.name === 'Menu')!;
    expect(menu.children.find((node) => node.name === 'Option')!.attributes.FunctionID).toBe(
      functionId,
    );
    expect(menu.attributes.FunctionsToBeLoaded).toBe(functionId);
    expect(menu.attributes.CrossCheckersToBeLoaded).toBe(tableId);
    expect(output.attributes.WebStartFunction).toBe(functionId);
    expect(output.attributes.NumberingTable).toBe(tableId);
    const imported = await app.request('/api/imports', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Round design links',
        files: [{ name: 'round.xead', base64: Buffer.from(xml).toString('base64') }],
      }),
    });
    expect(imported.status).toBe(201);
    const round = store.application((await imported.json()).project.id).definition.documents[0]!;
    expect(round.menus[0]!.options![0]!.functionId).toBe(round.functions[0]!.id);
    expect(round.menus[0]!.attributes!.FunctionsToBeLoaded).toBe(round.functions[0]!.id);
    expect(round.attributes.WebStartFunction).toBe(round.functions[0]!.id);
    expect(round.attributes.NumberingTable).toBe(round.tables[0]!.id);
    expect(store.application(project.id)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-11: owner download preserves orphan key/IO extensions but refuses hidden elements under real native owners', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-owner-scope-'));
  try {
    const store = new ProjectStore(root),
      app = ownerApp(store);
    const opaque =
      '<Extension><TableKey ID="opaque"><TableKeyField FieldID="opaque"/></TableKey><IOPanel ID="opaque"><IOPanelStyle Value="opaque"/></IOPanel><IOSpool ID="opaque"/><IOWebPage ID="opaque"/><IOTable ID="opaque"><IOTableField FieldID="opaque"/></IOTable></Extension>';
    const table =
      '<Subsystem ID="1"/><TableType ID="2"/><DataType ID="3" BasicType="String" Length="20" Decimal="0"/><Table ID="4" SubsystemID="1" TableTypeID="2"><TableField ID="5" DataTypeID="3" SortKey="0010"/><TableKey ID="6" Type="PK"><TableKeyField FieldID="5" SortKey="0010"/></TableKey><Extension><TableKey ID="opaque"/></Extension></Table>';
    const fn =
      '<Subsystem ID="1"/><Function ID="4" SubsystemID="1"><Extension><IOPanel ID="opaque"/></Extension></Function>';
    for (const [fragment, expected] of [
      [opaque, 200],
      [table, 422],
      [fn, 422],
    ] as const) {
      const project = store.importLegacy({
        name: 'Scoped extension',
        files: [
          {
            name: 'scope.xead',
            base64: Buffer.from(`<System FormatVersion="1.2">${fragment}</System>`).toString(
              'base64',
            ),
          },
        ],
      });
      const before = store.application(project.id);
      const response = await app.request(base(project.id, before.definition.documents[0]!.id));
      expect(response.status).toBe(expected);
      if (expected === 200) {
        expect(response.headers.get('content-disposition')).toContain('.xead');
        const xml = await response.text();
        for (const tag of ['TableKey', 'IOPanel', 'IOSpool', 'IOWebPage', 'IOTable'])
          expect(xml).toContain(`<${tag} ID="opaque"`);
      } else {
        expect(response.headers.get('content-disposition')).toBeNull();
        expect((await response.json()).error).toContain('scope');
      }
      expect(store.application(project.id)).toEqual(before);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RV-12: normal relation create and imported endpoint edits download all native meanings through the owner API', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-ui-relations-'));
  try {
    const store = new ProjectStore(root),
      app = ownerApp(store);
    const fixture = nativeRelationUiFixture();
    const document = addModelRelation(
      fixture.document,
      fixture.parentId,
      fixture.parentKey,
      fixture.childId,
      fixture.keys.SUBTYPE,
      'relation',
    );
    const project = store.create({ name: 'UI relationship' });
    store.saveApplication(project.id, 0, { formatVersion: 2, documents: [document], mappings: [] });
    const before = store.application(project.id);
    const first = await app.request(base(project.id, document.id));
    expect(first.status).toBe(200);
    const xml = await first.text();
    expect(xml).toContain('Type="SUBTYPE"');
    expect(store.application(project.id)).toEqual(before);
    const imported = store.importLegacy({
      name: 'Imported relation',
      files: [{ name: 'relation.xead', base64: Buffer.from(xml).toString('base64') }],
    });
    for (const type of ['FAMILY', 'REFFER', 'SUBTYPE'] as const) {
      const saved = store.application(imported.id),
        current = saved.definition.documents[0]!;
      const parent = current.tables[0]!,
        child = current.tables[1]!;
      const key = child.keys.find(
        (key) => key.type === (type === 'FAMILY' ? 'PK' : type === 'REFFER' ? 'FK' : 'SK'),
      )!;
      saved.definition.documents[0] = updateModelRelation(
        current,
        current.relationships[0]!,
        child.id,
        key.id!,
        parent.id,
        parent.keys[0]!.id!,
      );
      store.saveApplication(imported.id, saved.revision, saved.definition);
      const state = store.application(imported.id);
      const response = await app.request(base(imported.id, current.id));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toContain('.xead');
      const output = await response.text();
      const { bundle, sources } = importLegacyFiles({
        name: 'Meaning',
        files: [{ name: 'meaning.xead', base64: Buffer.from(output).toString('base64') }],
      });
      const round = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      ).documents[0]!;
      expect(round.relationships[0]!.type).toBe(type);
      expect(modelRelationDiagnostics(round, round.relationships[0]!)).toEqual([]);
      expect(store.application(imported.id)).toEqual(state);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('anonymous and authenticated runtime users cannot export definitions, including encoded paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-export-auth-'));
  try {
    const store = new ProjectStore(root);
    await setupOwner(root, 'owner', 'owner password');
    const fixture = executionFixture('Export');
    fixture.document = withNativeReaderOwner(fixture.document);
    fixture.definition.documents = [fixture.document];
    const project = store.create({ name: 'Auth' });
    store.saveApplication(project.id, 0, fixture.definition);
    store.applyApplication(project.id, 1, fixture.document.id);
    new ProjectUsers(root).create(
      project.id,
      {
        id: 'alice',
        name: 'Alice',
        employeeNumber: '',
        email: '',
        enabled: true,
        validFrom: '2020-01-01T00:00:00.000Z',
        validUntil: null,
        menuGrant: 'ALL',
      },
      await createStrongCredential('runtime password'),
    );
    const app = createApp(store, ['http://localhost']);
    const url = base(project.id, fixture.document.id);
    expect((await app.request(url)).status).toBe(401);
    const login = await app.request('http://localhost/api/auth/runtime/login', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: JSON.stringify({ project: project.id, id: 'alice', password: 'runtime password' }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    for (const path of [url, url + '?encoding=utf8', url.replace('/export/', '/%65xport/')]) {
      const response = await app.request(path, { headers: { cookie } });
      expect(response.status).toBe(403);
      expect(response.headers.get('content-disposition')).toBeNull();
    }
    const owner = await loginOwner(app, 'owner', 'owner password');
    expect((await app.request(url, { headers: owner.headers })).status).toBe(200);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

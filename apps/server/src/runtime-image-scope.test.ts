import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import {
  newDetail,
  newDocument,
  newField,
  newFunction,
  newTable,
  recordInput,
  type ProjectAsset,
  type ScriptDialog,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { assetImageFixture } from '../../../tests/fixtures/project-assets';
import { headerTreeFixture } from '../../../tests/fixtures/header-tree';
import { runtimeExecutionPresentation } from './runtime-execution-presentation';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { runtimeRootRemover } from '../../../tests/fixtures/runtime-host-cleanup';
import { createApp } from './app';
import { FunctionAuthority } from './function-authorization';
import { createStrongCredential, setupOwner } from './owner-credentials';
import { ProjectUsers } from './project-users';
import { RuntimeSessions } from './runtime-auth';
import { hasImageScreen, RuntimePresentationService } from './runtime-presentation-service';

const rmSync = runtimeRootRemover();
const origin = 'http://localhost';
const clientOf = (key: string) => `xtea-auth:${key}:xtea-tab:${randomUUID()}:${randomUUID()}`;
const profile = (id: string, menuGrant = 'M') => ({
  id,
  name: id,
  employeeNumber: '',
  email: '',
  enabled: true,
  validFrom: '2020-01-01T00:00:00.000Z',
  validUntil: null,
  menuGrant,
});
function scratch() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-image-frame-'));
}
function image(path: string): ProjectAsset {
  return {
    path,
    name: path.split('/').at(-1)!,
    kind: 'image',
    mime: 'image/png',
    metadata: { ownerOnly: 'private-metadata' },
    base64: assetImageFixture.toString('base64'),
  };
}
const privateFiles: ProjectAsset[] = [
  {
    path: 'docs/private.xeaf',
    name: 'private.xeaf',
    kind: 'attachment',
    mime: 'application/xml',
    metadata: { secret: 'private-metadata' },
    base64: Buffer.from('<System>private-definition</System>').toString('base64'),
  },
  {
    path: 'images/disguised.png',
    name: 'disguised.png',
    kind: 'attachment',
    mime: 'image/png',
    metadata: {},
    base64: assetImageFixture.toString('base64'),
  },
  {
    path: 'fonts/private.ttf',
    name: 'private.ttf',
    kind: 'font',
    mime: 'font/ttf',
    metadata: {},
    base64: Buffer.from([0, 1, 0, 0, 2, 3]).toString('base64'),
  },
];
type Mode = 'input' | 'virtual' | 'reference' | 'recordDisplay' | 'display' | 'hidden' | 'plain';
function definition(mode: Mode) {
  const document = newDocument('runtime', 'DOC', 'Image screen');
  document.attributes.ImageFileFolder = 'images';
  const table = newTable('ROWS', 'Rows');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 20, nullable: false },
    {
      ...newField('PHOTO', 'Photo'),
      type: 'CHAR',
      size: 120,
      virtual: mode === 'virtual',
      attributes: { TypeOptions: 'IMAGE' },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  let source = 'ROWS.PHOTO';
  if (mode === 'reference') {
    const ref = newTable('PICTURES', 'Pictures');
    ref.fields = [
      { ...newField('ID', 'ID'), type: 'CHAR', size: 20, nullable: false },
      {
        ...newField('VALUE', 'Image'),
        type: 'CHAR',
        size: 120,
        attributes: { TypeOptions: 'IMAGE' },
      },
    ];
    ref.keys = [{ type: 'PK', fields: ['ID'] }];
    table.references = [
      {
        id: 'link',
        target: ref.id,
        alias: 'picture',
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['VALUE'],
        enforce: false,
        attributes: {},
      },
    ];
    document.tables.push(ref);
    source = 'picture.VALUE';
  }
  const fn = newFunction('SCREEN', table, mode === 'display' ? 'XF100' : 'XF200');
  const screen = {
    source,
    caption: 'Picture',
    options: mode === 'hidden' ? 'HIDDEN' : '',
    visible: mode !== 'hidden',
  };
  if (mode === 'display') fn.columns = [screen];
  else
    fn.fields =
      mode === 'plain'
        ? [{ source: 'ROWS.ID', caption: 'ID', options: '', visible: true }]
        : [screen];
  const other = newFunction('OTHER', table, 'XF200');
  other.fields = [{ source: 'ROWS.PHOTO', caption: 'Other image', options: '', visible: true }];
  const seed = newFunction('SEED', table, 'XF200');
  document.functions = [fn, other, seed];
  document.menus = [{ id: 'M', name: 'Menu', functions: [fn.id, other.id] }];
  return {
    document,
    fn,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
async function fixture(
  mode: Mode,
  folder = 'images',
  databasePassword?: string,
  configure?: (fixture: ReturnType<typeof definition>) => void,
) {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = definition(mode);
  f.document.attributes.ImageFileFolder = folder;
  if (databasePassword !== undefined) f.document.attributes.DatabasePassword = databasePassword;
  configure?.(f);
  const id = store.create({ name: 'Image category scope' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const asset of [
    image('images/one.png'),
    image('images/unused.png'),
    image('elsewhere/two.png'),
    ...privateFiles,
  ])
    store.putAsset(id, store.assets(id).revision, asset);
  const users = new ProjectUsers(root);
  users.create(id, profile('alice'), await createStrongCredential('password alice'));
  users.create(id, profile('bob'), await createStrongCredential('password bob'));
  const sessions = new RuntimeSessions(store);
  store.registerAuthenticatedIdentity((key) => {
    const runtime = sessions.identityBySessionKey(key);
    return runtime && { role: 'runtime', ...runtime };
  });
  const aliceToken = (await sessions.login(id, 'alice', 'password alice'))!;
  const bobToken = (await sessions.login(id, 'bob', 'password bob'))!;
  const alice = sessions.resolve(aliceToken)!,
    bob = sessions.resolve(bobToken)!;
  const aliceClient = clientOf(alice.sessionKey),
    bobClient = clientOf(bob.sessionKey);
  const authority = new FunctionAuthority({
    identity: (key) => sessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
    run: (project, run, client) => store.authorizationRun(project, run, client),
  });
  const service = new RuntimePresentationService(store, authority);
  const start = (parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      f.fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      aliceClient,
    );
  return {
    root,
    store,
    f,
    id,
    users,
    sessions,
    aliceToken,
    alice,
    bob,
    aliceClient,
    bobClient,
    service,
    start,
  };
}
const tokenOf = (preview: string) => new URL(preview, origin).searchParams.get('token')!;

test('XF300 projects node handles, resolves only live offered icons and denies inventory access', async () => {
  const tree = headerTreeFixture('IconTree');
  tree.header.attributes.StructureNodeDefaultIcon = 'one.png';
  Object.assign(tree.header.attributes, {
    StructureNodeIconsFieldID: 'CODE',
    StructureNodeIconsFieldValues: "'B'",
    StructureNodeIcons: 'disguised.png',
  });
  const h = await fixture('plain', 'images', undefined, (f) => {
    f.document.tables.push(...tree.document.tables);
    f.document.functions.push(...tree.document.functions);
    f.document.menus[0]!.functions.push(tree.header.id);
    f.fn = tree.header;
  });
  try {
    for (const [fn, rows] of [
      [tree.edit, tree.headers],
      [tree.edgeEdit, tree.edges],
    ] as const)
      for (const values of rows)
        h.store.writeApplicationRecord(h.id, fn.id, 'create', { definitionRevision: 1, values });
    const state = await h.start({ TENANT: '2026', CODE: 'A' });
    const presented = runtimeExecutionPresentation(state, h.f.document).pending?.dialog;
    if (presented?.kind !== 'header' || !presented.tree?.root) throw Error('Missing tree offer');
    const root = presented.tree.root;
    const node = root.children!.find(({ label }) => label.endsWith('AB'))!;
    expect(root).toMatchObject({ label: '起点: 部品A', icon: 'offered' });
    expect(JSON.stringify(presented.tree)).not.toContain('one.png');
    const download = (id: string) => h.service.treeIcon(h.alice, h.id, h.aliceClient, state.id, id);
    expect(download(root.id).path).toBe('images/one.png');
    expect(() => download(node.id)).toThrow(/見つかりません/);
    expect(() => download('unused.png')).toThrow(/見つかりません/);
    expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow(
      /見つかりません/,
    );
    expect(() => h.service.treeIcon(h.bob, h.id, h.bobClient, state.id, root.id)).toThrow(
      /見つかりません/,
    );
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
    expect(() => download(root.id)).toThrow(/見つかりません/);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
});

test('irrelevant and hidden definition fields cannot authorize an IMAGE screen', () => {
  const { document, fn } = definition('plain');
  const image = { source: 'ROWS.PHOTO', caption: 'Ignored', options: '', visible: true };
  const dialog = { kind: 'record', functionId: fn.id, controls: {} } as unknown as ScriptDialog;
  fn.columns = [image]; // XF200 renders fields, never columns.
  expect(hasImageScreen(document, fn, dialog)).toBe(false);
  fn.fields = [{ ...image, options: 'HIDDEN' }];
  expect(hasImageScreen(document, fn, dialog)).toBe(false);
  fn.fields = [image];
  expect(hasImageScreen(document, fn, dialog)).toBe(false); // no visible server control
  const controlled = {
    kind: 'record',
    functionId: fn.id,
    choices: {},
    controls: { 'ROWS.PHOTO': { visible: false } },
  };
  expect(hasImageScreen(document, fn, controlled as unknown as ScriptDialog)).toBe(false);
  controlled.controls['ROWS.PHOTO'].visible = true;
  expect(hasImageScreen(document, fn, controlled as unknown as ScriptDialog)).toBe(true);
  const list = newFunction('LIST', document.tables[0]!, 'XF100');
  list.columns = [{ ...image, source: 'ROWS.ID' }];
  list.fields = [image]; // XF100 renders columns/filters, never fields.
  expect(hasImageScreen(document, list, dialog)).toBe(false);
  const script = newFunction('SCRIPT', document.tables[0]!, 'XF000');
  script.fields = [image];
  expect(hasImageScreen(document, script, dialog)).toBe(false);
});

test('IMAGE dispatch follows input precedence and runtime choice overrides', () => {
  const { document, fn } = definition('input');
  const field = document.tables[0]!.fields.find((item) => item.id === 'PHOTO')!;
  const item = fn.fields[0]!;
  const dialog = {
    kind: 'record',
    functionId: fn.id,
    controls: { [item.source]: { visible: true } },
    choices: {},
    recordLists: {},
  } as unknown as Extract<ScriptDialog, { kind: 'record' }>;
  expect(recordInput(field, item).kind).toBe('image');
  expect(hasImageScreen(document, fn, dialog)).toBe(true);
  for (const [type, options, fieldOptions, expected] of [
    ['VARCHAR', 'IMAGE', '', 'textarea'],
    ['CHAR', 'URL,IMAGE', '', 'url'],
    ['CHAR', 'IMAGE,VALUES(A;B)', '', 'choice'],
    ['CHAR', 'IMAGE', 'PROMPT_LIST', 'list'],
    ['CHAR', 'IMAGE', 'PROMPT_CALL(OTHER)', 'prompt'],
    ['CHAR FOR BIT DATA', 'IMAGE', '', 'base64'],
  ] as const) {
    field.type = type;
    field.attributes.TypeOptions = options;
    item.options = fieldOptions;
    expect(recordInput(field, item).kind).toBe(expected);
    expect(hasImageScreen(document, fn, dialog), `${type}/${options}/${fieldOptions}`).toBe(false);
  }
  field.type = 'CHAR';
  field.attributes.TypeOptions = 'IMAGE';
  item.options = '';
  dialog.choices[item.source] = { kind: 'values', items: [{ value: 'one.png', label: 'One' }] };
  expect(hasImageScreen(document, fn, dialog)).toBe(false);
  delete dialog.choices[item.source];
  dialog.recordLists![item.source] = [];
  expect(hasImageScreen(document, fn, dialog)).toBe(false);
  delete dialog.recordLists![item.source];
  expect(hasImageScreen(document, fn, dialog)).toBe(true);
  item.tab = 'not-rendered';
  expect(hasImageScreen(document, fn, dialog)).toBe(false);
  item.tab = undefined;
  expect(hasImageScreen(document, fn, undefined)).toBe(false);
});

test('batch and aggregate admit only IMAGE controls their actual render branches can create', () => {
  const { document } = definition('input');
  const table = document.tables[0]!;
  const item = { source: 'ROWS.PHOTO', caption: 'Photo', options: '', visible: true };
  const batch = newFunction('BATCH', table, 'XF110');
  batch.columns = [item];
  const dialog = {
    kind: 'batch',
    functionId: batch.id,
    stage: 'main',
    choices: {},
    rows: [{ fieldStates: {} }],
    editOffset: 0,
    lists: [{}],
  } as unknown as Extract<ScriptDialog, { kind: 'batch' }>;
  expect(hasImageScreen(document, batch, dialog)).toBe(false); // FieldDisplay, not RecordInput
  dialog.stage = 'edit';
  expect(hasImageScreen(document, batch, dialog)).toBe(true);
  dialog.choices[item.source] = { kind: 'values', items: [] };
  expect(hasImageScreen(document, batch, dialog)).toBe(false);
  delete dialog.choices[item.source];
  dialog.lists[0]![item.source] = [];
  expect(hasImageScreen(document, batch, dialog)).toBe(false);
  delete dialog.lists[0]![item.source];
  dialog.rows[0]!.fieldStates = { [item.source]: { valueList: ['one.png'] } as never };
  expect(hasImageScreen(document, batch, dialog)).toBe(false);
  dialog.rows[0]!.fieldStates = {};
  dialog.editOffset = 50; // the IMAGE row is not currently rendered
  expect(hasImageScreen(document, batch, dialog)).toBe(false);
  dialog.editOffset = 0;
  batch.batchFields = [item];
  batch.attributes.BatchTable = table.id;
  dialog.batch = { values: {}, editable: {}, captions: {}, choices: {}, lists: {} };
  dialog.rows = [];
  expect(hasImageScreen(document, batch, dialog)).toBe(true);
  dialog.batch!.choices[item.source] = { kind: 'values', items: [] };
  expect(hasImageScreen(document, batch, dialog)).toBe(false);

  const aggregate = newFunction('AGGREGATE', table, 'XF310');
  aggregate.fields = [item];
  const aggregateDialog = {
    kind: 'aggregate',
    functionId: aggregate.id,
    choices: { header: {}, details: {} },
    snapshot: { header: { fieldStates: {} }, rows: [] },
    previews: {},
  } as unknown as Extract<ScriptDialog, { kind: 'aggregate' }>;
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(true);
  table.fields.find((field) => field.id === 'PHOTO')!.virtual = true;
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(true);
  const referred = definition('reference');
  const aliased = newFunction(aggregate.id, referred.document.tables[0]!, 'XF310');
  aliased.fields = referred.fn.fields;
  expect(hasImageScreen(referred.document, aliased, aggregateDialog)).toBe(true);
  referred.document.tables[0]!.references.push(referred.document.tables[0]!.references[0]!);
  expect(hasImageScreen(referred.document, aliased, aggregateDialog)).toBe(false);
  aggregateDialog.choices.header[item.source] = { kind: 'values', items: [] };
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(false);

  // The same aggregate renders editable detail rows separately; deleted rows,
  // static choices and dynamic preview choices do not create IMAGE controls.
  const detailTable = newTable('DETAIL', 'Detail');
  detailTable.fields = [
    { ...newField('PIC', 'Picture'), type: 'CHAR', attributes: { TypeOptions: 'IMAGE' } },
  ];
  document.tables.push(detailTable);
  aggregate.details = [newDetail('detail', table, detailTable)];
  aggregateDialog.snapshot.rows = [{ revision: 'r1', fieldStates: {} } as never];
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(true);
  aggregateDialog.input = {
    definitionRevision: 1,
    key: {},
    revision: 'r1',
    header: {},
    rows: [{ operation: 'delete', values: {}, revision: 'r1' }],
  };
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(false);
  aggregateDialog.input.rows = [{ operation: 'create', values: {}, rowId: 'draft' }];
  aggregateDialog.previews.draft = {
    fieldStates: { 'DETAIL.PIC': { valueList: ['image.png'] } },
  } as never;
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(false);
  delete aggregateDialog.previews.draft;
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(true);
  aggregateDialog.choices.details.detail = { 'DETAIL.PIC': { kind: 'values', items: [] } };
  expect(hasImageScreen(document, aggregate, aggregateDialog)).toBe(false);
});

test('native-imported list IMAGE metadata alone is not a rendered IMAGE control', () => {
  const xml = `<System Name="Imported"><Table ID="T" Name="Rows"><Field ID="ID" Name="ID" Type="CHAR" Size="20"/><Field ID="PIC" Name="Picture" Type="CHAR" Size="80" TypeOptions="IMAGE"/><Key Type="PK" Fields="ID"/></Table><Function ID="L" Name="List" Type="XF100" PrimaryTable="T"><Column DataSource="T.PIC"/></Function><Function ID="R" Name="Record" Type="XF200" PrimaryTable="T"><Field DataSource="T.PIC"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Imported',
    files: [{ name: 'app.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const document = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const fn = document.functions[0]!;
  expect(
    hasImageScreen(document, fn, { kind: 'selection', functionId: fn.id } as ScriptDialog),
  ).toBe(false);
  fn.columns[0]!.visible = false;
  expect(
    hasImageScreen(document, fn, { kind: 'selection', functionId: fn.id } as ScriptDialog),
  ).toBe(false);
  const record = document.functions.find((item) => item.id === 'R')!;
  const dialog = {
    kind: 'record',
    functionId: 'R',
    mode: 'DISPLAY',
    choices: {},
    controls: { 'T.PIC': { visible: true } },
  } as unknown as ScriptDialog;
  expect(record.fields.map((item) => item.source)).toEqual(['T.PIC']);
  expect(hasImageScreen(document, record, dialog)).toBe(true);
});

test.each(['input', 'virtual', 'reference', 'recordDisplay'] as const)(
  '%s IMAGE screen authorizes only image-category names and frame-bound previews',
  async (mode) => {
    const h = await fixture(mode);
    try {
      const read = vi.spyOn(h.store, 'runtimeImageAssets');
      const active = vi.spyOn(h.store, 'activeApplication');
      expect(() => h.service.images(h.alice, h.id, h.aliceClient, randomUUID())).toThrow();
      expect(read).not.toHaveBeenCalled();
      expect(active).not.toHaveBeenCalled();
      if (mode === 'recordDisplay')
        h.store.writeApplicationRecord(h.id, 'SEED', 'create', {
          definitionRevision: 1,
          values: { ID: 'A', PHOTO: 'one.png' },
        });
      const state = await h.start(mode === 'recordDisplay' ? { ID: 'A' } : {});
      expect(state.status, state.error).toBe('waiting');
      if (mode === 'recordDisplay') {
        expect(state.pending?.dialog.kind).toBe('record');
        expect(state.pending?.dialog.kind === 'record' && state.pending.dialog.mode).toBe(
          'DISPLAY',
        );
      }
      // Real record/list dialogs must survive both safe presentation paths intact.
      const view = h.service.view(h.alice, h.id, h.aliceClient);
      expect(JSON.parse(JSON.stringify(view.execution))).toEqual(JSON.parse(JSON.stringify(state)));
      const retained = await h.service.retained(h.alice, h.id, h.aliceClient, state.id);
      expect(JSON.parse(JSON.stringify(retained.execution))).toEqual(
        JSON.parse(JSON.stringify(state)),
      );
      if (mode === 'input') {
        const getState = h.store.executionState.bind(h.store);
        const running = vi.spyOn(h.store, 'executionState').mockImplementation((...args) => ({
          ...getState(...args),
          status: 'running',
          pending: undefined,
        }));
        try {
          const priorReads = read.mock.calls.length;
          expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow();
          expect(read).toHaveBeenCalledTimes(priorReads);
        } finally {
          running.mockRestore();
        }
      }
      const gallery = h.service.images(h.alice, h.id, h.aliceClient, state.id).images;
      expect(gallery.map((item) => item.name)).toEqual([
        '<CURRENT>/elsewhere/two.png',
        'one.png',
        'unused.png',
      ]);
      expect(gallery.every((item) => Object.keys(item).sort().join(',') === 'name,preview')).toBe(
        true,
      );
      const wire = JSON.stringify(gallery);
      for (const absent of [
        'private.xeaf',
        'private-definition',
        'disguised.png',
        'private.ttf',
        'private-metadata',
        'metadata',
        'mime',
        'sha256',
        'revision',
      ])
        expect(wire, absent).not.toContain(absent);
      const one = gallery.find((item) => item.name === 'one.png')!;
      for (const reference of [
        'one.png',
        './one.png',
        '<CURRENT>/images/one.png',
        '<CURRENT>\\images\\one.png',
      ])
        expect(h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, reference)).toEqual({
          preview: one.preview,
        });
      for (const reference of [
        '<CURRENT>/docs/private.xeaf',
        '<CURRENT>/fonts/private.ttf',
        '<CURRENT>/images/disguised.png',
        '../docs/private.xeaf',
      ])
        expect(() =>
          h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, reference),
        ).toThrow();
      for (const item of gallery) {
        const url = new URL(item.preview, origin);
        expect(url.searchParams.get('run')).toBe(state.id);
        expect(url.searchParams.has('path')).toBe(false);
        expect(url.pathname).toBe(`/api/projects/${h.id}/execute/presentation/images/download`);
        const actual = h.service.imageFile(
          h.alice,
          h.id,
          h.aliceClient,
          state.id,
          tokenOf(item.preview),
        );
        expect(actual.kind).toBe('image');
        expect(Buffer.from(actual.base64, 'base64')).toEqual(assetImageFixture);
      }
      const preview = tokenOf(gallery[0]!.preview);
      expect(() =>
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, 'docs/private.xeaf'),
      ).toThrow();
      expect(() => h.service.imageFile(h.bob, h.id, h.bobClient, state.id, preview)).toThrow();
      expect(() =>
        h.service.imageFile(h.alice, h.id, clientOf(h.alice.sessionKey), state.id, preview),
      ).toThrow();
      expect(() => h.service.images(h.bob, h.id, h.bobClient, state.id)).toThrow();
      expect(() => h.service.images(h.alice, randomUUID(), h.aliceClient, state.id)).toThrow();
      await h.store.cancelExecution(h.id, state.id, h.aliceClient);
      expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow();
      expect(() =>
        h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'one.png'),
      ).toThrow();
      expect(() => h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, preview)).toThrow();
      const next = await h.start();
      expect(next.status, next.error).toBe('waiting');
      expect(() => h.service.imageFile(h.alice, h.id, h.aliceClient, next.id, preview)).toThrow();
      await h.store.cancelExecution(h.id, next.id, h.aliceClient);
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each([
  { type: 'VARCHAR', options: 'IMAGE', mode: 'input' },
  { type: 'VARCHAR', options: 'IMAGE', mode: 'recordDisplay' },
  { type: 'CHAR', options: 'URL,IMAGE', mode: 'input' },
  { type: 'CHAR', options: 'URL,IMAGE', mode: 'recordDisplay' },
] as const)(
  '$mode $type/$options active non-IMAGE component denies every image route before asset reads',
  async ({ type, options, mode }) => {
    const h = await fixture(mode, 'images', undefined, ({ document }) => {
      const field = document.tables[0]!.fields.find((item) => item.id === 'PHOTO')!;
      field.type = type;
      field.attributes.TypeOptions = options;
    });
    try {
      if (mode === 'recordDisplay')
        h.store.writeApplicationRecord(h.id, 'SEED', 'create', {
          definitionRevision: 1,
          values: { ID: 'A', PHOTO: 'one.png' },
        });
      const state = await h.start(mode === 'recordDisplay' ? { ID: 'A' } : {});
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('record');
      if (state.pending?.dialog.kind !== 'record') throw new Error('fixture');
      expect(state.pending.dialog.mode).toBe(mode === 'recordDisplay' ? 'DISPLAY' : 'ADD');
      expect(recordInput(h.f.document.tables[0]!.fields[1]!, h.f.fn.fields[0]!).kind).toBe(
        type === 'VARCHAR' ? 'textarea' : 'url',
      );
      const categoryRead = vi.spyOn(h.store, 'runtimeImageAssets');
      const assetRead = vi.spyOn(h.store, 'projectAsset');
      expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow();
      expect(() =>
        h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'one.png'),
      ).toThrow();
      expect(() =>
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, 'A'.repeat(43)),
      ).toThrow();
      expect(categoryRead).not.toHaveBeenCalled();
      expect(assetRead).not.toHaveBeenCalled();
      await h.store.cancelExecution(h.id, state.id, h.aliceClient);
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  },
  30000,
);

test('a live IMAGE field replaced by dynamic choices is denied before an asset read', async () => {
  const h = await fixture('input');
  try {
    const state = await h.start();
    expect(state.pending?.dialog.kind).toBe('record');
    const original = h.store.executionState.bind(h.store);
    const readState = vi.spyOn(h.store, 'executionState').mockImplementation((...args) => {
      const current = structuredClone(original(...args));
      if (current.pending?.dialog.kind === 'record')
        current.pending.dialog.choices['ROWS.PHOTO'] = { kind: 'values', items: [] };
      return current;
    });
    const readAssets = vi.spyOn(h.store, 'runtimeImageAssets');
    try {
      expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow();
      expect(readAssets).not.toHaveBeenCalled();
    } finally {
      readState.mockRestore();
    }
    expect(h.service.images(h.alice, h.id, h.aliceClient, state.id).images).toHaveLength(3);
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test.each(['hidden', 'plain', 'display'] as const)(
  '%s active function cannot borrow IMAGE authority from a different granted screen',
  async (mode) => {
    const h = await fixture(mode);
    try {
      const state = await h.start();
      expect(state.status, state.error).toBe('waiting');
      const read = vi.spyOn(h.store, 'runtimeImageAssets');
      expect(() => h.service.images(h.alice, h.id, h.aliceClient, state.id)).toThrow();
      expect(() =>
        h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'one.png'),
      ).toThrow();
      expect(() =>
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, 'A'.repeat(43)),
      ).toThrow();
      expect(read).not.toHaveBeenCalled();
      await h.store.cancelExecution(h.id, state.id, h.aliceClient);
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  },
  30000,
);

test('short configured secrets never remove IMAGE identifiers; an unsafe byte scan fails explicitly, not as a partial list', async () => {
  const h = await fixture('input', 'images', 'a');
  try {
    h.store.putAsset(h.id, h.store.assets(h.id).revision, image('images/a.png'));
    const state = await h.start();
    expect(state.status, state.error).toBe('waiting');
    const gallery = h.service.images(h.alice, h.id, h.aliceClient, state.id).images;
    const item = gallery.find((candidate) => candidate.name === 'a.png');
    expect(item).toBeDefined();
    expect(h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'a.png')).toEqual({
      preview: item!.preview,
    });
    expect(
      Buffer.from(
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, tokenOf(item!.preview)).base64,
        'base64',
      ),
    ).toEqual(assetImageFixture);
    const original = h.store.runtimeImageAssets.bind(h.store);
    const spy = vi.spyOn(h.store, 'runtimeImageAssets').mockImplementation((...args) =>
      original(...args).map((candidate) =>
        candidate.name === 'one.png'
          ? {
              ...candidate,
              asset: {
                ...candidate.asset,
                base64: Buffer.concat([assetImageFixture, Buffer.from('a')]).toString('base64'),
              },
            }
          : candidate,
      ),
    );
    try {
      for (const request of [
        () => h.service.images(h.alice, h.id, h.aliceClient, state.id),
        () => h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'a.png'),
        () => h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, tokenOf(item!.preview)),
      ]) {
        try {
          request();
          throw new Error('unsafe bytes must fail');
        } catch (error) {
          expect(error).toMatchObject({ status: 409, message: '画像を安全に表示できません。' });
          const message = (error as Error).message;
          expect(message).not.toContain('a');
          expect(message).not.toContain('one.png');
          expect(message).not.toContain(assetImageFixture.toString('base64'));
        }
      }
    } finally {
      spy.mockRestore();
    }
    expect(h.service.images(h.alice, h.id, h.aliceClient, state.id).images).toEqual(gallery);
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('legacy stored IMAGE folder names resolve while unrelated category names remain private', async () => {
  const h = await fixture('input', '<CURRENT>\\aux\\files');
  try {
    const db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
    try {
      db.prepare(
        'INSERT INTO xtea_assets(path,name,kind,mime,metadata,bytes) VALUES(?,?,?,?,?,?)',
      ).run('aux/files/photo.png', 'photo.png', 'image', 'image/png', '{}', assetImageFixture);
    } finally {
      db.close();
    }
    const state = await h.start();
    expect(state.status, state.error).toBe('waiting');
    const gallery = h.service.images(h.alice, h.id, h.aliceClient, state.id).images;
    const photo = gallery.find((item) => item.name === 'photo.png')!;
    expect(photo).toBeTruthy();
    expect(h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, '.\\photo.png')).toEqual({
      preview: photo.preview,
    });
    expect(
      Buffer.from(
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, tokenOf(photo.preview)).base64,
        'base64',
      ),
    ).toEqual(assetImageFixture);
    expect(JSON.stringify(gallery)).not.toContain('private.xeaf');
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('legacy case-ambiguous names cannot hide a non-image collision from the resolver', async () => {
  const h = await fixture('input');
  try {
    const db = new DatabaseSync(join(h.root, h.id, 'data.sqlite3'));
    try {
      db.prepare(
        'INSERT INTO xtea_assets(path,name,kind,mime,metadata,bytes) VALUES(?,?,?,?,?,?)',
      ).run(
        'images/ONE.png',
        'private-attachment-name',
        'attachment',
        'application/octet-stream',
        '{}',
        Buffer.from('private'),
      );
    } finally {
      db.close();
    }
    const state = await h.start();
    expect(state.status, state.error).toBe('waiting');
    const gallery = h.service.images(h.alice, h.id, h.aliceClient, state.id).images;
    expect(gallery.map((item) => item.name)).not.toContain('one.png');
    expect(() =>
      h.service.resolveImage(h.alice, h.id, h.aliceClient, state.id, 'one.png'),
    ).toThrow();
    expect(JSON.stringify(gallery)).not.toContain('ONE.png');
    expect(JSON.stringify(gallery)).not.toContain('private-attachment-name');
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('preview handles do not authorize a replacement or an asset changed to a non-image category', async () => {
  const h = await fixture('input');
  try {
    const state = await h.start();
    expect(state.status, state.error).toBe('waiting');
    const original = h.service
      .images(h.alice, h.id, h.aliceClient, state.id)
      .images.find((item) => item.name === 'one.png')!;
    const token = tokenOf(original.preview);
    const read = h.store.runtimeImageAssets.bind(h.store);
    const spy = vi.spyOn(h.store, 'runtimeImageAssets');
    try {
      spy.mockImplementation((...args) =>
        read(...args).map((item) =>
          item.name !== 'one.png'
            ? item
            : {
                ...item,
                asset: { ...item.asset, kind: 'attachment' },
              },
        ),
      );
      expect(
        h.service.images(h.alice, h.id, h.aliceClient, state.id).images.map((item) => item.name),
      ).not.toContain('one.png');
      expect(() => h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, token)).toThrow();
      spy.mockImplementation((...args) =>
        read(...args).map((item) =>
          item.name !== 'one.png'
            ? item
            : {
                ...item,
                asset: {
                  ...item.asset,
                  base64: Buffer.concat([assetImageFixture, Buffer.from('changed')]).toString(
                    'base64',
                  ),
                },
              },
        ),
      );
      expect(() => h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, token)).toThrow();
      const replacement = h.service
        .images(h.alice, h.id, h.aliceClient, state.id)
        .images.find((item) => item.name === 'one.png')!;
      expect(replacement.preview).not.toBe(original.preview);
      expect(
        h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, tokenOf(replacement.preview))
          .kind,
      ).toBe('image');
    } finally {
      spy.mockRestore();
    }
    await h.store.cancelExecution(h.id, state.id, h.aliceClient);
  } finally {
    await h.store.closeExecutions();
    rmSync(h.root, { recursive: true, force: true });
  }
}, 30000);

test('grant revocation during image-category read rechecks before returning names or bytes', async () => {
  for (const operation of ['list', 'preview'] as const) {
    const h = await fixture('input');
    try {
      const state = await h.start();
      expect(state.status, state.error).toBe('waiting');
      const token = tokenOf(
        h.service.images(h.alice, h.id, h.aliceClient, state.id).images[0]!.preview,
      );
      const read = h.store.runtimeImageAssets.bind(h.store);
      const spy = vi.spyOn(h.store, 'runtimeImageAssets').mockImplementation((...args) => {
        const result = read(...args);
        h.users.edit(h.id, profile('alice', ''), 1);
        return result;
      });
      try {
        expect(() =>
          operation === 'list'
            ? h.service.images(h.alice, h.id, h.aliceClient, state.id)
            : h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, token),
        ).toThrow();
      } finally {
        spy.mockRestore();
      }
      expect(() => h.service.imageFile(h.alice, h.id, h.aliceClient, state.id, token)).toThrow();
    } finally {
      await h.store.closeExecutions();
      rmSync(h.root, { recursive: true, force: true });
    }
  }
}, 30000);

test('owner HTTP scoped image previews require the actual frame while owner asset inventory is unchanged', async () => {
  const root = scratch();
  const store = new ProjectStore(root);
  const f = definition('input');
  const id = store.create({ name: 'Owner scope' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const asset of [image('images/one.png'), ...privateFiles])
      store.putAsset(id, store.assets(id).revision, asset);
    // An old migrated image category may contain SVG despite today's raster-only writer.
    const db = new DatabaseSync(join(root, id, 'data.sqlite3'));
    try {
      db.prepare(
        'INSERT INTO xtea_assets(path,name,kind,mime,metadata,bytes) VALUES(?,?,?,?,?,?)',
      ).run(
        'images/vector.svg',
        'vector.svg',
        'image',
        'image/svg+xml',
        '{}',
        Buffer.from('<svg onload="alert(1)"></svg>'),
      );
    } finally {
      db.close();
    }
    await setupOwner(root, 'owner', 'owner password');
    const app = createApp(store, [origin]);
    const first = await loginOwner(app, 'owner', 'owner password');
    const second = await loginOwner(app, 'owner', 'owner password');
    const runtime = 'xtea-runtime=' + randomUUID(),
      tab = randomUUID();
    const headers = {
      origin,
      cookie: first.cookie + '; ' + runtime,
      'x-xtea-tab': tab,
      'content-type': 'application/json',
    };
    const base = `/api/projects/${id}/execute`;
    expect(
      (await app.request(origin + base + '/presentation/images?run=' + randomUUID(), { headers }))
        .status,
    ).toBe(404);
    const started = await app.request(origin + base + '/' + f.fn.id + '/start', {
      method: 'POST',
      headers,
      body: JSON.stringify({ requestId: randomUUID(), definitionRevision: 1, parameters: {} }),
    });
    expect(started.status).toBe(200);
    const state = await started.json();
    expect(state.status, state.error).toBe('waiting');
    const response = await app.request(origin + base + '/presentation/images?run=' + state.id, {
      headers,
    });
    expect(response.status).toBe(200);
    const gallery = (await response.json()).images as { name: string; preview: string }[];
    expect(gallery.map((item) => item.name)).toEqual(['one.png', 'vector.svg']);
    expect(gallery.every((item) => Object.keys(item).sort().join(',') === 'name,preview')).toBe(
      true,
    );
    const vector = await app.request(origin + gallery[1]!.preview, { headers });
    expect(vector.status).toBe(200);
    expect(vector.headers.get('content-type')).toBe('application/octet-stream');
    expect(vector.headers.get('content-security-policy')).toContain('sandbox');
    expect(vector.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await vector.text()).toBe('<svg onload="alert(1)"></svg>');
    const resolved = await app.request(
      origin +
        base +
        '/presentation/images/resolve?run=' +
        state.id +
        '&reference=' +
        encodeURIComponent('<CURRENT>/images/one.png'),
      { headers },
    );
    expect(resolved.status).toBe(200);
    expect(await resolved.json()).toEqual({ preview: gallery[0]!.preview });
    const blocked = await app.request(
      origin +
        base +
        '/presentation/images/resolve?run=' +
        state.id +
        '&reference=' +
        encodeURIComponent('<CURRENT>/docs/private.xeaf'),
      { headers },
    );
    expect(blocked.status).toBe(404);
    const preview = await app.request(origin + gallery[0]!.preview, { headers });
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toBe('image/png');
    expect(preview.headers.get('content-security-policy')).toContain('sandbox');
    expect(preview.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await preview.arrayBuffer())).toEqual(assetImageFixture);
    for (const foreign of [
      { ...headers, 'x-xtea-tab': randomUUID() },
      { ...headers, cookie: second.cookie + '; ' + runtime },
    ]) {
      expect(
        (
          await app.request(origin + base + '/presentation/images?run=' + state.id, {
            headers: foreign,
          })
        ).status,
      ).toBe(404);
      expect((await app.request(origin + gallery[0]!.preview, { headers: foreign })).status).toBe(
        404,
      );
    }
    const inventory = await (
      await app.request(origin + `/api/projects/${id}/assets`, { headers })
    ).json();
    expect(inventory.assets.map((asset: { path: string }) => asset.path)).toContain(
      'docs/private.xeaf',
    );
    const original = await app.request(
      origin + `/api/projects/${id}/assets/download?path=docs%2Fprivate.xeaf`,
      { headers },
    );
    expect(await original.text()).toBe('<System>private-definition</System>');
    expect(
      (
        await app.request(origin + base + '/runs/' + state.id, {
          method: 'DELETE',
          headers,
          body: '{}',
        })
      ).status,
    ).toBe(200);
    expect((await app.request(origin + gallery[0]!.preview, { headers })).status).toBe(404);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

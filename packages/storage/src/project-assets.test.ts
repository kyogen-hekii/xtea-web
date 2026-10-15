import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { newDocument, type ProjectAsset } from '@xtea/model';
import { ProjectStore } from './index';
import { assetFontFixture } from '../../../tests/fixtures/project-assets';
import { validateAsset, validateAssets } from './project-assets';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-assets-'));
export const fixtures: ProjectAsset[] = [
  {
    path: 'images/pixel.png',
    name: 'pixel.png',
    kind: 'image',
    mime: 'image/png',
    metadata: { Native: { Unknown: ['保持', 42, null] } },
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
  },
  {
    path: 'fonts/body.ttf',
    name: 'body.ttf',
    kind: 'font',
    mime: 'font/ttf',
    metadata: { PDFEncoding: 'Identity-H', PDFFontName: 'fonts/body.ttf' },
    base64: assetFontFixture.toString('base64'),
  },
  {
    path: 'files/添付.bin',
    name: '添付.bin',
    kind: 'attachment',
    mime: 'application/octet-stream',
    metadata: { Future: 'native-reference' },
    base64: Buffer.from([0, 255, 1, 128, 13, 10]).toString('base64'),
  },
];

test('portable definitions/assets retain identities, metadata and exact bytes across new project and restart', () => {
  const directory = root();
  let store = new ProjectStore(directory);
  const id = store.create({ name: 'assets' }).id;
  const doc = newDocument('runtime', 'R', 'Runtime');
  doc.attributes.ImageFileFolder = '<CURRENT>\\images';
  doc.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      {
        id: 'font',
        attributes: {
          ID: 'Body',
          FontName: 'Body',
          PDFFontName: 'fonts/body.ttf',
          PDFEncoding: 'Identity-H',
          Future: 'retain',
        },
      },
    ],
  };
  doc.attributes.Future = '&Image(pixel.png;0;0;1;1)';
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  for (const asset of fixtures) store.putAsset(id, store.assets(id).revision, asset);
  const bundle = store.exportAssets(id);
  const target = store.create({ name: 'Other' }).id;
  store.importAssets(target, 0, 0, bundle);
  store = new ProjectStore(directory);
  expect(store.exportAssets(target)).toEqual(bundle);
  expect(store.assets(target).diagnostics.some((entry) => entry.status === 'unsupported')).toBe(
    true,
  );
  for (const asset of fixtures) expect(store.projectAsset(target, asset.path)).toEqual(asset);
  expect(store.resolveProjectAsset(target, 'pixel.png', '<CURRENT>\\images')).toEqual({
    status: 'resolved',
    path: 'images/pixel.png',
  });
  expect(store.resolveProjectAsset(target, 'missing.png').status).toBe('missing');
});
test('stale writes/deletes/imports and invalid bundles do not modify definition or files', () => {
  const store = new ProjectStore(root());
  const id = store.create({ name: 'A' }).id;
  store.putAsset(id, 0, fixtures[0]!);
  const bundle = store.exportAssets(id);
  expect(() => store.putAsset(id, 0, fixtures[1]!)).toThrow(/再読込/);
  expect(() => store.removeAsset(id, 0, fixtures[0]!.path)).toThrow(/再読込/);
  expect(() => store.importAssets(id, 0, 0, bundle)).toThrow(/再読込/);
  expect(store.application(id).revision).toBe(0);
  expect(() =>
    store.importAssets(id, 1, 0, {
      ...bundle,
      assets: [...bundle.assets, { ...fixtures[0]!, path: 'images/PIXEL.png' }],
    }),
  ).toThrow(/曖昧/);
  expect(store.exportAssets(id)).toEqual(bundle);
  store.saveApplication(id, 0, bundle.definition);
  expect(() => store.importAssets(id, 1, 0, bundle)).toThrow(/別の画面/);
  expect(store.assets(id).revision).toBe(1);
  expect(() => store.putAsset(id, 1, { ...fixtures[0]!, base64: 'bad' })).toThrow();
  expect(() =>
    store.putAsset(id, 1, { ...fixtures[0]!, base64: Buffer.from('not png').toString('base64') }),
  ).toThrow(/署名/);
  expect(() => store.putAsset(id, 1, { ...fixtures[1]!, mime: 'font/unknown' })).toThrow(
    /旧フォント/,
  );
  expect(() =>
    store.putAsset(id, 1, { ...fixtures[2]!, metadata: { large: 'x'.repeat(65537) } }),
  ).toThrow(/64KB/);
});
test('explicit per-file, total, count and type limits; arbitrary attachments stay inert', () => {
  const attachment = fixtures[2]!;
  const eightMB = Buffer.alloc(8 * 1024 * 1024, 127).toString('base64');
  expect(validateAsset({ ...attachment, base64: eightMB }).bytes.length).toBe(8 * 1024 * 1024);
  expect(() => validateAsset({ ...attachment, base64: eightMB + 'AAAA' })).toThrow();
  expect(() =>
    validateAssets(
      Array.from({ length: 5 }, (_, i) => ({ ...attachment, path: `file${i}`, base64: eightMB })),
    ),
  ).toThrow(/32MB/);
  expect(() =>
    validateAssets(Array.from({ length: 101 }, (_, i) => ({ ...attachment, path: `file${i}` }))),
  ).toThrow(/100/);
  expect(() => validateAsset({ ...attachment, name: '../escape' })).toThrow(/名前/);
  expect(() => validateAsset({ ...attachment, metadata: { invalid: Number.NaN } })).toThrow(/JSON/);
  expect(() => validateAsset({ ...attachment, metadata: { invalid: undefined } })).toThrow(/JSON/);
  for (const [mime, bytes] of [
    ['font/otf', Buffer.from('OTTO')],
    ['font/woff', Buffer.from('wOFF')],
    ['font/woff2', Buffer.from('wOF2')],
    ['font/collection', Buffer.from('ttcf')],
  ] as const) {
    expect(
      validateAsset({ ...attachment, mime, kind: 'font', base64: bytes.toString('base64') }).asset
        .mime,
    ).toBe(mime);
  }
});

test('versioned additive migration retains legacy content and does not destroy old rows', () => {
  const directory = root(),
    store = new ProjectStore(directory);
  const id = store.create({ name: 'old' }).id;
  const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
  db.exec(
    'CREATE TABLE xtea_content (path TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes BLOB NOT NULL) STRICT',
  );
  db.prepare('INSERT INTO xtea_content VALUES(?,?,?)').run(
    'old.html',
    'text/html',
    Buffer.from('<b>old</b>'),
  );
  db.close();
  expect(store.getContent(id, 'old.html').base64).toBe(
    Buffer.from('<b>old</b>').toString('base64'),
  );
  expect(store.assets(id).assets[0]!.metadata).toEqual({ migration: 'xtea_content-v1' });
  store.putContent(id, 'old.html', 'text/html', Buffer.from('<b>new</b>').toString('base64'));
  expect(store.projectAsset(id, 'old.html').base64).toBe(
    Buffer.from('<b>new</b>').toString('base64'),
  );
  const reopened = new DatabaseSync(join(directory, id, 'data.sqlite3'));
  expect(
    Buffer.from(
      reopened.prepare('SELECT bytes FROM xtea_content').get()!.bytes as Uint8Array,
    ).toString(),
  ).toBe('<b>old</b>');
  expect(reopened.prepare('SELECT version FROM xtea_asset_state').get()!.version).toBe(1);
  reopened.close();
});

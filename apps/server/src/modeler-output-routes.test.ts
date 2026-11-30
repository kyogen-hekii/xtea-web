import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import sharp from 'sharp';
import {
  applicationFromLegacy,
  exportNativeDefinitionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import {
  designOutputLabels,
  ioDescription,
  ioImageKeys,
  ioImagePaths,
  procedureIOs,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { readXlsxEntries } from '../../../tests/fixtures/read-xlsx';

const xml = `<System Name="Design" Descriptions="@NOTE@ system">
  <Role ID="ops" SortKey="010" Name="Operations"/>
  <Task ID="Work" RoleID="ops" Name="=work" Event="Start" Descriptions="Before#EOL#After"/>
  <Task ID="Other" Name="Other work"/>
  <Table ID="T" Name="Inventory"><TableField ID="F" Alias="qty" Name="Quantity" Descriptions="@NOTE@ count"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="F"/></TableKey></Table>
  <Table ID="U" Name="Other"><TableField ID="X" Name="Do not export"/></Table>
  <Function ID="A" Name="Inputs" SortKey="040">
    <IOPanel ID="P" Name="First" SortKey="0010" FormID="entry" ImageText="Mock" Descriptions="Business#EOL#@@TECHNICAL NOTES#EOL#Technical"/>
    <IOTable ID="R" TableID="T" OpR="+" Position="Header" Descriptions="Reads quantity"/>
    <IOWebPage ID="WEB" Name="Attached page" SortKey="0040" FileName="help.html"/>
    <IOWebPage ID="MISS" Name="No capture" SortKey="0050" FileName="not-rendered.html"/>
  </Function>
  <Function ID="B" Name="Report" SortKey="050"><IOSpool ID="S" SortKey="0010" ImageText="First line#EOL#Last line" Size="20,4"><IOSpoolStyle Value="0,5,FG,RED"/><IOSpoolStyle Value="0,5,BG,YELLOW"/><IOSpoolStyle Value="0,5,UL"/></IOSpool></Function>
</System>`;
function document() {
  const { bundle, sources } = importLegacyFiles({
    name: 'Draft',
    files: [{ name: 'draft.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}

test('native FormID and technical boundaries are preserved, using distinct desktop workbook naming', () => {
  const doc = document();
  const panel = procedureIOs(doc, 0).find((e) => e.kind === 'IOPanel')!;
  const keys = ioImageKeys(doc.functions[0]!, panel)!;
  expect(keys.formId).toBe('entry');
  if (panel.kind !== 'IOPanel') throw new Error('fixture expects panel');
  delete panel.attributes.FormID; // simulate a pre-canvas stored projection with immutable XML
  delete panel.ioCanvasVersion;
  const hydrated = procedureIOs(doc, 0).find((e) => e.id === panel.id)!;
  expect(ioImageKeys(doc.functions[0]!, hydrated)?.formId).toBe('entry');
  expect(exportNativeDefinitionsXml(doc)).toContain('FormID="entry"');
  expect(ioImagePaths(keys, '<CURRENT>\\pictures').slice(0, 3)).toEqual([
    'pictures/040_entry.png',
    'pictures/040_entry.gif',
    'pictures/040_entry.jpg',
  ]);
  expect(ioImagePaths(keys, '', 'workbook').slice(0, 3)).toEqual([
    '040_0010.png',
    '040_0010.PNG',
    '040_0010.jpg',
  ]);
  expect(ioImagePaths({ ...keys, formId: '' }, '')[0]).toBe('040_0010.png');
  expect(ioDescription(panel.attributes.Descriptions!)).toEqual({
    description: 'Business\n',
    technical: '\nTechnical',
  });
  expect(ioDescription('one#EOL#two')).toEqual({ description: 'one\ntwo', technical: undefined });
});

test('owner design output uses the unsaved canonical definition and the requested project assets only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-modeler-output-'));
  try {
    const store = new ProjectStore(root);
    const a = store.create({ name: 'A' }).id,
      b = store.create({ name: 'B' }).id;
    const app = ownerApp(store, ['http://localhost']);
    const doc = document();
    const saved = store.application(a).revision;
    const pixel = (
      await sharp({ create: { width: 1, height: 1, channels: 3, background: 'white' } })
        .png()
        .toBuffer()
    ).toString('base64');
    const post = (id: string, endpoint: string, body: unknown) =>
      app.request(`/api/projects/${id}/modeler/${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const attach = (path: string, revision: number, mime = 'image/png', base64 = pixel) =>
      store.putAsset(a, revision, {
        path,
        name: path.split('/').at(-1)!,
        kind: 'image',
        mime,
        base64,
        metadata: {},
      });
    attach('040_entry.png', 0);
    attach('040_0010.png', 1);
    const keys = { functionSortKey: '040', ioSortKey: '0010', formId: 'entry', folder: '' };
    expect(await (await post(a, 'io-image', keys)).json()).toMatchObject({
      path: '040_entry.png',
      base64: pixel,
    });
    expect(await (await post(b, 'io-image', keys)).json()).toBeNull();
    attach('pictures/040_entry.PNG', 2);
    const folderLookup = { ...keys, folder: '<CURRENT>\\pictures' };
    expect(await (await post(a, 'io-image', folderLookup)).json()).toMatchObject({
      path: 'pictures/040_entry.PNG',
    });
    const gif = (await sharp(Buffer.from(pixel, 'base64')).gif().toBuffer()).toString('base64');
    attach('pictures/040_entry.gif', 3, 'image/gif', gif);
    expect(await (await post(a, 'io-image', folderLookup)).json()).toMatchObject({
      path: 'pictures/040_entry.gif',
    });
    expect(await (await post(a, 'io-image', { ...keys, formId: 'not-present' })).json()).toBeNull();
    expect((await post(a, 'io-image', { ...keys, folder: '../' })).status).toBe(422);
    expect((await post(a, 'io-image', { ...keys, folder: 'C:\\Pictures' })).status).toBe(422);
    const webCapture = await sharp({
      create: { width: 1, height: 1, channels: 3, background: 'cyan' },
    })
      .png()
      .toBuffer();
    attach('040_0040.png', 4, 'image/png', webCapture.toString('base64'));
    const output = (kind: string, format: string, index?: number) =>
      post(a, 'design-output', {
        document: doc,
        kind,
        format,
        folder: '',
        ...(index !== undefined && { index }),
      });
    for (const kind of Object.keys(designOutputLabels)) {
      const isDesign = kind.endsWith('-design');
      const csv = await output(kind, 'csv', isDesign ? 0 : undefined);
      expect(csv.status, kind + ' CSV').toBe(200);
      expect(csv.headers.get('Content-Disposition')).toContain('attachment');
      const text = await csv.text();
      if (kind === 'tasks') expect(text).toContain(`"'=work"`);
      if (kind === 'notes') expect(text).toContain('@NOTE@ count');
      if (kind === 'function-design') expect(text).toContain('040_0010.png');
      const xlsx = await output(kind, 'xlsx');
      expect(xlsx.status, `${kind} Excel: ${xlsx.ok ? '' : await xlsx.clone().text()}`).toBe(200);
      const parts = readXlsxEntries(Buffer.from(await xlsx.arrayBuffer()));
      if (kind === 'table-design') {
        const sheet = parts['xl/worksheets/sheet1.xml']!.toString();
        expect(sheet).toContain('フィールド一覧');
        expect(sheet).toContain('qty / Quantity');
        expect(sheet).toContain('<mergeCell ref="B9:C9"/>');
        expect(sheet).toContain('キー定義 (1/1)');
        expect(sheet).toContain('Reads quantity');
        expect(sheet).toContain('orientation="landscape"');
        expect(parts['xl/styles.xml']!.toString()).toContain('fillId="3"');
      }
      if (kind === 'function-design') {
        expect(parts['xl/media/image1.png']).toEqual(Buffer.from(pixel, 'base64'));
        expect(parts['xl/worksheets/sheet1.xml']?.toString()).toContain('Technical');
        expect(parts['xl/worksheets/sheet2.xml']?.toString()).toContain('Last line');
        expect(parts['xl/media/image2.png']?.equals(webCapture)).toBe(true);
        expect(parts['xl/worksheets/sheet1.xml']?.toString()).toContain('HTMLは画像化しません');
        const art = await sharp(parts['xl/media/image3.png']!).stats();
        expect(art.channels[2]?.min).toBe(0); // colored canvas, not an unstyled text fallback
      }
    }
    expect((await output('function-design', 'csv')).status).toBe(422);
    const functionCsv = await (await output('function-io', 'csv', 0)).text();
    expect(functionCsv).toContain('Reads quantity');
    expect(functionCsv).toContain('Technical');
    expect(functionCsv).not.toContain('IOSpool');
    expect((await output('function-io', 'csv', 99)).status).toBe(422);
    const grid = {
      document: doc,
      kind: 'fields',
      listLayout: 'native',
      format: 'csv',
      folder: '',
      index: 0,
    };
    const scoped = await post(a, 'design-output', grid);
    expect(scoped.status).toBe(200);
    const text = await scoped.text();
    expect(text).toContain('Quantity');
    expect(text).not.toContain('Do not export');
    expect((await post(a, 'design-output', { ...grid, index: 2 })).status).toBe(422);
    const keyList = await post(a, 'design-output', { ...grid, kind: 'keys' });
    expect(keyList.status).toBe(200);
    expect(await keyList.text()).toContain('昇順・降順');
    expect((await post(a, 'design-output', { ...grid, kind: 'keys', index: 2 })).status).toBe(422);
    const usage = await post(a, 'design-output', { ...grid, kind: 'table-uses' });
    expect(usage.status).toBe(200);
    expect(await usage.text()).toContain('"Inputs","R"');
    expect(
      await (await post(a, 'design-output', { ...grid, kind: 'table-uses', index: 1 })).text(),
    ).not.toContain('Inputs');
    expect((await post(a, 'design-output', { ...grid, listLayout: 'extended' })).status).toBe(422);
    const { index: _index, ...gridRequest } = grid;
    const byRole = { ...gridRequest, kind: 'tasks', roleId: 'ops' };
    const tasks = await post(a, 'design-output', byRole);
    expect(tasks.status).toBe(200);
    const taskText = await tasks.text();
    expect(taskText).toContain('=work');
    expect(taskText).not.toContain('Other work');
    expect((await post(a, 'design-output', { ...byRole, roleId: 'missing' })).status).toBe(422);
    const request932 = {
      document: doc,
      kind: 'notes',
      format: 'csv',
      folder: '',
      encoding: 'cp932',
    };
    const cp932 = await post(a, 'design-output', request932);
    expect(cp932.status).toBe(200);
    expect(cp932.headers.get('Content-Type')).toBe('text/csv; charset=Windows-31J');
    const bytes = new Uint8Array(await cp932.arrayBuffer());
    expect(Array.from(bytes.slice(0, 6))).toEqual([0x22, 0x8e, 0xed, 0x97, 0xde, 0x22]); // "種類"
    const decoded = new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
    expect(decoded).toContain('"注釈を含む説明"');
    expect(decoded).toContain('@NOTE@ count');
    expect(await (await output('notes', 'csv')).text()).toBe(decoded);
    const oldList = await post(a, 'design-output', { ...request932, listLayout: 'native' });
    expect(oldList.status).toBe(200);
    const nativeCSV = new TextDecoder('shift_jis', { fatal: true }).decode(
      await oldList.arrayBuffer(),
    );
    expect(nativeCSV).toMatch(/^"№","定義タイプ","名称"\r\n/);
    expect(nativeCSV).toContain('"システム記述","Design"');
    expect(nativeCSV).not.toContain('@NOTE@');
    expect(
      (
        await post(a, 'design-output', {
          ...request932,
          kind: 'function-design',
          listLayout: 'native',
          index: 0,
        })
      ).status,
    ).toBe(422);
    const unsupported = await post(a, 'design-output', {
      ...request932,
      document: { ...doc, system: { ...doc.system!, description: '@NOTE@ 🐱' } },
    });
    expect(unsupported.status).toBe(422);
    expect(unsupported.headers.get('Content-Disposition')).toBeNull();
    expect(await unsupported.json()).toMatchObject({ error: expect.stringContaining('CP932') });
    expect((await post(a, 'design-output', { ...request932, format: 'xlsx' })).status).toBe(422);
    expect(store.application(a).revision).toBe(saved);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

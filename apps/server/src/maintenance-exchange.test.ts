import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newField } from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { executionFixture } from '../../../tests/fixtures/execution';
import {
  readMaintenanceTSV,
  decodeExchange,
  encodeExchange,
} from '../../../packages/storage/src/exchange-text';
import { openExchangeWorkbook } from '../../../packages/storage/src/exchange-xlsx';

test('Editor exchange uses applied model types and rolls back earlier updates on invalid rows or cancellation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtea-maintenance-'));
  const store = new ProjectStore(dir);
  try {
    const f = executionFixture('Data');
    f.table.fields.push(
      { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 24, scale: 3, nullable: true },
      { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: true },
    );
    const make = (name: string) => {
      const id = store.create({ name }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      return id;
    };
    const id = make('Source'),
      other = make('Destination');
    const app = ownerApp(store);
    const options = {
      document: f.document.id,
      table: f.table.id,
      format: 'tsv' as const,
      charset: 'Shift_JIS',
    };
    const endpoint = (id: string) => `/api/projects/${id}/maintenance/exchange`;
    const query = (id: string, format: 'tsv' | 'xlsx' = 'tsv') =>
      app.request(endpoint(id) + '?' + new URLSearchParams({ ...options, format }));
    const post = (id: string, data: Uint8Array, format: 'tsv' | 'xlsx' = 'tsv', confirmed = true) =>
      app.request(endpoint(id), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...options,
          format,
          confirmed,
          base64: Buffer.from(data).toString('base64'),
        }),
      });
    const tsv = (s: string) => encodeExchange(s, 'Shift_JIS');
    const initial = tsv(
      'No\t番号\t数量\t説明\t金額\t日付\tUPDCOUNTER\r\n1\t1\t1,200\t"第\t一\r\n行"\t123456789012345678901.002\t2024/02/29\t999\r\n2\t2\t0\t""\t\\N\t\\N\t999\r\n3\t3\t1\t"\\N"\t0.001\t\\N\t999\r\n4\t4\t1\t\\N\t0.001\t\\N\t999',
    );
    expect(
      (
        await app.rawRequest(endpoint(id) + '?' + new URLSearchParams(options), {
          headers: { origin: 'http://localhost' },
        })
      ).ok,
    ).toBe(false);
    expect((await post(id, initial, 'tsv', false)).status).toBe(422);
    expect(
      readMaintenanceTSV(decodeExchange(store.exportMaintenance(id, options), 'Shift_JIS')),
    ).toHaveLength(1);
    const imported = await post(id, initial);
    expect(imported.status, await imported.clone().text()).toBe(200);
    expect(await imported.json()).toEqual({ rows: 4, changed: 4 });
    const response = await query(id);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    const exported = new Uint8Array(await response.arrayBuffer());
    const rows = readMaintenanceTSV(decodeExchange(exported, 'Shift_JIS'));
    expect(rows).toEqual([
      ['ID', 'COUNT', 'NOTE', 'AMOUNT', 'DAY'],
      ['1', '1200', '第\t一\r\n行', '123456789012345678901.002', '2024-02-29'],
      ['2', '0', '', null, null],
      ['3', '1', '\\N', '0.001', null],
      ['4', '1', null, '0.001', null],
    ]);
    const x = await query(id, 'xlsx');
    expect(x.status).toBe(200);
    const workbook = new Uint8Array(await x.arrayBuffer());
    const book = openExchangeWorkbook(workbook);
    expect(book.get(0, 1, 4)).toBe('2024/02/29');
    expect(book.get(0, 1, 3)).toBe('123456789012345678901.002');
    expect((await post(other, workbook, 'xlsx')).status).toBe(200);
    expect(store.exportMaintenance(other, options)).toEqual(Buffer.from(exported));
    const filtered = await app.request(endpoint(id).replace(/exchange$/, 'export-list'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...options,
        definitionRevision: 1,
        headings: 'name',
        order: [],
        filter: [],
        whereText: 'ID < 4',
        orderText: 'ID DESC',
      }),
    });
    expect(filtered.status, await filtered.clone().text()).toBe(200);
    const sorted = readMaintenanceTSV(
      decodeExchange(new Uint8Array(await filtered.arrayBuffer()), 'Shift_JIS'),
    );
    expect(sorted.map((r) => r[0])).toEqual(['番号', '3', '2', '1']);
    const projectColumns = (fields: string[]) =>
      app.request(endpoint(id).replace(/exchange$/, 'export-list'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...options,
          charset: 'EUC-JP',
          dialect: 'raw',
          definitionRevision: 1,
          headings: 'name',
          fields,
          order: [],
          filter: [],
          whereText: 'ID < 3',
          orderText: 'ID DESC',
        }),
      });
    const projected = await projectColumns(['ID', 'COUNT']);
    expect(projected.status, await projected.clone().text()).toBe(200);
    expect(decodeExchange(new Uint8Array(await projected.arrayBuffer()), 'EUC-JP')).toMatch(
      /番号\t[^\r\n]+\r?\n2\t0\r?\n1\t1200/,
    );
    expect((await projectColumns(['ID', 'ID'])).status).toBe(422);
    expect((await projectColumns(['ID', 'NOTE'])).status).toBe(422);
    expect(
      await (
        await app.request(endpoint(other), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...options,
            dialect: 'raw',
            confirmed: true,
            base64: tsv('ID\tNOTE\r\n3\t"literal\r\n4\t\\N\r\n').toString('base64'),
          }),
        })
      ).json(),
    ).toEqual({ rows: 2, changed: 2 });
    const legacy = { ...options, dialect: 'raw' as const, charset: 'EUC-JP' };
    const uploadRaw = (text: string) =>
      app.request(endpoint(other), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...legacy,
          confirmed: true,
          base64: encodeExchange(text, 'EUC-JP').toString('base64'),
        }),
      });
    expect(await (await uploadRaw('ID\tNOTE\n5\t仮\n5\t確定')).json()).toEqual({
      rows: 2,
      changed: 2,
    });
    const raw = readMaintenanceTSV(
      decodeExchange(store.exportMaintenance(other, options), 'Shift_JIS'),
    );
    expect(raw.at(-1)).toEqual(['5', '0', '確定', '0.000', null]);
    expect((await uploadRaw('ID\tCOUNT\n5\t10\n6\tinvalid')).status).toBe(422);
    expect(
      readMaintenanceTSV(decodeExchange(store.exportMaintenance(other, options), 'Shift_JIS')),
    ).toEqual(raw);
    expect(raw.slice(3, 5).map((r) => r[2])).toEqual(['"literal', '\\N']);
    expect(() => store.exportMaintenance(other, { ...options, dialect: 'raw' })).toThrow('旧形式');
    const bad = [
      'ID\tNOTE\n1\tupdated\n1\tduplicate',
      'ID\tNOTE\n1\tupdated\n5\tinsert without COUNT',
      'ID\tDAY\n1\t2022-01-01\n2\t2023-02-29',
      'ID\tAMOUNT\n1\t1.001\n2\t1.0001',
      'ID\t番号\n1\t2',
      'ID\tUNKNOWN\n1\tbad',
    ];
    for (const text of bad) {
      expect((await post(id, tsv(text))).status, text).toBe(422);
      expect(store.exportMaintenance(id, options)).toEqual(Buffer.from(exported));
    }
    expect(() =>
      store.importMaintenance(id, options, tsv('ID\tNOTE\n1\tignored'), AbortSignal.abort()),
    ).toThrow('取り消し');
    expect(store.exportMaintenance(id, options)).toEqual(Buffer.from(exported));
    const partial = await post(id, tsv('ID\tNOTE\n1\tchanged'));
    expect(partial.status, await partial.clone().text()).toBe(200);
    expect(
      readMaintenanceTSV(decodeExchange(store.exportMaintenance(id, options), 'Shift_JIS'))[1],
    ).toEqual(['1', '1200', 'changed', '123456789012345678901.002', '2024-02-29']);
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
});

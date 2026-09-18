import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DataColumn, LegacyDataExport } from '@xtea/model';

export const definitionBytes = readFileSync(new URL('./department-data.xeaf', import.meta.url));
export const definitionInput = {
  name: '部門データ検証',
  files: [{ name: 'department-data.xeaf', base64: definitionBytes.toString('base64') }],
};
export const encodeData = (data: LegacyDataExport) => ({
  base64: Buffer.from(JSON.stringify(data)).toString('base64'),
});
const column = (
  name: string,
  type: DataColumn['type'],
  size: number,
  nullable = false,
): DataColumn => ({ name, type, size, scale: 0, nullable });
const counter = column('UPDCOUNTER', 'INTEGER', 10, true);
export function dataFixture(): LegacyDataExport {
  return {
    format: 'xtea-department-data',
    version: 1,
    source: {
      database: 'Apache Derby',
      databaseVersion: '10.4.2.0',
      schema: 'XEAD',
      definitionSha256: createHash('sha256').update(definitionBytes).digest('hex'),
      snapshotSha256: 'a'.repeat(64),
    },
    tables: [
      {
        name: 'AT010',
        columns: [
          column('CDBUMON', 'CHAR', 5),
          column('TXBUMON', 'CHAR', 30),
          column('NRKANRISYA', 'CHAR', 5),
          counter,
          column('TXTEKIYO', 'VARCHAR', 300, true),
        ],
        primaryKey: ['CDBUMON'],
        rows: [
          ['00001', '総務部'.padEnd(30), '00001', '1', null],
          ['00002', '営業部'.padEnd(30), '00001', '2', ''],
        ],
      },
      {
        name: 'AT011',
        columns: [
          column('CDBUMON', 'CHAR', 5),
          column('DTHAKKOUNENGETSU', 'CHAR', 6),
          column('CDJYOUIBUMON', 'CHAR', 5),
          column('DTSIKKOUNENGETSU', 'CHAR', 6),
          counter,
        ],
        primaryKey: ['CDBUMON', 'DTHAKKOUNENGETSU'],
        rows: [['00002', '202601', '00001', '999912', '0']],
      },
      {
        name: 'AT020',
        columns: [
          column('NRJYUGYOIN', 'CHAR', 5),
          column('TXKANJI', 'CHAR', 30),
          column('DTNYUSYA', 'DATE', 10),
          column('DTTAISYA', 'DATE', 10, true),
          counter,
        ],
        primaryKey: ['NRJYUGYOIN'],
        rows: [['00001', 'テスト担当'.padEnd(30), '2024-02-29', null, '0']],
      },
      {
        name: 'AT021',
        columns: [
          column('NRJYUGYOIN', 'CHAR', 5),
          column('DTSYOZOKUNENGETSU', 'CHAR', 6),
          column('CDBUMON', 'CHAR', 5),
          counter,
        ],
        primaryKey: ['NRJYUGYOIN', 'DTSYOZOKUNENGETSU'],
        rows: [['00001', '202601', '00002', '0']],
      },
    ],
  };
}

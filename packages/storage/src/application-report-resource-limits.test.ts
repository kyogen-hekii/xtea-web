import { expect, test } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { ProjectAsset } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';

let noisyAssets: Promise<ProjectAsset[]> | undefined;
function largeImages() {
  // Share three real PNGs across all byte cases. Each is below the asset/image
  // caps. Their incompressible RGB streams total 16 MiB + 14 KiB before PDF
  // overhead; no more images are needed to cross the real output limit.
  const width = 2048,
    height = 911;
  return (noisyAssets ??= Promise.all(
    Array.from({ length: 3 }, async (_, index) => ({
      path: `noise-${index}.png`,
      name: `noise-${index}.png`,
      kind: 'image' as const,
      mime: 'image/png',
      metadata: {},
      base64: (
        await sharp(randomBytes(width * height * 3), {
          raw: { width, height, channels: 3 },
        })
          .png({ compressionLevel: 0 })
          .toBuffer()
      ).toString('base64'),
    })),
  ));
}
for (const kind of ['XF290', 'XF390-modern', 'XF390-legacy'] as const)
  for (const api of ['instance', 'session'] as const)
    for (const cap of ['text', 'pages', 'bytes'] as const)
      test(`RV10 ${kind}/${api}/${cap}: real PDF limit survives guest catch and keeps only the earlier checkpoint`, async () => {
        const f = reportTransactionFixture('PdfLimit' + kind.replaceAll('-', ''), false, kind);
        const images = cap === 'bytes' ? await largeImages() : [];
        const value =
          cap === 'text'
            ? '&Text(' + 'x'.repeat(200001) + ')'
            : cap === 'pages'
              ? '&Text(' + 'x\n'.repeat(6000) + ')'
              : images.map((a) => `&Image(${a.path};0;0;12;12)`).join('');
        f.document.attributes.ImageFileFolder = '';
        f.report.phrases = [
          {
            ...f.report.phrases![0]!,
            attributes: { ...f.report.phrases![0]!.attributes, Block: 'PARAGRAPH', Value: value },
          },
        ];
        f.root.scripts = [
          reportRule(
            'root',
            'execute',
            '',
            `
          ${f.note('KEEP')}session.setAttribute('keep',true);instance.commit();
          ${f.note('PENDING')}session.setAttribute('pending',true);
          var target=instance.parmMap.get('TARGET');
          try{${api === 'instance' ? 'instance.callFunction(target);' : 'session.executeFunction(target,instance.parmMap);'}}
          catch(error){instance.returnMap.put('CAUGHT',true);try{instance.commit();}catch(again){}}
          ${f.note('AFTER')}session.setAttribute('after',true);instance.commit();
        `,
          ),
        ];
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-pdf-limit-'))),
          id = store.create({ name: cap }).id;
        try {
          store.saveApplication(id, 0, f.definition);
          store.applyApplication(id, 1, f.document.id);
          // The report reads current project assets at execution. Upload after
          // apply so setup does not repeatedly fingerprint these BLOBs or copy
          // them into a schema checkpoint, neither of which this test exercises.
          for (const [revision, asset] of images.entries()) store.putAsset(id, revision, asset);
          store.writeApplicationRecord(id, f.prefix + '_Edit', 'create', {
            definitionRevision: 1,
            values: { TENANT: '2026', KEY: 'one', TITLE: 'report' },
          });
          if (f.detailTable)
            store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
              definitionRevision: 1,
              values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'detail' },
            });
          const snapshot = () => {
            const db = openDatabase(join(store.root, id, 'data.sqlite3'));
            try {
              return {
                notes: db
                  .prepare(
                    'SELECT rtrim(CODE) AS code FROM ' +
                      q(physicalTable(db, f.document.id, f.lookup.id)) +
                      ' ORDER BY CODE',
                  )
                  .all(),
                history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
                versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
              };
            } finally {
              db.close();
            }
          };
          const before = snapshot();
          const state = await store.startExecution(
            id,
            f.root.id,
            {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters: { TARGET: f.report.id, TENANT: '2026', KEY: 'one' },
            },
            'owner',
          );
          expect(state.status, state.error).toBe('failed');
          expect(state.error).toContain(
            cap === 'text'
              ? '文字数上限'
              : cap === 'pages'
                ? 'ページ数の上限(100)'
                : '出力サイズの上限(16MB)',
          );
          expect(state.commits).toBe(1);
          expect(state.pending).toBeUndefined();
          expect(state.result).toBeUndefined();
          expect(state.outputs ?? []).toEqual([]);
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual({
            keep: 'true',
            pending: 'true',
          });
          const after = snapshot();
          expect(after.notes).toEqual([{ code: 'KEEP' }]);
          expect(after.history.slice(0, before.history.length)).toEqual(before.history);
          expect(after.history).toHaveLength(before.history.length + 1);
          expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
          expect(after.versions).toHaveLength(before.versions.length + 1);
        } finally {
          await store.closeExecutions();
        }
      }, 30000);

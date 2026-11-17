import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { newField, reportDefinition, type ProjectAsset } from '@xtea/model';
import { renderReportPdf, type ReportCellInput } from './application-report-pdf';
import { isTerminalHostError, terminalHostError } from './errors';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { reportFixture, reportRule } from '../../../tests/fixtures/report-pdf';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';

const longText = 'x'.repeat(200001);

for (const phase of ['header', 'paragraph', 'cell'] as const)
  test(`FIX/RTF merge ${phase}: absolute drawing batches drain and preserve trusted terminal identity`, async () => {
    const f = reportFixture('ComposedDrawing');
    const base = reportDefinition(f.document, f.report);
    const chain = {
      ...base.phrases[0]!,
      block: phase === 'header' ? 'HEADER' : 'PARAGRAPH',
      tokens: ['ordinary', 'terminal', 'after'].map((label) => ({
        kind: 'Image' as const,
        args: [label],
        raw: '',
      })),
    };
    const safe = { ...chain, tokens: [{ kind: 'Text' as const, args: ['safe'], raw: '' }] };
    const refusal = terminalHostError(new Error('trusted absolute drawing refusal'));
    const events: string[] = [];
    await expect(
      renderReportPdf({
        document: f.document,
        fn: f.report,
        definition: { ...base, phrases: phase === 'cell' ? [] : [chain] },
        assets: [],
        text: (token) => ({ text: token.args[0]! }),
        tables:
          phase === 'cell'
            ? [
                {
                  widths: [100],
                  headings: [{ phrase: safe, text: (token) => ({ text: token.args[0]! }) }],
                  rows: [[{ phrase: chain, text: (token) => ({ text: token.args[0]! }) }]],
                },
              ]
            : [],
        graphics: async ({ token }) => ({
          positioning: 'absolute',
          width: 1000,
          height: 1000,
          draw() {
            const label = token.args[0]!;
            events.push(label);
            if (label === 'ordinary') throw new Error('ordinary absolute drawing failure');
            if (label === 'terminal') throw refusal;
          },
        }),
      }),
    ).rejects.toBe(refusal);
    expect(events).toEqual(['ordinary', 'terminal', 'after']);
  });

for (const kind of ['XF290', 'XF390'] as const)
  test(`FIX/RTF merge ${kind}: independent whitespace and ordinary glyph failure do not hide a later actual text cap`, async () => {
    const f = reportFixture('ComposedToken');
    f.report.type = kind;
    f.report.phrases = [
      {
        id: 'mixed',
        attributes: {
          Block: 'PARAGRAPH',
          FontID: 'BODY',
          FontSize: '12',
          Value: '&Text( )&Text(ABCDEF)&Text(漢)&Text(' + longText + ')&Image(after)',
        },
      },
    ];
    const events: string[] = [];
    let failure: unknown;
    try {
      await renderReportPdf({
        document: f.document,
        fn: f.report,
        definition: reportDefinition(f.document, f.report),
        assets: [],
        text: (token) => {
          if (token.args[0] === '漢') events.push('glyph');
          if (token.args[0] === longText) events.push('cap');
          return { text: token.args[0]! };
        },
        graphics: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          events.push('after');
          return {
            positioning: 'absolute',
            width: 0,
            height: 0,
            draw() {
              events.push('unexpected draw');
            },
          };
        },
      });
    } catch (error) {
      failure = error;
    }
    expect(isTerminalHostError(failure)).toBe(true);
    expect(String(failure)).toContain('文字数上限');
    expect(events).toEqual(['glyph', 'cap', 'after']);
  });

for (const shape of ['caption-total', 'heading-total', 'sync-row', 'delayed-images'] as const)
  test(`RV11 direct ${shape}: all started parts settle and terminal identity wins`, async () => {
    const f = reportTransactionFixture('DirectDrain', false, 'XF290');
    const base = reportDefinition(f.document, f.report);
    const phrase = base.phrases[0]!;
    const cell = (value: string): ReportCellInput => ({
      phrase: { ...phrase, tokens: [{ kind: 'Text', args: [value], raw: '' }] },
      text: (token) => ({ text: token.args[0]! }),
    });
    const refusal = terminalHostError(new Error('delayed trusted resource refusal'));
    const events: string[] = [];
    const input = {
      document: f.document,
      fn: f.report,
      definition: { ...base, phrases: [] },
      assets: [],
      text: (token: { args: string[] }) => ({ text: token.args[0]! }),
    };
    if (shape === 'delayed-images') {
      const definition = {
        ...base,
        phrases: [
          cell('漢').phrase,
          ...['fatal', 'slow'].map((value) => ({
            ...phrase,
            tokens: [{ kind: 'Image', args: [value], raw: '' }],
          })),
        ],
      };
      await expect(
        renderReportPdf({
          ...input,
          definition,
          graphics: async ({ token }) => {
            await new Promise((resolve) => setTimeout(resolve, token.args[0] === 'fatal' ? 5 : 15));
            events.push(token.args[0]!);
            if (token.args[0] === 'fatal') throw refusal;
            return { width: 0, height: 0, draw() {} };
          },
        }),
      ).rejects.toBe(refusal);
      expect(events).toEqual(['fatal', 'slow']);
    } else {
      const fatal = {
        ...cell('safe'),
        text: () => {
          events.push('terminal');
          throw refusal;
        },
      };
      const ordinary = cell('漢');
      await expect(
        renderReportPdf({
          ...input,
          tables: [
            {
              widths: [100],
              caption: shape === 'caption-total' ? ordinary : undefined,
              headings: [shape === 'heading-total' ? ordinary : cell('heading')],
              rows: shape === 'sync-row' ? [[], [fatal]] : [],
              total: shape !== 'sync-row' ? [fatal] : undefined,
            },
          ],
        }),
      ).rejects.toBe(refusal);
      expect(events).toEqual(['terminal']);
    }
  });
let images: Promise<ProjectAsset[]> | undefined;
function pixelLimitImages() {
  return (images ??= Promise.all(
    [0, 1, 2].map(async (index) => ({
      path: `large-${index}.png`,
      name: `large-${index}.png`,
      kind: 'image' as const,
      mime: 'image/png',
      metadata: {},
      base64: (
        await sharp({
          create: {
            width: 4096,
            height: 3072,
            channels: 3,
            background: { r: index * 60, g: 20, b: 30 },
          },
        })
          .png()
          .toBuffer()
      ).toString('base64'),
    })),
  ));
}
for (const kind of ['XF290', 'XF390-modern', 'XF390-legacy'] as const)
  for (const api of ['instance', 'session'] as const)
    for (const shape of [
      'phrases',
      'tokens',
      'images',
      'draw-pages',
      'ordinary',
      ...(kind !== 'XF290' ? ['cells', 'rows', 'heading-rows', 'phrase-row'] : []),
      ...(kind === 'XF390-modern' ? ['tables'] : []),
    ])
      test(`RV11 ${kind}/${api}/${shape}: terminal siblings dominate ordinary errors without publishing partial output`, async () => {
        const f = reportTransactionFixture('MixedFailure' + kind.replaceAll('-', ''), false, kind);
        f.document.attributes.ImageFileFolder = '';
        const phrase = (id: string, value: string) => ({
          ...f.report.phrases![0]!,
          id,
          sourceNodeId: undefined,
          attributes: { ...f.report.phrases![0]!.attributes, Block: 'PARAGRAPH', Value: value },
        });
        f.report.phrases = [phrase('safe', '&Text(safe)')];
        const assets = shape === 'images' ? await pixelLimitImages() : [];
        if (shape === 'phrases')
          f.report.phrases = [
            phrase('glyph', '&Text(漢)'),
            phrase('cap', '&Text(' + longText + ')'),
          ];
        if (shape === 'tokens')
          f.report.phrases = [phrase('tokens', '&Text(漢)&Text(' + longText + ')')];
        if (shape === 'ordinary')
          f.report.phrases = [phrase('glyph', '&Text(漢)'), phrase('other', '&Text(safe sibling)')];
        if (shape === 'images')
          f.report.phrases = [
            phrase('glyph', '&Text(漢)'),
            ...assets.map((asset, index) =>
              phrase('image' + index, `&Image(${asset.path};0;0;12;12)`),
            ),
          ];
        if (shape === 'draw-pages')
          f.report.phrases = [
            phrase('bounds', '&Rect(-1;0;2;2)'),
            phrase('pages', '&Text(' + 'x\n'.repeat(6000) + ')'),
          ];
        const rowValues: { SEQ: string; TEXT: string; MORE: string }[] = [];
        if (f.detailTable) {
          Object.assign(
            f.detailTable.fields.find((field) => field.id === 'TEXT')!,
            { type: 'VARCHAR', size: 300000 },
          );
          f.detailTable.fields.push({ ...newField('MORE', 'More'), type: 'VARCHAR', size: 300000 });
          f.document.functions
            .find((fn) => fn.id === f.prefix + '_OutputEdit')!
            .fields.push({
              source: f.detailTable.id + '.MORE',
              caption: 'More',
              options: '',
              visible: true,
            });
          const detail = f.report.details![0]!;
          detail.columns = [
            ...detail.columns,
            {
              ...detail.columns[0]!,
              sourceNodeId: undefined,
              source: f.detailTable.id + '.MORE',
              caption: 'More',
            },
          ];
          if (shape === 'cells') rowValues.push({ SEQ: '1', TEXT: '漢', MORE: longText });
          else if (shape === 'rows')
            rowValues.push(
              { SEQ: '1', TEXT: '漢', MORE: '' },
              { SEQ: '2', TEXT: longText, MORE: '' },
            );
          else if (shape === 'heading-rows') {
            detail.columns[0]!.caption = '漢';
            rowValues.push({ SEQ: '1', TEXT: longText, MORE: '' });
          } else if (shape === 'phrase-row') {
            f.report.phrases = [phrase('glyph', '&Text(漢)')];
            rowValues.push({ SEQ: '1', TEXT: longText, MORE: '' });
          } else if (shape === 'tables') {
            const other = structuredClone(detail);
            other.id = 'second';
            other.columns = [other.columns[1]!];
            detail.columns = [detail.columns[0]!];
            f.report.details!.push(other);
            rowValues.push({ SEQ: '1', TEXT: '漢', MORE: longText });
          } else rowValues.push({ SEQ: '1', TEXT: 'detail', MORE: 'other' });
        }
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
          ${f.note('AFTER')}session.setAttribute('after',true);instance.commit();instance.returnMap.put('AFTER',true);
        `,
          ),
        ];
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-mixed-render-'))),
          id = store.create({ name: shape }).id;
        try {
          store.saveApplication(id, 0, f.definition);
          for (const [revision, asset] of assets.entries()) store.putAsset(id, revision, asset);
          store.applyApplication(id, 1, f.document.id);
          store.writeApplicationRecord(id, f.prefix + '_Edit', 'create', {
            definitionRevision: 1,
            values: { TENANT: '2026', KEY: 'one', TITLE: 'report' },
          });
          for (const values of rowValues)
            store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
              definitionRevision: 1,
              values: { ORG: '2026', OWNER: 'one', ...values },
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
          const ordinary = shape === 'ordinary';
          expect(state.status, JSON.stringify(state)).toBe(ordinary ? 'completed' : 'failed');
          if (ordinary) {
            expect(state.result).toMatchObject({
              RETURN_CODE: api === 'instance' ? '99' : '00',
              AFTER: true,
            });
            expect(state.result).not.toHaveProperty('CAUGHT');
            expect(state.errorDiagnostics?.join('\n')).toContain('PDFフォント');
          } else {
            expect(state.error).toContain(
              shape === 'images'
                ? '32Mi'
                : shape === 'draw-pages'
                  ? 'ページ数の上限(100)'
                  : '文字数上限',
            );
            expect(state.result).toBeUndefined();
            expect(state.commits).toBe(1);
          }
          expect(state.pending).toBeUndefined();
          expect(state.outputs ?? []).toEqual([]);
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual(
            ordinary
              ? { keep: 'true', pending: 'true', after: 'true' }
              : { keep: 'true', pending: 'true' },
          );
          const after = snapshot();
          expect(after.notes).toEqual(
            ordinary ? [{ code: 'AFTER' }, { code: 'KEEP' }] : [{ code: 'KEEP' }],
          );
          expect(after.history.slice(0, before.history.length)).toEqual(before.history);
          expect(after.history).toHaveLength(before.history.length + (ordinary ? 2 : 1));
          expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
          expect(after.versions).toHaveLength(before.versions.length + (ordinary ? 2 : 1));
        } finally {
          await store.closeExecutions();
        }
      });

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { ApplicationDefinition } from '@xtea/model';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import { reportGraphicsFixture, reportBarcodeCases } from '../../../tests/fixtures/report-graphics';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { reportWarningOriginFixture } from '../../../tests/fixtures/report-warning-origin';
import { ProjectStore } from './index';

function setup(
  imported: boolean,
  mode: 'normal' | 'failure' | 'cancel' | 'origin',
  reference?: string,
  f = reportGraphicsFixture(),
) {
  if (reference !== undefined) {
    f.table.fields.find((field) => field.id === 'PHOTO')!.size = 1024;
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('PHOTO','mark.png')",
      "row.setValueOf('PHOTO'," + JSON.stringify(reference) + ')',
    );
  }
  if (mode === 'normal') f.report.phrases![4]!.attributes.Value += '&Image(missing.png)';
  if (mode === 'failure')
    f.report.phrases![4]!.attributes.Value = '&Barcode(Graphics_Document.TITLE;EAN8)';
  if (mode === 'cancel')
    f.table.scripts.push(
      reportRule(
        'waiting',
        'AR',
        'AR()',
        "session.getOptionDialog().request('Wait before graphics');",
      ),
    );
  let definition: ApplicationDefinition = f.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Graphics',
      files: [
        {
          name: 'graphics.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-output-'))),
    id = store.create({ name: mode }).id;
  const assets = portableReportAssetsFixture()
    .assets.filter((asset) => asset.kind !== 'attachment')
    .map((asset) =>
      asset.kind === 'font'
        ? { ...asset, path: 'fonts/japanese.ttf', name: 'japanese.ttf' }
        : asset,
    );
  assets.forEach((asset, revision) => store.putAsset(id, revision, asset));
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
  return {
    store,
    id,
    assetsBefore: store.exportAssets(id),
    start: () => store.startExecution(id, f.root.id, input, 'owner'),
  };
}

for (const route of ['Web', 'imported'] as const)
  test.each([
    'https://r16-private-user:r16-private-password@r16-internal-host/photo.png?token=r16-query-secret#r16-fragment-secret',
    'C:\\r16-private-directory\\r16-private-image.png',
    '\\\\r16-private-server\\r16-private-share\\r16-private-image.png',
    '/r16-private-directory/r16-private-image.png',
  ])(
    `RV-R16-1111A-01 ${route} rejects secret-bearing image references without publishing them: %#`,
    async (reference) => {
      const f = setup(route === 'imported', 'normal', reference);
      const state = await f.start();
      expect(state.status, state.error).toBe('completed');
      expect(state.commits).toBe(1);
      expect(state.result?.RETURN_CODE).toBe('00');
      expect(f.store.applicationList(f.id, 'Graphics_List', {}, 'owner').total).toBe(1);
      expect(state.outputs).toHaveLength(1);
      expect(state.outputs![0]!.warnings).toHaveLength(2);
      expect(state.logs).toEqual(expect.arrayContaining(state.outputs![0]!.warnings!));
      const published = JSON.stringify({ warnings: state.outputs![0]!.warnings, logs: state.logs });
      expect(published).toContain('DataSourceImage');
      expect(published).toContain('安全でないパス');
      expect(published).not.toContain(reference);
      expect(published).not.toContain('r16-');
      const output = f.store.executionOutput(f.id, state.id, state.outputs![0]!.id, 'owner');
      const pdf = await inspectPdf(output.bytes);
      expect(pdf.pdf.getPageCount()).toBeGreaterThan(0);
      expect(pdf.text).toContain('Anchor');
      expect(pdf.operators.join('\n').match(/\/Image-[\d]+ Do/g)).toHaveLength(1);
      expect(f.store.exportAssets(f.id)).toEqual(f.assetsBefore);
    },
  );

test.each(['Web', 'imported'] as const)(
  'RV-R16-1111A-03 %s two child reports identify their own definition at the same failed image position',
  async (route) => {
    const fixture = reportWarningOriginFixture();
    const f = setup(route === 'imported', 'origin', undefined, fixture);
    const state = await f.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('00');
    expect(state.commits).toBe(2);
    expect(f.store.applicationList(f.id, fixture.listId, {}, 'owner').total).toBe(1);
    expect(state.outputs).toHaveLength(2);
    expect(state.outputs!.map((out) => out.reportFunction)).toEqual(fixture.origins);
    for (const [index, output] of state.outputs!.entries()) {
      const origin = fixture.origins[index]!;
      expect(output.warnings).toHaveLength(1);
      const warning = output.warnings![0]!;
      expect(warning).toContain(JSON.stringify(origin.id));
      expect(warning).toContain(JSON.stringify(origin.name));
      expect(warning).toContain('句 1 / DataSourceImage 1 — ');
      expect(warning).not.toContain(fixture.origins[1 - index]!.id);
      expect(state.logs).toContain(warning);
      const pdf = await inspectPdf(
        f.store.executionOutput(f.id, state.id, output.id, 'owner').bytes,
      );
      expect(pdf.text).toContain(index ? 'Second output' : 'First output');
      expect(pdf.pdf.getPageCount()).toBe(1);
    }
    expect(JSON.stringify({ outputs: state.outputs, logs: state.logs })).not.toContain('r16-');
    expect(f.store.exportAssets(f.id)).toEqual(f.assetsBefore);
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 PDF graphics %s publishes real output, refuses partial failure and rolls back a cancelled caller',
  async (route) => {
    const normal = setup(route === 'imported', 'normal');
    const state = await normal.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.outputs).toHaveLength(1);
    expect(state.outputs![0]!.warnings).toEqual([
      expect.stringMatching(/句 \d+ \/ Image \d+ — プロジェクトにファイルがありません/),
    ]);
    expect(state.logs).toEqual(expect.arrayContaining(state.outputs![0]!.warnings!));
    expect(state.result?.RETURN_CODE).toBe('00');
    expect(normal.store.applicationList(normal.id, 'Graphics_List', {}, 'owner').total).toBe(1);
    const output = normal.store.executionOutput(
      normal.id,
      state.id,
      state.outputs![0]!.id,
      'owner',
    );
    expect(Buffer.from(output.bytes).subarray(0, 5).toString()).toBe('%PDF-');
    const inspected = await inspectReportGraphics(output.bytes);
    expect(inspected.decoded.sort()).toEqual(reportBarcodeCases.map(([, value]) => value).sort());
    expect(inspected.unicodeText).toContain('日本語');
    expect((await normal.start()).id).toBe(state.id);
    expect(normal.store.executionOutput(normal.id, state.id, output.id, 'owner').bytes).toEqual(
      output.bytes,
    );
    const failure = setup(route === 'imported', 'failure');
    const failed = await failure.start();
    // XF290:148–161 catches renderer failure; XF000 receives native99.
    expect(failed.status).toBe('completed');
    expect(failed.result?.RETURN_CODE).toBe('99');
    expect(failed.logs.join('\n')).not.toBe('');
    expect(failed.outputs ?? []).toEqual([]);
    expect(failed.commits).toBe(0);
    expect(failure.store.applicationList(failure.id, 'Graphics_List', {}, 'owner').total).toBe(0);
    const cancel = setup(route === 'imported', 'cancel');
    const waiting = await cancel.start();
    expect(waiting.status).toBe('waiting');
    const stopped = await cancel.store.cancelExecution(cancel.id, waiting.id, 'owner');
    expect(stopped.status).toBe('cancelled');
    expect(stopped.outputs).toBeUndefined();
    expect(stopped.commits).toBe(0);
    expect(cancel.store.applicationList(cancel.id, 'Graphics_List', {}, 'owner').total).toBe(0);
    expect(cancel.store.exportAssets(cancel.id)).toEqual(cancel.assetsBefore);
  },
);

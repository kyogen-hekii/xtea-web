import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import type { ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import { reportGraphicsFixture, reportBarcodeCases } from '../../../tests/fixtures/report-graphics';
import { portableReportAssetsFixture } from '../../../tests/fixtures/portable-report-assets';
import { inspectReportGraphics } from '../../../tests/fixtures/report-graphics-inspection';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';

function setup(imported: boolean, mode: 'normal' | 'failure' | 'cancel') {
  const f = reportGraphicsFixture();
  if (mode === 'failure') f.report.phrases![4]!.attributes.Value = '&Image(missing.png)';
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

test.each(['Web', 'imported'] as const)(
  'O09 PDF graphics %s publishes real output, refuses partial failure and rolls back a cancelled caller',
  async (route) => {
    const normal = setup(route === 'imported', 'normal');
    const state = await normal.start();
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.outputs).toHaveLength(1);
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
    expect(failed.status).toBe('failed');
    expect(failed.outputs).toBeUndefined();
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

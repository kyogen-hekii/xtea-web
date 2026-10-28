import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from '@xtea/storage';
import type { ApplicationDefinition } from '@xtea/model';
import { headerDetailReportFixture } from '../../../tests/fixtures/header-detail-report';
import { legacyHeaderDetailXml } from '../../../tests/fixtures/header-detail-report-legacy';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { ownerApp as createApp } from '../../../tests/fixtures/owner-auth';

test.each([false, true])(
  'XF390 API (legacy=%s) publishes a real PDF only through private completed-run downloads, replay and missing-row returns',
  async (legacy) => {
    const f = headerDetailReportFixture('HTTP390', true, 40);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-390-http-')));
    const id = store.create({ name: 'Header detail PDF API' }).id;
    let definition: ApplicationDefinition = f.definition;
    if (legacy) {
      const { bundle, sources } = importLegacyFiles({
        name: 'Legacy HTTP',
        files: [
          {
            name: 'legacy.xeaf',
            base64: Buffer.from(legacyHeaderDetailXml(f.document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
      );
      const report = definition.documents[0]!.functions.find((fn) => fn.type === 'XF390')!;
      report.details[0]!.columns[0]!.caption = 'API edited legacy';
    }
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, definition.documents[0]!.id);
    const app = createApp(store, ['http://localhost']);
    const base = '/api/projects/' + id + '/execute';
    const cookie = (await app.request(base)).headers.get('set-cookie')!.split(';')[0]!;
    const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
    const start = (fn = f.root.id, data = input) =>
      app.request(base + '/' + fn + '/start', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });
    const state = await (await start()).json();
    expect(state.status, state.error).toBe('completed');
    expect(state.outputs).toHaveLength(1);
    const url = base + '/runs/' + state.id + '/outputs/' + state.outputs[0].id;
    const response = await app.request(url, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toContain('attachment; filename="report-');
    const pdf = await inspectPdf(new Uint8Array(await response.arrayBuffer()));
    expect(pdf.pdf.getPageCount()).toBeGreaterThan(2);
    expect(pdf.text).toContain(legacy ? 'API edited legacy' : 'Selected note');
    expect(pdf.text).toContain('Total');
    expect(pdf.text).toContain('END OF REPORT');
    expect((await (await start()).json()).id).toBe(state.id);
    expect((await app.request(url)).status).toBe(404);
    expect(
      (await app.request(url.replace(state.outputs[0].id, randomUUID()), { headers: { cookie } }))
        .status,
    ).toBe(404);
    const missing = await (
      await start(f.report.id, {
        ...input,
        requestId: randomUUID(),
        parameters: { TENANT: 'north', KEY: 'absent' },
      })
    ).json();
    expect(missing.status, missing.error).toBe('completed');
    expect(missing.result.RETURN_CODE).toBe('01');
    expect(missing.outputs).toEqual([]);
  },
);

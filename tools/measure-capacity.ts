import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cpus, hostname, platform, release, totalmem } from 'node:os';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { chromium, type Browser, type Page } from '@playwright/test';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from '@xtea/storage';
import type { AppPage, AppAggregate, AppRecord, ExecutionState } from '@xtea/model';
import { openDatabase, transaction } from '../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../packages/storage/src/application-store';
import { startServer } from '../apps/server/src/start';
import {
  capacityDefinition,
  capacityRow,
  sampleStatistics,
  type CapacityListRules,
} from './capacity-workload';
import { SCRIPT_STEP_BUDGET_MS } from '../packages/storage/src/script-budget';
import { LIST_READ_SCAN_LIMIT } from '../packages/storage/src/application-list-read-snapshot';
import { reserveCapacityOutput } from './capacity-output';

// Standalone diagnostic, deliberately not imported/invoked by gate or normal suites.
// No data-root/project/origin arguments: every invocation owns newly generated scratch data.
const args = process.argv.slice(2);
let rows = 100_000,
  runs = 5,
  output = '.scratch/o07-capacity/result-' + Date.now() + '-' + process.pid + '.json',
  unbounded = false;
let requestTimeoutMs = 120_000;
let workloadFilter: string | undefined;
let listRules: CapacityListRules = 'none';
let sparseEvery = 0;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--unbounded') unbounded = true;
  else if (arg === '--rows') rows = Number(args[++i]);
  else if (arg === '--runs') runs = Number(args[++i]);
  else if (arg === '--output') output = args[++i]!;
  else if (arg === '--workload') workloadFilter = args[++i]!;
  else if (arg === '--list-rules') listRules = args[++i] as CapacityListRules;
  else if (arg === '--timeout-ms') requestTimeoutMs = Number(args[++i]);
  else if (arg === '--sparse-every') sparseEvery = Number(args[++i]);
  else
    throw Error(
      'Usage: node --import tsx tools/measure-capacity.ts [--rows 100000] [--runs 5] [--output file.json] [--unbounded] [--workload exact-name] [--timeout-ms 600000] [--list-rules none|scripted|filtered]',
    );
}
if (
  !Number.isSafeInteger(rows) ||
  rows < 50 ||
  rows > 1_000_000 ||
  !Number.isSafeInteger(runs) ||
  runs < (['LIST-read-all', 'LIST-sparse-first-page'].includes(workloadFilter ?? '') ? 1 : 3) ||
  runs > 30 ||
  !output ||
  !Number.isSafeInteger(requestTimeoutMs) ||
  requestTimeoutMs < 1000 ||
  requestTimeoutMs > 3_600_000
)
  throw Error('Expected rows 50..1000000 and runs 3..30 (read-all/sparse diagnostics permit 1).');
const workloads = [
  'LIST-http-list',
  'LIST-read-all',
  'LIST-sparse-first-page',
  'BATCH-http-list',
  'INQUIRY-http-list',
  'LIST-browser-first-rows',
  'BATCH-browser-first-rows',
  'INQUIRY-browser-first-rows',
  'XF300-picker',
  'XF300-detail-list',
  'XF200-create',
  'XF200-update',
  'XF310-save-three-details',
];
if (workloadFilter && !workloads.includes(workloadFilter))
  throw Error('Unknown workload: ' + workloadFilter);
if (
  !['none', 'scripted', 'filtered'].includes(listRules) ||
  (listRules !== 'none' &&
    ![
      'LIST-http-list',
      'LIST-read-all',
      'LIST-sparse-first-page',
      'LIST-browser-first-rows',
      'BATCH-http-list',
      'BATCH-browser-first-rows',
    ].includes(workloadFilter ?? ''))
)
  throw Error('--list-rules scripted/filtered requires an exact LIST/BATCH HTTP/browser workload.');
if (
  (sparseEvery || workloadFilter === 'LIST-sparse-first-page') &&
  (![100, 10000].includes(sparseEvery) ||
    workloadFilter !== 'LIST-sparse-first-page' ||
    !unbounded ||
    !['none', 'filtered'].includes(listRules))
)
  throw Error(
    'Sparse diagnostic requires --unbounded --workload LIST-sparse-first-page --sparse-every 100|10000 --list-rules none|filtered.',
  );
if (SCRIPT_STEP_BUDGET_MS !== 750)
  throw Error(
    'Run with the production 750ms script budget, not XTEA_SCRIPT_BUDGET_MS test overrides.',
  );
if (
  [
    'XTEA_TLS_CERT',
    'XTEA_TLS_KEY',
    'XTEA_TRUSTED_PROXY_ORIGIN',
    'XTEA_TRUSTED_PROXY_ADDRESS',
    'XTEA_PUBLIC_ORIGIN',
  ].some((key) => process.env[key])
)
  throw Error(
    'Run without external transport overrides; the tool owns a direct loopback scratch server.',
  );
if (!existsSync('dist/web/index.html'))
  throw Error('Run npm run build first (a fresh browser build is required).');
// Refuse dangerous/existing output before creating any project or starting work.
const resultOutput = reserveCapacityOutput(output);
const scratch = resolve('.scratch/o07-capacity');
mkdirSync(scratch, { recursive: true });
const root = mkdtempSync(join(scratch, 'run-'));
const store = new ProjectStore(join(root, 'projects'));
const projects: { kind: string; id: string; documentId: string; detailId: string }[] = [];
for (const imported of [false, true]) {
  let definition: import('@xtea/model').ApplicationDefinition = capacityDefinition(
    unbounded,
    listRules,
  );
  if (sparseEvery) {
    const doc = definition.documents[0]!;
    if (listRules === 'filtered')
      doc.tables[0]!.scripts[0]!.text += `\nITEMS_READ_SCORE.value=ITEMS_ID.value%${sparseEvery}===0?ITEMS_ID.value:0;`;
    else
      for (const fn of doc.functions.filter((fn) => ['XF100', 'XF110'].includes(fn.type)))
        fn.filters = [
          {
            source: 'ITEMS.TITLE',
            caption: 'Department',
            visible: true,
            options: 'EQ,VALUE(selected)',
          },
        ];
  }
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Capacity import',
      files: [
        {
          name: 'capacity.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(definition.documents[0]!)).toString(
            'base64',
          ),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!;
  const project = store.create({ name: imported ? 'Capacity imported' : 'Capacity Web' });
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, document.id);
  const db = openDatabase(join(store.root, project.id, 'data.sqlite3'));
  try {
    const header = quoteIdentifier(physicalTable(db, document.id, 'ITEMS'));
    const detail = quoteIdentifier(physicalTable(db, document.id, 'LINES'));
    transaction(db, () => {
      const insert = db.prepare(`INSERT INTO ${header} (ID,TITLE,AMOUNT) VALUES (?,?,?)`);
      for (let i = 0; i < rows; i++) {
        const row = capacityRow(i);
        if (sparseEvery && listRules === 'none')
          row.TITLE = Number(row.ID) % sparseEvery === 0 ? 'selected' : 'other';
        insert.run(BigInt(row.ID), row.TITLE, row.AMOUNT);
      }
      const insertDetail = db.prepare(`INSERT INTO ${detail} (OWNER,SEQ,LABEL) VALUES (?,?,?)`);
      for (let seq = 1; seq <= 3; seq++) insertDetail.run(1, seq, '明細 ' + seq);
    });
  } finally {
    db.close();
  }
  projects.push({
    kind: imported ? 'imported' : 'Web',
    id: project.id,
    documentId: document.id,
    detailId: document.functions.find((f) => f.id === 'INQUIRY')!.details[0]!.id,
  });
}
// Allocate a free loopback port; never start or access the normal 4317 instance.
const port = await new Promise<number>((resolvePort, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    if (!address || typeof address === 'string') throw Error('No TCP address.');
    probe.close((error) => (error ? reject(error) : resolvePort(address.port)));
  });
});
process.env.XTEA_PORT = String(port);
process.env.XTEA_DATA_DIR = store.root;
const origin = 'http://127.0.0.1:' + port;
const server = startServer({
  hostname: '127.0.0.1',
  webRoot: resolve('dist/web'),
  devSkipLogin: true,
});
let browser: Browser | undefined;
const results: {
  definition: string;
  workload: string;
  targetMs: number | null;
  samplesMs: number[];
  errors: string[];
  failureElapsedMs: number[];
  detail: unknown[];
}[] = [];
let failed = false;
const cleanupErrors: string[] = [];
const rowCountsAfter: {
  definition: string;
  primary: number;
  detail: number;
  history: number;
  expectedHistory: number;
}[] = [];
try {
  await server.ready;
  browser = await chromium.launch({ channel: process.env.XTEA_BROWSER_CHANNEL });
  const context = await browser.newContext({ extraHTTPHeaders: { Origin: origin } });
  const request = context.request;
  async function json<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
    const response = await request.fetch(origin + path, {
      method,
      data,
      timeout: requestTimeoutMs,
    });
    const text = await response.text();
    if (!response.ok()) throw Error(`${method} ${path}: ${response.status()} ${text}`);
    return JSON.parse(text) as T;
  }
  async function measure(
    kind: string,
    workload: string,
    targetMs: number | null,
    action: (iteration: number) => Promise<{ ms: number; detail?: unknown }>,
  ) {
    if (workloadFilter && workload !== workloadFilter) return;
    const result = {
      definition: kind,
      workload,
      targetMs,
      samplesMs: [] as number[],
      errors: [] as string[],
      failureElapsedMs: [] as number[],
      detail: [] as unknown[],
    };
    results.push(result);
    for (let iteration = 0; iteration < runs; iteration++) {
      const started = performance.now();
      try {
        const sample = await action(iteration);
        result.samplesMs.push(sample.ms);
        result.detail.push(sample.detail ?? null);
        console.log(kind, workload, iteration + 1, Math.round(sample.ms) + 'ms');
      } catch (error) {
        failed = true;
        result.failureElapsedMs.push(performance.now() - started);
        result.errors.push(error instanceof Error ? error.message : String(error));
        console.error(kind, workload, result.errors.at(-1));
        // Do not repeat a failed workload; preserve evidence and continue other workloads.
        break;
      }
    }
  }
  const checkPage = (page: AppPage, expectedTotal: number) => {
    if (
      page.total !== expectedTotal ||
      page.records.length !== 50 ||
      page.records[0]?.key.ID !== '1' ||
      page.records[49]?.key.ID !== '50'
    )
      throw Error(
        'List order/count/page mismatch: ' +
          JSON.stringify({
            total: page.total,
            count: page.records.length,
            first: page.records[0]?.key,
            last: page.records.at(-1)?.key,
          }),
      );
    if (
      listRules !== 'none' &&
      page.records.some(
        (row) =>
          row.fieldStates?.['ITEMS.TITLE']?.color !==
            (Number(row.key.ID) % 2 === 0 ? 'blue' : 'black') ||
          (listRules === 'filtered' && row.values['ITEMS.READ_SCORE'] !== row.key.ID),
      )
    )
      throw Error('Scripted list state / evaluated filter result mismatch.');
  };
  async function idle(page: Page) {
    await page.waitForFunction(() => document.documentElement.dataset.xteaPending === '0');
  }
  for (const project of projects) {
    const base = '/api/projects/' + project.id;
    const endpoint = (fn: string) => base + '/execute/' + fn;
    for (const fn of ['LIST', 'BATCH', 'INQUIRY']) {
      await measure(project.kind, fn + '-http-list', 2000, async () => {
        const start = performance.now();
        const page = await json<AppPage>(endpoint(fn) + '/records?refresh=' + crypto.randomUUID());
        const ms = performance.now() - start;
        checkPage(page, rows);
        return {
          ms,
          detail: { total: page.total, offered: page.records.length, readCount: page.readCount },
        };
      });
    }
    await measure(project.kind, 'LIST-sparse-first-page', 2000, async () => {
      const started = performance.now();
      const page = await json<AppPage>(
        endpoint('LIST') + '/records?refresh=' + crypto.randomUUID(),
      );
      const ms = performance.now() - started;
      const matched = Math.floor(rows / sparseEvery);
      const scanned =
        listRules === 'none'
          ? Math.min(50, matched)
          : Math.min(rows, 50 * sparseEvery, LIST_READ_SCAN_LIMIT);
      const accepted = listRules === 'none' ? scanned : Math.floor(scanned / sparseEvery);
      const hasMore = listRules === 'none' ? matched > accepted : scanned < rows;
      const expectedKeys = Array.from({ length: accepted }, (_, i) =>
        String((i + 1) * sparseEvery),
      );
      if (
        page.total !== (hasMore && listRules === 'filtered' ? rows : matched) ||
        page.loadedCount !== accepted ||
        page.readCount !== scanned ||
        page.hasMore !== hasMore ||
        JSON.stringify(page.records.map((row) => row.key.ID)) !== JSON.stringify(expectedKeys) ||
        (listRules === 'filtered' &&
          page.records.some(
            (row) =>
              row.values['ITEMS.READ_SCORE'] !== row.key.ID ||
              row.fieldStates?.['ITEMS.TITLE']?.color !== 'blue',
          ))
      )
        throw Error(
          'Sparse page correctness mismatch: ' +
            JSON.stringify({
              total: page.total,
              loaded: page.loadedCount,
              read: page.readCount,
              keys: page.records.map((row) => row.key.ID),
            }),
        );
      return {
        ms,
        detail: {
          predicate:
            listRules === 'none'
              ? 'physical TITLE equality pushed to SQLite'
              : 'virtual score after per-row AR',
          every: sparseEvery,
          expectedMatches: matched,
          accepted: page.loadedCount,
          scannedQueryRows: page.readCount,
          scanLimit: LIST_READ_SCAN_LIMIT,
          hasMore: page.hasMore,
        },
      };
    });
    // D6 targets first display and saving, not the explicit read-all action.
    await measure(project.kind, 'LIST-read-all', null, async () => {
      let state = await json<ExecutionState>(endpoint('LIST') + '/start', 'POST', {
        requestId: crypto.randomUUID(),
        definitionRevision: 1,
        parameters: {},
      });
      try {
        state = await json<ExecutionState>(base + '/execute/runs/' + state.id + '/reply', 'POST', {
          stepId: state.pending!.stepId,
          action: 'selectionQuery',
          values: {},
          cancel: false,
          query: {},
        });
        if (state.pending?.dialog.kind !== 'selection' || !state.pending.dialog.page)
          throw Error('No first page');
        const initial = state.pending.dialog.page;
        if (!initial.hasMore) {
          checkPage(initial, rows);
          return {
            ms: 0,
            detail: {
              initialReadCount: initial.readCount,
              readCount: initial.readCount,
              loadedCount: initial.loadedCount,
              alreadyComplete: true,
            },
          };
        }
        const start = performance.now();
        state = await json<ExecutionState>(base + '/execute/runs/' + state.id + '/reply', 'POST', {
          stepId: state.pending!.stepId,
          action: 'selectionQuery',
          values: {},
          cancel: false,
          query: { offset: initial.readCount, more: true, readAll: true },
        });
        const ms = performance.now() - start;
        if (state.pending?.dialog.kind !== 'selection' || !state.pending.dialog.page)
          throw Error('No completed read-all page');
        const page = state.pending.dialog.page;
        checkPage(page, rows);
        if (page.hasMore || page.readCount !== rows || page.loadedCount !== rows)
          throw Error('Read all did not finish every row');
        return {
          ms,
          detail: {
            initialReadCount: initial.readCount,
            readCount: page.readCount,
            loadedCount: page.loadedCount,
            offered: page.records.length,
          },
        };
      } finally {
        const stopped = await request.delete(origin + base + '/execute/runs/' + state.id, {
          data: {},
        });
        if (!stopped.ok()) throw Error('Cannot close read-all owner: ' + (await stopped.text()));
      }
    });
    for (const fn of ['LIST', 'BATCH', 'INQUIRY']) {
      await measure(project.kind, fn + '-browser-first-rows', 2000, async () => {
        // Fresh page per sample, same browser/server caches; launch and bootstrap excluded.
        const page = await context.newPage();
        page.setDefaultTimeout(requestTimeoutMs);
        const runIds = new Set<string>();
        try {
          await page.goto(origin + '/#/projects/' + project.id + '/run');
          await page.getByRole('button', { name: '処理を開始', exact: true }).waitFor();
          await idle(page);
          const suffix =
            fn === 'INQUIRY' ? '/execute/INQUIRY/records' : '/execute/' + fn + '/start';
          const response = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(suffix));
          const start = performance.now();
          if (fn === 'LIST')
            await page.getByRole('button', { name: '処理を開始', exact: true }).click();
          else
            await page
              .getByRole('button', { name: fn === 'BATCH' ? /測定一括/ : /測定照会/ })
              .click();
          const body = await response;
          await body.body();
          if (!body.ok()) throw Error('Browser request failed: ' + (await body.text()));
          if (fn !== 'INQUIRY') runIds.add((await body.json()).id);
          const responseMs = performance.now() - start;
          const first =
            fn === 'INQUIRY'
              ? page.getByRole('button', { name: new RegExp('1 / ' + capacityRow(0).TITLE) })
              : page.getByRole('cell', { name: capacityRow(0).TITLE, exact: true }).first();
          await first.waitFor({ state: 'visible' });
          const ms = performance.now() - start;
          await idle(page);
          return {
            ms,
            detail: {
              responseMs,
              offered: 50,
              kind:
                fn === 'INQUIRY'
                  ? 'candidate picker on 100000-row primary table'
                  : 'native retained list',
            },
          };
        } finally {
          const tab = await page
            .evaluate(() => sessionStorage.getItem('xtea-runtime-tab'))
            .catch(() => null);
          if (tab) {
            for (const runId of runIds) {
              const cancelled = await request.delete(origin + base + '/execute/runs/' + runId, {
                data: {},
                headers: { 'x-xtea-tab': tab },
              });
              if (!cancelled.ok()) {
                failed = true;
                cleanupErrors.push(
                  'Cannot cancel measured browser owner: ' + (await cancelled.text()),
                );
              }
            }
            const ended = await request.delete(origin + base + '/execute/session', {
              data: {},
              headers: { 'x-xtea-tab': tab },
            });
            if (!ended.ok()) {
              failed = true;
              cleanupErrors.push('Cannot retire measured browser owner: ' + (await ended.text()));
            }
          }
          await page.close();
        }
      });
    }
    await measure(project.kind, 'XF300-picker', 2000, async () => {
      const start = performance.now();
      const page = await json<AppPage>(endpoint('INQUIRY') + '/picker');
      const ms = performance.now() - start;
      checkPage(page, rows);
      return { ms, detail: { total: page.total, offered: page.records.length } };
    });
    await measure(project.kind, 'XF300-detail-list', 2000, async () => {
      const start = performance.now();
      const page = await json<AppPage>(
        endpoint('INQUIRY') + '/details/' + project.detailId,
        'POST',
        { key: { ID: '1' } },
      );
      const ms = performance.now() - start;
      if (page.total !== 3 || page.records.length !== 3) throw Error('Detail count mismatch.');
      return { ms, detail: { total: page.total } };
    });
    await measure(project.kind, 'XF200-create', 1000, async (iteration) => {
      const value = capacityRow(rows + iteration);
      const start = performance.now();
      const { record: saved } = await json<{ record: AppRecord }>(
        endpoint('EDIT') + '/records',
        'POST',
        { definitionRevision: 1, values: value },
      );
      const ms = performance.now() - start;
      const read = await json<AppRecord>(endpoint('EDIT') + '/record', 'POST', { ID: value.ID });
      if (read.values['ITEMS.TITLE'] !== value.TITLE || !saved.revision)
        throw Error('Create readback mismatch.');
      return { ms, detail: { key: saved.key, revision: saved.revision } };
    });
    await measure(project.kind, 'XF200-update', 1000, async (iteration) => {
      const before = await json<AppRecord>(endpoint('EDIT') + '/record', 'POST', { ID: '2' });
      const title = '更新 ' + iteration;
      const start = performance.now();
      const { record: saved } = await json<{ record: AppRecord }>(
        endpoint('EDIT') + '/records',
        'PUT',
        {
          definitionRevision: 1,
          key: before.key,
          revision: before.revision,
          values: { TITLE: title },
        },
      );
      const ms = performance.now() - start;
      const read = await json<AppRecord>(endpoint('EDIT') + '/record', 'POST', { ID: '2' });
      if (read.values['ITEMS.TITLE'] !== title || saved.revision === before.revision)
        throw Error('Update readback/revision mismatch.');
      return { ms, detail: { key: saved.key, revision: saved.revision } };
    });
    await measure(project.kind, 'XF310-save-three-details', 1000, async (iteration) => {
      const before = await json<AppAggregate>(endpoint('AGGREGATE') + '/aggregate', 'POST', {
        ID: '1',
      });
      const start = performance.now();
      await json(endpoint('AGGREGATE') + '/aggregate', 'PUT', {
        definitionRevision: 1,
        key: before.header.key,
        revision: before.revision,
        header: { TITLE: '親更新 ' + iteration },
        rows: before.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: { LABEL: '明細更新 ' + iteration },
        })),
      });
      const ms = performance.now() - start;
      const read = await json<AppAggregate>(endpoint('AGGREGATE') + '/aggregate', 'POST', {
        ID: '1',
      });
      if (
        read.header.values['ITEMS.TITLE'] !== '親更新 ' + iteration ||
        read.rows.length !== 3 ||
        read.rows.some((r) => r.values['LINES.LABEL'] !== '明細更新 ' + iteration)
      )
        throw Error('Aggregate committed readback mismatch.');
      return { ms, detail: { details: read.rows.length, revision: read.revision } };
    });
    const db = openDatabase(join(store.root, project.id, 'data.sqlite3'));
    try {
      const count = (table: string) =>
        Number(db.prepare('SELECT count(*) AS n FROM ' + quoteIdentifier(table)).get()!.n);
      const samples = (workload: string) =>
        results.find((r) => r.definition === project.kind && r.workload === workload)?.samplesMs
          .length ?? 0;
      const counts = {
        definition: project.kind,
        primary: count(physicalTable(db, project.documentId, 'ITEMS')),
        detail: count(physicalTable(db, project.documentId, 'LINES')),
        history: count('xtea_app_history'),
        expectedHistory:
          samples('XF200-create') +
          samples('XF200-update') +
          4 * samples('XF310-save-three-details'),
      };
      rowCountsAfter.push(counts);
      if (
        counts.primary !== rows + samples('XF200-create') ||
        counts.detail !== 3 ||
        counts.history !== counts.expectedHistory
      )
        failed = true;
    } finally {
      db.close();
    }
  }
  await context.close();
} catch (error) {
  failed = true;
  throw error;
} finally {
  const result = {
    schemaVersion: 1,
    measuredAt: new Date().toISOString(),
    provisional: true,
    warning:
      'Shared machine: other workers may be testing. Coordinator must rerun alone after integration. Not gate evidence.',
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    machine: {
      hostname: hostname(),
      platform: platform(),
      release: release(),
      arch: process.arch,
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
    },
    versions: { node: process.version, browser: browser?.version() },
    sourceDirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '',
    configuration: {
      rowsPerPrimaryTable: rows,
      detailRows: 3,
      runs,
      initialReadCount: unbounded ? 0 : 50,
      scriptStepBudgetMs: SCRIPT_STEP_BUDGET_MS,
      workloadFilter,
      listRules,
      sparseEvery: sparseEvery || undefined,
      requestTimeoutMs,
      scratchRoot: root,
      projects,
    },
    methodology: {
      response: 'HTTP request through complete body; setup/readback excluded',
      browser:
        'menu click through first visible offered row, bootstrap excluded; fresh page, warm server/browser caches',
      statistics:
        'median; nearest-rank p95; raw samples retained; read-all/sparse permit a single diagnostic sample, not first-display acceptance',
      defaultUnbounded:
        'InitialReadCount=0 fixture: native and standalone HTTP owners use D13 accepted-row pages, D14 bounded scan windows and explicit read-all; no source rows are silently capped',
    },
    correctnessPassed: !failed,
    cleanupErrors,
    rowCountsAfter,
    results: results.map((r) => ({
      ...r,
      ...(r.samplesMs.length
        ? {
            statistics: sampleStatistics(r.samplesMs),
            targetMet:
              r.errors.length === 0 &&
              r.samplesMs.length === runs &&
              (r.targetMs === null ? null : sampleStatistics(r.samplesMs).p95Ms <= r.targetMs),
          }
        : { targetMet: false }),
    })),
  };
  try {
    resultOutput.write(JSON.stringify(result, null, 2) + '\n');
    console.log('Result:', resultOutput.path);
  } finally {
    resultOutput.close();
    await browser?.close();
    await server.close();
    await store.closeExecutions();
  }
}
if (failed) process.exitCode = 1;

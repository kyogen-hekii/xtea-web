import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseWebDefinition,
  type AggregateDialog,
  type ApplicationState,
  type ExecutionReply,
  type ExecutionState,
  type RecordValues,
  type ScriptDialog,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { expect, test } from 'vitest';
import { ownerApp } from '../../../tests/fixtures/owner-auth';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { readXlsx } from '../../../tests/fixtures/read-xlsx';

const definitionText = readFileSync(
  new URL('../../../examples/stock-movements.json', import.meta.url),
  'utf8',
);
const seeds = JSON.parse(
  readFileSync(new URL('../../../examples/stock-movements.seed.json', import.meta.url), 'utf8'),
) as Record<string, RecordValues[]>;

function pending<K extends ScriptDialog['kind']>(state: ExecutionState, kind: K) {
  expect(state.status, JSON.stringify(state)).toBe('waiting');
  expect(state.pending?.dialog.kind, JSON.stringify(state)).toBe(kind);
  return state.pending!.dialog as Extract<ScriptDialog, { kind: K }>;
}

async function withStock(run: (h: Awaited<ReturnType<typeof importStock>>) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-stock-'));
  let now = new Date(2026, 9, 19, 12, 12, 0).valueOf();
  const store = new ProjectStore(root, undefined, {}, () => now);
  try {
    await run(
      await importStock(store, (target) => {
        now = target;
      }),
    );
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
}

async function importStock(store: ProjectStore, setClock: (target: number) => void) {
  // Real Web importer (same parser/identity promotion as the file picker), then
  // the same public save, inspect and apply routes as an authored draft.
  const definition = parseWebDefinition(definitionText);
  const document = definition.documents[0]!;
  const app = ownerApp(store);
  const headers = new Headers({ 'content-type': 'application/json', 'x-xtea-tab': randomUUID() });
  const send = (path: string, method = 'GET', body?: unknown) =>
    app.request(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async <T>(response: Response, status = 200): Promise<T> => {
    expect(response.status, await response.clone().text()).toBe(status);
    return (await response.json()) as T;
  };
  const { project } = await json<{ project: { id: string } }>(
    await send('/api/projects', 'POST', { name: document.name }),
    201,
  );
  const base = '/api/projects/' + project.id;
  const save = (revision: number) => send(base + '/application', 'PUT', { revision, definition });
  expect((await json<ApplicationState>(await save(0))).revision).toBe(1);
  // Change the imported function in the shared editor model; read back the
  // exact edited definition and assert its name from the running XF300 too.
  const board = document.functions.find(({ id }) => id === 'MovementBoard')!;
  const identity = board.fields[0]?.editorIdentity;
  expect(identity).toBeTruthy();
  board.name = 'Stock movement board';
  await json(await save(1));
  const saved = await json<ApplicationState>(await send(base + '/application'));
  expect(saved.definition.documents[0]!.functions.find(({ id }) => id === board.id)).toMatchObject({
    name: board.name,
    fields: [{ editorIdentity: identity }, ...board.fields.slice(1)],
  });
  const plan = await json<{ blockingIssues: unknown[]; planToken: string }>(
    await send(base + '/application/plan/' + document.id),
  );
  expect(plan.blockingIssues).toEqual([]);
  expect(
    (
      await json<ApplicationState>(
        await send(base + '/application/apply', 'POST', {
          revision: saved.revision,
          documentId: document.id,
          planToken: plan.planToken,
        }),
      )
    ).activeRevision,
  ).toBe(saved.revision);
  const execute = base + '/execute';
  const launch = await send(execute);
  await json(launch);
  const runtimeCookie = launch.headers
    .getSetCookie()
    .find((value) => value.startsWith('xtea-runtime='));
  expect(runtimeCookie).toBeDefined();
  headers.set('cookie', runtimeCookie!.split(';')[0]!);
  const start = async (fn: string, parameters = {}) =>
    json<ExecutionState>(
      await send(execute + '/' + fn + '/start', 'POST', {
        requestId: randomUUID(),
        definitionRevision: saved.revision,
        parameters,
      }),
    );
  const runPath = (state: ExecutionState) => execute + '/runs/' + state.id;
  const reply = async (state: ExecutionState, input: Partial<ExecutionReply>) =>
    json<ExecutionState>(
      await send(runPath(state) + '/reply', 'POST', {
        stepId: state.pending!.stepId,
        ...input,
      }),
    );
  const choose = async (state: ExecutionState, ticket: string) => {
    pending(state, 'selection');
    state = await reply(state, {
      action: 'selectionQuery',
      query: {
        filters: JSON.stringify({ 0: ticket }),
        search: '',
        offset: 0,
        direction: 'asc',
        refresh: randomUUID(),
        remember: true,
      },
    });
    const listing = pending(state, 'selection');
    expect(listing.page, JSON.stringify(listing)).toBeDefined();
    const page = listing.page!;
    expect(page.records.map(({ key }) => key)).toEqual([{ TICKET: ticket }]);
    const { key, revision } = page.records[0]!;
    return reply(state, { selection: { key, revision } });
  };
  const seed = await start('SeedStock');
  expect(seed.status, seed.error).toBe('completed');
  expect(seed.result?.INSERTED).toBe(Object.values(seeds).flat().length);
  expect((await start('SeedStock')).result?.INSERTED).toBe(0);
  return { start, reply, choose, send, runPath, setClock };
}

const north = seeds.MOVEMENT![0]!.TICKET!;
const south = seeds.MOVEMENT![1]!.TICKET!;
function addition(dialog: AggregateDialog) {
  const { snapshot } = dialog;
  return { key: snapshot.header.key, revision: snapshot.revision };
}

test('O01 stock movement composes XF100 → XF300 → XF310, stages a scoped add-row and exports the saved detail', () =>
  withStock(async (h) => {
    let state = await h.choose(await h.start('OpenMovement'), north);
    let board = pending(state, 'header');
    expect(board.title).toBe('Stock movement board');
    expect(board.tabs.map(({ id }) => id)).toEqual(['lines', 'checks']);
    expect(board.header.values['MOVEMENT.TITLE']).toBe(seeds.MOVEMENT![0]!.TITLE);
    expect(board.page?.records.map(({ key }) => key)).toEqual([{ BATCH: north, ITEM: 'BOLT' }]);
    const editButton = board.buttons.find(({ caption }) => caption === 'Edit movement')!;
    expect(editButton.enabled, editButton.reason).toBe(true);
    state = await h.reply(state, { action: 'headerButton', source: editButton.id });
    let edit = pending(state, 'aggregate');
    state = await h.reply(state, {
      action: 'aggregateAddition',
      aggregateAddition: {
        ...addition(edit),
        action: 'list',
        draft: {
          header: { ...seeds.MOVEMENT![0]! },
          rows: edit.snapshot.rows.map(({ key, revision, values }) => ({
            operation: 'update',
            key,
            revision,
            values: { ...key, QTY: values['MOVE_LINE.QTY']! },
          })),
        },
        query: { search: '', offset: 0, direction: 'asc' },
      },
    });
    edit = pending(state, 'aggregate');
    const offer = edit.snapshot.rowAddition!;
    expect(offer.candidates, JSON.stringify(state)).toBeDefined();
    const candidates = offer.candidates!;
    expect(candidates.map(({ key }) => key.SKU)).not.toContain('OLD');
    expect(candidates.map(({ key }) => key.SKU)).not.toContain('VALVE');
    const gasket = candidates.find(({ key }) => key.SKU === 'GASKET')!;
    expect(gasket.values['STOCK_ITEM.LABEL']).toBe('Rubber gasket');
    state = await h.reply(state, {
      action: 'aggregateAddition',
      aggregateAddition: {
        ...addition(edit),
        action: 'select',
        offerId: offer.offerId!,
        selections: [{ key: gasket.key, revision: gasket.revision }],
      },
    });
    edit = pending(state, 'aggregate');
    expect(edit.snapshot.rowAddition?.added?.[0]?.values).toMatchObject({
      BATCH: north,
      ITEM: 'GASKET',
      QTY: '3.25',
    });
    const draft = { ...edit.input!, ...edit.snapshot.rowAddition!.draft! };
    expect(draft.rows.map(({ operation }) => operation)).toEqual(['update', 'create']);
    state = await h.reply(state, {
      action: 'check',
      aggregate: {
        ...draft,
        rows: draft.rows.map((row) =>
          row.operation === 'create' ? { ...row, values: { ...row.values, QTY: '-1.00' } } : row,
        ),
      },
    });
    const invalid = pending(state, 'aggregate');
    expect(JSON.stringify(invalid)).toContain('Quantity must be greater than zero.');
    expect(invalid.snapshot.rows.map(({ key }) => key.ITEM)).toEqual(['BOLT']);
    state = await h.reply(state, { action: 'save', aggregate: draft });
    board = pending(state, 'header');
    expect(board.page?.records.map(({ key }) => key.ITEM)).toEqual(['BOLT', 'GASKET']);
    const excel = board.buttons.find(({ action }) => action === 'OUTPUT')!;
    const xlsx = await h.send(h.runPath(state) + '/output/excel', 'POST', {
      stepId: state.pending!.stepId,
      source: excel.id,
    });
    expect(xlsx.status, await xlsx.clone().text()).toBe(200);
    const sheet = readXlsx(Buffer.from(await xlsx.arrayBuffer()))['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('Rubber gasket');
    expect(sheet).toContain('<v>3.25</v>');
    expect(sheet).not.toContain('Brass valve');
    await h.reply(state, { cancel: true });
    state = await h.choose(await h.start('OpenMovement'), south);
    expect(pending(state, 'header').page?.records.map(({ key }) => key.ITEM)).toEqual(['VALVE']);
    await h.reply(state, { cancel: true });
  }));

test('O01 stock checklist cancel and commit, scoped XF390 download, scheduled Session audit', () =>
  withStock(async (h) => {
    let state = await h.choose(await h.start('CheckMovement'), north);
    expect(pending(state, 'checklist').rows).toEqual([
      { key: 'BOLT', label: 'BOLT', selected: false },
    ]);
    expect((await h.reply(state, { checked: ['BOLT'], cancel: true })).result).not.toHaveProperty(
      'CHECKED',
    );
    state = await h.choose(await h.start('OpenMovement'), north);
    state = await h.reply(state, { action: 'headerTab', source: 'checks' });
    expect(pending(state, 'header').page?.records).toEqual([]);
    await h.reply(state, { cancel: true });

    state = await h.choose(await h.start('CheckMovement'), north);
    state = await h.reply(state, { checked: ['BOLT'] });
    expect(state).toMatchObject({ status: 'completed', result: { CHECKED: 1 } });
    state = await h.choose(await h.start('CheckMovement'), north);
    expect(pending(state, 'checklist').rows).toEqual([
      { key: 'BOLT', label: 'BOLT', selected: true },
    ]);
    await h.reply(state, { cancel: true });
    state = await h.choose(await h.start('OpenMovement'), north);
    state = await h.reply(state, { action: 'headerTab', source: 'checks' });
    expect(pending(state, 'header').page?.records.map(({ key }) => key)).toEqual([
      { MOVEMENT_ID: north, CHECKED_SKU: 'BOLT' },
    ]);
    await h.reply(state, { cancel: true });

    state = await h.choose(await h.start('PrintMovement'), north);
    expect(state.status, state.error).toBe('completed');
    expect(state.outputs).toHaveLength(1);
    expect(state.outputs?.[0]?.reportFunction?.id).toBe('MovementManifest');
    const pdf = await h.send(h.runPath(state) + '/outputs/' + state.outputs![0]!.id);
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
    const { text } = await inspectPdf(new Uint8Array(await pdf.arrayBuffer()));
    expect(text).toContain('Stock movement M-101');
    expect(text).toContain('Steel bolt');
    expect(text).toContain('Total2.5');
    expect(text).not.toContain('Brass valve');

    state = await h.start('StockAudit');
    pending(state, 'timerConsole');
    state = await h.reply(state, {
      choice: 0,
      values: { time: '12:13', repeat: true, runNow: false, runOnOffDays: true },
    });
    const { generation, target, armed } = state.console!.schedule!;
    expect(armed).toBe(true);
    expect(target).toEqual(expect.any(Number));
    h.setClock(target! + 1);
    state = await h.reply(state, { choice: 2, values: { generation, target } });
    expect(state.console?.lines.join('\n')).toContain('Stock lines counted: 2');
    expect(state.commits).toBe(0);
    state = await h.reply(state, { choice: 1 });
    expect(state).toMatchObject({
      status: 'completed',
      result: { AUDIT_LINES: '2', SESSION: expect.any(String) },
    });
  }));

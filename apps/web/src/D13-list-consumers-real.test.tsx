// @vitest-environment jsdom
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useState } from 'react';
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import {
  batchButtons,
  type BatchDialog,
  type ExecuteQuery,
  type ExecutionReply,
  type ExecutionState,
  type ModelDocument,
} from '@xtea/model';
import { ProjectStore } from '@xtea/storage';
import { capacityDefinition } from '../../../tools/capacity-workload';
import { headerReadCountFixture } from '../../../tests/fixtures/header-read-count';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { openDatabase, transaction } from '../../../packages/storage/src/sqlite';
import { physicalTable, quoteIdentifier } from '../../../packages/storage/src/application-store';
import { createApp } from '../../server/src/app';
import { runtimeFetch } from './runtime-fetch';
import { FunctionPrompt } from './FunctionPrompt';
import { FunctionRunner } from './ApplicationRunner';
import { ExecutionBatch } from './ExecutionBatch';
import { ExecutionHeader } from './ExecutionHeader';
import { DetailTable } from './HeaderDetailRunner';

// Real runtime work (QuickJS, SQLite) can exceed testing-library's 1 s wait under suite load.
configure({ asyncUtilTimeout: 15_000 });

// Only the transport is in-process: every page, cursor, rule and mutation below
// comes from the real Hono routes/ProjectStore, never fabricated HTTP pages.
vi.mock('./runtime-fetch', async (original) => ({
  ...(await original<typeof import('./runtime-fetch')>()),
  runtimeFetch: vi.fn(),
}));
const stores: ProjectStore[] = [];
afterEach(async () => {
  cleanup();
  for (const store of stores.splice(0)) await store.closeExecutions();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
function dom() {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}
function backend(doc: ModelDocument) {
  dom();
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rv-ui-')));
  stores.push(store);
  const id = store.create({ name: 'Real list consumers' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  const app = createApp(store, ['http://localhost'], { devSkipLogin: true }),
    cookies = new Map<string, string>();
  const pages: { url: URL; body: Record<string, unknown>; status: number; data: any }[] = [];
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const headers = new Headers(init?.headers);
    headers.set('Origin', 'http://localhost');
    headers.set('Cookie', [...cookies].map(([k, v]) => k + '=' + v).join('; '));
    const response = await app.request(new Request(url, { ...init, headers }));
    for (const c of response.headers.getSetCookie()) {
      const [pair] = c.split(';'),
        at = pair!.indexOf('=');
      cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    const data = await response.clone().json();
    pages.push({
      url,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : {},
      status: response.status,
      data,
    });
    return response;
  };
  vi.mocked(runtimeFetch).mockImplementation(fetcher);
  const json = async (path: string, body?: unknown) => {
    const r = await fetcher(
      '/api/projects/' + id + path,
      body === undefined
        ? undefined
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
    const data = await r.json();
    expect(r.ok, JSON.stringify(data)).toBe(true);
    return data;
  };
  return {
    store,
    id,
    pages,
    json,
    async start(fn: string) {
      let s: ExecutionState = await json('/execute/' + fn + '/start', {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters:
          doc.functions.find((f) => f.id === fn)?.type === 'XF300'
            ? { TENANT: 2026, CODE: 'A' }
            : {},
      });
      const d = s.pending?.dialog;
      if ((d?.kind === 'batch' || d?.kind === 'selection') && !d.page)
        s = await this.reply(s, {
          action: d.kind === 'batch' ? 'batchQuery' : 'selectionQuery',
          query: {},
          values: {},
          cancel: false,
        });
      return s;
    },
    async reply(
      s: ExecutionState,
      input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery },
    ) {
      return json('/execute/runs/' + s.id + '/reply', {
        stepId: s.pending!.stepId,
        values: {},
        cancel: false,
        ...input,
      }) as Promise<ExecutionState>;
    },
  };
}
function expectNonLiveReadState(container: HTMLElement) {
  const notice = container.querySelector('.runtime-list-read-state');
  expect(notice?.tagName).toBe('P');
  expect(notice?.textContent).toContain('読込済み');
  expect(notice?.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
  expect(notice?.id).toBeTruthy();
  const description = notice!.textContent!.replace(/\s+/g, ' ').trim();
  const table = within(container).getByRole('table', { description });
  expect(table.getAttribute('aria-describedby')?.split(/\s+/)).toContain(notice!.id);
}
function main(extraRule = '') {
  const doc = capacityDefinition(true, 'scripted').documents[0]!;
  for (const f of doc.functions.filter((f) => ['XF100', 'XF110'].includes(f.type)))
    f.attributes.InitialListing = 'T';
  doc.tables[0]!.scripts[0]!.text +=
    "\nsession.setAttribute('READ_TOTAL',String(Number(session.getAttribute('READ_TOTAL')||0)+1));\n" +
    extraRule;
  const f = backend(doc),
    db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    transaction(db, () => {
      const insert = db.prepare(
        'INSERT INTO ' +
          quoteIdentifier(physicalTable(db, doc.id, 'ITEMS')) +
          ' (ID,TITLE,AMOUNT) VALUES (?,?,?)',
      );
      for (let i = 1; i <= 123; i++)
        insert.run(i, i === 1 ? 'ab row 1' : 'a row ' + i, String(i) + '.00');
    });
  } finally {
    db.close();
  }
  return {
    ...f,
    doc,
    list: doc.functions.find((f) => f.type === 'XF100')!,
    batch: doc.functions.find((f) => f.type === 'XF110')!,
  };
}

test('RV-04 real non-retained prompt a → ab → a renews search identity; paging retains it', async () => {
  const f = main();
  const view = render(
    <FunctionPrompt
      id={f.id}
      document={f.doc}
      fn={f.list}
      table={f.doc.tables[0]!}
      parameters={{}}
      onClose={() => {}}
      onReturn={() => {}}
    />,
  );
  await waitFor(() => expect(view.getByText(/読込済み 50件/)).toBeDefined());
  expectNonLiveReadState(view.container);
  const input = view.getByLabelText('候補を検索');
  for (const text of ['a', 'ab', 'a']) {
    const count = f.pages.filter((p) => p.url.pathname.endsWith('/records')).length;
    fireEvent.change(input, { target: { value: text } });
    await waitFor(() => {
      expect(f.pages.filter((p) => p.url.pathname.endsWith('/records')).length).toBeGreaterThan(
        count,
      );
      expect(
        view.getByText(new RegExp('読込済み ' + (text === 'ab' ? 1 : 50) + '件')),
      ).toBeDefined();
    });
  }
  const a = f.pages.filter(
    (p) => p.url.pathname.endsWith('/records') && p.url.searchParams.get('search') === 'a',
  );
  expect(a).toHaveLength(2);
  expect(a[0]!.url.searchParams.get('refresh')).not.toBe(a[1]!.url.searchParams.get('refresh'));
  fireEvent.click(view.getByRole('button', { name: '次へ' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'a row 51' })).toBeDefined());
  const more = f.pages.find((p) => p.url.searchParams.get('more') === 'true')!;
  expect(more.url.searchParams.get('refresh')).toBe(a[1]!.url.searchParams.get('refresh'));
  expect((await f.json('/execute')).session.attributes.READ_TOTAL).toBe('201');
  expect(f.pages.every((p) => p.status === 200)).toBe(true);
});

test('RV-06 real HTTP prompt shows the retention-budget refusal without a partial first page', async () => {
  const f = main(),
    db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const physical = quoteIdentifier(physicalTable(db, f.doc.id, 'ITEMS'));
    db.exec(
      `WITH RECURSIVE n(v) AS (VALUES(124) UNION ALL SELECT v+1 FROM n WHERE v<200001) INSERT INTO ${physical}(ID,TITLE,AMOUNT) SELECT v,'row '||v,'1.00' FROM n`,
    );
  } finally {
    db.close();
  }
  const view = render(
    <FunctionPrompt
      id={f.id}
      document={f.doc}
      fn={f.list}
      table={f.doc.tables[0]!}
      parameters={{}}
      onClose={() => {}}
      onReturn={() => {}}
    />,
  );
  await waitFor(() => expect(view.getByText(/保持上限/)).toBeDefined());
  expect(view.queryByRole('cell', { name: 'row 1' })).toBeNull();
  expect(view.queryByText(/読込済み 50件/)).toBeNull();
  expect(f.pages.some((p) => p.status === 422 && String(p.data.error).includes('保持上限'))).toBe(
    true,
  );
  expect((await f.json('/execute')).session.attributes.READ_TOTAL).toBeUndefined();
});

test('RV-02 real HTTP prompt exposes missing snapshot keys and consumes each source position once', async () => {
  const swap =
    "if(Number(ITEMS_ID.value)===1){var d=instance.createTableOperator('DELETE','ITEMS');d.addKeyValue('ID',40);d.execute();}if(Number(ITEMS_ID.value)===50){var i=instance.createTableOperator('INSERT','ITEMS');i.addValue('ID',40);i.addValue('TITLE','reinserted');i.addValue('AMOUNT','40.00');i.execute();}";
  const f = main(swap),
    view = render(
      <FunctionPrompt
        id={f.id}
        document={f.doc}
        fn={f.list}
        table={f.doc.tables[0]!}
        parameters={{}}
        onClose={() => {}}
        onReturn={() => {}}
      />,
    );
  await waitFor(() => expect(view.getByText(/キーが見つからなかった1件/)).toBeDefined());
  expect(view.getByText(/読込済み 50件（走査 51行）/)).toBeDefined();
  fireEvent.click(view.getByRole('button', { name: '全件を読む' }));
  await waitFor(() => expect(view.getByText(/読込済み 122件（走査 123行）/)).toBeDefined());
  expectNonLiveReadState(view.container);
  expect(view.getByRole('table', { description: /キーが見つからなかった1件/ })).toBeDefined();
  expect(view.getByText(/キーが見つからなかった1件/)).toBeDefined();
  expect((await f.json('/execute')).session.attributes.READ_TOTAL).toBe('122');
  expect(f.pages.every((p) => p.status === 200)).toBe(true);
});

test('RV-03 legacy reload and real record save from page 2 start a fresh first window', async () => {
  const f = main(),
    view = render(
      <FunctionRunner
        id={f.id}
        document={f.doc}
        fn={f.list}
        definitionRevision={1}
        onNavigate={() => {}}
      />,
    );
  await waitFor(() => expect(view.getByRole('cell', { name: 'ab row 1' })).toBeDefined());
  expectNonLiveReadState(view.container);
  fireEvent.click(view.getByRole('button', { name: '次へ' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'a row 51' })).toBeDefined());
  expectNonLiveReadState(view.container);
  fireEvent.click(view.getByRole('button', { name: '再読み込み' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'ab row 1' })).toBeDefined());
  expect(
    f.pages
      .filter((p) => p.url.pathname.endsWith('/records'))
      .at(-1)!
      .url.searchParams.get('offset'),
  ).toBe('0');
  fireEvent.click(view.getByRole('button', { name: '次へ' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'a row 51' })).toBeDefined());
  const row = view.getByRole('row', { name: /a row 51/ });
  fireEvent.click(within(row).getByRole('button', { name: '編集' }));
  const form = await waitFor(() => view.getByRole('dialog', { name: /^測定編集/ }));
  fireEvent.change(within(form).getByLabelText('名称'), { target: { value: 'saved row 51' } });
  fireEvent.click(within(form).getByRole('button', { name: '保存する' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'ab row 1' })).toBeDefined());
  const last = f.pages.filter((p) => p.url.pathname.endsWith('/records')).at(-1)!;
  expect(last.url.searchParams.get('offset')).toBe('0');
  expect(last.data).toMatchObject({ loadedCount: 50, readCount: 50, offset: 0 });
  expect(f.pages.every((p) => p.status === 200)).toBe(true);
});

/** Project the switched main selection onto the batch test view. No rows,
 * selected keys, replies or database effects are manufactured. */
function batchTestDialog(
  s: ExecutionState,
  document: ModelDocument,
  query?: ExecuteQuery,
): BatchDialog {
  const dialog = s.pending?.dialog;
  if (dialog?.kind === 'batch') return dialog;
  if (dialog?.kind !== 'selection') throw Error('No retained batch selection');
  const fn = document.functions.find((fn) => fn.id === dialog.functionId);
  if (fn?.type !== 'XF110') throw Error('No retained XF110 selection');
  return {
    ...dialog,
    kind: 'batch',
    stage: 'main',
    parameters: {},
    filters: {},
    query,
    rows: [],
    selected: [],
    editOffset: 0,
    editable: [],
    lists: [],
    choices: {},
    metadata: dialog.metadata ?? { filterDefaults: {}, filterPromptLists: {}, fieldChoices: {} },
    buttons: batchButtons(document, fn, 'main'),
    dependencies: [],
  };
}

test('RV-03 real batch search after read-all clears readAll and source/display offsets', async () => {
  const f = main();
  let initial = await f.start(f.batch.id);
  let latestQuery: ExecuteQuery | undefined;
  if (initial.pending?.dialog.kind === 'selection') {
    // The switched initial page is automatic. Establish an explicit query
    // tuple before issuing a continuation with the HTTP schema's defaults.
    latestQuery = { search: '', direction: 'asc', offset: 0 };
    initial = await f.reply(initial, { action: 'batchQuery', query: latestQuery });
  }
  let latest = initial;
  function Harness() {
    const [s, set] = useState(initial),
      [busy, setBusy] = useState(false);
    const d = batchTestDialog(s, f.doc, latestQuery);
    return (
      <ExecutionBatch
        key={s.pending!.stepId}
        id={f.id}
        document={f.doc}
        dialog={d}
        busy={busy}
        error=""
        onReply={(input) => {
          setBusy(true);
          void f
            .reply(s, input)
            .then((n) => {
              latest = n;
              latestQuery = input.query;
              set(n);
            })
            .finally(() => setBusy(false));
        }}
      />
    );
  }
  const view = render(<Harness />);
  expectNonLiveReadState(view.container);
  fireEvent.click(view.getByRole('button', { name: '全件を読む' }));
  await waitFor(() => expect(view.getByText(/読込済み 123件/)).toBeDefined());
  expectNonLiveReadState(view.container);
  fireEvent.click(view.getByRole('button', { name: '検索' }));
  await waitFor(() => expect(view.getByText(/読込済み 50件/)).toBeDefined());
  const d = batchTestDialog(latest, f.doc, latestQuery);
  expect(d.page).toMatchObject({ loadedCount: 50, readCount: 50, offset: 0 });
  expect(d.query?.readAll).toBeUndefined();
  expect(d.query?.more).toBeUndefined();
});

test('RV-04 real XF300 same-condition re-search reruns BR/AR/AS, while cached page redisplay does not', async () => {
  const m = headerReadCountFixture('RealHeader');
  m.header.details[0]!.attributes.InitialReadCount = '0';
  m.header.details[0]!.scripts.push(
    headerRule(`${m.rows.id}_LABEL.setValue('visit '+instance.getVariant('reads'));`, 'AR', 'AR()'),
  );
  m.header.scripts.find((s) => s.phase === 'AS()')!.text +=
    `\n${m.table.id}_TITLE.setValue(String(instance.getVariant('reads')));`;
  const f = backend(m.document);
  f.store.writeApplicationRecord(f.id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'Parent' },
  });
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    const insert = db.prepare(
      'INSERT INTO ' +
        quoteIdentifier(physicalTable(db, m.document.id, m.rows.id)) +
        ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
    );
    for (let i = 1; i <= 3; i++) insert.run(2026, 'A'.padEnd(8), i, 'row ' + i, String(i) + '.00');
  } finally {
    db.close();
  }
  const initial = await f.start(m.header.id);
  let latest = initial;
  function Harness() {
    const [s, set] = useState(initial);
    const d = s.pending!.dialog;
    if (d.kind !== 'header') throw Error(JSON.stringify(s));
    return (
      <>
        <output data-testid="summary">{d.header.values[m.table.id + '.TITLE']}</output>
        <ExecutionHeader
          id={f.id}
          document={m.document}
          dialog={d}
          busy={false}
          error=""
          onQuery={(query) => {
            void f.reply(s, { action: 'headerQuery', query }).then((n) => {
              latest = n;
              set(n);
            });
          }}
          onPrompt={() => {}}
          onTab={() => {}}
          onButton={() => {}}
          onRow={() => {}}
          onLink={() => {}}
          onRows={() => {}}
          onCheck={() => {}}
          onClose={() => {}}
        />
      </>
    );
  }
  const view = render(<Harness />);
  expect(view.getByRole('cell', { name: 'visit 1' })).toBeDefined();
  expectNonLiveReadState(view.container);
  expect(view.getByText(/読取・見出し集計完了/)).toBeDefined();
  expect(view.getByTestId('summary').textContent).toBe('3');
  fireEvent.click(view.getByRole('button', { name: '明細を再検索' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'visit 4' })).toBeDefined());
  expect(view.getByTestId('summary').textContent).toBe('6');
  expectNonLiveReadState(view.container);
  const d = latest.pending!.dialog;
  if (d.kind !== 'header') throw Error('No header');
  latest = await f.reply(latest, { action: 'headerQuery', query: { ...d.query, offset: 0 } });
  const done = await f.reply(latest, { cancel: true });
  expect(done.result).toMatchObject({ READS: 6, SUMMARIES: 2 });
});

test('existing non-retained detail preview still navigates filtered pages', async () => {
  const m = headerReadCountFixture('PreviewPages');
  // This existing stateless consumer uses a data-only definition, not the
  // native-frame fixture's retained-cell identity assertions.
  for (const detail of m.header.details) detail.scripts = [];
  m.header.scripts = [];
  const f = backend(m.document);
  f.store.writeApplicationRecord(f.id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'Parent' },
  });
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    transaction(db, () => {
      const insert = db.prepare(
        'INSERT INTO ' +
          quoteIdentifier(physicalTable(db, m.document.id, m.rows.id)) +
          ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
      );
      for (let i = 1; i <= 123; i++)
        insert.run(2026, 'A'.padEnd(8), i, 'row ' + i, String(i) + '.00');
    });
  } finally {
    db.close();
  }
  const view = render(
    <>
      <p id="preview-context">Preview context.</p>
      <p id="preview-scope">Preview scope.</p>
      <DetailTable
        id={f.id}
        document={m.document}
        fn={m.header}
        detail={m.header.details[0]!}
        headerKey={{ TENANT: '2026', CODE: 'A' }}
        aria-describedby="preview-context preview-scope"
      />
    </>,
  );
  await waitFor(() => expect(view.getByRole('cell', { name: 'row 1' })).toBeDefined());
  expect(view.getByRole('table', { description: 'Preview context. Preview scope.' })).toBeDefined();
  fireEvent.change(view.getByLabelText('明細を検索'), { target: { value: 'row' } });
  await waitFor(() => {
    expect(f.pages.some((p) => (p.body.query as any)?.search === 'row')).toBe(true);
    expect(view.getByRole('button', { name: '次へ' })).toBeDefined();
  });
  fireEvent.click(view.getByRole('button', { name: '次へ' }));
  await waitFor(() => expect(view.getByRole('cell', { name: 'row 51' })).toBeDefined());
  expect((f.pages.at(-1)!.body.query as any).offset).toBe(50);
  expect(view.getByRole('table', { description: 'Preview context. Preview scope.' })).toBeDefined();
});

for (const modify of [false, true])
  test(`RV-05 real batch checkbox ${modify ? 'expires after a row change' : 'survives an unrelated log write'} on the next source page`, async () => {
    const code =
      "if(Number(ITEMS_ID.value)===75){var log=instance.createTableOperator('INSERT','LINES');log.addValue('OWNER',75);log.addValue('SEQ',1);log.addValue('LABEL','read');log.execute();" +
      (modify
        ? "var op=instance.createTableOperator('UPDATE','ITEMS');op.addValue('TITLE','changed');op.addKeyValue('ID',1);op.execute();"
        : '') +
      '}';
    const f = main(code),
      initial = await f.start(f.batch.id);
    let latest = initial;
    function Harness() {
      const [s, set] = useState(initial),
        [busy, setBusy] = useState(false);
      const d = batchTestDialog(s, f.doc);
      return (
        <ExecutionBatch
          key={s.pending!.stepId}
          id={f.id}
          document={f.doc}
          dialog={d}
          busy={busy}
          error=""
          onReply={(input) => {
            setBusy(true);
            void f
              .reply(s, input)
              .then((n) => {
                latest = n;
                set(n);
              })
              .finally(() => setBusy(false));
          }}
        />
      );
    }
    const view = render(<Harness />);
    fireEvent.click(view.getByRole('checkbox', { name: '1行を選択' }));
    await waitFor(() => {
      expect(view.getByText(/1件を選択/)).toBeDefined();
      expect((view.getByRole('button', { name: '次のページ' }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    fireEvent.click(view.getByRole('button', { name: '次のページ' }));
    await waitFor(() => expect(view.getByRole('cell', { name: 'a row 51' })).toBeDefined());
    expect(view.getByText(new RegExp('^' + (modify ? 0 : 1) + '件を選択'))).toBeDefined();
    await waitFor(() =>
      expect((view.getByRole('button', { name: '前のページ' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(view.getByRole('button', { name: '前のページ' }));
    await waitFor(() => expect(view.getByRole('cell', { name: 'ab row 1' })).toBeDefined());
    expect((view.getByRole('checkbox', { name: '1行を選択' }) as HTMLInputElement).checked).toBe(
      !modify,
    );
    if (modify) {
      const d = latest.pending!.dialog;
      if (d.kind !== 'batch') throw Error('No batch');
      expect(d.selected).toHaveLength(0);
    }
  });

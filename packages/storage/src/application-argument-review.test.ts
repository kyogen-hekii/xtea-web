import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction, type ExecutionReply, type ExecutionState } from '@xtea/model';
import { argumentContractsFixture } from '../../../tests/fixtures/argument-contracts';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

type Fixture = ReturnType<typeof argumentContractsFixture>;
function setup(configure: (m: Fixture) => void) {
  const m = argumentContractsFixture('ReviewContracts');
  configure(m);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-argument-review-')));
  const id = store.create({ name: 'R30 review regressions' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  store.writeApplicationRecord(id, m.edit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'original' },
  });
  store.writeApplicationRecord(
    id,
    m.document.functions.find((fn) => fn.id.endsWith('_TASK_EDIT'))!.id,
    'create',
    {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'original detail' },
    },
  );
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      m.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: m.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, m.document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        attributes: structuredClone(store.activeApplication(id, 'owner').session.attributes),
      };
    } finally {
      db.close();
    }
  };
  return { ...m, store, id, start, reply, snapshot };
}

const malformed = {
  missing: "instance.returnMap.remove('RETURN_CODE');",
  null: "instance.returnMap.put('RETURN_CODE',null);",
  object: "instance.returnMap.put('RETURN_CODE',{});",
} as const;
type Malformed = keyof typeof malformed;
type Screen = 'XF100' | 'XF200' | 'XF300';
type Path =
  | 'cancel'
  | 'exit'
  | 'null'
  | 'call-route'
  | 'header-route'
  | 'add-route'
  | 'linked-route'
  | 'prompt-route';
const paths: { type: Screen; path: Path }[] = [
  ...(['cancel', 'exit', 'null', 'call-route', 'linked-route', 'prompt-route'] as const).map(
    (path) => ({ type: 'XF100' as const, path }),
  ),
  { type: 'XF200', path: 'cancel' },
  ...(
    [
      'cancel',
      'exit',
      'call-route',
      'header-route',
      'add-route',
      'linked-route',
      'prompt-route',
    ] as const
  ).map((path) => ({ type: 'XF300' as const, path })),
];
function insert(m: Fixture, code: string) {
  return `var op=instance.createTableOperator('Insert','${m.table.id}');op.setValueOf('TENANT',2026);op.setValueOf('CODE','${code}');op.setValueOf('TITLE','pending ${code}');op.execute();`;
}
function configureScreen(m: Fixture, type: Screen, path: Path, bad: Malformed) {
  const screen = type === 'XF100' ? m.list : type === 'XF200' ? m.edit : m.header;
  m.root.scripts = [
    headerRule(
      `
    session.setAttribute('parent-pending','discard me');${insert(m, 'B')}
    instance.parmMap.put('TENANT',2026);instance.parmMap.put('CODE','A');
    instance.callFunction('${screen.id}');
  `,
      'execute',
    ),
  ];
  screen.scripts = [
    headerRule(
      `
    if(!instance.getVariant('review-write')) {
      instance.setVariant('review-write',true);session.setAttribute('screen-pending','discard me');${insert(m, 'C')}
    }
    ${malformed[bad]}
  `,
      type === 'XF100' ? 'BR' : 'AR',
    ),
  ];
  m.child.scripts = [headerRule("instance.returnMap.put('RETURN_TO','MENU');", 'execute')];
  m.header.attributes.HeaderFunction = m.child.id;
  m.list.buttons = [
    { caption: 'Exit', action: 'EXIT', number: '10', position: 0 },
    { caption: 'Null', action: 'NULL', number: '8', position: 1 },
    { caption: 'Call', action: `CALL(${m.child.id})`, number: '9', position: 2 },
  ];
  m.list.columns[0]!.options = `LINKED_CALL(${m.child.id})`;
  m.header.details[0]!.columns.find((column) => column.source === m.rows.id + '.LABEL')!.options =
    `LINKED_CALL(${m.child.id})`;
  if (path === 'prompt-route') {
    const lookup = newFunction('ReviewLookup', m.table, 'XF100');
    // A valid child checkpoint would intentionally commit shared caller writes. Use native
    // code 99 here so the only attempted automatic commit is the malformed parent close.
    lookup.scripts = [
      headerRule(
        "instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_TO','MENU');",
        'BR',
      ),
    ];
    m.document.functions.push(lookup);
    const filter = {
      source: (type === 'XF100' ? m.table : m.rows).id + '.TITLE',
      caption: 'Prompt',
      visible: true,
      options: `PROMPT_CALL(${lookup.id})`,
    };
    if (type === 'XF100') m.list.filters = [filter];
    else m.header.details[0]!.filters = [{ ...filter, source: m.rows.id + '.LABEL' }];
  }
  return screen;
}

for (const { type, path } of paths)
  test.each(Object.keys(malformed) as Malformed[])(
    `RV-01 ${type} ${path}: %s code cannot commit parent/screen data, versions, audits or session`,
    async (bad) => {
      const f = setup((m) => configureScreen(m, type, path, bad));
      const before = f.snapshot();
      let s = await f.start();
      expect(s.status, s.error).toBe('waiting');
      let selection: NonNullable<ExecutionReply['selection']> | undefined;
      if (type === 'XF100') {
        const page = f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner');
        selection = { key: page.records[0]!.key, revision: page.records[0]!.revision };
      } else if (type === 'XF300' && path === 'linked-route') {
        const dialog = s.pending!.dialog;
        if (dialog.kind !== 'header') throw Error('header expected');
        selection = {
          key: dialog.page!.records[0]!.key,
          revision: dialog.page!.records[0]!.revision,
        };
      }
      switch (path) {
        case 'cancel':
          s = await f.reply(s, { cancel: true });
          break;
        case 'exit': {
          const dialog = s.pending!.dialog;
          if (dialog.kind !== 'header' && dialog.kind !== 'selection')
            throw Error('screen expected');
          s = await f.reply(s, {
            action: type === 'XF100' ? 'selectionButton' : 'headerButton',
            source: dialog.buttons!.find((button) => button.action === 'EXIT')!.id,
          });
          break;
        }
        case 'null':
          s = await f.reply(s, { action: 'returnNull' });
          break;
        case 'call-route':
        case 'header-route':
        case 'add-route': {
          const dialog = s.pending!.dialog;
          if (dialog.kind !== 'header' && dialog.kind !== 'selection')
            throw Error('screen expected');
          const action =
            path === 'header-route'
              ? 'HEADER'
              : path === 'add-route'
                ? 'ADD'
                : `CALL(${f.child.id}`;
          s = await f.reply(s, {
            action: type === 'XF100' ? 'selectionButton' : 'headerButton',
            source: dialog.buttons!.find((button) => button.action.startsWith(action))!.id,
          });
          break;
        }
        case 'linked-route':
          s = await f.reply(s, {
            action: type === 'XF100' ? 'selectionLink' : 'headerLink',
            source:
              type === 'XF100'
                ? f.list.columns[0]!.source
                : JSON.stringify([
                    f.header.details[0]!.id,
                    f.header.details[0]!.columns.findIndex(
                      (column) => column.source === f.rows.id + '.LABEL',
                    ),
                  ]),
            selection,
          });
          break;
        case 'prompt-route':
          s = await f.reply(s, {
            action: type === 'XF100' ? 'selectionPrompt' : 'headerPrompt',
            source: type === 'XF100' ? f.table.id + '.TITLE' : f.rows.id + '.LABEL',
            values: { '0': '' },
          });
          expect(s.pending?.dialog.kind).toBe('selection');
          f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner');
          s = await f.reply(s, { cancel: true });
          break;
      }
      // Existing prompt/LINKED error policy keeps the frame open with a visible diagnosis.
      if (s.status === 'waiting') {
        expect(s.pending!.dialog.message).toContain('RETURN_CODE');
        expect(s.commits).toBe(0);
        s = await f.reply(s, { cancel: true });
      }
      expect(s.status, s.error).toBe('failed');
      expect(s.error).toContain('RETURN_CODE');
      expect(s.commits).toBe(0);
      expect(f.snapshot()).toEqual({
        ...before,
        attributes: {
          ...before.attributes,
          'parent-pending': 'discard me',
          'screen-pending': 'discard me',
        },
      });
    },
  );

// Native row reply/RETURN_ROWS construct a valid code before close. Do not validate the
// transient malformed read-rule map too early or reject these legitimate repairs.
test.each(['XF100-single', 'XF100-multiple', 'XF300-row', 'XF300-rows'] as const)(
  'RV-01 %s constructs its own valid code before automatic commit',
  async (path) => {
    const isList = path.startsWith('XF100');
    const multiple = path.endsWith('multiple') || path.endsWith('rows');
    const f = setup((m) => {
      configureScreen(m, isList ? 'XF100' : 'XF300', 'cancel', 'missing');
      if (multiple) {
        if (isList)
          m.list.buttons.push({ caption: 'Rows', action: 'RETURN_ROWS', number: '7', position: 3 });
        else
          m.header.details[0]!.buttons.push({
            caption: 'Rows',
            action: 'RETURN_ROWS',
            number: '7',
            position: 4,
          });
      }
      m.header.details[0]!.attributes.DetailFunction = '';
    });
    let s = await f.start({ RETURN_TO: 'MENU' });
    let row;
    if (isList)
      row = f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner').records[0]!;
    else {
      const dialog = s.pending!.dialog;
      if (dialog.kind !== 'header') throw Error('header expected');
      row = dialog.page!.records[0]!;
    }
    const selection = { key: row.key, revision: row.revision };
    if (!isList && multiple) s = await f.reply(s, { action: 'headerCheck', selection });
    s = await f.reply(s, {
      action: isList
        ? multiple
          ? 'returnRows'
          : undefined
        : multiple
          ? 'headerRows'
          : 'headerRow',
      selection: multiple ? undefined : selection,
      selections: multiple ? [selection] : undefined,
    });
    expect(s.status, s.error).toBe('completed');
    expect(s.result?.RETURN_CODE).toBe(multiple ? '10' : '00');
    expect(s.commits).toBe(1);
    const after = f.snapshot();
    expect(after.rows[0]).toHaveLength(3);
    expect(after.attributes).toMatchObject({
      'parent-pending': 'discard me',
      'screen-pending': 'discard me',
    });
  },
);

test.each(['XF100', 'XF300'] as const)(
  'RV-01 %s failure preserves an earlier explicit checkpoint, not later automatic writes',
  async (type) => {
    const f = setup((m) => {
      configureScreen(m, type, 'cancel', 'null');
      m.root.scripts[0]!.text =
        `${insert(m, 'K')}session.setAttribute('checkpoint','kept');instance.commit();` +
        m.root.scripts[0]!.text;
    });
    let s = await f.start();
    if (type === 'XF100') f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner');
    const checkpoint = f.snapshot();
    expect(checkpoint.rows[0]).toHaveLength(2);
    // The active waiting-frame API exposes the entry snapshot, not later checkpoints.
    checkpoint.attributes = {
      checkpoint: 'kept',
      'parent-pending': 'discard me',
      'screen-pending': 'discard me',
    };
    s = await f.reply(s, { cancel: true });
    expect(s.status).toBe('failed');
    expect(s.error).toContain('RETURN_CODE');
    expect(s.commits).toBe(1);
    expect(f.snapshot()).toEqual(checkpoint);
  },
);

test.each(['XF100', 'XF300'] as const)(
  'RV-01 %s compares valid scalar codes to string 99 without coercing their type',
  async (type) => {
    for (const code of [99, { $xteaLong: '99' }]) {
      const f = setup((m) => {
        const screen = configureScreen(m, type, 'cancel', 'missing');
        screen.scripts[0]!.text = screen.scripts[0]!.text.replace(
          malformed.missing,
          "instance.returnMap.put('RETURN_CODE',instance.parmMap.get('SCALAR_CODE'));",
        );
      });
      let s = await f.start({ SCALAR_CODE: code });
      if (type === 'XF100') f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner');
      s = await f.reply(s, { cancel: true });
      expect(s.status, s.error).toBe('completed');
      expect(s.commits).toBe(1);
      expect(s.result?.RETURN_CODE).toEqual(code);
      expect(f.snapshot().rows[0]).toHaveLength(3);
    }
  },
);

test('RV-01 XF100 NULL keeps valid code 99 and skips automatic commit', async () => {
  const f = setup((m) => {
    const screen = configureScreen(m, 'XF100', 'null', 'missing');
    screen.scripts[0]!.text = screen.scripts[0]!.text.replace(
      malformed.missing,
      "instance.returnMap.put('RETURN_CODE','99');",
    );
  });
  const before = f.snapshot();
  let s = await f.start();
  f.store.queryExecution(f.id, s.id, s.pending!.stepId, {}, 'owner');
  s = await f.reply(s, { action: 'returnNull' });
  expect(s.commits).toBe(0);
  expect(s.error ?? '').not.toContain('RETURN_CODE');
  expect(f.snapshot()).toEqual({
    ...before,
    attributes: {
      ...before.attributes,
      'parent-pending': 'discard me',
      'screen-pending': 'discard me',
    },
  });
});

function scriptCase(text: string) {
  return setup((m) => {
    m.root.scripts = [headerRule(text, 'execute')];
  });
}
test('RV-02 values.removeAll removes all duplicates (including null and equivalent Long), updates live views and supports self removal', async () => {
  const f = scriptCase(`
    var m=new instance.parmMap.constructor({a:0,b:0,c:null,d:null,e:'',f:'',g:'keep'});
    var keys=m.keySet(),values=m.values(),entries=m.entrySet();
    if(!values.removeAll([0,null]) || m.size()!==3 || keys.contains('a') || keys.contains('d') || entries.size()!==3) throw Error('RV-02 duplicate values left');
    if(values.removeAll([0,null])) throw Error('RV-02 wrong changed flag');
    m.put('long1',instance.parmMap.get('A'));m.put('long2',instance.parmMap.get('B'));
    if(!values.removeAll([instance.parmMap.get('B')]) || m.containsKey('long1') || m.containsKey('long2')) throw Error('RV-02 equivalent values left');
    var other=new m.constructor({x:'',y:''});
    if(!values.removeAll(other.values()) || values.contains('') || m.size()!==1) throw Error('RV-02 live input view');
    if(!values.removeAll(values) || !keys.isEmpty() || !entries.isEmpty()) throw Error('RV-02 self removal');
    m.put('new',0);if(!values.contains(0) || !keys.contains('new') || !entries.contains(entries.iterator().next())) throw Error('RV-02 detached view');
  `);
  const s = await f.start({
    A: { $xteaLong: '9223372036854775807' },
    B: { $xteaLong: '9223372036854775807' },
  });
  expect(s.status, s.error).toBe('completed');
});

test('RV-03 equivalent boxed Long keys share one entry through overwrite/default/replace/compute/merge/remove and collection views', async () => {
  const f = scriptCase(`
    var a=instance.parmMap.get('A'),b=instance.parmMap.get('B');
    if(a===b) throw Error('test needs separately boxed Long objects');
    var m=new instance.parmMap.constructor(),keys=m.keySet(),values=m.values(),entries=m.entrySet();
    m.put(a,'first');if(m.get(b)!=='first' || !m.containsKey(b) || m.getOrDefault(b,'absent')!=='first') throw Error('RV-03 equivalent lookup');
    var iterator=keys.iterator();
    if(m.put(b,'second')!=='first' || m.size()!==1 || iterator.next()!==a) throw Error('RV-03 duplicate/replaced key identity');
    if(!keys.contains(b) || !m.replace(b,'second','third') || m.putIfAbsent(b,'no')!=='third') throw Error('RV-03 default operations');
    if(m.computeIfPresent(b,(k,v)=>v+'!')!=='third!' || m.merge(b,'+', (v,x)=>v+x)!=='third!+') throw Error('RV-03 remapping');
    var equivalent=new m.constructor();equivalent.put(b,'third!+');
    if(!m.equals(equivalent) || m.hashCode()!==equivalent.hashCode() || !keys.equals(equivalent.keySet()) || !entries.equals(equivalent.entrySet())) throw Error('RV-03 equality/hash');
    var entry=equivalent.entrySet().iterator().next();
    if(!entries.contains(entry) || !entries.remove(entry) || !m.isEmpty()) throw Error('RV-03 entry view');
    m.put(a,null);if(!keys.remove(b) || !m.isEmpty()) throw Error('RV-03 key view');
    m.computeIfAbsent(a,()=>0);if(!m.remove(b,0) || !m.isEmpty()) throw Error('RV-03 conditional removal');
    m.put(a,1);if(m.remove(b)!==1 || !m.isEmpty()) throw Error('RV-03 removal');
    m.put(a,2);if(m.computeIfAbsent(b,()=>{throw Error('equivalent key missed')})!==2 || m.compute(b,(k,v)=>v+1)!==3) throw Error('RV-03 compute');
    m.replaceAll((k,v)=>{if(k!==a) throw Error('canonical key lost');return v+1;});
    var copy=m.clone();var copied=new m.constructor();copied.putAll(m);
    if(copy.get(b)!==4 || copied.get(b)!==4 || copied.keySet().retainAll([b]) || !copied.keySet().removeAll([b])) throw Error('RV-03 copy/bulk removal');
  `);
  const s = await f.start({
    A: { $xteaLong: '9223372036854775807' },
    B: { $xteaLong: '9223372036854775807' },
  });
  expect(s.status, s.error).toBe('completed');
});

test('RV-03 numeric key equality distinguishes Double signed zero and Long/Double types, but equates Long zero representations and NaNs', async () => {
  const f = scriptCase(`
    var m=new instance.parmMap.constructor();m.put(0,'plus');m.put(-0,'minus');m.put(NaN,'nan');m.put(Number('invalid'),'nan overwrite');
    m.put(instance.parmMap.get('A'),'long zero');
    if(m.size()!==4 || m.get(0)!=='plus' || m.get(-0)!=='minus' || m.get(NaN)!=='nan overwrite' || m.get(instance.parmMap.get('B'))!=='long zero') throw Error('RV-03 numeric equality');
    if(!m.keySet().remove(instance.parmMap.get('B')) || m.size()!==3) throw Error('RV-03 zero Long removal');
  `);
  const s = await f.start({ A: { $xteaLong: '0' }, B: { $xteaLong: '-0' } });
  expect(s.status, s.error).toBe('completed');
});

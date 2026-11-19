import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ModelFunction,
  type ModelScript,
} from '@xtea/model';
import {
  assembleScript,
  inspectDocumentStartIssues,
  startScriptSource,
  scriptFunctionsText,
} from './application-script-source';
import * as syntax from './application-script-syntax';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { RuleExecution } from './application-rule-execution';
import { bindSession, newRuntimeSession } from './application-session';

const script = (text: string, event = 'AR'): ModelScript => ({
  id: event,
  name: event,
  event,
  phase: '',
  attributes: {},
  text,
});
const boundaries = [
  ['empty', '', 0],
  ['whitespace', ' ', 1],
  ['comment', '// body', 0],
  ['terminated', '// body\n', 1],
] as const;
const types = ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'] as const;
function setup(type: ModelFunction['type']) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-source-boundary-')));
  const id = store.create({ name: 'Source boundary' }).id;
  const document = newDocument('runtime', 'SourceBoundary', 'Source boundary');
  const table = newTable('ROWS', 'Rows');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const fn = newFunction('Entry', table, 'XF200');
  document.tables = [table];
  document.functions = [fn];
  document.scripts = [
    script(
      "session.setAttribute('RAN',Number(session.getAttribute('RAN')||0)+1);function sharedHelper(){return 'hoisted';}",
      'ScriptFunctions',
    ),
  ];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  // Low-level owner-binding matrix: no UI/dispatcher parity is claimed here.
  fn.type = type;
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  const session = newRuntimeSession(db, document, 1);
  bindSession(db, session, document);
  const rules = new RuleExecution(db, document, fn.id);
  if (type === 'XF390') rules.initialize(table, { ID: 'one' }, {});
  return { db, rules, session, document, table };
}

test('RV04/RV07/RV08 joins nonempty Web rules at statement boundaries but preserves the raw shared boundary', () => {
  expect(assembleScript('', 'sideEffect();')).toBeUndefined();
  expect(assembleScript(' ', 'sideEffect();')).toBe(' sideEffect();');
  expect(assembleScript('// body', 'sideEffect();')).toBe('// bodysideEffect();');
  expect(assembleScript('// body\n', 'sideEffect();')).toBe('// body\nsideEffect();');
  expect(assembleScript('', 'sideEffect();', true)).toBe('sideEffect();');
  expect(startScriptSource([script('// first'), script(''), script('second;')], 'shared();')).toBe(
    '// first\n;\nsecond;shared();',
  );
  expect(startScriptSource([script('first;'), script('// last'), script('')], 'shared();')).toBe(
    'first;\n;\n// lastshared();',
  );
  expect(startScriptSource([script('var amount = 1'), script('+2;')], '')).toBe(
    'var amount = 1\n;\n+2;',
  );
  expect(startScriptSource([script(''), script('')], 'shared();')).toBeUndefined();
  expect(
    scriptFunctionsText([
      script('first', 'ScriptFunctions'),
      { ...script('held', 'ScriptFunctions'), attributes: { Hold: 'T' } },
      script('other', 'LoginScript'),
      script('second', 'ScriptFunctions'),
    ]),
  ).toBe('firstsecond');
});

test.each(['count', 'source size'] as const)(
  'plan preview reports its document %s limit and defers unchecked rules to apply',
  async (limit) => {
    const document = newDocument('runtime', 'Limits', 'Limits');
    const spy = vi.spyOn(syntax, 'checkScriptSyntax').mockResolvedValue({
      status: 'valid',
      line: 1,
      column: 1,
      selectionStart: 0,
      selectionEnd: 0,
    });
    const checks = limit === 'count' ? 64 : 1;
    // Spread work over functions: the limit is per document, not per function.
    const size = limit === 'count' ? 1 : Math.ceil(syntax.SCRIPT_SYNTAX_MAX_TEXT / 2) + 1;
    document.functions = Array.from({ length: checks + 1 }, (_, i) => ({
      ...newFunction(`fn${i}`, newTable('Dummy', ''), 'XF000'),
      scripts: [script(' '.repeat(size), 'execute')],
    }));
    try {
      expect(await inspectDocumentStartIssues(document)).toEqual([
        {
          code: 'start-script',
          document: document.id,
          target: `fn${checks}`,
          severity: 'warning',
          message: expect.stringContaining('構文検査上限'),
        },
      ]);
      expect(spy).toHaveBeenCalledTimes(checks);
    } finally {
      spy.mockRestore();
    }
  },
);

test('the assembled XF000 check counts against the existing document source budget', async () => {
  const document = newDocument('runtime', 'JoinedLimit', 'JoinedLimit');
  const fn = newFunction('Start', newTable('Dummy', ''), 'XF000');
  const body = ' '.repeat(600_000);
  fn.scripts = [script(body, 'execute'), script(body, 'execute')];
  document.functions = [fn];
  const spy = vi.spyOn(syntax, 'checkScriptSyntax').mockResolvedValue({
    status: 'valid',
    line: 1,
    column: 1,
    selectionStart: 0,
    selectionEnd: 0,
  });
  try {
    expect(await inspectDocumentStartIssues(document)).toEqual([
      {
        code: 'start-script',
        document: document.id,
        target: fn.id,
        severity: 'warning',
        message: expect.stringContaining('起動プログラム (結合後): 文書の起動ルールの構文検査上限'),
      },
    ]);
    expect(spy).toHaveBeenCalledTimes(2);
  } finally {
    spy.mockRestore();
  }
});

for (const type of types) {
  test(`RV04 ${type} actual rule assembly skips empty, preserves whitespace/comments and hoists shared declarations`, () => {
    const f = setup(type);
    try {
      f.rules.run([script("instance.returnMap.put('HOIST',sharedHelper());")], 'hoisting');
      expect(f.rules.returnMap().HOIST).toBe('hoisted');
      for (const [name, body, count] of boundaries) {
        const before = Number(f.session.attributes.RAN ?? 0);
        f.rules.run([script(body)], name);
        expect(Number(f.session.attributes.RAN ?? 0) - before, name).toBe(count);
      }
      const before = f.session.attributes.RAN;
      f.rules.run([], 'zero bodies');
      expect(f.session.attributes.RAN).toBe(before);
    } finally {
      f.rules.close();
      f.db.close();
    }
  });
  test(`RV04 ${type} dynamic assembly retains owner-specific empty guard and exact comment boundary`, () => {
    const f = setup(type);
    try {
      f.rules.close();
      for (const [name, body, count] of boundaries) {
        // Cache owners keep their first successful Internal Script. Separate
        // owners isolate lexical cases; existing cache/lifetime tests stay selected.
        const rules = new RuleExecution(f.db, f.document, 'Entry');
        try {
          if (type === 'XF390') rules.initialize(f.table, { ID: 'one' }, {});
          rules.run(
            [
              script(
                `var before=Number(session.getAttribute('RAN')||0);instance.executeScript(${JSON.stringify(body)});instance.returnMap.put('DELTA',Number(session.getAttribute('RAN')||0)-before);`,
              ),
            ],
            name,
          );
          expect(rules.returnMap().DELTA, name).toBe(body === '' && type === 'XF000' ? 1 : count);
        } finally {
          rules.close();
        }
      }
    } finally {
      f.rules.close();
      f.db.close();
    }
  });
}

test('RV04 TableEvaluator evalScript uses the same raw boundary and exact empty guard', () => {
  const f = setup('XF200');
  try {
    for (const [name, body, count] of boundaries) {
      f.rules.run(
        [
          script(
            `var before=Number(session.getAttribute('RAN')||0);var ev=instance.createTableEvaluator('${f.table.id}');ev.evalScript('boundary',${JSON.stringify(body)});instance.returnMap.put('DELTA',Number(session.getAttribute('RAN')||0)-before);`,
          ),
        ],
        name,
      );
      expect(f.rules.returnMap().DELTA, name).toBe(count);
    }
  } finally {
    f.rules.close();
    f.db.close();
  }
});

test('RV04 Session LoginScript evaluates its own text only, never shared code', () => {
  const f = setup('XF200');
  try {
    f.rules.run([script("session.setAttribute('LOGIN','yes');", 'LoginScript')], 'login');
    expect(f.session.attributes.LOGIN).toBe('yes');
    expect(f.session.attributes.RAN).toBeUndefined();
  } finally {
    f.rules.close();
    f.db.close();
  }
});

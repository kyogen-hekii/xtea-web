import { expect, test } from 'vite-plus/test';
import {
  newTable,
  newDocument,
  newFunction,
  validateApplication,
  type ModelScript,
} from './application';
import { definitionDiagnostics } from './definition-diagnostics';
import {
  moveScript,
  appendScript,
  scriptContexts,
  scriptEventPlan,
  scriptTargets,
  scriptTargetProblems,
  tableScriptContexts,
  functionScriptContexts,
  matchesRuleEvent,
} from './script-events';
const rule = (id: string, event = 'AR', phase = 'AR()'): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text: '// 日本語\r\nvar a = "😀";',
  attributes: { Unknown: id, Order: '10', EventP: event, EventR: phase },
});
test('integrated XF310 deletion has supported native wildcard and after targets', () => {
  const context = { type: 'XF310', role: 'header' as const };
  const targets = scriptTargets(context);
  expect(targets.find((target) => target.events === 'BD' && target.phase === '')).toMatchObject({
    supported: true,
    wildcard: true,
  });
  expect(targets.find((target) => target.events === 'AD' && target.phase === '')).toMatchObject({
    supported: true,
  });
  expect(scriptTargetProblems(rule('delete', 'BD', ''), [context])).toEqual([]);
  expect(matchesRuleEvent(rule('native', 'BD', 'AS()'), 'BD', '', true)).toBe(true);
  expect(matchesRuleEvent(rule('exact', 'BD', 'AS()'), 'BD', '')).toBe(false);
});
const table = () => {
  const result = newTable('T', 'Table');
  result.references = ['z', 'a'].map((alias) => ({
    id: alias,
    alias,
    target: 'T',
    fields: ['ID'],
    targetFields: ['ID'],
    displayFields: ['ID'],
    enforce: false,
    attributes: {},
  }));
  return result;
};
test('S02 integrated XF390 header/detail plans retain ordered inactive targets, Hold and native report-only phases', () => {
  const t = table();
  for (const role of ['header', 'detail'] as const) {
    const context = { type: 'XF390', role };
    const targets = scriptTargets(context, t);
    expect(targets.every((target) => target.supported)).toBe(true);
    expect(targets.map((target) => [target.events, target.phase])).toEqual([
      ['BR', ''],
      ['AR', 'BR()'],
      ['AR', 'BR(z)'],
      ['AR', 'AR(z)'],
      ['AR', 'BR(a)'],
      ['AR', 'AR(a)'],
      ['AR', 'AR()'],
    ]);
    if (role === 'detail') expect(targets[0]!.condition).not.toContain('QUERY');
    // Declared-but-inactive aliases remain valid authoring targets.
    expect(scriptTargetProblems(rule('inactive', 'AR', 'BR(a)'), [context], t)).toEqual([]);
    for (const phase of ['AS()', '', 'BR(unknown)']) {
      const held = rule('held', 'AR', phase);
      held.attributes.Hold = 'T';
      expect(scriptTargetProblems(held, [context], t)).toEqual([]);
      held.attributes.Hold = 'F';
      expect(scriptTargetProblems(held, [context], t)).toHaveLength(1);
    }
    for (const event of ['BC', 'AC', 'BU', 'AU', 'BD', 'AD'])
      expect(scriptTargetProblems(rule('write', event, ''), [context], t)).toHaveLength(1);
  }
});
test('definition reorder retains identities, source text, held exact events and unknown metadata; boundaries do not edit', () => {
  const original = [
    rule('one'),
    {
      ...rule('two', 'AR,BU', 'AR(z)'),
      attributes: { ...rule('two').attributes, Hold: 'T', EventP: 'AR,BU', EventR: 'AR(z)' },
    },
  ];
  const snapshot = JSON.stringify(original);
  expect(moveScript(original, 'absent', 1)).toBe(original);
  expect(moveScript(original, 'one', -1)).toBe(original);
  const moved = moveScript(original, 'two', -1);
  expect(moved.map((script) => script.id)).toEqual(['two', 'one']);
  expect(moved[0]).toMatchObject({
    text: original[1]!.text,
    event: 'AR,BU',
    phase: 'AR(z)',
    attributes: { Hold: 'T', Unknown: 'two', EventP: 'AR,BU', EventR: 'AR(z)', Order: '0001' },
  });
  const added = appendScript(original, rule('new'));
  expect(added.slice(0, 2)).toEqual(original);
  expect(added[2]!.attributes.Order).toBe('100');
  expect(JSON.stringify(original)).toBe(snapshot);
});
test('ordered context plans share composite selection, reference aliases, summary and wildcard semantics', () => {
  const t = table();
  const rules = [
    rule('two'),
    rule('one'),
    rule('both', 'AR;BU', 'AS()'),
    rule('wild', 'BR', 'unknown'),
    rule('after', 'AU', 'unknown'),
  ];
  const plan = scriptEventPlan({ type: 'XF310', role: 'header' }, t, rules);
  expect(plan.filter((stage) => stage.events === 'AR,BU').map((stage) => stage.phase)).toEqual([
    'BR()',
    'BR(z)',
    'AR(z)',
    'BR(a)',
    'AR(a)',
    'AR()',
    '',
    'AS()',
  ]);
  expect(
    plan
      .find((stage) => stage.events === 'AR,BU' && stage.phase === 'AR()')!
      .rules.map((entry) => entry.script.id),
  ).toEqual(['two', 'one']);
  expect(
    plan.find((stage) => stage.events === 'AR,BU' && stage.phase === 'AS()')!.rules,
  ).toHaveLength(1);
  expect(plan.find((stage) => stage.events === 'BR')!.rules[0]!.script.id).toBe('wild');
  expect(plan.find((stage) => stage.events === 'AU')!.rules[0]!.script.id).toBe('after');
  expect(scriptTargetProblems(rules[3]!, [{ type: 'XF200', role: 'main' }], t)).toEqual([]);
  expect(
    scriptTargetProblems(rule('bad', 'AR', 'BR(missing)'), [{ type: 'XF200', role: 'main' }], t),
  ).toHaveLength(1);
});
test('RV-01: XF110 selected-row contexts and diagnostics do not depend on a generated batch table', () => {
  const doc = newDocument('runtime', 'D', 'No generated batch');
  const t = table();
  doc.tables = [t];
  const fn = newFunction('BATCH', t, 'XF110');
  fn.scripts = [rule('entry', 'BU', 'AR()'), rule('after', 'AU', '')];
  doc.functions = [fn];
  const definition = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  expect(fn.attributes.BatchTable).toBeUndefined();
  expect(functionScriptContexts(fn)).toEqual([
    { type: 'XF110', role: 'main' },
    { type: 'XF110', role: 'detail' },
  ]);
  expect(tableScriptContexts(doc, t)).toContainEqual({ type: 'XF110', role: 'detail' });
  expect(tableScriptContexts(doc, t)).not.toContainEqual({ type: 'XF110', role: 'batch' });
  for (const script of fn.scripts)
    expect(scriptTargetProblems(script, functionScriptContexts(fn), t)).toEqual([]);
  expect(definitionDiagnostics(doc).filter((issue) => issue.path.endsWith('.event/phase'))).toEqual(
    [],
  );
  expect(
    validateApplication(definition).filter((issue) => issue.target.includes('/scripts[')),
  ).toEqual([]);
  fn.attributes.BatchTable = t.id;
  expect(tableScriptContexts(doc, t)).toContainEqual({ type: 'XF110', role: 'batch' });
  expect(functionScriptContexts(fn)).toEqual([
    { type: 'XF110', role: 'main' },
    { type: 'XF110', role: 'detail' },
  ]);
});
test('RV-02: before-write exact-empty stages follow primary and ordered references', () => {
  for (const context of [
    { type: 'XF200', role: 'main' },
    { type: 'XF310', role: 'detail' },
    { type: 'XF110', role: 'detail' },
  ] as const) {
    const event = context.type === 'XF200' ? 'BC' : 'BU';
    const stages = scriptTargets(context, table()).filter((target) => target.events === event);
    // XF110 also has separate entry BU stages; examine the validation sequence.
    expect(stages.slice(context.type === 'XF110' ? 2 : 0).map((target) => target.phase)).toEqual([
      'BR()',
      'BR(z)',
      'AR(z)',
      'BR(a)',
      'AR(a)',
      'AR()',
      '',
      ...(context.type === 'XF310' ? ['AS()'] : []),
    ]);
  }
});
test('RV-03: evaluator auto presets exclude explicit-only empty read/before-write calls; after-event wildcard and Hold remain intact', () => {
  const context = { type: 'XFTableEvaluator', role: 'main' } as const;
  const t = table();
  for (const event of ['AR', 'BC', 'BU', 'BD']) {
    const script = rule('manual-' + event, event, '');
    expect(
      scriptTargets(context, t)
        .filter((target) => target.events === event)
        .map((target) => target.phase),
    ).toEqual(['BR()', 'BR(z)', 'AR(z)', 'BR(a)', 'AR(a)', 'AR()']);
    expect(scriptEventPlan(context, t, [script]).flatMap((stage) => stage.rules)).toEqual([]);
    expect(scriptTargetProblems(script, [context], t)).toEqual([
      '自動実行段階ではありません（Evaluator.runScriptによる明示呼出のみ）: ' + event + '/空段階',
    ]);
    expect(scriptTargetProblems({ ...script, attributes: { Hold: 'T' } }, [context], t)).toEqual(
      [],
    );
  }
  for (const event of ['BR', 'AC', 'AU', 'AD']) {
    const script = rule('wild-' + event, event, 'custom-phase');
    expect(scriptTargetProblems(script, [context], t)).toEqual([]);
    expect(
      scriptEventPlan(context, t, [script])
        .flatMap((stage) => stage.rules)
        .map((entry) => entry.script.id),
    ).toEqual([script.id]);
  }
});
test('all native roles remain editable, missing report owners stay visible; Hold bypasses release diagnostics', () => {
  const t = table();
  expect(scriptContexts).toHaveLength(14);
  for (const context of scriptContexts) expect(scriptTargets(context, t).length).toBeGreaterThan(0);
  const invalid = rule('bad', 'AR', 'AS()');
  expect(scriptTargetProblems(invalid, [{ type: 'XF300', role: 'detail' }], t)).toHaveLength(1);
  expect(
    scriptTargetProblems(
      { ...invalid, attributes: { Hold: 'T' } },
      [{ type: 'XF300', role: 'detail' }],
      t,
    ),
  ).toEqual([]);
  expect(scriptTargetProblems(rule('report'), [{ type: 'XF390', role: 'detail' }], t)).toEqual([]);
  expect(
    scriptTargetProblems(rule('delete', 'AD', ''), [{ type: 'XF310', role: 'header' }], t),
  ).toHaveLength(0);
  const doc = newDocument('runtime', 'D', 'Document');
  doc.tables = [t];
  const fn = newFunction('LIST', t, 'XF100');
  fn.scripts = [{ ...invalid, attributes: { ...invalid.attributes, Hold: 'T' } }];
  doc.functions = [fn];
  expect(
    definitionDiagnostics(doc).filter((issue) => issue.path === 'scripts[bad].event/phase'),
  ).toEqual([]);
  fn.scripts[0]!.attributes.Hold = 'F';
  expect(
    definitionDiagnostics(doc).find((issue) => issue.path === 'scripts[bad].event/phase'),
  ).toMatchObject({ location: { kind: 'function', id: 'LIST' }, kind: 'limited' });
  expect(tableScriptContexts(doc, t)).toContainEqual({ type: 'XF100', role: 'main' });
});

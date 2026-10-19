import type { ModelDocument, ModelFunction, ModelScript, ModelTable } from './application';

/** Pinned XFUtility:6892-6943; source-path contract in rule-events-matrix.md. */
export const nativeRuleEvents = ['BR', 'AR', 'BC', 'AC', 'BU', 'AU', 'BD', 'AD'] as const;
export type ScriptRole = 'main' | 'header' | 'detail' | 'batch';
export type ScriptContext = { type: string; role: ScriptRole };
export type ScriptTarget = {
  events: string;
  phase: string;
  stage: string;
  supported: boolean;
  condition: string;
  wildcard: boolean;
};
export const scriptContexts: ScriptContext[] = [
  { type: 'XFTableEvaluator', role: 'main' },
  { type: 'XF000', role: 'main' },
  { type: 'XF100', role: 'main' },
  ...(['main', 'detail', 'batch'] as const).map((role) => ({ type: 'XF110', role })),
  { type: 'XF200', role: 'main' },
  ...(['XF300', 'XF310', 'XF390'] as const).flatMap((type) =>
    (['header', 'detail'] as const).map((role) => ({ type, role })),
  ),
  { type: 'XF290', role: 'main' },
];
export function scriptContext(type: string, detail = false): ScriptContext {
  return {
    type,
    role: detail ? 'detail' : ['XF300', 'XF310', 'XF390'].includes(type) ? 'header' : 'main',
  };
}
/** XF110 selected-row editing exists without a BatchTable (XF110_SubList:362-374).
 * BatchTable gates only the separate generated-batch table owner, never this role. */
export function functionScriptContexts(fn: ModelFunction, detail = false): ScriptContext[] {
  return fn.type === 'XF110' && !detail
    ? [scriptContext(fn.type), scriptContext(fn.type, true)]
    : [scriptContext(fn.type, detail)];
}
export function tableScriptContexts(document: ModelDocument, table: ModelTable): ScriptContext[] {
  const contexts: ScriptContext[] = [{ type: 'XFTableEvaluator', role: 'main' }];
  for (const fn of document.functions) {
    if (fn.table === table.id && fn.type !== 'XF000') contexts.push(...functionScriptContexts(fn));
    if (fn.details.some((detail) => detail.table === table.id))
      contexts.push(scriptContext(fn.type, true));
    if (fn.type === 'XF110' && fn.attributes.BatchTable === table.id)
      contexts.push({ type: 'XF110', role: 'batch' });
  }
  return contexts;
}
export function ruleReferencePhases(table?: ModelTable): string[] {
  return [
    'BR()',
    ...(table?.references ?? []).flatMap((ref) => [
      'BR(' + (ref.alias || ref.target) + ')',
      'AR(' + (ref.alias || ref.target) + ')',
    ]),
    'AR()',
  ];
}
export function isRuleWildcard(event: string, phase: string): boolean {
  return !phase && (event === 'BR' || /^A[CDU]$/.test(event));
}
export function hasRuleEvent(script: ModelScript, event: string): boolean {
  return (
    script.attributes.Hold !== 'T' &&
    script.event
      .split(/[,;]/)
      .some((part) => event.split(/[,;]/).some((requested) => requested.trim() === part.trim()))
  );
}
export function matchesRuleEvent(
  script: ModelScript,
  event: string,
  phase: string,
  nativeWildcard = false,
): boolean {
  return (
    hasRuleEvent(script, event) &&
    (nativeWildcard || isRuleWildcard(event, phase) || script.phase === phase)
  );
}
export function unsupportedRulePhase(
  scripts: ModelScript[],
  events: string,
  phases: string[],
): string | undefined {
  return scripts.find((script) => hasRuleEvent(script, events) && !phases.includes(script.phase))
    ?.phase;
}

/** Static dispatch inventory, NOT another lifecycle engine. Plans are conditional:
 * references may be inactive/missing, row selection can stop reads, CHECK never writes.
 * Runtime selection and preview use the same matcher (including Web exact empty phases).
 */
export function scriptTargets(context: ScriptContext, table?: ModelTable): ScriptTarget[] {
  const { type, role } = context;
  const out: ScriptTarget[] = [];
  const owner = true;
  const add = (
    events: string,
    phase: string,
    stage: string,
    condition = '',
    supported = owner,
    wildcard = isRuleWildcard(events, phase),
  ) => out.push({ events, phase, stage, condition, supported, wildcard });
  const references = (events: string, write = false) => {
    for (const phase of ruleReferencePhases(table))
      add(
        events,
        phase,
        phase === 'BR()'
          ? '主テーブル後 / 参照前'
          : phase === 'AR()'
            ? '参照完了'
            : '参照 ' + phase,
        phase.startsWith('AR(') && phase !== 'AR()' && !write
          ? '有効な参照が見つかった場合のみ'
          : '有効な参照のみ',
      );
  };
  if (type === 'XF000') {
    add('execute', '', '起動処理');
    return out;
  }
  if (!scriptContexts.some((entry) => entry.type === type && entry.role === role)) return out;
  if (type === 'XF110' && role === 'batch') {
    references('BC', true);
    add('AC', '', 'グループ生成後', '全明細AU後・CHECKでは実行しない');
    return out;
  }
  if (type === 'XF110' && role === 'detail') {
    add('BU', 'BR()', '選択行の読込前');
    references('AR');
    add('BU', 'AR()', '選択行の読込後');
  } else {
    add(
      'BR',
      '',
      '主テーブル読込前',
      type === 'XF390' && role === 'detail'
        ? '各ソース行（0行では実行なし）'
        : role === 'detail' || ['XF100', 'XF110'].includes(type)
          ? '各ソース行（0行では実行なし）/ ReadScope=QUERYは旧Web検索前'
          : '主テーブル検索前（主レコード未発見でも実行）',
    );
    references(type === 'XF310' ? 'AR,BU' : 'AR');
    // Evaluator automatic reads stop at AR(); only screen owners provide the
    // legacy Web exact-empty extension. Evaluator.runScript is a separate explicit API.
    if (!['XFTableEvaluator', 'XF290', 'XF390'].includes(type))
      add(
        type === 'XF310' ? 'AR,BU' : 'AR',
        '',
        '旧Web終端',
        '空段階は完全一致（原典ARの呼出なし）',
      );
  }
  if (role === 'header' && ['XF300', 'XF310'].includes(type))
    add(type === 'XF310' ? 'AR,BU' : 'AR', 'AS()', '明細集計後', '明細0行でも実行');
  const writes =
    type === 'XF200' || type === 'XFTableEvaluator'
      ? ['C', 'U', 'D']
      : type === 'XF310'
        ? role === 'detail'
          ? ['C', 'U', 'D']
          : ['U']
        : type === 'XF110' && role === 'detail'
          ? ['U']
          : [];
  for (const event of writes) {
    references('B' + event, true);
    // referenceSteps dispatches the Web exact-empty extension AFTER AR(),
    // whereas native/available Evaluator CRUD never dispatches it automatically.
    if (type !== 'XFTableEvaluator')
      add('B' + event, '', '旧Web書込前終端', '参照段階後・空段階は完全一致');
    if (type === 'XF310' && event !== 'D') add('B' + event, 'AS()', '書込前集計', 'CHECKでも実行');
    add('A' + event, '', '書込成功後', '失敗・CHECKでは実行しない');
  }
  if (type === 'XF310' && role === 'header') {
    add('BD', 'AS()', '削除選択行の集計', '明細BD後');
    add('BD', '', '見出し削除前', '明細削除後・見出しDELETE確認時', true, true);
    add('AD', '', '見出し削除後', '見出しDELETE成功後');
  }
  return out;
}

export function scriptTargetProblems(
  script: ModelScript,
  contexts: ScriptContext[],
  table?: ModelTable,
): string[] {
  if (script.attributes.Hold === 'T') return [];
  const targets = contexts.flatMap((context) => scriptTargets(context, table));
  const events = script.event
    .split(/[,;]/)
    .map((event) => event.trim())
    .filter(Boolean);
  if (!events.length) return ['ルールイベントが空です'];
  return events.flatMap((event) => {
    const candidates = targets.filter(
      (target) =>
        target.events.split(',').includes(event) &&
        (target.wildcard || target.phase === script.phase),
    );
    if (!candidates.length) {
      if (
        !script.phase &&
        ['AR', 'BC', 'BU', 'BD'].includes(event) &&
        contexts.some((context) => context.type === 'XFTableEvaluator')
      )
        return [
          '自動実行段階ではありません（Evaluator.runScriptによる明示呼出のみ）: ' +
            event +
            '/空段階',
        ];
      return ['未対応のルールイベント・段階: ' + event + '/' + script.phase];
    }
    if (!candidates.some((target) => target.supported))
      return ['実行owner未対応: ' + event + '/' + script.phase];
    return [];
  });
}

export function scriptEventPlan(
  context: ScriptContext,
  table: ModelTable | undefined,
  scripts: ModelScript[],
) {
  return scriptTargets(context, table).map((target) => ({
    ...target,
    rules: scripts.flatMap((script, index) => {
      const released = { ...script, attributes: { ...script.attributes, Hold: 'F' } };
      const matches = target.wildcard
        ? hasRuleEvent(released, target.events)
        : matchesRuleEvent(released, target.events, target.phase);
      return matches
        ? [
            {
              script,
              index,
              status:
                script.attributes.Hold === 'T'
                  ? ('held' as const)
                  : target.supported
                    ? ('planned' as const)
                    : ('unsupported' as const),
            },
          ]
        : [];
    }),
  }));
}

/** Add after the greatest native string key without rewriting imported attributes. */
export function appendScript(scripts: ModelScript[], script: ModelScript): ModelScript[] {
  const last = scripts.reduce(
    (max, item) =>
      item.attributes.Order && item.attributes.Order > max ? item.attributes.Order : max,
    '',
  );
  return [...scripts, { ...script, attributes: { ...script.attributes, Order: last + '0' } }];
}

/** Arrays are the canonical runtime order. Only deliberate reorder writes native
 * Order: fixed-width strings sort identically under Java String.compareTo. Imported
 * Order/unknown attributes stay unchanged until this operation; sourceTree is immutable.
 */
export function withScriptOrder(scripts: ModelScript[]): ModelScript[] {
  const width = Math.max(4, String(scripts.length).length);
  return scripts.map((script, index) => ({
    ...script,
    attributes: { ...script.attributes, Order: String(index + 1).padStart(width, '0') },
  }));
}
export function moveScript(scripts: ModelScript[], id: string, direction: -1 | 1): ModelScript[] {
  const index = scripts.findIndex((script) => script.id === id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= scripts.length) return scripts;
  const moved = [...scripts];
  [moved[index], moved[next]] = [moved[next]!, moved[index]!];
  return withScriptOrder(moved);
}

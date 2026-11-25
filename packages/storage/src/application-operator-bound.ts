import type { SqlNode as Node, StatementLocation } from './application-operator-input';

export type BoundSpan = StatementLocation & { end: number };
export type BoundColumn = Readonly<{
  block: number;
  occurrence: number;
  slot: number;
  name: string;
  /** Derby name exposed by this FROM slot, not its underlying expression. */
  derbyName?: string;
  kind: string;
  scale?: number;
}>;
type Base = { span: BoundSpan; valueKind?: string };
export type BoundExpression = Base &
  (
    | { kind: 'column'; binding: BoundColumn }
    | { kind: 'lookup'; name: string; problem: 'missing' | 'ambiguous' | 'uncertain' }
    | { kind: 'literal'; dataType: string; value: string | boolean | null }
    | {
        kind: 'scalar' | 'aggregate' | 'window';
        operator: string;
        operands: BoundExpression[];
        parameters?: string;
      }
    | { kind: 'subquery'; consumer: 'scalar' | 'set' | 'exists'; block: number }
    | { kind: 'unsupported'; node: string }
  );
export type BoundSlot = Readonly<{
  block: number;
  slot: number;
  /** Exact Web key; do not confuse it with the Derby candidate names. */
  publicName?: string;
  lookupKey?: string;
  /** Derby identifier keys: undelimited spellings folded, delimited ones exact. */
  candidateNames: readonly string[];
  valueKind?: string;
  scale?: number;
  expression: BoundExpression;
  provenance: 'projection' | 'wildcard' | 'hidden-order';
}>;
export type BoundDiagnostic = Readonly<{
  kind: 'derby-invalid' | 'unresolved' | 'unsupported';
  clause: 'SELECT' | 'WHERE' | 'JOIN' | 'GROUP BY' | 'HAVING' | 'ORDER BY';
  reason: string;
  span: BoundSpan;
  binding?: BoundColumn;
  slot?: number;
}>;
export type BoundOrder = Readonly<{
  span: BoundSpan;
  expression: BoundExpression;
  target:
    | { kind: 'visible' | 'hidden'; slot: BoundSlot }
    | { kind: 'invalid'; diagnostic: BoundDiagnostic };
}>;
export type BoundBlock = {
  id: number;
  parent?: number;
  from: readonly {
    occurrence: number;
    qualifier: string;
    root?: string;
    qualifierReplacement?: string | null;
    columns: readonly BoundColumn[];
  }[];
  /** FROM, WITH and set arms; expression subqueries are structural edges. */
  children: number[];
  joins: BoundExpression[];
  visible: BoundSlot[];
  hidden: BoundSlot[];
  groups?: BoundExpression[];
  having?: BoundExpression;
  where?: BoundExpression;
  order: BoundOrder[];
  distinct: boolean;
};

export class BoundOperatorRead {
  readonly blocks = new Map<number, BoundBlock>();
  private readonly ids = new WeakMap<object, number>();

  id(query: object) {
    const bound = this.ids.get(query);
    if (bound !== undefined) return bound;
    const id = this.next++;
    this.ids.set(query, id);
    return id;
  }
  private next = 0;
}

type SourceBinding = {
  span: (node: Node) => BoundSpan;
  text: (node: Node) => string;
  id: (query: Node) => number;
  column: (node: Node, name: string, qualifier?: string) => BoundExpression;
  remember: (node: Node, expression: BoundExpression) => void;
  rowNumberMarker?: string;
  nullOrder: (name: string) => 'FIRST' | 'LAST' | undefined;
  frame: (name: string) => string | undefined;
};

function numericConstant(node: Node, source: string) {
  const raw = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(source)
    ? source
    : String(node.value);
  if (/[eE]/.test(raw)) return { dataType: 'DOUBLE', value: String(Number(raw)) };
  const negative = raw.startsWith('-');
  const [whole, fraction] = raw.replace(/^[+-]/, '').split('.');
  const body =
    (whole?.replace(/^0+(?=\d)/, '') || '0') +
    (fraction?.replace(/0+$/, '') ? '.' + fraction.replace(/0+$/, '') : '');
  const value = (negative && body !== '0' ? '-' : '') + body;
  const number = Number(value);
  return {
    value,
    dataType: raw.includes('.')
      ? 'DECIMAL'
      : number >= -0x80000000 && number <= 0x7fffffff
        ? 'INTEGER'
        : 'BIGINT',
  };
}

export function authoredOrderOrdinal(node: Node, source: string): number | undefined {
  if (node.type !== 'number') return undefined;
  const literal = numericConstant(node, source);
  return literal.dataType === 'INTEGER' ? Number(literal.value) : undefined;
}

/** Read explicit parser expression edges before any lowering. Unknown kinds
 * remain a comparison gap; helper SQL names and mutated shape are irrelevant. */
export function bindSourceExpression(
  node: Node,
  binding: SourceBinding,
  consumer: 'scalar' | 'set' | 'exists' = 'scalar',
): BoundExpression {
  let result: BoundExpression;
  const span = binding.span(node);
  const visit = (value: Node, mode: typeof consumer = 'scalar') =>
    bindSourceExpression(value, binding, mode);
  const scalar = (
    operator: string,
    operands: BoundExpression[],
    parameters?: string,
  ): BoundExpression => ({ kind: 'scalar', operator, operands, parameters, span });
  if (node.ast) result = { kind: 'subquery', block: binding.id(node.ast), consumer, span };
  else
    switch (node.type) {
      case 'column_ref': {
        const value: BoundExpression =
          node.column === '*'
            ? { kind: 'literal', dataType: 'STAR', value: null, span }
            : binding.column(node, node.column, node.table);
        result = node.collate
          ? scalar('COLLATE', [value], upper(node.collate.collate.name))
          : value;
        break;
      }
      case 'double_quote_string':
        result = binding.column(node, node.value);
        break;
      case 'number':
      case 'bigint':
        result = {
          kind: 'literal',
          ...numericConstant(node, binding.text(node)),
          span,
          valueKind: 'other',
        };
        break;
      case 'bool':
        result = {
          kind: 'literal',
          dataType: 'BOOLEAN',
          value: node.value,
          span,
          valueKind: 'other',
        };
        break;
      case 'null':
        result = { kind: 'literal', dataType: 'NULL', value: null, span, valueKind: 'null' };
        break;
      case 'single_quote_string':
      case 'string':
        result = {
          kind: 'literal',
          dataType: 'CHAR',
          value: node.value,
          span,
          valueKind: 'character',
        };
        break;
      case 'hex_string':
        result = {
          kind: 'literal',
          dataType: 'BINARY',
          value: upper(node.value),
          span,
          valueKind: 'binary',
        };
        break;
      case 'star':
        result = { kind: 'literal', dataType: 'STAR', value: null, span };
        break;
      case 'binary_expr': {
        const operator = upper(node.operator);
        result = scalar(`binary:${operator}`, [
          visit(node.left),
          visit(node.right, ['IN', 'NOT IN'].includes(operator) ? 'set' : 'scalar'),
        ]);
        break;
      }
      case 'unary_expr': {
        const operator = upper(node.operator);
        result = scalar(`unary:${operator}`, [
          visit(node.expr, ['EXISTS', 'NOT EXISTS'].includes(operator) ? 'exists' : 'scalar'),
        ]);
        break;
      }
      case 'exists':
        result = scalar('EXISTS', [visit(node.expr, 'exists')]);
        break;
      case 'expr_list':
        result = scalar(
          'list',
          node.value.map((arg: Node) => visit(arg, consumer)),
        );
        break;
      case 'cast': {
        const t = node.target?.[0];
        result = scalar(
          'CAST',
          [visit(node.expr)],
          JSON.stringify([t?.dataType, t?.length, t?.precision, t?.scale]),
        );
        break;
      }
      case 'case':
        result = scalar(
          'CASE',
          [
            ...(node.expr ? [visit(node.expr)] : []),
            ...node.args.map((arm: Node) =>
              scalar(
                arm.cond ? 'WHEN' : 'ELSE',
                arm.cond ? [visit(arm.cond), visit(arm.result)] : [visit(arm.result)],
              ),
            ),
          ],
          node.expr ? 'selector' : undefined,
        );
        break;
      case 'aggr_func':
      case 'function': {
        const name = upper(node.name?.name?.map((part: Node) => part.value).join('.') ?? node.name);
        const args: Node[] = node.args?.value ?? (node.args?.expr ? [node.args.expr] : []);
        const operands = args.map((arg) => visit(arg, name === 'EXISTS' ? 'exists' : 'scalar'));
        if (node.over || binding.rowNumberMarker === name) {
          const spec = node.over?.as_window_specification?.window_specification ?? node.over;
          const partitions: Node[] = spec?.partitionby ?? [];
          const order: Node[] = [];
          const ordering: { direction: string; nulls: string }[] = [];
          let frame: string | undefined;
          for (const item of spec?.orderby ?? []) {
            const marker = sourceFunctionName(item.expr);
            const placement = binding.nullOrder(marker);
            const windowFrame = binding.frame(marker);
            if (placement && ordering.length) ordering.at(-1)!.nulls = placement;
            else if (windowFrame !== undefined) frame = windowFrame;
            else {
              order.push(item);
              const direction = upper(item.type ?? 'ASC');
              ordering.push({ direction, nulls: direction === 'DESC' ? 'FIRST' : 'LAST' });
            }
          }
          result = {
            kind: 'window',
            operator: binding.rowNumberMarker === name ? 'ROW_NUMBER' : name,
            operands: [
              ...operands,
              ...partitions.map((part) => visit(part.expr ?? part)),
              ...order.map((item) => visit(item.expr)),
            ],
            parameters: JSON.stringify([args.length, partitions.length, ordering, frame]),
            span,
          };
        } else
          result = {
            kind: node.type === 'aggr_func' ? 'aggregate' : 'scalar',
            operator: name,
            operands,
            parameters: node.args?.distinct ? 'DISTINCT' : undefined,
            span,
          };
        break;
      }
      default:
        result = { kind: 'unsupported', node: String(node.type), span };
    }
  if (node.escape) result = scalar('ESCAPE', [result, visit(node.escape.value)]);
  binding.remember(node, result);
  return result;
}

const children = (value: BoundExpression) => ('operands' in value ? value.operands : []);

/** Derby equality checks node-specific semantic properties, never the SQL
 * writer's strings or column spellings. Parentheses and source spans disappear
 * here; operand order and the FROM occurrence do not. */
export function equivalentBoundExpressions(a: BoundExpression, b: BoundExpression): boolean {
  switch (a.kind) {
    case 'column':
      return (
        b.kind === 'column' &&
        a.binding.occurrence === b.binding.occurrence &&
        a.binding.slot === b.binding.slot
      );
    case 'literal':
      return b.kind === 'literal' && a.dataType === b.dataType && a.value === b.value;
    case 'scalar':
    case 'aggregate':
    case 'window':
      return (
        a.kind === b.kind &&
        a.operator === b.operator &&
        a.parameters === b.parameters &&
        a.operands.length === b.operands.length &&
        a.operands.every((operand, index) =>
          equivalentBoundExpressions(operand, b.operands[index]!),
        )
      );
    default:
      return false;
  }
}

function find(
  value: BoundExpression,
  predicate: (item: BoundExpression) => boolean,
): BoundExpression | undefined {
  if (predicate(value)) return value;
  for (const child of children(value)) {
    const hit = find(child, predicate);
    if (hit) return hit;
  }
  return undefined;
}

export const hasBoundAggregate = (expression: BoundExpression) =>
  !!find(expression, (node) => node.kind === 'aggregate');

const upper = (name: string) => name.toUpperCase();
const sourceFunctionName = (node: Node) =>
  upper(String(node.name?.name?.map((part: Node) => part.value).join('.') ?? node.name ?? ''));
export function bindDerbyOrder(
  block: BoundBlock,
  expression: BoundExpression,
  input: { ordinal?: number; name?: string; qualified?: boolean; set: boolean },
): BoundOrder {
  const { span } = expression;
  const illegal = (reason: string): BoundOrder => ({
    span,
    expression,
    target: {
      kind: 'invalid',
      diagnostic: { kind: 'derby-invalid', clause: 'ORDER BY', reason, span },
    },
  });
  const use = (slot: BoundSlot): BoundOrder => ({
    span,
    expression,
    target: { kind: 'visible', slot },
  });
  if (input.ordinal !== undefined) {
    const slot = block.visible[input.ordinal - 1];
    return slot ? use(slot) : illegal('LANG_COLUMN_OUT_OF_RANGE');
  }
  if (input.set && input.qualified) return illegal('LANG_QUALIFIED_COLUMN_NAME_NOT_ALLOWED');
  if (input.set && !input.name) return illegal('LANG_UNION_ORDER_BY');
  if (input.name) {
    const name = input.name;
    const matches = input.qualified
      ? block.visible.filter(
          (slot) =>
            expression.kind === 'column' &&
            slot.expression.kind === 'column' &&
            expression.binding.occurrence === slot.expression.binding.occurrence &&
            expression.binding.slot === slot.expression.binding.slot &&
            slot.expression.binding.derbyName === name,
        )
      : block.visible.filter((slot) => slot.candidateNames.includes(name));
    if (matches.length) {
      const first = matches[0]!;
      for (const candidate of matches.slice(1)) {
        if (equivalentBoundExpressions(first.expression, candidate.expression)) continue;
        const gap =
          find(first.expression, (node) => node.kind === 'unsupported' || node.kind === 'lookup') ??
          find(
            candidate.expression,
            (node) => node.kind === 'unsupported' || node.kind === 'lookup',
          );
        if (gap)
          return {
            span,
            expression,
            target: {
              kind: 'invalid',
              diagnostic: {
                kind: 'unresolved',
                clause: 'ORDER BY',
                reason: 'order-candidate-equivalence',
                span,
              },
            },
          };
        return illegal('LANG_DUPLICATE_COLUMN_FOR_ORDER_BY');
      }
      return use(first);
    }
  }
  if (input.set) return illegal('LANG_ORDER_BY_COLUMN_NOT_FOUND');
  if (
    block.distinct &&
    ((input.name && expression.kind === 'column') ||
      (!block.visible.some((slot) => equivalentBoundExpressions(slot.expression, expression)) &&
        find(
          expression,
          (node) =>
            node.kind === 'column' &&
            !block.visible.some((slot) => equivalentBoundExpressions(slot.expression, node)),
        )))
  )
    return illegal('LANG_DISTINCT_ORDER_BY');
  // An ORDER expression pulled up by Derby is part of the result-list
  // verification, but it is not an ordinal target or a public output column.
  const existing = block.hidden.find((slot) =>
    equivalentBoundExpressions(slot.expression, expression),
  );
  const slot = existing ?? {
    block: block.id,
    slot: block.visible.length + block.hidden.length,
    candidateNames: [],
    expression,
    valueKind: expression.valueKind,
    provenance: 'hidden-order' as const,
  };
  if (!existing) block.hidden.push(slot);
  return { span, expression, target: { kind: 'hidden', slot } };
}

function expressions(block: BoundBlock) {
  return [
    ...block.joins,
    ...(block.where ? [block.where] : []),
    ...block.visible.map((slot) => slot.expression),
    ...(block.groups ?? []),
    ...(block.having ? [block.having] : []),
    ...block.hidden.map((slot) => slot.expression),
  ];
}

export function subqueryFacts(view: BoundOperatorRead, id: number) {
  const visited = new Set<number>();
  const references: BoundColumn[] = [];
  let hasAggregate = false;
  let incomplete = false;
  function walkBlock(id: number) {
    if (visited.has(id)) return;
    visited.add(id);
    const block = view.blocks.get(id);
    if (!block) {
      incomplete = true;
      return;
    }
    // sqlgrammar.jj:8951–8960 adds a hidden COUNT for HAVING without GROUP BY.
    if (block.having && !block.groups) hasAggregate = true;
    for (const child of block.children) walkBlock(child);
    for (const value of expressions(block)) walkExpression(value);
  }
  function walkExpression(value: BoundExpression) {
    if (value.kind === 'subquery') walkBlock(value.block);
    else if (value.kind === 'column') references.push(value.binding);
    else if (value.kind === 'aggregate') hasAggregate = true;
    else if (value.kind === 'lookup' || value.kind === 'unsupported') incomplete = true;
    for (const child of children(value)) walkExpression(child);
  }
  walkBlock(id);
  return {
    hasAggregate,
    incomplete,
    correlations: references.filter((binding) => !visited.has(binding.block)),
  };
}

/** Adapter information only. Neither the verifier nor an execution path
 * depends on a helper spelling or on the presence of an outer extremum. */
export function extremaCandidates(block: BoundBlock) {
  const character: BoundSpan[] = [],
    binary: BoundSpan[] = [];
  function walk(value: BoundExpression) {
    if (
      value.kind === 'aggregate' &&
      ['MIN', 'MAX'].includes(value.operator) &&
      !value.parameters &&
      value.operands.length === 1
    ) {
      const operand = value.operands[0]!;
      const kind =
        operand.valueKind ?? (operand.kind === 'column' ? operand.binding.kind : undefined);
      if (kind === 'character') character.push(value.span);
      if (kind === 'binary') binary.push(operand.span);
    }
    for (const child of children(value)) walk(child);
  }
  for (const slot of [...block.visible, ...block.hidden]) walk(slot.expression);
  if (block.having) walk(block.having);
  return { character, binary };
}

/** SelectNode:646–698, VerifyAggregateExpressionsVisitor:70–141 and
 * GroupByNode:543–574. No emitter, outcome, latch, or execution knowledge. */
export function verifyBoundOperatorRead(
  view: BoundOperatorRead,
  include: (block: BoundBlock) => boolean = () => true,
): BoundDiagnostic[] {
  const diagnostics: BoundDiagnostic[] = [];
  for (const block of view.blocks.values()) {
    if (!include(block)) continue;
    const start = diagnostics.length;
    function append(
      clause: BoundDiagnostic['clause'],
      value: BoundExpression,
      reason: string,
      kind: BoundDiagnostic['kind'] = 'derby-invalid',
      slot?: number,
    ) {
      diagnostics.push({
        kind,
        clause,
        reason,
        span: value.span,
        ...(value.kind === 'column' ? { binding: value.binding } : {}),
        ...(slot === undefined ? {} : { slot }),
      });
    }
    const checkLookup = (clause: BoundDiagnostic['clause'], value: BoundExpression) => {
      const gap = find(value, (item) => item.kind === 'lookup' || item.kind === 'unsupported');
      if (gap?.kind === 'lookup')
        append(
          clause,
          gap,
          gap.problem === 'ambiguous'
            ? 'LANG_AMBIGUOUS_COLUMN_NAME'
            : gap.problem === 'missing'
              ? 'LANG_COLUMN_NOT_FOUND'
              : 'column-slot-not-proven',
          gap.problem === 'uncertain' ? 'unresolved' : 'derby-invalid',
        );
      else if (gap?.kind === 'unsupported')
        append(clause, gap, 'bound-expression-kind', 'unsupported');
    };
    for (const value of block.joins) checkLookup('JOIN', value);
    for (const slot of block.visible) checkLookup('SELECT', slot.expression);
    if (block.where) checkLookup('WHERE', block.where);
    for (const key of block.groups ?? []) {
      checkLookup('GROUP BY', key);
      const illegal = find(key, (node) => ['aggregate', 'subquery', 'window'].includes(node.kind));
      if (illegal)
        append(
          'GROUP BY',
          illegal,
          illegal.kind === 'aggregate'
            ? 'LANG_AGGREGATE_IN_GROUPBY_LIST'
            : illegal.kind === 'subquery'
              ? 'LANG_SUBQUERY_IN_GROUPBY_LIST'
              : 'LANG_INVALID_GROUPED_SELECT_LIST',
        );
    }
    if (block.having) {
      checkLookup('HAVING', block.having);
      // Derby SelectNode.checkNoWindowFunctions stops at subqueries. Their
      // own clauses are visited separately, so a SELECT window there is legal.
      const window = find(block.having, (node) => node.kind === 'window');
      if (window) append('HAVING', window, 'LANG_WINDOW_FUNCTION_CONTEXT_ERROR');
    }
    for (const order of block.order) {
      if (order.target.kind === 'invalid') diagnostics.push(order.target.diagnostic);
      else if (order.target.kind === 'hidden') checkLookup('ORDER BY', order.expression);
    }
    // Lookup/legality errors are not evidence of an uncovered column.
    if (diagnostics.length !== start) continue;
    const visibleAndHidden = [...block.visible, ...block.hidden];
    if (
      !block.groups &&
      !block.having &&
      !visibleAndHidden.some(({ expression }) =>
        find(expression, (node) => node.kind === 'aggregate'),
      )
    )
      continue;
    const covered = (value: BoundExpression) =>
      block.groups?.some((group) => equivalentBoundExpressions(group, value));
    function result(value: BoundExpression, slot: BoundSlot) {
      const clause = slot.provenance === 'hidden-order' ? 'ORDER BY' : 'SELECT';
      if (value.kind === 'aggregate' || covered(value)) return;
      if (value.kind === 'column') {
        append(
          clause,
          value,
          block.groups
            ? 'LANG_INVALID_COL_REF_GROUPED_SELECT_LIST'
            : 'LANG_INVALID_COL_REF_NON_GROUPED_SELECT_LIST',
          'derby-invalid',
          slot.slot,
        );
        return;
      }
      if (value.kind === 'subquery') {
        const facts = subqueryFacts(view, value.block);
        if (value.consumer !== 'scalar' || facts.correlations.length || facts.hasAggregate)
          append(
            clause,
            value,
            block.groups
              ? 'LANG_INVALID_GROUPED_SELECT_LIST'
              : 'LANG_INVALID_NON_GROUPED_SELECT_LIST',
            'derby-invalid',
            slot.slot,
          );
        else if (facts.incomplete)
          append(clause, value, 'subquery-binding-incomplete', 'unresolved', slot.slot);
        return;
      }
      for (const child of children(value)) result(child, slot);
    }
    for (const slot of visibleAndHidden) result(slot.expression, slot);
    const visited = new Set<number>();
    const localOccurrences = new Set(block.from.map((from) => from.occurrence));
    function having(value: BoundExpression) {
      if (value.kind === 'aggregate' || covered(value)) return;
      if (
        value.kind === 'column' &&
        value.binding.block === block.id &&
        localOccurrences.has(value.binding.occurrence)
      )
        append('HAVING', value, 'LANG_INVALID_COL_HAVING_CLAUSE');
      else if (value.kind === 'subquery') checkHavingBlock(value.block, value);
      for (const child of children(value)) having(child);
    }
    function checkHavingBlock(id: number, reference: BoundExpression) {
      if (visited.has(id)) return;
      visited.add(id);
      const subquery = view.blocks.get(id);
      if (!subquery) {
        append('HAVING', reference, 'subquery-binding-incomplete', 'unresolved');
        return;
      }
      for (const child of subquery.children) checkHavingBlock(child, reference);
      for (const expression of expressions(subquery)) having(expression);
    }
    if (block.having) having(block.having);
  }
  return diagnostics;
}

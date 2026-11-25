import { operatorSqlTokens, type SqlNode as Node } from './application-operator-input';

/** Complete the SQLite PEG parser's partial locations at the parse boundary.
 * Match the AST's expression edges to the original token stream, not to
 * regenerated SQL (which loses repeated literals, parentheses and spelling). */
function expressionLocator(
  text: string,
  observe?: (node: Node, start: number, end: number) => void,
) {
  const tokens = operatorSqlTokens(text);
  const closing = new Map<number, number>();
  const opens: number[] = [];
  for (const [i, token] of tokens.entries()) {
    if (token.text === '(') opens.push(i);
    else if (token.text === ')' && opens.length) closing.set(opens.pop()!, i);
  }
  const word = (token: string | undefined) => token?.toUpperCase() ?? '';
  let index = 0;
  const peek = () => word(tokens[index]?.text);
  const take = (token: string) => {
    if (peek() !== token) return false;
    index++;
    return true;
  };
  const offset = () => tokens[index]?.offset ?? text.length;
  const start = new WeakMap<Node, number>();
  const mark = (node: Node, position = offset()) => {
    if (observe) start.set(node, position);
    else node.sourceOffset = position;
  };
  const finish = (node: Node) => {
    const from = start.get(node);
    const last = tokens[index - 1];
    if (from !== undefined)
      observe?.(node, from, Math.max(from, last ? last.offset + last.text.length : from));
  };
  function skipParentheses() {
    let depth = 1;
    while (index < tokens.length && depth) {
      if (peek() === '(') depth++;
      else if (peek() === ')') depth--;
      index++;
    }
  }
  function locate(node: Node | undefined, betweenBounds = false) {
    if (!node || typeof node !== 'object') return;
    if (node.ast) {
      mark(node);
      if (take('(')) skipParentheses();
      else if (observe && ['SELECT', 'WITH'].includes(peek())) {
        // EXISTS's argument list already consumed the open parenthesis.
        while (index < tokens.length && peek() !== ')') {
          if (take('(')) skipParentheses();
          else index++;
        }
      }
      finish(node);
      return;
    }
    let wrappers = 0;
    if (node.type !== 'expr_list' && node.parentheses && peek() === '(') {
      wrappers++;
      index++;
      // Collapse only parentheses sharing the same end: ((a)+b) has a
      // grouping around the binary node and a different one around its left.
      while (peek() === '(' && closing.get(index) === (closing.get(index - 1) ?? 0) - 1) {
        wrappers++;
        index++;
      }
    }
    mark(node);
    switch (node.type) {
      case 'binary_expr': {
        locate(node.left);
        mark(node, start.get(node.left) ?? node.left.sourceOffset);
        const operator = word(node.operator);
        for (const part of operator.split(' ')) take(part);
        locate(node.right, operator === 'BETWEEN' || operator === 'NOT BETWEEN');
        break;
      }
      case 'unary_expr':
        for (const part of word(node.operator).split(' ')) take(part);
        locate(node.expr);
        break;
      case 'cast':
        index++;
        if (take('(')) {
          locate(node.expr);
          skipParentheses();
        }
        break;
      case 'case':
        take('CASE');
        locate(node.expr);
        for (const arm of node.args ?? []) {
          mark(arm);
          if (arm.cond) {
            take('WHEN');
            locate(arm.cond);
            take('THEN');
          } else take('ELSE');
          locate(arm.result);
        }
        take('END');
        break;
      case 'function':
      case 'aggr_func':
        index++;
        while (take('.')) index++;
        if (peek() === '(') {
          if (node.args?.type === 'expr_list') locate(node.args);
          else {
            index++;
            take('DISTINCT');
            locate(node.args?.expr);
            take(')');
          }
        }
        if (node.over && take('OVER') && take('(')) skipParentheses();
        break;
      case 'expr_list': {
        // BETWEEN also uses expr_list, but its parentheses belong to the
        // individual bounds, not to a list surrounding them.
        const list = !betweenBounds && take('(');
        for (let i = 0; i < node.value.length; i++) {
          if (i) take(betweenBounds ? 'AND' : ',');
          locate(node.value[i]);
        }
        if (list) take(')');
        break;
      }
      case 'column_ref':
        index++;
        while (take('.')) index++;
        if (node.collate && take('COLLATE')) index++;
        break;
      default:
        // The parser folds literal signs and treats quoted values as one leaf.
        if (['number', 'bigint'].includes(node.type) && !take('+')) take('-');
        index++;
        if (node.escape && take('ESCAPE')) locate(node.escape.value);
        break;
    }
    while (wrappers-- && take(')')) {
      /* consume grouping around this node */
    }
    finish(node);
  }
  function seek(clause: string) {
    while (index < tokens.length) {
      if (take(clause)) return;
      if (take('(')) skipParentheses();
      else index++;
    }
  }
  function locateAt(node: Node, offset: number) {
    let lo = 0;
    let hi = tokens.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tokens[mid]!.offset < offset) lo = mid + 1;
      else hi = mid;
    }
    index = lo;
    locate(node);
  }
  return { seek, take, locate, locateAt };
}

/** Locate authored read roots in the same lexer/AST edge matching used by
 * writes. Keep the spans in a sidecar instead of touching the execution AST. */
export function locateReadExpressions(
  text: string,
  observe: (node: Node, start: number, end: number) => void,
) {
  return expressionLocator(text, observe).locateAt;
}

export function locateWriteExpressions(ast: Node, text: string) {
  const { take, seek, locate } = expressionLocator(text);
  if (Array.isArray(ast.set) && ast.set.length) {
    seek('SET');
    for (const assignment of ast.set) {
      take(',');
      seek('=');
      locate(assignment.value);
    }
  }
  if (ast.values?.type === 'values') {
    seek('VALUES');
    for (const tuple of ast.values.values ?? []) {
      take(',');
      locate(tuple);
    }
  }
  if (ast.where) {
    seek('WHERE');
    locate(ast.where);
  }
}

import type { Node } from 'acorn';

type N = Node & { [key: string]: unknown };
type Span = { start: number; end: number };
type Piece = { text: string; offset: number; copied: boolean };

/** Rewrite complete Nashorn programs, using parser ranges rather than matching
 * source tokens in comments, strings, regexes or similarly named identifiers. */
export function lowerNativeScript(text: string, root: N) {
  const children = (node: N) =>
    Object.values(node)
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter(
        (value): value is N =>
          !!value && typeof value.type === 'string' && typeof value.start === 'number',
      )
      .sort((a, b) => a.start - b.start || b.end - a.end);
  const names = new Set<string>();
  function readNames(node: N) {
    if (node.type === 'Identifier') names.add(String(node.name));
    for (const child of children(node)) readNames(child);
  }
  readNames(root);
  let serial = 0;
  function fresh() {
    let name: string;
    do name = '$xteaNashorn' + serial++;
    while (names.has(name));
    return name;
  }
  const pieces: Piece[] = [];
  const copy = (start: number, end: number) => {
    if (end > start) pieces.push({ text: text.slice(start, end), offset: start, copied: true });
  };
  const put = (source: string, offset: number) =>
    pieces.push({ text: source, offset, copied: false });
  const keepLines = (start: number, end: number) =>
    put(text.slice(start, end).replace(/[^\r\n\u2028\u2029]/g, ' '), start);

  function render(node: N) {
    if (node.nativeImplementation) {
      const callee = node.callee as N;
      const args = node.arguments as N[];
      copy(node.start, node.start + 3);
      put(' (', node.start + 3);
      keepLines(node.start + 3, callee.start);
      render(callee);
      put(')(', callee.end);
      let at = callee.end;
      for (const [index, arg] of args.entries()) {
        if (index) put(',', arg.start);
        keepLines(at, arg.start);
        put('(', arg.start);
        render(arg);
        put(')', arg.end);
        at = arg.end;
      }
      put(')', node.end);
      return;
    }
    if (node.nativeEach) {
      const each = node.nativeEach as Span,
        operator = node.nativeIn as Span;
      const left = node.left as N,
        right = node.right as N,
        body = node.body as N;
      const declaration =
        left.type === 'VariableDeclaration' ? (left.declarations as N[])[0] : undefined;
      const init = declaration?.init as N | undefined,
        id = declaration?.id as N | undefined;
      copy(node.start, each.start);
      keepLines(each.start, each.end);
      copy(each.end, left.start);
      if (init && id) copy(left.start, id.end);
      else render(left);
      copy(left.end, operator.start);
      put(' of (', operator.start);
      // Keep the initial assignment in the RHS, before evaluating the iterable,
      // so a labelled loop and retained var work without a new surrounding scope.
      if (init && id) {
        render(id);
        copy(id.end, init.start);
        render(init);
        copy(init.end, left.end);
        put(',', left.end);
      }
      const object = fresh(),
        key = fresh();
      put(
        `(function*(${object}){for(var ${key} in ${object})yield ${object}[${key}];})((`,
        right.start,
      );
      // Keep original grouping (Acorn drops enclosing parentheses from the RHS span).
      copy(operator.end, right.start);
      render(right);
      const close = node.nativeForClose as number;
      copy(right.end, close);
      put(')))', close);
      copy(close, body.start);
      render(body);
      copy(body.end, node.end);
      return;
    }
    if (node.type === 'TryStatement') {
      const handlers = node.handlers as N[];
      if (handlers.some((handler) => handler.guard)) {
        const block = node.block as N;
        const first = handlers[0]!,
          last = handlers.at(-1)!;
        const caught = fresh(),
          matched = fresh();
        copy(node.start, block.start);
        render(block);
        copy(block.end, first.start);
        put(`catch(${caught}){let ${matched}=false;`, first.start);
        let at = first.start;
        for (const handler of handlers) {
          const param = handler.param as N,
            guard = handler.guard as N | undefined,
            body = handler.body as N;
          copy(at, handler.start);
          put(`if(!${matched}){try{throw ${caught};}catch(`, handler.start);
          keepLines(handler.start, param.start);
          render(param);
          put('){if((', param.end);
          if (guard) {
            const keyword = handler.nativeGuard as Span;
            const close = handler.nativeCatchClose as number;
            copy(param.end, keyword.start);
            keepLines(keyword.start, keyword.end);
            copy(keyword.end, guard.start);
            render(guard);
            copy(guard.end, close);
            keepLines(close, body.start);
          } else {
            put('true', param.end);
            keepLines(param.end, body.start);
          }
          put(`)){${matched}=true;`, body.start);
          render(body);
          put('}}}', handler.end);
          at = handler.end;
        }
        put(`if(!${matched})throw ${caught};}`, last.end);
        const finalizer = node.finalizer as N | null;
        if (finalizer) {
          copy(last.end, finalizer.start);
          render(finalizer);
          copy(finalizer.end, node.end);
        } else copy(last.end, node.end);
        return;
      }
    }
    if (node.nativeYield) {
      put('return', node.start);
      const arg = node.argument as N | null;
      if (arg) {
        copy(node.start + 5, arg.start);
        render(arg);
        copy(arg.end, node.end);
      } else copy(node.start + 5, node.end);
      return;
    }
    const closure = node.nativeExpressionBody as Span | undefined;
    const anonymous = node.type === 'FunctionDeclaration' && !node.id;
    if (anonymous) put('void (', node.start);
    let at = node.start;
    for (const child of children(node)) {
      if (child.start < at) continue;
      if (closure && child === node.body) {
        copy(at, closure.start);
        put('{return (', closure.start);
        copy(closure.start, child.start);
        render(child);
        copy(child.end, closure.end);
        put(');}', closure.end);
        at = closure.end;
      } else {
        copy(at, child.start);
        render(child);
        at = child.end;
      }
    }
    copy(at, node.end);
    if (anonymous) put(');', node.end);
  }
  render(root);
  let end = 0;
  const ranges = pieces.map((piece) => {
    const start = end;
    end += piece.text.length;
    return { ...piece, start, end };
  });
  return {
    text: pieces.map((piece) => piece.text).join(''),
    originalOffset(offset: number) {
      if (offset >= end) return text.length;
      let low = 0,
        high = ranges.length - 1;
      while (low <= high) {
        const mid = (low + high) >>> 1,
          piece = ranges[mid]!;
        if (offset < piece.start) high = mid - 1;
        else if (offset >= piece.end) low = mid + 1;
        else return piece.offset + (piece.copied ? offset - piece.start : 0);
      }
      return 0;
    },
  };
}

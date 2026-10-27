import { parse } from 'acorn';
import { getQuickJS } from 'quickjs-emscripten';

// Research-only source compiler for a deliberately closed ES5 subset. Original
// value expressions still run in QuickJS, while boxing information is tracked
// separately. The wrapper and subset are NOT a production runtime contract.
// Unsupported inputs fail before any guest code executes.
type Syntax = { type: string; start: number; end: number; [key: string]: unknown };
type Tag = 'int' | 'double' | 'boolean' | 'string' | 'null' | 'undefined' | `arg:${number}`;
type Scalar = { shape: 'scalar'; tag: Tag | 'dynamic'; meta: string };
type ObjectShape = { shape: 'object'; properties: Map<string, Tag> };
type ArrayShape = { shape: 'array'; element: Tag; length: number };
type Shape = Scalar | ObjectShape | ArrayShape;
type Inferred = { tag: Tag | 'dynamic'; meta: string; shape: Shape['shape'] };
type Globals = Map<string, Shape>;
type FunctionPlan = { params: string[]; result: Tag };
type Flow = { locals: Map<string, Tag>; returns: Tag[]; continues: boolean };

export class UnsupportedShadowSyntax extends Error {}
const unsupported = (why: string): never => {
  throw new UnsupportedShadowSyntax(why);
};
const syntax = (value: unknown): Syntax => {
  if (
    !value ||
    typeof value !== 'object' ||
    !('type' in value) ||
    !('start' in value) ||
    !('end' in value)
  )
    return unsupported('missing syntax node');
  return value as Syntax;
};
const children = (value: unknown): Syntax[] => {
  if (!Array.isArray(value)) return unsupported('missing syntax list');
  return value.map(syntax);
};
const nameOf = (node: Syntax): string =>
  node.type === 'Identifier' ? String(node.name) : unsupported('identifier required');
const literalMeta = (tag: Tag) => JSON.stringify(tag);
const scalar = (tag: Tag | 'dynamic', meta = literalMeta(tag as Tag)): Inferred => ({
  tag,
  meta,
  shape: 'scalar',
});

function numberTag(node: Syntax, source: string): Tag {
  const text = source.slice(node.start, node.end);
  // Deliberately limited: Nashorn's lexer additionally supports exponents/hex/octal.
  if (
    node.type !== 'Literal' ||
    typeof node.value !== 'number' ||
    !/^(?:0|[1-9]\d*)(?:\.\d*)?$/.test(text)
  )
    return unsupported('numeric literal outside subset');
  // Nashorn Lexer.getValueOf DECIMAL/FLOATING and LiteralNode.numberGetType.
  return text.includes('.') || node.value > 2147483647 ? 'double' : 'int';
}
function widest(a: Tag, b: Tag): Tag {
  if (a === b) return a;
  if ((a === 'int' || a === 'double') && (b === 'int' || b === 'double')) return 'double';
  return unsupported('unmodelled control-flow type join');
}
function numeric(value: Inferred): boolean {
  return (
    value.shape === 'scalar' &&
    (value.tag === 'int' || value.tag === 'double' || value.tag.startsWith('arg:'))
  );
}
function safeLiteralInteger(node: Syntax, source: string): number | undefined {
  if (
    node.type === 'Literal' &&
    typeof node.value === 'number' &&
    numberTag(node, source) === 'int'
  )
    return node.value;
  return undefined;
}

function expression(
  node: Syntax,
  globals: Globals,
  functions: Map<string, FunctionPlan>,
  source: string,
  locals?: Map<string, Tag>,
): Inferred {
  if (node.type === 'Literal') {
    if (typeof node.value === 'number') return scalar(numberTag(node, source));
    if (typeof node.value === 'boolean') return scalar('boolean');
    if (typeof node.value === 'string') return scalar('string');
    if (node.value === null) return scalar('null');
    return unsupported('unsupported literal');
  }
  if (node.type === 'Identifier') {
    const name = nameOf(node),
      local = locals?.get(name);
    if (local !== undefined) return scalar(local);
    if (locals) return unsupported('function reads nonlocal variable');
    const info = globals.get(name);
    if (!info) return unsupported('unbound identifier: ' + name);
    if (info.shape !== 'scalar') return { tag: 'undefined', meta: '', shape: info.shape };
    return scalar(info.tag, info.meta);
  }
  if (node.type === 'UnaryExpression') {
    const operand = syntax(node.argument);
    if (node.operator === 'typeof') {
      expression(operand, globals, functions, source, locals);
      return scalar('string');
    }
    if (node.operator === '-' && operand.type === 'Literal' && typeof operand.value === 'number')
      return scalar(
        operand.value === 0 || numberTag(operand, source) === 'double' ? 'double' : 'int',
      );
    return unsupported('unsupported unary operator');
  }
  if (node.type === 'MemberExpression' && !locals) {
    const target = syntax(node.object),
      property = syntax(node.property);
    if (target.type !== 'Identifier') return unsupported('nonliteral member target');
    const shape = globals.get(nameOf(target));
    if (node.computed === false && shape?.shape === 'object' && property.type === 'Identifier') {
      const tag = shape.properties.get(nameOf(property));
      return tag === undefined ? unsupported('unknown object property') : scalar(tag);
    }
    if (
      node.computed === true &&
      shape?.shape === 'array' &&
      property.type === 'Literal' &&
      typeof property.value === 'number' &&
      Number.isInteger(property.value) &&
      property.value >= 0 &&
      property.value < shape.length
    )
      return scalar(shape.element);
    return unsupported('unknown member access');
  }
  if (node.type === 'BinaryExpression') {
    const leftNode = syntax(node.left),
      rightNode = syntax(node.right);
    const left = expression(leftNode, globals, functions, source, locals),
      right = expression(rightNode, globals, functions, source, locals);
    if (node.operator === '===' || node.operator === '!==') return scalar('boolean');
    if (node.operator !== '+' && node.operator !== '-')
      return unsupported('unsupported binary operator');
    if (!numeric(left) || !numeric(right)) return unsupported('non-numeric arithmetic');
    if (left.tag === 'double' || right.tag === 'double') return scalar('double');
    if (
      locals &&
      node.operator === '-' &&
      (left.tag.startsWith('arg:') || right.tag.startsWith('arg:'))
    )
      return scalar('double');
    // Only statically proven int operations are accepted. Arbitrary runtime values
    // need Nashorn's optimistic-operation/deoptimization protocol, not a guess.
    const a = safeLiteralInteger(leftNode, source),
      b = safeLiteralInteger(rightNode, source);
    if (a === undefined || b === undefined)
      return unsupported('arithmetic needs optimistic deoptimization');
    const value = node.operator === '+' ? a + b : a - b;
    if (
      !Number.isInteger(value) ||
      value < -2147483648 ||
      value > 2147483647 ||
      Object.is(value, -0)
    )
      return unsupported('arithmetic needs optimistic deoptimization');
    return scalar('int');
  }
  if (node.type === 'CallExpression') {
    const callee = syntax(node.callee);
    if (callee.type !== 'Identifier') return unsupported('unsupported call target');
    const name = nameOf(callee),
      argumentNodes = children(node.arguments);
    const args = argumentNodes.map((arg) => expression(arg, globals, functions, source, locals));
    if (!locals?.has(name) && name === 'Number' && args.length === 1 && numeric(args[0]!))
      return scalar('double');
    if (!locals?.has(name) && name === 'String' && args.length === 1 && numeric(args[0]!))
      return scalar('string');
    const plan = functions.get(name);
    if (!plan || locals || args.length !== plan.params.length)
      return unsupported('unsupported call: ' + name);
    if (
      args.some(
        (arg) =>
          arg.shape !== 'scalar' ||
          (arg.tag !== 'int' && arg.tag !== 'double' && arg.tag !== 'boolean'),
      )
    )
      return unsupported('unsupported function argument type');
    // Evaluating metadata may never execute a call argument a second time.
    if (argumentNodes.some((arg) => arg.type !== 'Identifier' && arg.type !== 'Literal'))
      return unsupported('effectful or unsupported call argument');
    if (plan.result.startsWith('arg:')) return args[Number(plan.result.slice(4))]!;
    return scalar(plan.result);
  }
  return unsupported('unsupported expression: ' + node.type);
}

function localStatements(
  statements: Syntax[],
  input: Map<string, Tag>,
  globals: Globals,
  functions: Map<string, FunctionPlan>,
  source: string,
): Flow {
  let locals = new Map(input),
    returns: Tag[] = [],
    continues = true;
  for (const stmt of statements) {
    if (!continues) return unsupported('unreachable function statement');
    if (stmt.type === 'VariableDeclaration') {
      const declarations = children(stmt.declarations);
      if (stmt.kind !== 'var' || declarations.length !== 1)
        return unsupported('unsupported local declaration');
      const declaration = declarations[0]!,
        id = nameOf(syntax(declaration.id));
      if (locals.has(id)) return unsupported('duplicate local');
      const tag = declaration.init
        ? expression(syntax(declaration.init), globals, functions, source, locals).tag
        : 'undefined';
      if (tag === 'dynamic') return unsupported('dynamic local type');
      locals.set(id, tag);
    } else if (
      stmt.type === 'ExpressionStatement' &&
      syntax(stmt.expression).type === 'AssignmentExpression'
    ) {
      const assignment = syntax(stmt.expression),
        target = syntax(assignment.left);
      if (
        assignment.operator !== '=' ||
        target.type !== 'Identifier' ||
        !locals.has(nameOf(target))
      )
        return unsupported('assignment outside function');
      const tag = expression(syntax(assignment.right), globals, functions, source, locals).tag;
      if (tag === 'dynamic') return unsupported('dynamic local assignment');
      locals.set(nameOf(target), tag);
    } else if (stmt.type === 'ReturnStatement') {
      if (!stmt.argument) return unsupported('undefined function return');
      const tag = expression(syntax(stmt.argument), globals, functions, source, locals).tag;
      if (tag === 'dynamic' || tag === 'undefined') return unsupported('unmodelled return');
      returns.push(tag);
      continues = false;
    } else if (stmt.type === 'IfStatement') {
      expression(syntax(stmt.test), globals, functions, source, locals);
      const body = (raw: unknown) => {
        const n = syntax(raw);
        return n.type === 'BlockStatement' ? children(n.body) : [n];
      };
      const a = localStatements(body(stmt.consequent), locals, globals, functions, source);
      const b = stmt.alternate
        ? localStatements(body(stmt.alternate), locals, globals, functions, source)
        : { locals: new Map(locals), returns: [], continues: true };
      returns.push(...a.returns, ...b.returns);
      if (a.continues && b.continues)
        for (const [key, value] of locals)
          locals.set(key, widest(a.locals.get(key) ?? value, b.locals.get(key) ?? value));
      else if (a.continues) locals = a.locals;
      else if (b.continues) locals = b.locals;
      else continues = false;
    } else return unsupported('unsupported function statement: ' + stmt.type);
  }
  return { locals, returns, continues };
}
function functionPlan(
  node: Syntax,
  globals: Globals,
  functions: Map<string, FunctionPlan>,
  source: string,
): FunctionPlan {
  const params = children(node.params).map(nameOf),
    body = syntax(node.body);
  if (body.type !== 'BlockStatement' || new Set(params).size !== params.length)
    return unsupported('unsupported function');
  const locals = new Map<string, Tag>(params.map((name, index) => [name, `arg:${index}`]));
  const flow = localStatements(children(body.body), locals, globals, functions, source);
  if (flow.continues || !flow.returns.length) return unsupported('implicit return');
  return { params, result: flow.returns.reduce(widest) };
}
function objectOrArray(
  node: Syntax,
  globals: Globals,
  functions: Map<string, FunctionPlan>,
  source: string,
): Shape | undefined {
  if (node.type === 'ObjectExpression') {
    const properties = new Map<string, Tag>();
    for (const property of children(node.properties)) {
      const key = syntax(property.key);
      if (
        property.type !== 'Property' ||
        property.kind !== 'init' ||
        property.computed ||
        property.method ||
        key.type !== 'Identifier' ||
        properties.has(nameOf(key))
      )
        return unsupported('unsupported object literal');
      const propertyValue = syntax(property.value);
      if (propertyValue.type !== 'Literal')
        return unsupported('object literal requires constant values');
      const value = expression(propertyValue, globals, functions, source);
      if (value.shape !== 'scalar' || value.tag === 'dynamic' || value.tag.startsWith('arg:'))
        return unsupported('unsupported object value');
      properties.set(nameOf(key), value.tag);
    }
    return { shape: 'object', properties };
  }
  if (node.type === 'ArrayExpression') {
    let element: Tag = 'int';
    const elements = children(node.elements);
    for (const item of elements) {
      if (item.type !== 'Literal') return unsupported('array literal requires constant elements');
      const value = expression(item, globals, functions, source);
      if (value.shape !== 'scalar' || (value.tag !== 'int' && value.tag !== 'double'))
        return unsupported('unsupported array literal value');
      element = widest(element, value.tag);
    }
    return { shape: 'array', element, length: elements.length };
  }
  return undefined;
}

/** No user object or key is decorated; the restricted harness is not production-safe. */
export function compileShadowSubset(sourceText: string): string {
  let root: Syntax;
  try {
    root = syntax(parse(sourceText, { ecmaVersion: 5, sourceType: 'script' }));
  } catch (error) {
    return unsupported('invalid or unsupported JavaScript: ' + String(error));
  }
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    const record = value as Record<string, unknown>;
    if (
      record.type === 'Identifier' &&
      typeof record.name === 'string' &&
      record.name.startsWith('__u17')
    )
      return unsupported('reserved experiment identifier');
    for (const child of Object.values(record)) walk(child);
  };
  walk(root);
  const source = (n: Syntax) => sourceText.slice(n.start, n.end);
  const globals: Globals = new Map(),
    functions = new Map<string, FunctionPlan>();
  // Harness bindings must not shadow the wrapper's setup expressions. The
  // three read-only ECMAScript global properties are also unsafe: a global
  // var initializer cannot replace them, while an IIFE local could; a global
  // function declaration for them throws instead of creating a local function.
  // This research-only restriction applies to top-level declarations, not
  // parameters or locals, and is not a reservation in the product.
  const reserved = new Set([
    'capture',
    'Number',
    'String',
    'Object',
    'globalThis',
    'Infinity',
    'NaN',
    'undefined',
  ]);
  const emit = (statements: Syntax[], current: Globals, inBranch = false): string =>
    statements
      .map((stmt) => {
        if (stmt.type === 'FunctionDeclaration') {
          if (inBranch) return unsupported('function declaration in branch');
          const id = nameOf(syntax(stmt.id));
          if (functions.has(id) || current.has(id) || reserved.has(id))
            return unsupported('duplicate/reserved function');
          functions.set(id, functionPlan(stmt, current, functions, sourceText));
          return source(stmt);
        }
        if (stmt.type === 'VariableDeclaration') {
          const declarations = children(stmt.declarations);
          if (stmt.kind !== 'var' || declarations.length !== 1)
            return unsupported('unsupported declaration');
          const declaration = declarations[0]!,
            id = nameOf(syntax(declaration.id));
          if (!declaration.init || current.has(id) || functions.has(id) || reserved.has(id))
            return unsupported('duplicate/reserved declaration');
          const init = syntax(declaration.init),
            shape = objectOrArray(init, current, functions, sourceText);
          if (shape) {
            current.set(id, shape);
            return source(stmt);
          }
          const value = expression(init, current, functions, sourceText);
          if (value.shape !== 'scalar' || value.tag === 'undefined' || value.tag.startsWith('arg:'))
            return unsupported('unsupported scalar initializer');
          const meta = '__u17shadow[' + JSON.stringify(id) + ']';
          current.set(id, { shape: 'scalar', tag: value.tag, meta });
          return source(stmt) + '\n' + meta + '=' + value.meta + ';';
        }
        if (stmt.type === 'ExpressionStatement') {
          const expr = syntax(stmt.expression);
          if (
            expr.type === 'CallExpression' &&
            syntax(expr.callee).type === 'Identifier' &&
            nameOf(syntax(expr.callee)) === 'capture'
          ) {
            const args = children(expr.arguments);
            if (
              args.length !== 2 ||
              args[0]!.type !== 'Literal' ||
              typeof args[0]!.value !== 'string'
            )
              return unsupported('capture requires an id string and a value');
            const value = expression(args[1]!, current, functions, sourceText);
            if (
              value.shape !== 'scalar' ||
              value.tag === 'undefined' ||
              value.tag.startsWith('arg:')
            )
              return unsupported('unsupported captured value');
            return (
              '__u17capture(' + source(args[0]!) + ',' + source(args[1]!) + ',' + value.meta + ');'
            );
          }
          if (expr.type === 'AssignmentExpression') {
            const target = syntax(expr.left);
            if (expr.operator !== '=' || target.type !== 'Identifier')
              return unsupported('unsupported assignment target');
            const id = nameOf(target),
              old = current.get(id);
            if (!old || old.shape !== 'scalar') return unsupported('unsupported assignment target');
            const value = expression(syntax(expr.right), current, functions, sourceText);
            if (
              value.shape !== 'scalar' ||
              value.tag === 'undefined' ||
              value.tag.startsWith('arg:')
            )
              return unsupported('unsupported assignment value');
            current.set(id, { ...old, tag: value.tag });
            return source(stmt) + '\n' + old.meta + '=' + value.meta + ';';
          }
        }
        if (stmt.type === 'IfStatement') {
          const test = syntax(stmt.test),
            leftNode = syntax(stmt.consequent),
            rightNode = syntax(stmt.alternate);
          if (
            test.type !== 'Literal' ||
            typeof test.value !== 'boolean' ||
            leftNode.type !== 'BlockStatement' ||
            rightNode.type !== 'BlockStatement'
          )
            return unsupported('unsupported global branch');
          const a = new Map(current),
            b = new Map(current);
          const left = emit(children(leftNode.body), a, true),
            right = emit(children(rightNode.body), b, true);
          if (a.size !== current.size || b.size !== current.size)
            return unsupported('branch declarations');
          for (const [id, initial] of current) {
            const av = a.get(id),
              bv = b.get(id);
            if (!av || !bv || av.shape !== initial.shape || bv.shape !== initial.shape)
              return unsupported('branch shape change');
            if (av.shape === 'scalar' && bv.shape === 'scalar' && initial.shape === 'scalar')
              current.set(id, { ...initial, tag: av.tag === bv.tag ? av.tag : 'dynamic' });
          }
          return 'if (' + source(test) + ') {\n' + left + '\n} else {\n' + right + '\n}';
        }
        return unsupported('unsupported statement: ' + stmt.type);
      })
      .join('\n');
  const body = emit(children(root.body), globals);
  return (
    '(function(__u17capture){ delete globalThis.__u17host; const __u17shadow=Object.create(null);\n' +
    body +
    '\n})(globalThis.__u17host);'
  );
}

export type OrdinaryObservation = {
  id: string;
  value: number | boolean | string | null;
  scriptType: string;
  negativeZero: boolean;
};
export type ShadowObservation = OrdinaryObservation & { javaClass: string };

/** Execute unchanged source in an independent pristine QuickJS context for value comparison. */
export async function runPlainSubset(source: string): Promise<OrdinaryObservation[]> {
  compileShadowSubset(source);
  const vm = (await getQuickJS()).newContext();
  const observations: OrdinaryObservation[] = [];
  try {
    const handle = vm.newFunction('capture', (id, value) => {
      const type = vm.typeof(value);
      const result =
        type === 'number'
          ? vm.getNumber(value)
          : type === 'string'
            ? vm.getString(value)
            : (vm.dump(value) as boolean | null);
      observations.push({
        id: vm.getString(id),
        value: result,
        scriptType: type,
        negativeZero: typeof result === 'number' && Object.is(result, -0),
      });
      return vm.undefined;
    });
    vm.setProp(vm.global, 'capture', handle);
    handle.dispose();
    const result = vm.evalCode(source);
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw new Error('Plain execution failed: ' + JSON.stringify(error));
    }
    result.value.dispose();
    return observations;
  } finally {
    vm.dispose();
  }
}

export async function runShadowSubset(source: string) {
  // Reject before allocating/evaluating the VM, rather than executing a prefix.
  const generated = compileShadowSubset(source);
  const vm = (await getQuickJS()).newContext();
  const observations: ShadowObservation[] = [];
  try {
    const handle = vm.newFunction('__u17host', (id, value, kind) => {
      const type = vm.typeof(value),
        tag = vm.getString(kind);
      const classes: Record<string, string> = {
        int: 'java.lang.Integer',
        double: 'java.lang.Double',
        boolean: 'java.lang.Boolean',
        string: 'java.lang.String',
        null: 'null',
      };
      const javaClass = classes[tag];
      if (!javaClass) throw new Error('Unknown shadow type');
      const result =
        type === 'number'
          ? vm.getNumber(value)
          : type === 'string'
            ? vm.getString(value)
            : (vm.dump(value) as boolean | null);
      observations.push({
        id: vm.getString(id),
        javaClass,
        value: result,
        scriptType: type,
        negativeZero: typeof result === 'number' && Object.is(result, -0),
      });
      return vm.undefined;
    });
    vm.setProp(vm.global, '__u17host', handle);
    handle.dispose();
    const result = vm.evalCode(generated);
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw new Error('Shadow execution failed: ' + JSON.stringify(error));
    }
    result.value.dispose();
    return observations;
  } finally {
    vm.dispose();
  }
}

import { parse, Parser } from 'acorn';
import { parseNativeScript, scriptPosition } from './native-script-syntax';

type Syntax = { type: string; start: number; end: number; [key: string]: unknown };
const syntax = (value: unknown): value is Syntax =>
  !!value && typeof value === 'object' && 'type' in value && 'start' in value && 'end' in value;

export class RetainedScopeError extends Error {
  constructor(
    readonly form: string,
    readonly offset: number,
    source: string,
  ) {
    const { line, column } = scriptPosition(source, offset);
    super(`${line}:${column}: ${retainedScopeMessage(form)}`);
  }
}
// Generated adapter bindings, including the UUID-suffixed XF000 owner key,
// occupy the __ namespace. The older adapter helpers predate that namespace.
const legacyInternalNames = new Set([
  'inputNumericText',
  'isLongTransfer',
  'inputFieldSetValue',
  'inputFieldGetValue',
  'inputFieldStringNumber',
  'inputFieldItemIndex',
  'ScriptMap',
  'ScriptMapView',
  'ScriptMapKeys',
  'ScriptField',
  'EvaluatorField',
  'EvaluatorReference',
  'LongBox',
  'NativeByteArray',
  'NativeBlob',
  'NativeClob',
  'XFByteArray',
]);
const standardNames = new Set([
  '__proto__',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);
const isRetainedReservedName = (name: string) =>
  legacyInternalNames.has(name) || (name.startsWith('__') && !standardNames.has(name));
const directEvalForm = 'eval (単一の文字列リテラル以外)';
const nativeEvalForm = 'Nashorn構文を含む eval の文字列リテラル';
export const retainedScopeMessage = (form: string) =>
  isRetainedReservedName(form) || form === directEvalForm || form === nativeEvalForm
    ? `D16(a) 区分3: この実行経路では ${form} は使用できません。`
    : `D16(a) 区分3: この実行経路では通常の関数の外にある ${form} は使用できません。`;

function scopeProblem(
  tree: Syntax,
  refuseThis: boolean,
  localContext = false,
): { form: string; offset: number } | undefined {
  let found: { form: string; offset: number } | undefined;
  const visit = (node: unknown, binding = false, local = localContext) => {
    if (found || !syntax(node)) return;
    const ownContext =
      local || ['FunctionDeclaration', 'FunctionExpression', 'StaticBlock'].includes(node.type);
    const property =
      node.type === 'MemberExpression'
        ? node.property
        : ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(node.type)
          ? node.key
          : undefined;
    const name = !syntax(property)
      ? node.name
      : property.type === 'Literal'
        ? property.value
        : property.type === 'TemplateLiteral' &&
            Array.isArray(property.expressions) &&
            !property.expressions.length
          ? (property.quasis as { value: { cooked: string } }[])[0]?.value.cooked
          : !node.computed
            ? property.name
            : undefined;
    if (typeof name === 'string' && isRetainedReservedName(name))
      found = { form: name, offset: syntax(property) ? property.start : node.start };
    else if (!local && node.type === 'ThisExpression' && refuseThis)
      found = { form: 'this', offset: node.start };
    else if (
      !local &&
      node.type === 'MetaProperty' &&
      syntax(node.meta) &&
      node.meta.name === 'new'
    )
      found = { form: 'new.target', offset: node.start };
    else if (!local && !binding && node.type === 'Identifier' && node.name === 'arguments')
      found = { form: 'arguments', offset: node.start };
    else if (
      node.type === 'CallExpression' &&
      !node.optional &&
      syntax(node.callee) &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'eval' &&
      Array.isArray(node.arguments)
    ) {
      // A directly evaluated literal inherits the wrapper's context too.
      const arg = node.arguments[0];
      if (
        node.arguments.length !== 1 ||
        !syntax(arg) ||
        arg.type !== 'Literal' ||
        typeof arg.value !== 'string'
      ) {
        found = { form: directEvalForm, offset: node.callee.start };
      } else {
        try {
          // In a real function the literal may use new.target, etc. Parse it
          // in that context but still inspect calls and reserved names.
          if (!checkRetainedScope(arg.value, refuseThis, local)) {
            const native = parseNativeScript(arg.value);
            // Do not change the literal handed to a locally shadowed eval or
            // alter the direct evaluator's lexical scope with a wrapper.
            if (native.status === 'valid' && native.extensions.length)
              found = { form: nativeEvalForm, offset: arg.start };
          }
        } catch (error) {
          if (!(error instanceof RetainedScopeError)) throw error;
          found = { form: error.form, offset: arg.start };
        }
      }
    } else
      for (const [key, child] of Object.entries(node)) {
        if (
          key === 'label' ||
          (key === 'property' && node.type === 'MemberExpression' && !node.computed) ||
          (key === 'key' &&
            ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(node.type) &&
            !node.computed)
        )
          continue;
        const declaration =
          (key === 'id' && node.type === 'VariableDeclarator') ||
          (key === 'param' && node.type === 'CatchClause') ||
          (key === 'params' && node.type === 'ArrowFunctionExpression') ||
          (binding && key !== 'key' && !(key === 'right' && node.type === 'AssignmentPattern'));
        const childLocal = ownContext || (key === 'value' && node.type === 'PropertyDefinition');
        if (Array.isArray(child)) child.forEach((part) => visit(part, declaration, childLocal));
        else visit(child, declaration, childLocal);
      }
  };
  visit(tree);
  return found;
}

// Direct eval inside a real function inherits its new.target/super context.
// Acorn has no public new.target option; this adapter uses its pinned parser hook.
class FunctionEvalParser extends Parser {
  raiseRecoverable(pos: number, message: string) {
    if (message.startsWith("'new.target' can only be used")) return;
    const parser = Parser.prototype as Parser & {
      raiseRecoverable(at: number, reason: string): void;
    };
    parser.raiseRecoverable.call(this, pos, message);
  }
}

function bindingTree(text: string, localContext = false) {
  try {
    const options = { ecmaVersion: 'latest', sourceType: 'script' } as const;
    return localContext
      ? FunctionEvalParser.parse(text, { ...options, allowSuperOutsideMethod: true })
      : parse(text, options);
  } catch (error) {
    if (
      error instanceof SyntaxError &&
      /^'new\.target' can only be used/.test(error.message) &&
      'pos' in error &&
      typeof error.pos === 'number'
    )
      throw new RetainedScopeError('new.target', error.pos, text);
    throw error;
  }
}

/** Inspect saved text without treating unrelated grammar results as policy refusals. */
export function checkRetainedScope(
  text: string,
  refuseThis = false,
  localContext = false,
): boolean {
  try {
    const problem = scopeProblem(
      bindingTree(text, localContext) as unknown as Syntax,
      refuseThis,
      localContext,
    );
    if (problem) throw new RetainedScopeError(problem.form, problem.offset, text);
    return true;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return false;
  }
}

/** Native ScriptEngine Bindings retain script-level var/functions between evals.
 * Lower declarations (not application rules) to assignments in a retained guest
 * environment. Nested function scopes and eval-local let/const remain JavaScript.
 * Parse first: strings/comments/regex are never regex-rewritten. With guardTypeof,
 * bare-identifier typeof uses the guest's __bindingTypeof scope hook, including
 * inside nested functions. The hook must retain native lexical/TDZ lookup. */
export function retainedScriptBindings(
  text: string,
  { guardTypeof = false, preserveStrict = false } = {},
) {
  const tree = bindingTree(text);
  const problem = scopeProblem(tree as unknown as Syntax, preserveStrict);
  if (problem) throw new RetainedScopeError(problem.form, problem.offset, text);
  const strict =
    preserveStrict &&
    tree.body.some(
      (node) => node.type === 'ExpressionStatement' && node.directive === 'use strict',
    );
  const names = new Set<string>();
  const edits: { start: number; end: number; text: string }[] = [];
  const hoisted: string[] = [];
  const source = (node: Syntax) => text.slice(node.start, node.end);
  const pattern = (node: unknown) => {
    if (!syntax(node)) return;
    if (node.type === 'Identifier') names.add(String(node.name));
    else if (node.type === 'Property') pattern(node.value);
    else if (node.type === 'AssignmentPattern') pattern(node.left);
    else if (node.type === 'RestElement') pattern(node.argument);
    else if (node.type === 'ObjectPattern' || node.type === 'ArrayPattern')
      for (const item of (node.properties || node.elements) as unknown[]) pattern(item);
  };
  const visit = (node: unknown, parent?: Syntax) => {
    if (!syntax(node)) return;
    if (node.type === 'FunctionDeclaration') {
      const id = node.id as Syntax;
      names.add(String(id.name));
      // A declaration's body resolves its OUTER mutable name. A named function
      // expression would add an immutable private self binding (f=7; held()).
      const expression = text.slice(node.start, id.start) + text.slice(id.end, node.end);
      const assignment = `${String(id.name)}=(${expression});`;
      if (parent?.type === 'Program') hoisted.push(assignment);
      edits.push({
        start: node.start,
        end: node.end,
        text: parent?.type === 'Program' ? ';' : assignment,
      });
      return;
    }
    if (
      [
        'FunctionExpression',
        'ArrowFunctionExpression',
        'ClassDeclaration',
        'ClassExpression',
      ].includes(node.type)
    )
      return;
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      const declarations = node.declarations as Syntax[];
      for (const declaration of declarations) pattern(declaration.id);
      const loop =
        (parent?.type === 'ForInStatement' || parent?.type === 'ForOfStatement') &&
        parent.left === node;
      const initializer = parent?.type === 'ForStatement' && parent.init === node;
      const replacement = loop
        ? source(declarations[0]!.id as Syntax)
        : declarations
            .map((declaration) =>
              syntax(declaration.init)
                ? // Acorn's initializer range excludes enclosing parentheses.
                  `(${source(declaration.id as Syntax)}=(${source(declaration.init)}))`
                : 'void 0',
            )
            .join(',');
      // A block cannot continue the preceding expression via ASI and is
      // still one statement in a conditional, loop, label or switch case.
      edits.push({
        start: node.start,
        end: node.end,
        text: loop || initializer ? replacement : `{${replacement};}`,
      });
      return;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach((child) => visit(child, node));
      else if (syntax(value)) visit(value, node);
    }
  };
  visit(tree);
  for (const edit of edits.sort((a, b) => b.start - a.start))
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  text = hoisted.join('\n') + '\n' + text;
  if (guardTypeof) {
    // Run after declaration lowering so initializers and hoisted/nested function
    // bodies get the same lookup semantics without overlapping source edits.
    const lookups: { start: number; end: number; text: string }[] = [];
    const guard = (node: unknown) => {
      if (!syntax(node)) return;
      if (
        node.type === 'UnaryExpression' &&
        node.operator === 'typeof' &&
        syntax(node.argument) &&
        node.argument.type === 'Identifier'
      ) {
        lookups.push({
          start: node.start,
          end: node.end,
          text: `__bindingTypeof(${JSON.stringify(node.argument.name)},()=>${source(node)})`,
        });
        return;
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(guard);
        else if (syntax(value)) guard(value);
      }
    };
    guard(parse(text, { ecmaVersion: 'latest', sourceType: 'script' }));
    for (const lookup of lookups.sort((a, b) => b.start - a.start))
      text = text.slice(0, lookup.start) + lookup.text + text.slice(lookup.end);
  }
  if (strict) text = "'use strict';\n" + text;
  return { names: [...names], text };
}

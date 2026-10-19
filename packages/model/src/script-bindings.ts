import { parse } from 'acorn';

type Syntax = { type: string; start: number; end: number; [key: string]: unknown };
const syntax = (value: unknown): value is Syntax =>
  !!value && typeof value === 'object' && 'type' in value && 'start' in value && 'end' in value;

/** Native ScriptEngine Bindings retain script-level var/functions between evals.
 * Lower declarations (not application rules) to assignments in a retained guest
 * environment. Nested function scopes and eval-local let/const remain JavaScript.
 * Parse first: strings/comments/regex and nested functions are never regex-rewritten. */
export function retainedScriptBindings(text: string) {
  const tree = parse(text, { ecmaVersion: 'latest', sourceType: 'script' });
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
      const loop = parent?.type === 'ForInStatement' || parent?.type === 'ForOfStatement';
      const replacement = loop
        ? source(declarations[0]!.id as Syntax)
        : declarations
            .map((declaration) =>
              syntax(declaration.init)
                ? `(${source(declaration.id as Syntax)}=${source(declaration.init)})`
                : 'void 0',
            )
            .join(',');
      edits.push({
        start: node.start,
        end: node.end,
        text: replacement + (loop || parent?.type === 'ForStatement' ? '' : ';'),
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
  return { names: [...names], text: hoisted.join('\n') + '\n' + text };
}

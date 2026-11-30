import { parse, type Node } from 'acorn';

/** Explicit Web opt-in. The execute result does not consume the script's JS
 * completion value. Leave nested functions, dynamic source and unbraced bodies
 * alone rather than introducing a scope or changing Annex B bindings. */
export function cooperativeScript(source: string) {
  if (!/^\s*\/\/ xtea:cooperative(?:\r?\n|$)/.test(source)) return source;
  let program: ReturnType<typeof parse>;
  try {
    program = parse(source, { ecmaVersion: 'latest' });
  } catch {
    return source; // Let the ordinary runtime own JS diagnostics.
  }
  const counter = '__xteaCooperativeCounter';
  if (source.includes(counter)) throw new Error('予約済みの協調実行用識別子です。');
  const points: number[] = [];
  const pending: Node[] = [...program.body];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'WithStatement' || /Function|Class/.test(node.type)) continue;
    if (/^(For(?:In|Of)?|While|DoWhile)Statement$/.test(node.type)) {
      const { body } = node as Node & { body: Node };
      if (body.type === 'BlockStatement') points.push(body.start + 1);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) {
        for (const child of value) if (child && typeof child.type === 'string') pending.push(child);
      } else if (value && typeof value.type === 'string') pending.push(value);
    }
  }
  if (!points.length) return source;
  let result = '';
  let previous = 0;
  for (const point of points.sort((a, b) => a - b)) {
    result +=
      source.slice(previous, point) + `if((++${counter}&16383)===0)session.yieldProgress();`;
    previous = point;
  }
  // Keep directives and source line numbers intact. var works even for loops
  // nested inside blocks; initialize on entry without moving any statements.
  let start = 0;
  for (const statement of program.body) {
    if (!('directive' in statement)) break;
    start = statement.end;
  }
  if (!start && source.startsWith('#!')) start = source.indexOf('\n') + 1;
  return (
    result.slice(0, start) + `;var ${counter}=0;` + result.slice(start) + source.slice(previous)
  );
}

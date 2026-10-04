import type { ModelDocument, ModelTable } from '@xtea/model';

/** Lexical spans, not a rewrite of executable code. Quoted text and comments are never treated as identifiers. */
export function codeMask(text: string, protectedLineStarts?: Set<number>): string {
  let out = '',
    state: 'code' | 'line' | 'block' | 'quote' | 'template' = 'code',
    quote = '',
    expressionStart = true,
    lastWord = '';
  const parens: boolean[] = [];
  const prefix = new Set([
    'return',
    'throw',
    'case',
    'delete',
    'void',
    'typeof',
    'new',
    'yield',
    'await',
    'in',
    'of',
    'instanceof',
    'else',
    'do',
  ]);
  const control = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);
  // Each ${...} resumes its own template on the matching brace; nested templates push
  // another frame. A backtick inside an interpolation must not terminate its parent.
  const interpolations: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!,
      next = text[i + 1];
    if (state === 'code') {
      if (/[\p{ID_Start}_$]/u.test(c)) {
        let end = i + 1;
        while (end < text.length && /[\p{ID_Continue}$]/u.test(text[end]!)) end++;
        const word = text.slice(i, end);
        const property = out.trimEnd().endsWith('.');
        out += word;
        expressionStart = !property && prefix.has(word);
        lastWord = property ? '' : word;
        i = end - 1;
        continue;
      }
      if (/[0-9]/.test(c)) {
        let end = i + 1;
        while (end < text.length && /[\w.]/.test(text[end]!)) end++;
        out += text.slice(i, end);
        expressionStart = false;
        lastWord = '';
        i = end - 1;
        continue;
      }
      if (interpolations.length && c === '{') interpolations[interpolations.length - 1]!++;
      if (interpolations.length && c === '}') {
        const top = interpolations.length - 1;
        interpolations[top]!--;
        if (interpolations[top] === 0) {
          interpolations.pop();
          state = 'template';
          out += ' ';
          continue;
        }
      }
      if (c === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i++;
        continue;
      }
      if (c === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i++;
        continue;
      }
      if (c === '/') {
        if (expressionStart) {
          let end = i + 1,
            inClass = false,
            closed = false;
          for (; end < text.length; end++) {
            const ch = text[end]!;
            if (/[\r\n\u2028\u2029]/.test(ch)) break;
            if (ch === '\\') {
              end++;
              continue;
            }
            if (ch === '[') inClass = true;
            else if (ch === ']') inClass = false;
            else if (ch === '/' && !inClass) {
              closed = true;
              end++;
              break;
            }
          }
          if (closed) {
            while (end < text.length && /[A-Za-z]/.test(text[end]!)) end++;
            out += ' '.repeat(end - i);
            i = end - 1;
            expressionStart = false;
            lastWord = '';
            continue;
          }
        }
        // A slash after an expression is division only when it continues that
        // expression on the same line. Across a line terminator ASI can finish a
        // statement (including debugger / break label / continue label), leaving
        // the slash to start a regexp. `}` is contextual even on the same line.
        // Never guess from a list of statement keywords here.
        const lineBreak = /[\r\n\u2028\u2029]/.test(out.slice(out.trimEnd().length));
        if (!expressionStart && lastWord !== '}' && !lineBreak) {
          out += c;
          expressionStart = true;
          lastWord = '';
          continue;
        }
        // An unclosed regexp, a possible ASI boundary or a contextual slash:
        // keep lengths/newlines, but decline all downstream transformations.
        for (let j = i; j < text.length; j++) {
          out += text[j] === '\n' ? '\n' : ' ';
          if (text[j] === '\n') protectedLineStarts?.add(j + 1);
        }
        break;
      }
      if (c === '"' || c === "'" || c === '`') {
        state = c === '`' ? 'template' : 'quote';
        quote = c;
        lastWord = '';
        out += ' ';
        continue;
      }
      out += c;
      if (!/\s/.test(c)) {
        if (c === '(') {
          parens.push(control.has(lastWord));
          expressionStart = true;
        } else if (c === ')') expressionStart = parens.pop() ?? false;
        else if (c === ']' || c === '.') expressionStart = false;
        else if (c === '}') {
          expressionStart = false;
          lastWord = '}';
          continue;
        } else if (c === '+' || c === '-') {
          if (next === c) {
            out += next;
            i++;
          } else expressionStart = true;
        } else expressionStart = true;
        lastWord = '';
      }
    } else if (state === 'line') {
      if (c === '\n') state = 'code';
      out += c === '\n' ? c : ' ';
    } else if (state === 'block') {
      if (c === '*' && next === '/') {
        out += '  ';
        i++;
        state = 'code';
      } else out += c === '\n' ? c : ' ';
    } else {
      if (state === 'template' && c === '$' && next === '{') {
        interpolations.push(1);
        state = 'code';
        expressionStart = true;
        lastWord = '';
        out += '  ';
        i++;
        continue;
      }
      if (c === '\\' && next !== undefined) {
        out += next === '\n' ? ' \n' : '  ';
        if (next === '\n') protectedLineStarts?.add(i + 2);
        i++;
        continue;
      }
      // Template delimiters are independent of the last quoted literal in ${...}.
      // On a nested template's closing backtick we resume its interpolation's code;
      // on the outer backtick we resume ordinary code.
      if ((state === 'template' && c === '`') || (state === 'quote' && c === quote)) {
        state = 'code';
        expressionStart = false;
      }
      out += c === '\n' ? c : ' ';
    }
    // A continued literal/comment is never safe to re-indent, even on an all-space line.
    if (c === '\n' && state !== 'code') protectedLineStarts?.add(i + 1);
  }
  return out;
}

export function scriptSources(
  document: ModelDocument,
  scope?: ModelTable,
): { source: string; name: string; table: ModelTable }[] {
  const sources = scope
    ? [
        { source: scope.id, name: scope.name, table: scope },
        ...scope.references.flatMap((ref) => {
          const table = document.tables.find((t) => t.id === ref.target);
          return table ? [{ source: ref.alias || ref.target, name: table.name, table }] : [];
        }),
      ]
    : document.tables.map((table) => ({ source: table.id, name: table.name, table }));
  return sources;
}

export function displayScriptNames(
  text: string,
  document: ModelDocument,
  scope?: ModelTable,
): string {
  const sources = scriptSources(document, scope);
  const mask = codeMask(text);
  const replacements: { start: number; end: number; value: string }[] = [];
  const fieldPattern =
    /\b([\w$]+)_([\w$]+)(?=\.(?:value|oldValue|valueChanged|color|editable|enabled|error)\b)/g;
  for (const match of mask.matchAll(fieldPattern)) {
    const full = match[0],
      start = match.index!;
    const choices = sources.flatMap(({ source, name, table }) =>
      table.fields.filter((f) => full === source + '_' + f.id).map((f) => name + '_' + f.name),
    );
    if (choices.length === 1 && choices[0] !== full)
      replacements.push({ start, end: start + full.length, value: choices[0]! });
  }
  // Native table-operator display resolves the literal table and subsequent field arguments.
  // Only recognized calls with a unique table binding are annotated; arbitrary strings remain untouched.
  const bindings = new Map<string, { table: ModelTable; position: number } | null>();
  const create =
    /\b([\w$]+)\s*=\s*(?:session|instance)\s*\.createTableOperator\(\s*[^,)]*,\s*(['"])([^'"\r\n]+)\2\s*\)/g;
  for (const m of text.matchAll(create)) {
    const start = m.index!;
    if (mask.slice(start, start + m[0].indexOf('.createTableOperator')).trim() === '') continue;
    const matches = document.tables.filter((t) => t.id === m[3]);
    if (matches.length !== 1) continue;
    const table = matches[0]!;
    const old = bindings.get(m[1]!);
    bindings.set(m[1]!, old === undefined ? { table, position: start } : null);
    const literalStart = start + m[0].lastIndexOf(m[3]!);
    replacements.push({ start: literalStart, end: literalStart + m[3]!.length, value: table.name });
  }
  const operation =
    /\b([\w$]+)\.(?:addValue|setValueOf|addKeyValue|getValueOf|setValue)\(\s*(['"])([^'"\r\n]+)\2/g;
  const calls = [...text.matchAll(operation)].filter((m) => {
    const start = m.index!,
      prefix = m[0].indexOf('(');
    return mask.slice(start, start + prefix).trim() === m[0].slice(0, prefix);
  });
  // Resolve a binding into unshadowed child blocks, never into a sibling block.
  // Non-method uses after initialization are conservatively treated as potential mutation;
  // a declaration/parameter in a child block shadows only that block's calls.
  const names = new Set(bindings.keys());
  const occurrences = [...mask.matchAll(/[A-Za-z_$][\w$]*/g)].filter((m) => names.has(m[0]));
  const positions = new Set<number>([
    ...occurrences.map((m) => m.index!),
    ...[...bindings.values()].flatMap((b) => (b ? [b.position] : [])),
  ]);
  const scopes = new Map<number, string>();
  const stack: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (positions.has(i)) scopes.set(i, stack.join(':'));
    if (mask[i] === '{') stack.push(i);
    else if (mask[i] === '}') stack.pop();
  }
  const within = (child: string, parent: string) =>
    child === parent || (parent ? child.startsWith(parent + ':') : true);
  for (const m of calls) {
    const start = m.index!,
      name = m[1]!;
    const binding = bindings.get(name);
    if (!binding) continue;
    const origin = scopes.get(binding.position) ?? '';
    const callScope = scopes.get(start) ?? '';
    if (start <= binding.position || !within(callScope, origin)) continue;
    const unsafe = occurrences.some((token) => {
      if (token[0] !== name || token.index === binding.position) return false;
      const at = token.index!;
      const tokenScope = scopes.get(at) ?? '';
      if (!within(tokenScope, origin) || at < binding.position || at === start) return false;
      const tail = mask.slice(at + name.length);
      // Calls on this receiver (next, getValueOf, ...) cannot change its binding.
      if (/^\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.test(tail)) return false;
      const head = mask.slice(Math.max(0, at - 120), at);
      const declaration =
        /\b(?:let|const|var)\s*$/.test(head) || /\bfunction\b[^{}]*\([^()]*$/.test(head);
      // An unrelated child scope cannot shadow a call in its sibling.
      if (declaration && tokenScope !== origin && !within(callScope, tokenScope)) return false;
      return true;
    });
    if (unsafe) continue;
    const matchingFields = binding.table.fields.filter((f) => f.id === m[3]);
    if (matchingFields.length === 1) {
      const at = start + m[0].lastIndexOf(m[3]!);
      replacements.push({ start: at, end: at + m[3]!.length, value: matchingFields[0]!.name });
    }
  }
  let result = text;
  for (const r of replacements.sort((a, b) => b.start - a.start))
    result = result.slice(0, r.start) + r.value + result.slice(r.end);
  return result;
}

export type ScriptEdit = { text: string; start: number; end: number };
export function editScriptLines(
  text: string,
  start: number,
  end: number,
  operation: 'indent' | 'format' | 'comment',
): ScriptEdit {
  const from = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const last = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const to = text.indexOf('\n', last);
  const until = to < 0 ? text.length : to;
  const lines = text.slice(from, until).split('\n');
  const uncomment = operation === 'comment' && lines.every((line) => /^\s*\/\//.test(line));
  // Lex the entire text: lexing a line in isolation mistakes a continued comment or template
  // for code, and can silently alter the value of a multiline literal.
  const protectedStarts = new Set<number>();
  const mask = operation === 'format' ? codeMask(text, protectedStarts) : '';
  let depth = 0;
  for (const char of mask.slice(0, from)) {
    if (char === '{') depth++;
    if (char === '}') depth = Math.max(0, depth - 1);
  }
  let position = from;
  const edited = lines
    .map((line) => {
      const lineStart = position;
      position += line.length + 1;
      if (operation === 'comment')
        return uncomment ? line.replace(/^(\s*)\/\//, '$1') : line.replace(/^(\s*)/, '$1//');
      if (operation === 'indent') return '\t' + line;
      const body = mask.slice(lineStart, lineStart + line.length);
      const leading = line.match(/^\s*/)?.[0].length ?? 0;
      const code = body.slice(leading);
      const closes = code.match(/^\}+/)?.[0].length ?? 0;
      const lineDepth = Math.max(0, depth - closes);
      depth = Math.max(
        0,
        lineDepth + (code.match(/\{/g)?.length ?? 0) - (code.match(/\}/g)?.length ?? 0) + closes,
      );
      // Preserve all content after the leading indentation (including trailing whitespace).
      // A continuation line is kept byte-for-byte, including blank lines inside a template.
      if (protectedStarts.has(lineStart) || !line.trim()) return line;
      return '\t'.repeat(lineDepth) + line.slice(leading);
    })
    .join('\n');
  const next = text.slice(0, from) + edited + text.slice(until);
  return { text: next, start: from, end: from + edited.length };
}

function scriptMatches(text: string, query: string, caseSensitive: boolean): [number, number][] {
  if (!query) return [];
  if (caseSensitive) {
    const matches: [number, number][] = [];
    let from = 0,
      at: number;
    while ((at = text.indexOf(query, from)) !== -1) {
      matches.push([at, at + query.length]);
      from = at + 1;
    }
    return matches;
  }
  // Locale folding can expand one UTF-16 character (İ → i + combining dot). Search the
  // folded projection, but map *whole grapheme* boundaries back to original textarea offsets.
  const starts: number[] = [],
    ends: number[] = [],
    boundaries = new Set<number>([0]);
  let folded = '';
  for (const { segment, index } of new Intl.Segmenter(undefined, {
    granularity: 'grapheme',
  }).segment(text)) {
    const fold = segment.toLocaleLowerCase();
    for (let i = 0; i < fold.length; i++) {
      starts.push(index);
      ends.push(index + segment.length);
    }
    folded += fold;
    boundaries.add(folded.length);
  }
  // Fold query per grapheme too: Greek final sigma and context-sensitive casing must
  // follow exactly the same projection as the body, while preserving UTF-16 offsets.
  let needle = '';
  for (const { segment } of new Intl.Segmenter(undefined, {
    granularity: 'grapheme',
  }).segment(query))
    needle += segment.toLocaleLowerCase();
  const matches: [number, number][] = [];
  let from = 0,
    at: number;
  while ((at = folded.indexOf(needle, from)) !== -1) {
    const end = at + needle.length;
    if (boundaries.has(at) && boundaries.has(end)) matches.push([starts[at]!, ends[end - 1]!]);
    from = at + 1;
  }
  return matches;
}
export function findInScript(
  text: string,
  query: string,
  position: number,
  caseSensitive = false,
): [number, number] | undefined {
  const matches = scriptMatches(text, query, caseSensitive);
  return matches.find(([start]) => start >= position) ?? matches[0];
}
export function replaceAllInScript(
  text: string,
  query: string,
  replacement: string,
  start: number,
  caseSensitive = false,
): ScriptEdit {
  const matches = scriptMatches(text, query, caseSensitive).filter(([at]) => at >= start);
  let from = 0,
    result = '';
  for (const [at, end] of matches) {
    if (at < from) continue; // Replacements are non-overlapping; search can find overlapping hits.
    result += text.slice(from, at) + replacement;
    from = end;
  }
  result += text.slice(from);
  return { text: result, start: result.length, end: result.length };
}

import { Parser, tokTypes as tt, type Node, type Options, type TokenType, type Token } from 'acorn';
import { nativeIdentifierStart, nativeIdentifierPart } from './native-script-identifiers';
import { lowerNativeScript } from './native-script-lowering';

export type ScriptPosition = {
  line: number;
  column: number;
  selectionStart: number;
  selectionEnd: number;
};
/** One linear pass, then constant-time position lookups, even on one huge Unicode line. */
export function scriptPositions(text: string) {
  const lines = new Uint32Array(text.length + 1),
    columns = new Uint32Array(text.length + 1);
  let line = 1,
    column = 1;
  for (let at = 0; at <= text.length; at++) {
    lines[at] = line;
    columns[at] = column;
    const char = text.charCodeAt(at);
    if (char === 13) {
      line++;
      column = 1;
    } else if (char === 10) {
      if (text.charCodeAt(at - 1) !== 13) line++;
      column = 1;
    } else if (char === 0x2028 || char === 0x2029) {
      line++;
      column = 1;
    } else if (
      !(
        char >= 0xdc00 &&
        char <= 0xdfff &&
        text.charCodeAt(at - 1) >= 0xd800 &&
        text.charCodeAt(at - 1) <= 0xdbff
      )
    )
      column++;
  }
  return (offset: number, end = offset): ScriptPosition => {
    const start = Math.min(Math.max(offset, 0), text.length);
    return {
      line: lines[start]!,
      column: columns[start]!,
      selectionStart: start,
      selectionEnd: Math.min(Math.max(end, start), text.length),
    };
  };
}
export function scriptPosition(text: string, offset: number, end = offset): ScriptPosition {
  return scriptPositions(text)(offset, end);
}
export type NativeScriptSyntax =
  | {
      status: 'valid';
      extensions: { name: string; position: ScriptPosition }[];
      lowered?: ReturnType<typeof lowerNativeScript>;
      unlowered?: ScriptPosition;
      position: ScriptPosition;
    }
  | { status: 'invalid'; message: string; position: ScriptPosition };

// Acorn intentionally exposes parser plugins but omits internal methods from its .d.ts.
// Keep the pinned 8.19 interface isolated here; no untyped AST reaches other modules.
type N = Node & { [key: string]: unknown };
interface GrammarParser extends Parser {
  type: TokenType;
  value: unknown;
  start: number;
  end: number;
  strict: boolean;
  pos: number;
  containsEsc: boolean;
  lastTokEnd: number;
  reservedWordsStrictBind: RegExp;
  labels: { kind?: string; name?: string }[];
  next(): void;
  eat(type: TokenType): boolean;
  expect(type: TokenType): void;
  raise(pos: number, message: string): never;
  startNode(): N;
  finishNode(node: N, type: string): N;
  parseStatement(context?: string | null, topLevel?: boolean): N;
  parseForStatement(node: N): N;
  parseFor(node: N, init: N | null): N;
  parseForAfterInit(node: N, init: N, awaitAt: number): N;
  parseForIn(node: N, init: N): N;
  parseVar(node: N, forInit: boolean, kind: string): N;
  parseExpression(noIn?: boolean): N;
  parseMaybeAssign(noIn?: boolean): N;
  parseFunction(
    node: N,
    statement: number,
    expressionBody?: boolean,
    async?: boolean,
    forInit?: boolean,
  ): N;
  parseFunctionBody(node: N, expressionBody?: boolean, method?: boolean, forInit?: boolean): void;
  checkParams(node: N, allowDuplicates: boolean): void;
  checkLValSimple(node: N, binding?: number, clashes?: Record<string, boolean> | null): void;
  checkLValPattern(node: N, binding?: number): void;
  parseTryStatement(node: N): N;
  parseBlock(createScope?: boolean, node?: N, exitStrict?: boolean): N;
  parseIdent(liberal?: boolean): N;
  parseNew(): N;
  parseObj(pattern: boolean): N;
  enterScope(flags: number): void;
  exitScope(): void;
  skipLineComment(skip: number): void;
  skipSpace(): void;
  readToken(code: number): void;
  readWord(): void;
  readWord1(): string;
  finishToken(type: TokenType, value: unknown): void;
  checkUnreserved(node: N): void;
  readRegexp(): void;
  getToken(): Token;
  strictDirective(start: number): boolean;
  readNumber(startsWithDot: boolean): void;
  readEscapedChar(inTemplate: boolean): string;
  raiseRecoverable(pos: number, message: string): void;
  parseGetterSetter(prop: N): void;
  parsePropertyName(prop: N): void;
  parseMethod(generator: boolean): N;
  parsePropertyValue(
    prop: N,
    pattern: boolean,
    generator: boolean,
    async: boolean,
    startPos?: number,
    startLoc?: unknown,
    errors?: unknown,
    containsEsc?: boolean,
  ): void;
  parseMaybeUnary(errors?: unknown, sawUnary?: boolean, incDec?: boolean, forInit?: boolean): N;
  parseExprSubscripts(errors?: unknown, forInit?: boolean): N;
  parseReturnStatement(node: N): N;
  parseDoStatement(node: N): N;
  parseParenExpression(): N;
}
const Acorn = Parser as unknown as {
  new (options: Options, input: string, startPos?: number): GrammarParser;
};
// Share word tokenization with directive lookahead: raw `in`/`instanceof` must
// retain their binary-operator types, while raw escaped keywords are IDENT tokens
// (Parser:729–739,793–815; AbstractParser:414–435; Lexer:1221–1251).
class NativeLexer extends Acorn {
  override readToken(code: number) {
    if (nativeIdentifierStart(this.input[this.pos] ?? '')) {
      this.readWord();
      return;
    }
    super.readToken(code);
  }
  override readWord1(): string {
    this.containsEsc = false;
    let word = '',
      first = true;
    while (this.pos < this.input.length) {
      let char = this.input[this.pos]!;
      const escaped = char === '\\';
      if (escaped) {
        const match = /^\\u([0-9a-fA-F]{4})/.exec(this.input.slice(this.pos));
        if (!match) this.raise(this.pos, 'Invalid original identifier escape');
        char = String.fromCharCode(Number.parseInt(match![1]!, 16));
      }
      if (!(first ? nativeIdentifierStart(char) : nativeIdentifierPart(char))) {
        if (escaped) this.raise(this.pos, 'Invalid original identifier character');
        break;
      }
      this.containsEsc ||= escaped;
      this.pos += escaped ? 6 : 1;
      word += char;
      first = false;
    }
    return word;
  }
  override readWord() {
    const start = this.pos;
    // TokenLookup sees raw text: an escaped keyword is an identifier in Nashorn.
    if (this.input[start] === '\\' || nativeIdentifierStart(this.input[start] ?? '')) {
      const word = this.readWord1();
      if (this.containsEsc) {
        this.finishToken(tt.name, word);
        return;
      }
      this.pos = start;
      super.readWord();
      return;
    }
    this.raise(start, 'Invalid original identifier character');
  }
  override skipSpace() {
    // Lexer.java:107 retains the ES5 Mongolian vowel separator whitespace.
    for (;;) {
      super.skipSpace();
      if (this.input[this.pos] !== '\u180e') return;
      this.pos++;
    }
  }
}

/** Default JSR223 Java 8 Nashorn: ES5, extensions/early-lvalue-error on,
 * scripting/ES6/const-as-var off. NashornScriptEngineFactory:143–148 passes only -doe;
 * Options.properties:133–138 / ScriptEnvironment:233 enable early lvalue errors.
 * Source: Adoptium jdk8u 1358e1b273e2 Parser.java and Lexer.java (task E14 inventory).
 * Parser ranges also drive the optional shared compatibility lowering. */
class NativeParser extends NativeLexer {
  constructor(
    options: Options,
    input: string,
    readonly positionAt: ReturnType<typeof scriptPositions>,
  ) {
    super(options, input);
  }
  private statementDepth = 0;
  private sourceStatementDepth = -1;
  private sourceBlock = false;
  readonly extensions: { name: string; position: ScriptPosition }[] = [];
  override strictDirective(start: number): boolean {
    // Nashorn keeps parenthesized LiteralNodes as directives (Parser:729–739).
    // The shared lexer avoids recursive NativeParser construction. startLocation
    // prevents a backwards newline search for every function on a large single line.
    try {
      const lexer = new NativeLexer(
        { ecmaVersion: 5, startLocation: { line: 1, column: 0 } },
        this.input,
        start,
      );
      let token = lexer.getToken();
      for (;;) {
        let parens = 0;
        while (token.type === tt.parenL) {
          parens++;
          token = lexer.getToken();
        }
        if (token.type !== tt.string) return false;
        const strict = this.input.slice(token.start + 1, token.end - 1) === 'use strict';
        let end = token.end;
        token = lexer.getToken();
        while (parens--) {
          if (token.type !== tt.parenR) return false;
          end = token.end;
          token = lexer.getToken();
        }
        const type = token.type as TokenType & { binop?: number | null; isAssign?: boolean };
        const continuation =
          type.binop != null ||
          type.isAssign ||
          [tt.parenL, tt.bracketL, tt.dot, tt.question, tt.comma].includes(type);
        const terminated =
          token.type === tt.semi ||
          token.type === tt.eof ||
          token.type === tt.braceR ||
          (/[\n\r\u2028\u2029]/.test(this.input.slice(end, token.start)) && !continuation);
        if (!terminated) return false;
        if (strict) return true;
        if (token.type === tt.semi) token = lexer.getToken();
        else if (token.type === tt.eof || token.type === tt.braceR) return false;
      }
    } catch {
      return super.strictDirective(start);
    }
  }
  override parseBlock(createScope = true, node?: N, exitStrict?: boolean): N {
    const previous = this.sourceStatementDepth;
    this.sourceStatementDepth = this.sourceBlock ? this.statementDepth + 1 : -1;
    this.sourceBlock = false;
    try {
      return super.parseBlock(createScope, node, exitStrict);
    } finally {
      this.sourceStatementDepth = previous;
    }
  }
  override parseGetterSetter(prop: N) {
    const kind = (prop.key as N).name;
    this.parsePropertyName(prop);
    const fn = this.parseMethod(false);
    prop.value = fn;
    prop.kind = kind;
    const count = (fn.params as N[]).length;
    if (kind === 'get' ? count !== 0 : count > 1)
      this.raise(fn.start, 'Invalid original accessor parameter count');
  }
  override parsePropertyValue(
    prop: N,
    pattern: boolean,
    generator: boolean,
    async: boolean,
    startPos?: number,
    startLoc?: unknown,
    errors?: unknown,
    containsEsc?: boolean,
  ) {
    // Raw escaped get/set are IDENT tokens in Nashorn, then decoded contextually.
    const accessor = ['get', 'set'].includes(String((prop.key as N).name));
    return super.parsePropertyValue(
      prop,
      pattern,
      generator,
      async,
      startPos,
      startLoc,
      errors,
      accessor ? false : containsEsc,
    );
  }
  override readNumber(dot: boolean) {
    const decimal = !dot && /^0\d*[89]\d*/.test(this.input.slice(this.pos));
    const strict = this.strict;
    if (decimal) this.strict = false; // Lexer:1088–1131: 08/09 are DECIMAL, not OCTAL.
    try {
      super.readNumber(dot);
    } finally {
      this.strict = strict;
    }
  }
  override readEscapedChar(template: boolean): string {
    const char = this.input[this.pos + 1];
    if (char === '8' || char === '9') {
      this.pos += 2;
      return char;
    }
    return super.readEscapedChar(template);
  }
  override raiseRecoverable(pos: number, message: string) {
    // Parser:3098–3107 / AssignSymbols:748–801 defer local delete to runtime.
    if (message === 'Deleting local variable in strict mode') return;
    super.raiseRecoverable(pos, message);
  }
  override parseMaybeUnary(
    errors?: unknown,
    sawUnary?: boolean,
    incDec?: boolean,
    forInit?: boolean,
  ): N {
    if (this.type !== tt.incDec) return super.parseMaybeUnary(errors, sawUnary, incDec, forInit);
    const node = this.startNode();
    node.operator = this.value;
    node.prefix = true;
    this.next();
    node.argument = this.parseExprSubscripts(undefined, forInit);
    this.checkLValSimple(node.argument as N);
    return this.finishNode(node, 'UpdateExpression');
  }
  private extension(name: string, start = this.start, end = this.end) {
    this.extensions.push({ name, position: this.positionAt(start, end) });
  }
  override checkUnreserved(node: N) {
    if (this.input.slice(node.start, node.end).includes('\\')) return;
    super.checkUnreserved(node);
  }
  override checkLValSimple(node: N, binding = 0, clashes?: Record<string, boolean> | null) {
    // Parser:1950–1954 represents `this` as a keyword-token IdentNode. Its explicit
    // checkIdentLValue exception defers ReferenceError even with early errors enabled
    // (604–608,640–644,3134–3138,3167–3171). No other rvalue inherits that exception.
    if (!binding && node.type === 'ThisExpression') return;
    const saved = this.reservedWordsStrictBind;
    if (this.input.slice(node.start, node.end).includes('\\'))
      this.reservedWordsStrictBind = /^(?:eval|arguments)$/;
    try {
      super.checkLValSimple(node, binding, clashes);
    } finally {
      this.reservedWordsStrictBind = saved;
    }
  }
  // Lexer.java:612–655/519–548 only lexes a RegExp token; pattern/flag errors
  // are deferred to native execution. Never construct/evaluate the submitted RegExp.
  override readRegexp() {
    const from = this.pos;
    let inClass = false,
      escaped = false,
      closed = false;
    for (; this.pos < this.input.length; this.pos++) {
      const char = this.input[this.pos]!;
      if (/[\n\r\u2028\u2029]/.test(char))
        this.raise(this.start, 'Unterminated original regular expression');
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '/' && !inClass) {
        closed = true;
        break;
      }
    }
    if (!closed) this.raise(this.start, 'Unterminated original regular expression');
    const pattern = this.input.slice(from, this.pos++),
      flagsStart = this.pos;
    while (this.pos < this.input.length) {
      const char = this.input[this.pos]!;
      if (nativeIdentifierPart(char)) this.pos++;
      else if (char === '\\' && this.input[this.pos + 1] === 'u') {
        const match = /^\\u([0-9a-fA-F]{4})/.exec(this.input.slice(this.pos));
        if (!match || !nativeIdentifierPart(String.fromCharCode(Number.parseInt(match[1]!, 16))))
          this.raise(this.pos, 'Invalid original regular expression flag escape');
        this.pos += 6;
      } else break;
    }
    this.finishToken(tt.regexp, {
      pattern,
      flags: this.input.slice(flagsStart, this.pos),
      value: null,
    });
  }
  override skipLineComment(skip: number) {
    // Nashorn Lexer.skipComments recognizes // and /*, not Annex-B HTML comments.
    if (skip > 2) this.raise(this.start, 'HTML comments are not valid in the original grammar');
    super.skipLineComment(skip);
  }
  override parseStatement(context?: string | null, topLevel?: boolean): N {
    const source = topLevel || this.statementDepth + 1 === this.sourceStatementDepth;
    if (this.type === tt._function && this.strict && !source)
      this.raise(this.start, 'Original strict mode forbids non-top-level function statements');
    this.statementDepth++;
    try {
      if (
        this.type === tt.name &&
        this.value === 'yield' &&
        this.input.slice(this.start, this.end) === 'yield'
      ) {
        this.extension('yield statement');
        const saved = this.options.allowReturnOutsideFunction;
        this.options.allowReturnOutsideFunction = true;
        try {
          const node = this.startNode();
          node.nativeYield = true;
          if (!this.functionDepth) this.unlowered ??= this.positionAt(node.start, this.end);
          return this.parseReturnStatement(node);
        } finally {
          this.options.allowReturnOutsideFunction = saved;
        }
      }
      if (context && this.type === tt._function && !this.strict) {
        const node = this.startNode();
        this.next();
        return this.parseFunction(node, 1);
      }
      return super.parseStatement(context, topLevel);
    } finally {
      this.statementDepth--;
    }
  }
  override parseDoStatement(node: N): N {
    // Parser:1401–1432 permits an omitted semicolon even before a same-line statement.
    this.next();
    this.labels.push({ kind: 'loop' });
    node.body = this.parseStatement('do');
    this.labels.pop();
    this.expect(tt._while);
    node.test = this.parseParenExpression();
    this.eat(tt.semi);
    return this.finishNode(node, 'DoWhileStatement');
  }
  override parseForStatement(node: N): N {
    this.next();
    const each = this.type === tt.name && this.value === 'each';
    if (each) {
      this.extension('for each');
      node.nativeEach = { start: this.start, end: this.end };
      this.next();
    }
    this.labels.push({ kind: 'loop' });
    this.enterScope(0);
    this.expect(tt.parenL);
    let result: N;
    if (this.type === tt.semi) result = this.parseFor(node, null);
    else if (this.type === tt._var) {
      const init = this.startNode();
      this.next();
      this.parseVar(init, true, 'var');
      this.finishNode(init, 'VariableDeclaration');
      result = this.parseForAfterInit(node, init, -1);
    } else {
      const init = this.parseExpression(true);
      if (this.type === tt._in) {
        if (!['Identifier', 'MemberExpression'].includes(init.type))
          this.raise(init.start, 'Invalid original for-in target');
        this.checkLValPattern(init);
        result = this.parseForIn(node, init);
      } else result = this.parseFor(node, init);
    }
    if (each && result.type !== 'ForInStatement') this.raise(node.start, 'for each requires in');
    return result;
  }
  override parseForIn(node: N, init: N): N {
    // Parser.java:1286–1298 permits a single var initializer in for-in even in ES5.
    node.nativeIn = { start: this.start, end: this.end };
    this.next();
    node.left = init;
    node.right = this.parseExpression();
    node.nativeForClose = this.start;
    this.expect(tt.parenR);
    node.body = this.parseStatement('for');
    this.exitScope();
    this.labels.pop();
    return this.finishNode(node, 'ForInStatement');
  }
  override parseFunction(
    node: N,
    statement: number,
    expressionBody?: boolean,
    async?: boolean,
    forInit?: boolean,
  ): N {
    if (statement && this.type === tt.parenL) {
      this.extension('anonymous function statement', node.start, this.start);
      statement |= 4; // Acorn FUNC_NULLABLE_ID; declaration flag remains intact.
    }
    return super.parseFunction(node, statement, expressionBody, async, forInit);
  }
  unlowered?: ScriptPosition;
  private functionDepth = 0;

  override parseFunctionBody(
    node: N,
    expressionBody?: boolean,
    method?: boolean,
    forInit?: boolean,
  ): void {
    if (this.type === tt.braceL) {
      const saved = this.sourceBlock;
      this.sourceBlock = true;
      this.functionDepth++;
      try {
        return super.parseFunctionBody(node, expressionBody, method, forInit);
      } finally {
        this.functionDepth--;
        this.sourceBlock = saved;
      }
    }
    this.extension('expression closure');
    const start = this.start;
    node.body = this.parseMaybeAssign(true);
    node.nativeExpressionBody = { start, end: this.lastTokEnd };
    node.expression = true;
    this.checkParams(node, !this.strict);
    if (this.strict && node.id) this.checkLValSimple(node.id as N, 5);
    this.exitScope();
  }
  override parseTryStatement(node: N): N {
    this.next();
    node.block = this.parseBlock();
    const handlers: N[] = [];
    let unconditional = false;
    while (this.type === tt._catch) {
      if (unconditional) this.raise(this.start, 'A catch after an unconditional catch is invalid');
      const clause = this.startNode();
      this.next();
      this.expect(tt.parenL);
      clause.param = this.parseIdent();
      this.enterScope(32);
      this.checkLValPattern(clause.param as N, 4);
      const keyword = { start: this.start, end: this.end };
      if (this.eat(tt._if)) {
        clause.nativeGuard = keyword;
        this.extension('conditional catch', clause.start, this.start);
        clause.guard = this.parseExpression();
      } else unconditional = true;
      clause.nativeCatchClose = this.start;
      this.expect(tt.parenR);
      clause.body = this.parseBlock(false);
      this.exitScope();
      handlers.push(this.finishNode(clause, 'CatchClause'));
    }
    node.handlers = handlers;
    node.finalizer = this.eat(tt._finally) ? this.parseBlock() : null;
    if (!handlers.length && !node.finalizer)
      this.raise(node.start, 'Missing catch or finally clause');
    return this.finishNode(node, 'TryStatement');
  }
  override parseNew(): N {
    const node = super.parseNew();
    if (this.type === tt.braceL) {
      this.extension('Java anonymous implementation');
      node.nativeImplementation = true;
      (node.arguments as N[]).push(this.parseObj(false));
      node.end = (node.arguments as N[]).at(-1)!.end;
    }
    return node;
  }
}

export function parseNativeScript(text: string, lower = false): NativeScriptSyntax {
  // Acorn offsets are sufficient. Most runtime inputs never need an indexed
  // source map; only positioned errors/extensions build one.
  let positions: ReturnType<typeof scriptPositions> | undefined;
  const positionAt: ReturnType<typeof scriptPositions> = (offset, end = offset) =>
    (positions ??= scriptPositions(text))(offset, end);
  try {
    const parser = new NativeParser(
      { ecmaVersion: 5, sourceType: 'script', allowReserved: false },
      text,
      positionAt,
    );
    const root = parser.parse() as unknown as N;
    return {
      status: 'valid',
      extensions: parser.extensions.sort(
        (a, b) => a.position.selectionStart - b.position.selectionStart,
      ),
      lowered:
        lower && !parser.unlowered && parser.extensions.length
          ? lowerNativeScript(text, root)
          : undefined,
      unlowered: parser.unlowered,
      position: { line: 1, column: 1, selectionStart: 0, selectionEnd: 0 },
    };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error; // host failure is not a grammar verdict
    const position = (error as SyntaxError & { pos?: number }).pos;
    if (position === undefined) throw error;
    const end = position + (text.codePointAt(position)! > 0xffff ? 2 : 1);
    return {
      status: 'invalid',
      message:
        'Nashorn: ' +
        error.message.replace(/^Unexpected token/, 'unexpected token').replace(/ \(\d+:\d+\)$/, ''),
      position: positionAt(position, end),
    };
  }
}

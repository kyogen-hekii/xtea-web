import { parse, tokenizer, tokTypes, type Options, type Token } from 'acorn';
import { menuEntries } from './menu';
import { functionDefinitionProblems } from './function-definitions';
import { headerDetailReportDefinition } from './header-detail-report';
import { referenceProblems } from './reference-editing';
import { headerCallTarget, headerRowMode } from './header-controls';
import { optionTokens } from './application';
import { listLinkedCall } from './list-actions';
import { promptCall } from './prompt';
import type { ModelDocument, ModelButton, ScreenField } from './application';
import type { XmlNode } from './legacy';
import {
  scriptContext,
  functionScriptContexts,
  scriptTargetProblems,
  tableScriptContexts,
  type ScriptContext,
} from './script-events';
import type { ModelScript, ModelTable } from './application';

export type DiagnosticLocation =
  | { kind: 'menu'; id: string }
  | { kind: 'function'; id: string }
  | { kind: 'table'; id: string }
  | { kind: 'document'; id: string };
export type DefinitionDiagnostic = {
  kind: 'missing' | 'malformed' | 'advisory' | 'limited';
  location: DiagnosticLocation;
  path: string;
  message: string;
};
export type DefinitionUsage = {
  target: 'function' | 'table' | 'field';
  id: string;
  location: DiagnosticLocation;
  path: string;
};

/** Parse only to obtain grammar-aware tokens; never execute a script. Acorn's
 * onToken (not its standalone tokenizer) disambiguates regex/division using the
 * actual JS parse context, including templates and function/object expressions. */
function lex(text: string): { type: string; value: string; offset: number }[] {
  const tokens: Token[] = [];
  const options: Options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true };
  let failure: number | undefined;
  try {
    parse(text, { ...options, onToken: tokens });
  } catch (error) {
    failure =
      error instanceof SyntaxError && 'pos' in error && typeof error.pos === 'number'
        ? error.pos
        : (tokens.at(-1)?.end ?? 0);
    // Invalid/incomplete editor drafts still receive best-effort usages, with
    // an explicit limited diagnostic. No handwritten scan or silent success.
    tokens.length = 0;
    try {
      for (const token of tokenizer(text, options)) tokens.push(token);
    } catch {
      // A lexical error stops recovery; the parse failure stays visible below.
    }
  }
  const out: { type: string; value: string; offset: number }[] = [];
  for (const token of tokens) {
    if (token.type === tokTypes.eof) continue;
    const type =
      token.type === tokTypes.name || token.type.keyword
        ? 'word'
        : token.type === tokTypes.string
          ? 'string'
          : [tokTypes.template, tokTypes.invalidTemplate, tokTypes.backQuote].includes(token.type)
            ? 'template'
            : token.type === tokTypes.regexp
              ? 'regexp'
              : 'punct';
    out.push({
      type,
      value:
        (type === 'word' || type === 'string') && 'value' in token
          ? String(token.value)
          : text.slice(token.start, token.end),
      offset: token.start,
    });
  }
  if (failure !== undefined) out.push({ type: 'error', value: 'syntax', offset: failure });
  return out;
}

/** Shared static field-dependency analysis: ignore literal text and comments,
 * but include executable expressions inside template interpolation. */
export function scriptIdentifiers(text: string): Set<string> {
  return new Set(
    lex(text)
      .filter((token) => token.type === 'word')
      .map((token) => token.value),
  );
}

export function definitionInspection(document: ModelDocument): {
  diagnostics: DefinitionDiagnostic[];
  usages: DefinitionUsage[];
} {
  const diagnostics: DefinitionDiagnostic[] = [];
  const usages: DefinitionUsage[] = [];
  const functionIds = new Set(document.functions.map((fn) => fn.id));
  const tables = new Map(document.tables.map((table) => [table.id, table]));
  const issue = (
    kind: DefinitionDiagnostic['kind'],
    location: DiagnosticLocation,
    path: string,
    message: string,
  ) => diagnostics.push({ kind, location, path, message });
  const use = (
    target: DefinitionUsage['target'],
    id: string,
    location: DiagnosticLocation,
    path: string,
  ) => {
    if (!id) return;
    const exists =
      target === 'function'
        ? functionIds.has(id)
        : target === 'table'
          ? tables.has(id)
          : (() => {
              const [tableId, fieldId] = id.split('.');
              return !!tables.get(tableId!)?.fields.some((f) => f.id === fieldId);
            })();
    if (!exists) issue('missing', location, path, `${target} の参照先がありません: ${id}`);
    else usages.push({ target, id, location, path });
  };
  const table = (id: string, location: DiagnosticLocation, path: string) =>
    use('table', id, location, path);
  const field = (tableId: string, id: string, location: DiagnosticLocation, path: string) => {
    if (id && tableId && tables.has(tableId)) use('field', `${tableId}.${id}`, location, path);
  };
  const script = (text: string, location: DiagnosticLocation, path: string) => {
    const tokens = lex(text);
    const operators = new Map<string, string>();
    const memberAccess = (index: number) => ['.', '?.'].includes(tokens[index]?.value ?? '');
    // A string prefix followed by '+' or another expression is not a literal ID.
    const literal = (index: number, terminators: string[] = [',', ')']) =>
      tokens[index]?.type === 'string' && terminators.includes(tokens[index + 1]?.value ?? '')
        ? tokens[index]!.value
        : undefined;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]!;
      if (t.type === 'error')
        issue('limited', location, path, `解析できないスクリプト（位置 ${t.offset}）`);
      const method = t.value;
      if (t.type === 'word' && tokens[i + 1]?.value === '=') operators.delete(method);
      // Native datasource variables have the form TABLE_FIELD.method; a known table
      // prefix and syntactic property access are required (never scan quoted decoys).
      if (t.type === 'word' && memberAccess(i + 1)) {
        const owner = [...tables.keys()]
          .filter((id) => method.startsWith(id + '_'))
          .sort((a, b) => b.length - a.length)[0];
        if (owner)
          field(owner, method.slice(owner.length + 1), location, `${path}.source@${t.offset}`);
        if (
          [
            'addValue',
            'setValueOf',
            'getValueOf',
            'addKeyValue',
            'setSelectFields',
            'setDistinctFields',
            'setOrderBy',
          ].includes(tokens[i + 2]?.value ?? '') &&
          tokens[i + 3]?.value === '(' &&
          operators.has(method)
        ) {
          const value = literal(i + 4);
          const at = `${path}.${tokens[i + 2]!.value}@${t.offset}`;
          if (value !== undefined) {
            const list = ['setSelectFields', 'setDistinctFields', 'setOrderBy'].includes(
              tokens[i + 2]!.value,
            );
            for (const part of list ? value.split(/[;,]/) : [value]) {
              const id = part.trim().replace(/\([AD]\)$/i, '');
              if (/^[\w]+$/.test(id)) field(operators.get(method)!, id, location, at);
              else if (id)
                issue('limited', location, at, `テーブル操作の項目式は未確定です: ${id}`);
            }
          } else issue('limited', location, at, '動的なテーブル操作のフィールドは未確定です');
        }
      }
      // SQL text in quoted strings is a literal, not an executable JS expression.
      if (t.type === 'string' && /\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(t.value)) {
        for (const match of t.value.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([A-Z_][\w]*)\b/gi))
          use('table', match[1]!, location, `${path}.SQL@${t.offset}`);
      }
      if (
        t.type === 'word' &&
        memberAccess(i - 1) &&
        ['createTableOperator', 'createTableEvaluator', 'copyTableRecords'].includes(method) &&
        tokens[i + 1]?.value === '('
      ) {
        const candidates =
          method === 'createTableOperator'
            ? [tokens[i + 3]?.value === ',' ? i + 4 : -1]
            : method === 'copyTableRecords'
              ? [i + 2, tokens[i + 3]?.value === ',' ? i + 4 : -1]
              : [i + 2];
        candidates.forEach((position, index) => {
          const target = position >= 0 ? literal(position) : undefined;
          const at = `${path}.${method}${method === 'copyTableRecords' ? `[${index + 1}]` : ''}@${t.offset}`;
          if (target !== undefined) {
            use('table', target, location, at);
            if (
              method !== 'copyTableRecords' &&
              tokens[i - 3]?.value === '=' &&
              tokens[i - 4]?.type === 'word'
            )
              operators.set(tokens[i - 4]!.value, target);
          } else issue('limited', location, at, `動的な ${method} のテーブルは未確定です`);
        });
      }
      if (
        t.type !== 'word' ||
        !['callFunction', 'setPrompter', 'functionID'].includes(method) ||
        !memberAccess(i - 1)
      )
        continue;
      if (method === 'functionID') {
        const rhs = ['==', '==='].includes(tokens[i + 1]?.value ?? '') ? tokens[i + 2] : undefined;
        const comparison = rhs
          ? literal(tokens.indexOf(rhs), [')', ';', '}', '&', '|', '&&', '||', ',', ':', ''])
          : undefined;
        if (comparison !== undefined)
          use('function', comparison, location, `${path}.functionID@${t.offset}`);
        else if (rhs)
          issue('limited', location, path, `動的 functionID 比較（位置 ${t.offset}）は未確定です`);
        continue;
      }
      if (tokens[i + 1]?.value !== '(') continue;
      const arg = tokens[i + 2];
      const at = `${path}.${method}@${t.offset}`;
      if (arg?.type === 'string' && [',', ')'].includes(tokens[i + 3]?.value ?? ''))
        use('function', arg.value, location, at);
      else
        issue('limited', location, at, `動的または解析できない ${method} の呼び出し先は未確定です`);
    }
  };
  const scripts = (
    items: ModelScript[],
    location: DiagnosticLocation,
    path: string,
    contexts: ScriptContext[],
    owner?: ModelTable,
  ) =>
    items.forEach((item) => {
      script(item.text, location, `${path}[${item.id}]`);
      for (const problem of scriptTargetProblems(item, contexts, owner))
        issue('limited', location, `${path}[${item.id}].event/phase`, problem);
    });
  const buttons = (
    items: ModelButton[],
    location: DiagnosticLocation,
    path: string,
    detailTarget = '',
    headerTarget = '',
    checkAdd = false,
    checkHeader = false,
  ) => {
    items.forEach((button, index) => {
      const at = `${path}.buttons[${index + 1}]`;
      if (checkAdd && button.action === 'ADD' && !detailTarget)
        issue('malformed', location, at, 'ADD には明細機能が必要です');
      if (checkHeader && button.action === 'HEADER' && !headerTarget)
        issue('malformed', location, at, 'HEADER には見出し機能が必要です');
      if (!/\b(?:CALL|CALL_TO_ADD)\(/.test(button.action)) return;
      const match =
        /^(CALL|CALL_TO_ADD)\(([^()]*)\)$/.exec(button.action) ??
        /^(CALL_TO_ADD)\(([^()]*)\)(?:[\s,;]*(?:PUT_FROM|PUT_TO|GET_FROM|GET_TO)\([^()]*\))*$/.exec(
          button.action,
        );
      if (!match || !match[2]?.split(',')[0]?.trim()) {
        issue('malformed', location, at, `CALL の形式を確認してください: ${button.action}`);
        return;
      }
      const target = headerCallTarget(match[2], {}, false).functionId;
      if (!target || /[;\s]/.test(target))
        issue('malformed', location, at, `CALL の呼び出し先を確認してください: ${button.action}`);
      else use('function', target, location, at);
      if (
        match[2].includes(',') &&
        !(
          location.kind === 'function' &&
          document.functions.find((fn) => fn.id === location.id)?.type === 'XF100'
        )
      )
        issue(
          'limited',
          location,
          at,
          `CALL の追加パラメータ・実行可否は未検査です: ${button.action}`,
        );
    });
  };
  const fieldSource = (
    source: string,
    ownerTable: string,
    location: DiagnosticLocation,
    path: string,
  ) => {
    const parts = source.split('.');
    if (parts.length === 2 && tables.has(parts[0]!)) field(parts[0]!, parts[1]!, location, path);
    else if (parts.length === 2) {
      const aliases = tables.get(ownerTable)?.references.filter((r) => r.alias === parts[0]) ?? [];
      if (aliases.length === 1) field(aliases[0]!.target, parts[1]!, location, path);
      else if (aliases.length > 1)
        issue('limited', location, path, `曖昧な結合エイリアス ${parts[0]} の項目は未確定です`);
    } else if (parts.length === 1) field(ownerTable, parts[0]!, location, path);
  };
  const fieldList = (
    value: string,
    ownerTable: string,
    location: DiagnosticLocation,
    path: string,
  ) =>
    value
      .split(';')
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item, index) =>
        fieldSource(
          item.replace(/(?:\([AD]\)|\s+(?:ASC|DESC))$/i, ''),
          ownerTable,
          location,
          `${path}[${index + 1}]`,
        ),
      );
  const fields = (
    items: ScreenField[],
    location: DiagnosticLocation,
    path: string,
    ownerTable: string,
  ) => {
    items.forEach((item, index) => {
      const at = `${path}[${index + 1}] (${item.source})`;
      fieldSource(item.source, ownerTable, location, at);
      try {
        promptCall(item.options);
      } catch (error) {
        issue(
          'malformed',
          location,
          at + '.promptExchange',
          error instanceof Error ? error.message : String(error),
        );
      }
      for (const token of optionTokens(item.options)) {
        const exchange = /^PROMPT_CALL_TO_(PUT|GET_TO)\(([^()]*)\)$/.exec(token);
        if (exchange)
          for (const [position, id] of exchange[2]!.split(';').entries())
            fieldSource(
              id.trim(),
              ownerTable,
              location,
              `${at}.${exchange[0].split('(')[0]}[${position + 1}]`,
            );
        else if (/^PROMPT_CALL_TO_(PUT|GET_TO)\b/.test(token))
          issue('malformed', location, at, `オプションの形式を確認してください: ${token}`);
        const match = /^(PROMPT_CALL|LINKED_CALL)\(([^()]*)\)$/.exec(token);
        if (match) {
          const target = match[2]!.split(',')[0]!.trim();
          if (target && !/[;\s]/.test(target))
            use('function', target, location, `${at}.${match[1]}`);
          else issue('malformed', location, at, `オプションの形式を確認してください: ${token}`);
        } else if (/^(PROMPT_CALL|LINKED_CALL)(?!_TO_)/.test(token))
          issue('malformed', location, at, `オプションの形式を確認してください: ${token}`);
      }
    });
  };
  let root: XmlNode | undefined;
  if (document.sourceTree) {
    try {
      const parsed: unknown = JSON.parse(document.sourceTree);
      const validateNode = (value: unknown): void => {
        if (!value || typeof value !== 'object' || Array.isArray(value))
          throw new Error('invalid source node');
        const node = value as Record<string, unknown>;
        if (
          typeof node.name !== 'string' ||
          typeof node.id !== 'string' ||
          !node.attributes ||
          typeof node.attributes !== 'object' ||
          Array.isArray(node.attributes) ||
          !Object.values(node.attributes).every((attribute) => typeof attribute === 'string') ||
          !Array.isArray(node.children)
        )
          throw new Error('invalid source node');
        node.children.forEach(validateNode);
      };
      validateNode(parsed);
      root = parsed as XmlNode;
    } catch {
      root = undefined;
      issue(
        'limited',
        { kind: 'document', id: document.id },
        'sourceTree',
        '元定義のツリーを解析できません（現在の投影は引き続き検査します）',
      );
    }
  }
  const sourceFunctions: XmlNode[] = [];
  if (root) {
    const collect = (node: XmlNode) => {
      if (node.name === 'Function') sourceFunctions.push(node);
      for (const item of node.children ?? []) collect(item);
    };
    collect(root);
  }
  const nativeChildren = (fn: ModelDocument['functions'][number], kind: string) => {
    const matches = sourceFunctions.filter((node) =>
      fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id,
    );
    // Do not attribute a duplicate source owner to the first matching application ID.
    return matches.length === 1 ? matches[0]!.children.filter((node) => node.name === kind) : [];
  };
  for (const menu of document.menus) {
    const loc = { kind: 'menu', id: menu.id } as const;
    menuEntries(menu).forEach((entry, i) =>
      use('function', entry.functionId, loc, `options[${i + 1}]`),
    );
    for (const [key, target] of [
      ['FunctionsToBeLoaded', 'function'],
      ['CrossCheckersToBeLoaded', 'table'],
    ] as const)
      (menu.attributes?.[key] ?? '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
        .forEach((id, i) => use(target, id, loc, `${key}[${i + 1}]`));
  }
  for (const fn of document.functions) {
    const loc = { kind: 'function', id: fn.id } as const;
    for (const problem of functionDefinitionProblems(document, fn))
      issue('malformed', loc, problem.path, problem.message);
    if (fn.type === 'XF390') {
      try {
        headerDetailReportDefinition(document, fn);
      } catch (error) {
        issue(
          'advisory',
          loc,
          'runtime.PDF',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    table(fn.table, loc, 'table');
    // PrimaryTable/HeaderTable/DetailTable are already projected to table/details.
    // These additional native usage attributes have no canonical editor slots.
    for (const key of ['BatchTable', 'StructureTable'] as const)
      table(fn.attributes[key] ?? '', loc, key);
    if (!fn.details.length && !(fn.type === 'XF390' && fn.outputDefinitionVersion))
      table(fn.attributes.DetailTable ?? '', loc, 'DetailTable');
    for (const key of [
      'DetailFunction',
      'HeaderFunction',
      'FunctionAfterInsert',
      'BatchRecordFunction',
    ] as const)
      if (!(key === 'DetailFunction' && fn.type === 'XF100' && fn.attributes[key] === 'NONE'))
        use('function', fn.attributes[key] ?? '', loc, key);
    fn.headerKeys.forEach((id, i) => field(fn.table, id, loc, `headerKeys[${i + 1}]`));
    const keyFields = fn.attributes.KeyFields ?? '';
    if (keyFields && fn.type !== 'XF390') fieldList(keyFields, fn.table, loc, 'KeyFields');
    else if (fn.type === 'XF100')
      document.tables
        .find((t) => t.id === fn.table)
        ?.keys.find((key) => key.type === 'PK')
        ?.fields.forEach((id, i) => field(fn.table, id, loc, `KeyFields(PK)[${i + 1}]`));
    if (fn.type !== 'XF390') fieldList(fn.attributes.OrderBy ?? '', fn.table, loc, 'OrderBy');
    fields(fn.batchFields ?? [], loc, 'batchFields', fn.attributes.BatchTable ?? fn.table);
    fieldList(
      fn.attributes.BatchKeyFields ?? '',
      fn.attributes.BatchTable ?? '',
      loc,
      'BatchKeyFields',
    );
    fieldList(fn.attributes.BatchWithKeyFields ?? '', fn.table, loc, 'BatchWithKeyFields');
    for (const item of fn.batchFields === undefined ? nativeChildren(fn, 'BatchField') : [])
      fields(
        [
          {
            source: item.attributes.DataSource ?? '',
            options: item.attributes.FieldOptions ?? '',
            caption: '',
            visible: true,
          },
        ],
        loc,
        `sourceTree.BatchField[${item.id}]`,
        fn.attributes.BatchTable || fn.table,
      );
    buttons(
      fn.buttons,
      loc,
      'function',
      fn.attributes.DetailFunction,
      fn.attributes.HeaderFunction,
      fn.type === 'XF100' || fn.type === 'XF110',
    );
    if (fn.type !== 'XF390') fields(fn.columns, loc, 'columns', fn.table);
    if (fn.type === 'XF100') {
      fn.buttons.forEach((button, index) => {
        if ((button.position ?? index) > 6)
          issue('malformed', loc, `function.buttons[${index + 1}]`, 'XF100 の配置位置は0〜6です');
        if (button.action === 'ADD' && fn.attributes.DetailFunction === 'NONE')
          issue('malformed', loc, `function.buttons[${index + 1}]`, 'ADD には明細機能が必要です');
      });
      fn.columns.forEach((column, index) => {
        try {
          const call = listLinkedCall(column.options);
          call?.put.forEach((pair, position) =>
            fieldSource(
              pair.from,
              fn.table,
              loc,
              `columns[${index + 1}].LINKED_CALL_TO_PUT[${position + 1}]`,
            ),
          );
        } catch (error) {
          issue('malformed', loc, `columns[${index + 1}]`, (error as Error).message);
        }
      });
    }
    fields(fn.fields, loc, 'fields', fn.table);
    fields(fn.filters, loc, 'filters', fn.table);
    scripts(fn.scripts, loc, 'scripts', functionScriptContexts(fn), tables.get(fn.table));
    for (const detail of fn.details) {
      const at = `details[${detail.id}]`;
      table(detail.table, loc, `${at}.table`);
      detail.headerFields.forEach((id, i) =>
        field(fn.table, id, loc, `${at}.headerFields[${i + 1}]`),
      );
      detail.keyFields.forEach((id, i) =>
        field(detail.table, id, loc, `${at}.keyFields[${i + 1}]`),
      );
      const target = detail.attributes.DetailFunction ?? '';
      if (headerRowMode(detail) === 'call')
        use(
          'function',
          headerCallTarget(target, {}, false).functionId,
          loc,
          `${at}.DetailFunction`,
        );
      buttons(
        detail.buttons,
        loc,
        at,
        target === 'NONE' ? '' : target,
        fn.attributes.HeaderFunction,
        fn.type === 'XF300',
        fn.type === 'XF300',
      );
      fields(detail.columns, loc, `${at}.columns`, detail.table);
      fields(detail.filters, loc, `${at}.filters`, detail.table);
      scripts(
        detail.scripts,
        loc,
        `${at}.scripts`,
        [scriptContext(fn.type, true)],
        tables.get(detail.table),
      );
      fieldList(detail.attributes.OrderBy ?? '', detail.table, loc, `${at}.OrderBy`);
    }
    // Pre-projection drafts only. Versioned canonical deletions win over snapshots.
    if (fn.type === 'XF390' && !fn.outputDefinitionVersion && fn.details.length === 0)
      for (const native of nativeChildren(fn, 'Detail')) {
        const at = `sourceTree.Detail[${native.id}]`;
        table(native.attributes.Table ?? '', loc, `${at}.table`);
        fieldList(native.attributes.HeaderKeyFields ?? '', fn.table, loc, `${at}.HeaderKeyFields`);
        fieldList(
          native.attributes.KeyFields ?? '',
          native.attributes.Table ?? '',
          loc,
          `${at}.KeyFields`,
        );
        fieldList(
          native.attributes.OrderBy ?? '',
          native.attributes.Table ?? '',
          loc,
          `${at}.OrderBy`,
        );
        for (const kind of ['Column', 'Field', 'Filter', 'BatchField'] as const)
          for (const item of native.children.filter((child) => child.name === kind))
            fields(
              [
                {
                  source: item.attributes.DataSource ?? '',
                  options: item.attributes.FieldOptions ?? '',
                  caption: '',
                  visible: true,
                },
              ],
              loc,
              `${at}.${kind}[${item.id}]`,
              native.attributes.Table ?? '',
            );
        buttons(
          native.children
            .filter((child) => child.name === 'Button')
            .map((item) => ({
              caption: item.attributes.Caption ?? '',
              action: item.attributes.Action ?? '',
            })),
          loc,
          at,
        );
        native.children
          .filter((child) => child.name === 'Script')
          .forEach((item) =>
            script(
              (item.attributes.Text ?? item.text ?? '').replaceAll('#EOL#', '\n'),
              loc,
              `${at}.Script[${item.id}]`,
            ),
          );
      }
  }
  for (const entry of document.scripts)
    script(entry.text, { kind: 'document', id: document.id }, `scripts[${entry.id}]`);
  for (const t of document.tables) {
    const loc = { kind: 'table', id: t.id } as const;
    for (const f of t.fields) {
      const fileType = f.attributes.FileTypeField;
      if (fileType) field(t.id, fileType, loc, `fields[${f.id}].FileTypeField`);
    }
    for (const problem of referenceProblems(document, t))
      issue(
        problem.severity === 'error' ? 'malformed' : 'advisory',
        loc,
        problem.path,
        problem.message,
      );
    for (const ref of t.references) {
      table(ref.target, loc, `references[${ref.id}].target`);
      ref.fields.forEach((id, i) => {
        const [prefix, key] = id.split('.');
        if (key) {
          const owner =
            prefix === t.id
              ? t.id
              : t.references.find((item) => (item.alias || item.target) === prefix)?.target;
          if (owner) field(owner, key, loc, `references[${ref.id}].fields[${i + 1}]`);
        } else field(t.id, id, loc, `references[${ref.id}].fields[${i + 1}]`);
      });
      ref.targetFields.forEach((id, i) =>
        field(ref.target, id, loc, `references[${ref.id}].targetFields[${i + 1}]`),
      );
      ref.displayFields.forEach((id, i) =>
        field(ref.target, id, loc, `references[${ref.id}].displayFields[${i + 1}]`),
      );
    }
    t.keys.forEach((key, i) =>
      key.fields.forEach((id, j) =>
        field(t.id, id, loc, `keys[${key.id ?? i + 1}].fields[${j + 1}]`),
      ),
    );
    scripts(t.scripts, loc, 'scripts', tableScriptContexts(document, t), t);
  }
  for (const relation of document.relationships) {
    const loc = { kind: 'document', id: document.id } as const;
    table(relation.from, loc, `relationships[${relation.id}].from`);
    table(relation.to, loc, `relationships[${relation.id}].to`);
  }
  for (const key of ['NumberingTable', 'UserVariantsTable'] as const)
    table(document.attributes[key] ?? '', { kind: 'document', id: document.id }, key);
  // Source-only scripts (e.g. login script) have no canonical projection. Never rescan a
  // projected table/function: an edited/deleted draft value must take precedence over XML.
  if (root) {
    const walk = (node: XmlNode, parent: string) => {
      if (node.name === 'Script' && !['Table', 'Function', 'Detail'].includes(parent)) {
        const text = (node.attributes.Text ?? node.text ?? '').replaceAll('#EOL#', '\n');
        if (!document.scripts.some((s) => s.id === node.id))
          script(
            text,
            { kind: 'document', id: document.id },
            `sourceTree.${parent}.Script[${node.id}]`,
          );
      }
      if (['Table', 'Function', 'Menu'].includes(node.name)) return;
      for (const child of node.children ?? []) walk(child, node.name);
    };
    walk(root, '');
  }
  for (const fn of document.functions)
    if (!usages.some((u) => u.target === 'function' && u.id === fn.id))
      issue(
        'advisory',
        { kind: 'function', id: fn.id },
        'function',
        `明示的な参照が見つかりません: ${fn.id}（参考情報。削除可能という意味ではありません）`,
      );
  issue(
    'limited',
    { kind: 'document', id: document.id },
    'scope',
    '検査範囲: 編集中の投影と元定義の未投影スクリプト。動的呼び出し、SQL内の識別子、エイリアス、到達可能性と実行結果は静的に確定できません。',
  );
  return { diagnostics, usages };
}

export function definitionDiagnostics(document: ModelDocument): DefinitionDiagnostic[] {
  return definitionInspection(document).diagnostics;
}
export function definitionUsages(document: ModelDocument): DefinitionUsage[] {
  return definitionInspection(document).usages;
}

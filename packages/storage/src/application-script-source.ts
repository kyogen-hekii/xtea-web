import {
  checkRetainedScope,
  hasRuleEvent,
  parseTimerOption,
  retainedScriptBindings,
  RetainedScopeError,
  scriptPosition,
  type DefinitionIssue,
  type ModelDocument,
  type ModelFunction,
  type ModelScript,
} from '@xtea/model';
import { getQuickJS } from 'quickjs-emscripten';
import {
  checkScriptSyntax,
  compileScriptSyntax,
  compatibleScriptProgram,
  prepareNativeScript,
  SCRIPT_SYNTAX_BUDGET_MS,
  SCRIPT_SYNTAX_MAX_TEXT,
  type ScriptSyntaxResult,
} from './application-script-syntax';

import { terminalHostError, webLimitRefusal } from './errors';

// Cache only successfully scope-checked text, not failures with call-site
// labels or generated code tied to a script owner. Guest eval still runs every time.
const dynamicPrograms = new Map<string, string>();

/** Dynamic XF000 code runs in the same global binding environment as startup.
 * Only policy refusals are terminal here; ordinary syntax/guest exceptions
 * still take the driver's executeScript catch in the VM. */
export function xf000DynamicProgram(body: string, shared: string, functionId: string) {
  if (body.length + shared.length > SCRIPT_SYNTAX_MAX_TEXT)
    throw webLimitRefusal('XF000 executeScript のスクリプトが大きすぎます。');
  const original = body + shared;
  const cached = dynamicPrograms.get(original);
  if (cached !== undefined) return { text: cached };
  const lowered = compatibleScriptProgram(original, `${functionId} / executeScript`);
  const text = lowered?.text ?? original;
  try {
    if (checkRetainedScope(text, true)) {
      if (original.length <= 8192) {
        if (dynamicPrograms.size >= 128)
          dynamicPrograms.delete(dynamicPrograms.keys().next().value!);
        dynamicPrograms.set(original, text);
      }
    } else {
      // Only consult the Nashorn grammar on a failed Web parser pass. Native
      // syntax errors still follow executeScript's ordinary exception path.
      const native = prepareNativeScript(text);
      const extension = native.status === 'valid' ? native.extensions[0] : undefined;
      if (extension)
        throw terminalHostError(
          new Error(
            `${functionId} / executeScript ${extension.position.line}:${extension.position.column}: D16(a): Web未対応のNashorn構文: ${extension.name}`,
          ),
        );
    }
  } catch (error) {
    if (!(error instanceof RetainedScopeError)) throw error;
    const originalError = lowered
      ? new RetainedScopeError(error.form, lowered.originalOffset(error.offset), original)
      : error;
    throw terminalHostError(new Error(`${functionId} / executeScript ${originalError.message}`));
  }
  return { text };
}

/** Mark a policy refusal in the host before it crosses into guest code. */
export function retainedOwnerProgram(
  text: string,
  label: string,
  options?: { guardTypeof?: boolean },
) {
  const lowered = compatibleScriptProgram(text, label);
  try {
    return retainedScriptBindings(lowered?.text ?? text, options);
  } catch (error) {
    if (error instanceof RetainedScopeError) {
      const originalError = lowered
        ? new RetainedScopeError(error.form, lowered.originalOffset(error.offset), text)
        : error;
      throw terminalHostError(new Error(`${label} ${originalError.message}`));
    }
    throw error;
  }
}

const quickJS = await getQuickJS();
const syntaxCache = new Map<string, ScriptSyntaxResult>();

/** The native System has one raw ScriptFunctions slot. */
export const scriptFunctionsText = (scripts: readonly ModelScript[]) =>
  scripts
    .filter((script) => script.event === 'ScriptFunctions' && script.attributes.Hold !== 'T')
    .map((script) => script.text)
    .join('');

/** StringBuffer.append in native evalScript/runScript: no trim or extra EOL.
 * XF000.executeScript alone has no empty-text guard (XF000.java:727–733). */
export function assembleScript(
  body: string,
  shared: string,
  evaluateEmpty = false,
): string | undefined {
  return body === '' && !evaluateEmpty ? undefined : body + shared;
}

/** The extra statement boundary ends trailing comments and keeps `var a = 1`
 * and `+2` in different Web rules from merging. Only Web rule boundaries add
 * text; XF000.java:742–750 appends the shared suffix raw. */
export const START_RULE_BOUNDARY = '\n;\n';
export function startScriptSource(scripts: readonly Pick<ModelScript, 'text'>[], shared: string) {
  const body = scripts
    .map(({ text }) => text)
    .filter((text) => text !== '')
    .join(START_RULE_BOUNDARY);
  return assembleScript(body, shared);
}

type RuleSource = { text: string; label: string };
type StartCheck = {
  rules: readonly RuleSource[];
  shared: string;
  directiveBefore?: number;
  timer?: boolean;
  scope?: 'start' | 'report';
};
function* startChecks(
  fn: ModelFunction,
  document: ModelDocument,
  shared: string,
): Generator<StartCheck> {
  if (fn.type === 'XF390') {
    const tableIds = new Set([fn.table, ...fn.details.map(({ table }) => table)]);
    const owners = [
      [fn.id, fn.scripts] as const,
      ...fn.details.map((detail) => [detail.id, detail.scripts] as const),
      ...document.tables
        .filter((table) => tableIds.has(table.id))
        .map((table) => [table.id, table.scripts] as const),
    ];
    for (const [owner, scripts] of owners)
      for (const rule of scripts) {
        if (!rule.text || !hasRuleEvent(rule, 'BR;AR')) continue;
        yield {
          rules: [{ text: rule.text, label: `${owner} / ${rule.name || rule.id}` }],
          shared,
          scope: 'report',
        };
      }
    return;
  }
  if (fn.type !== 'XF000') return;
  const rules = fn.scripts
    .filter(({ event }) => event === 'execute')
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule.text !== '' && rule.attributes.Hold !== 'T')
    .map(({ rule, index }) => ({
      text: rule.text,
      label: `起動ルール ${index + 1} (${rule.name || rule.id})`,
    }));
  let timer = false;
  try {
    timer = parseTimerOption(fn.attributes.TimerOption ?? '').kind === 'schedule';
  } catch {
    // Malformed options already have a positioned definition/entry diagnostic;
    // keep the script check independent and let that diagnostic retain the raw value.
  }
  for (const [index, rule] of rules.entries()) {
    // The last rule (including the sole native slot) can be completed by the
    // shared suffix. Only the boundaries between Web rules need standalone checks.
    yield {
      rules: [rule],
      shared: index === rules.length - 1 ? shared : '',
      directiveBefore: index === 0 ? undefined : rule.text.length,
      timer: timer && rules.length === 1,
      scope: 'start',
    };
  }
  // A single rule plus its suffix already is the complete program. Multiple
  // rules can each pass above and still conflict in the same program/scope.
  if (rules.length > 1) yield { rules, shared, timer, scope: 'start' };
}

function checkLength({ rules, shared }: StartCheck) {
  return rules.reduce(
    (n, { text }) => n + text.length,
    shared.length + (rules.length - 1) * START_RULE_BOUNDARY.length,
  );
}

function startLocation({ rules, shared }: StartCheck, offset: number | null) {
  if (offset === null) return rules.length === 1 ? rules[0]!.label : '起動プログラム (結合後)';
  for (const [index, rule] of rules.entries()) {
    const end = rule.text.length;
    const last = index === rules.length - 1;
    // Attribute a generated separator to the preceding rule's EOF. At the
    // raw shared boundary use the suffix slot and its own local coordinates.
    if (offset < end || (last ? !shared : offset < end + START_RULE_BOUNDARY.length)) {
      const { line, column } = scriptPosition(rule.text, Math.min(offset, end));
      return `${rule.label} ${line}:${column}`;
    }
    offset -= end + (last ? 0 : START_RULE_BOUNDARY.length);
  }
  const { line, column } = scriptPosition(shared, offset);
  return `共通スクリプト (ScriptFunctions) ${line}:${column}`;
}

function startIssue(
  document: string,
  target: string,
  check: StartCheck,
  syntax: ScriptSyntaxResult,
): DefinitionIssue | undefined {
  if (syntax.status === 'valid' || syntax.status === 'web-only') {
    if (!syntax.directive) return;
    return {
      code: 'start-script',
      document,
      target,
      severity: 'error',
      message: `${startLocation(check, syntax.directive.selectionStart)}: D16(a) 区分3: ディレクティブは最初の有効な起動ルールにだけ指定できます。`,
    };
  }
  return {
    code: 'start-script',
    document,
    target,
    severity: 'error',
    message: `${startLocation(check, 'selectionStart' in syntax ? syntax.selectionStart : null)}: ${syntax.message}`,
  };
}

/** Synchronous store publication and runtime admission only. Never use on reads. */
export function functionStartIssues(
  fn: ModelFunction,
  document: ModelDocument,
  shared?: string,
): DefinitionIssue[] {
  if (fn.type !== 'XF000' && fn.type !== 'XF390') return [];
  shared ??= scriptFunctionsText(document.scripts);
  const issues: DefinitionIssue[] = [];
  for (const check of startChecks(fn, document, shared)) {
    if (check.rules.length > 1 && issues.length) break; // Keep the fragment diagnostic.
    const text = startScriptSource(check.rules, check.shared)!;
    const cacheable = text.length <= 4096;
    const key = cacheable
      ? `${check.scope ?? ''}:${check.timer ? 'timer' : ''}:${check.directiveBefore ?? ''}:${text}`
      : '';
    const syntax =
      (cacheable && syntaxCache.get(key)) ||
      compileScriptSyntax(text, quickJS, check.directiveBefore, check.timer, check.scope);
    if (cacheable && syntax.status !== 'unavailable' && !syntaxCache.has(key)) {
      if (syntaxCache.size >= 256) syntaxCache.delete(syntaxCache.keys().next().value!);
      syntaxCache.set(key, syntax);
    }
    const issue = startIssue(document.id, fn.id, check, syntax);
    if (issue) issues.push(issue);
  }
  return issues;
}

export function documentStartIssues(document: ModelDocument): DefinitionIssue[] {
  const shared = scriptFunctionsText(document.scripts);
  return document.functions.flatMap((fn) => functionStartIssues(fn, document, shared));
}

/** On-demand plan inspection only: no work on unselected documents, a finite
 * source/check count and one wall-clock budget, including queue and startup. */
export async function inspectDocumentStartIssues(
  document: ModelDocument,
): Promise<DefinitionIssue[]> {
  const shared = scriptFunctionsText(document.scripts);
  const issues: DefinitionIssue[] = [];
  const deadline = performance.now() + SCRIPT_SYNTAX_BUDGET_MS;
  let size = 0,
    count = 0;
  for (const fn of document.functions) {
    const initialIssueCount = issues.length;
    for (const check of startChecks(fn, document, shared)) {
      if (check.rules.length > 1 && issues.length > initialIssueCount) break;
      size += checkLength(check);
      const remaining = Math.floor(deadline - performance.now());
      const syntax: ScriptSyntaxResult =
        ++count <= 64 && size <= SCRIPT_SYNTAX_MAX_TEXT && remaining > 0
          ? await checkScriptSyntax(startScriptSource(check.rules, check.shared)!, {
              totalBudgetMs: remaining,
              directiveBefore: check.directiveBefore,
              timer: check.timer,
              scope: check.scope,
            })
          : { status: 'unavailable', message: '文書の起動ルールの構文検査上限です。' };
      const issue = startIssue(document.id, fn.id, check, syntax);
      if (syntax.status === 'unavailable') {
        // Preview exhaustion is not a syntax verdict. Apply still enforces
        // the real admission checks on the selected revision.
        if (issue)
          issues.push({
            ...issue,
            severity: 'warning',
            message: issue.message + ' 残りは適用時に検査します。',
          });
        return issues;
      }
      if (issue) issues.push(issue);
    }
  }
  return issues;
}

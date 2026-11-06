import { readFileSync, existsSync } from 'node:fs';
import { posix, relative, resolve, sep, win32 } from 'node:path';
import { transformSync } from 'esbuild';
import { parse } from 'acorn';

export const auditIds =
  'S02 S03 S04 S05 S06 S07 S08 S14 S15 S16 S17 S19 I04 I05 R05 R06 R07 R08 R14 R18 R25 R26 R27 R28 R29 R30 R31 S22 S23 S24 S12 S26 S27 R02 I02 R09 R10 R11 R17 R20 R21 R22 E05 E08 E09 E10 E11 E12 E13 E14 E15 E22 E18 M04 M07 M08 M09 M10 M11 M12 M16 M35 R15 R16 R32 I07 I08 O02 O03 O05 O07 O09 O10 O01 O08'.split(
    ' ',
  );
export const outcomeNames = ['normal', 'failure', 'cancel', 'conflict'] as const;
export type DefinitionSelector = {
  file: string;
  name: string;
  pattern: string;
  count: number;
  definition: string;
  assertion: string;
};
export type DefinitionOutcome =
  | 'pending'
  | { state: 'pending'; reason: string }
  | { state: 'not-applicable'; reason: string }
  | {
      state: 'exercised';
      side: 'web-only';
      reason: string;
      selectors: (DefinitionSelector | string)[];
    };
export type DefinitionAudit = {
  id: string;
  scope: string;
  pendingReason?: string;
  sources: string[];
  outcomes: Record<(typeof outcomeNames)[number], DefinitionOutcome>;
};

type Node = { type: string; start: number; end: number; [key: string]: unknown };
const syntax = (value: unknown): value is Node =>
  !!value && typeof value === 'object' && 'type' in value;
function visit(node: unknown, action: (node: Node) => void) {
  if (!syntax(node)) return;
  action(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => visit(child, action));
    else visit(value, action);
  }
}
const compact = (text: string) => text.replace(/\s/g, '').replaceAll('"', "'").replaceAll(';', '');

/** Inventory paths use canonical forward slashes on every host, including Windows. */
function auditInputPath(root: string, file: string, directory: string) {
  const normalized = posix.normalize(file.replaceAll('\\', '/'));
  const candidate = resolve(root, normalized);
  const within = relative(resolve(root, directory), candidate);
  if (
    file.includes('\\') ||
    file.includes(':') ||
    file.includes('\0') ||
    file !== normalized ||
    posix.isAbsolute(normalized) ||
    win32.isAbsolute(file) ||
    !within ||
    within === '..' ||
    within.startsWith('..' + sep) ||
    posix.isAbsolute(within) ||
    win32.isAbsolute(within)
  )
    return null;
  return candidate;
}

// Same already-installed esbuild/Acorn adapter as the repository's static boundary tests.
// Parse executable declarations, not a title mentioned in a comment/string. A static selector
// is not a passing runtime verdict; selected files still have to run in Vitest.
export function definitionSelectorErrors(root: string, selector: DefinitionSelector) {
  const errors: string[] = [];
  try {
    const unitRoot = selector.file.startsWith('apps/') ? 'apps' : 'packages';
    const testPath = auditInputPath(root, selector.file, unitRoot);
    if (!testPath || !/^(packages|apps)\/.*\.test\.tsx?$/.test(selector.file))
      return ['not a unit test'];
    const inline = selector.definition === selector.file;
    const definitionPath = auditInputPath(
      root,
      selector.definition,
      inline ? unitRoot : 'tests/fixtures',
    );
    if (!definitionPath) return ['definition is outside declared input roots'];
    const runtimePattern = new RegExp(selector.pattern);
    if (!selector.pattern.trim() || !Number.isInteger(selector.count) || selector.count < 1)
      errors.push('empty runtime selector');
    const source = readFileSync(testPath, 'utf8');
    const code = transformSync(source, {
      loader: selector.file.endsWith('.tsx') ? 'tsx' : 'ts',
      treeShaking: false,
    }).code;
    const tree = parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
    const selected: Node[] = [];
    const disabled: Node[] = [];
    const suites: { start: number; end: number; name: string }[] = [];
    visit(tree, (node) => {
      if (
        node.type === 'CallExpression' &&
        syntax(node.callee) &&
        Array.isArray(node.arguments) &&
        /^(describe|suite)(\.|\(|$)/.test(code.slice(node.callee.start, node.callee.end))
      ) {
        const title = node.arguments[0];
        if (syntax(title) && title.type === 'Literal' && typeof title.value === 'string')
          suites.push({ start: node.start, end: node.end, name: title.value });
      }
      if (
        node.type === 'CallExpression' &&
        syntax(node.callee) &&
        /^(describe|suite)\.(skip|todo|skipIf|runIf)\b/.test(
          code.slice(node.callee.start, node.callee.end),
        )
      )
        disabled.push(node);
    });
    let constructsDefinition = false;
    visit(tree, (node) => {
      if (
        node.type === 'CallExpression' &&
        syntax(node.callee) &&
        node.callee.type === 'Identifier' &&
        /^(newDocument|newTable|newFunction)$/.test(String(node.callee.name))
      )
        constructsDefinition = true;
      if (node.type !== 'CallExpression' || !syntax(node.callee) || !Array.isArray(node.arguments))
        return;
      const [title, callback] = node.arguments;
      if (
        !syntax(title) ||
        !syntax(callback) ||
        !['ArrowFunctionExpression', 'FunctionExpression'].includes(callback.type)
      )
        return;
      // Keep the authored template as the declaration key; pattern/count name its expanded cases.
      const titleName =
        title.type === 'Literal'
          ? title.value
          : title.type === 'TemplateLiteral'
            ? code.slice(title.start + 1, title.end - 1)
            : undefined;
      if (titleName !== selector.name) return;
      const fullName = [
        ...suites
          .filter((suite) => node.start >= suite.start && node.end <= suite.end)
          .sort((a, b) => a.start - b.start)
          .map((suite) => suite.name),
        titleName,
      ].join(' ');
      if (!/\$\{|%[sdiufjo#]|\$[A-Za-z_]/.test(fullName) && !runtimePattern.test(fullName))
        errors.push('runtime selector cannot match declaration');
      const callee = code.slice(node.callee.start, node.callee.end);
      if (
        /^(test|it)(\.|\(|$)/.test(callee) &&
        !/\.(skip|todo|fails|only|skipIf|runIf)\b/.test(callee) &&
        syntax(callback.body) &&
        !disabled.some((scope) => node.start >= scope.start && node.end <= scope.end)
      )
        selected.push(callback.body);
    });
    if (selected.length !== 1) errors.push('missing or non-executable selector');
    else {
      const body = code.slice(selected[0]!.start, selected[0]!.end);
      if (!selector.assertion.trim() || !compact(body).includes(compact(selector.assertion)))
        errors.push('missing assertion excerpt');
      // Rejection needs a positive state/result assertion too. File/title discovery and
      // throws-only source assertions cannot establish an exercised definition outcome.
      // Follow local aliases of filesystem discovery as well as direct calls: renaming
      // `source` to `body` must not turn an owner-file scan into a definition exercise.
      const discovery = new Set<string>();
      const declarations: Node[] = [];
      for (const statement of tree.body)
        if (statement.type === 'VariableDeclaration')
          visit(statement, (node) => {
            if (node.type === 'VariableDeclarator') declarations.push(node);
          });
      visit(selected[0], (node) => {
        if (node.type === 'VariableDeclarator') declarations.push(node);
      });
      const discovers = (node: unknown) => {
        let found = false;
        visit(node, (part) => {
          if (
            part.type === 'Identifier' &&
            (/^(readFileSync|existsSync)$/.test(String(part.name)) ||
              discovery.has(String(part.name)))
          )
            found = true;
        });
        return found;
      };
      for (let pass = 0; pass <= declarations.length; pass++) {
        const size = discovery.size;
        for (const declaration of declarations) {
          // Passing captured input into a fixture/product operation does not make its
          // observed output a source scan. Only propagate plain/text discovery aliases.
          const init = declaration.init;
          if (
            syntax(init) &&
            init.type === 'CallExpression' &&
            syntax(init.callee) &&
            !/^(readFileSync|existsSync|String|Boolean|Number|JSON\.(parse|stringify))$|\.(trim|slice|substring|includes|map|filter|join|toString|replace|replaceAll)$/.test(
              code.slice(init.callee.start, init.callee.end),
            )
          )
            continue;
          if (syntax(declaration.id) && declaration.id.type === 'Identifier' && discovers(init))
            discovery.add(String(declaration.id.name));
        }
        if (size === discovery.size) break;
      }
      let positive = false;
      visit(selected[0], (node) => {
        if (
          node.type !== 'CallExpression' ||
          !syntax(node.callee) ||
          node.callee.type !== 'MemberExpression' ||
          !syntax(node.callee.property) ||
          !syntax(node.callee.object)
        )
          return;
        const matcher = String(node.callee.property.name);
        const receiver = code.slice(node.callee.object.start, node.callee.object.end);
        if (
          receiver.startsWith('expect(') &&
          !discovers(node.callee.object) &&
          /^(toEqual|toStrictEqual|toBe|toMatchObject|toHaveLength|toContain|toMatch)$/.test(
            matcher,
          ) &&
          !/readFileSync|existsSync|\.includes\(|source\b|selector\b|matrix\b/.test(receiver)
        )
          positive = true;
      });
      if (!positive) errors.push('refusal-only or discovery-only selector');
    }
    if (!existsSync(definitionPath)) errors.push('missing dedicated definition');
    else if (inline && !constructsDefinition)
      errors.push('inline owner does not construct a definition');
    else if (
      !inline &&
      !source.includes(selector.definition.replace(/^tests\/fixtures\//, '').replace(/\.tsx?$/, ''))
    )
      errors.push('definition is not a direct fixture consumer');
  } catch (error) {
    errors.push('cannot inspect selector: ' + String(error));
  }
  return errors;
}

export function inspectDefinitionAudits(
  root: string,
  audits: DefinitionAudit[],
  selectors: Record<string, DefinitionSelector> = {},
) {
  const errors: string[] = [];
  if (JSON.stringify(audits.map((audit) => audit.id)) !== JSON.stringify(auditIds))
    errors.push('definition audit denominator/order differs');
  for (const audit of audits) {
    if (
      !audit.scope.trim() ||
      !audit.sources.length ||
      audit.sources.some((s) => !/\S+:\d/.test(s))
    )
      errors.push('missing definition audit scope/source: ' + audit.id);
    if (
      JSON.stringify(Object.keys(audit.outcomes).sort()) !==
      JSON.stringify([...outcomeNames].sort())
    )
      errors.push('definition audit outcomes differ: ' + audit.id);
    for (const name of outcomeNames) {
      const outcome = audit.outcomes[name];
      if (outcome === 'pending') {
        if (!audit.pendingReason?.trim())
          errors.push('missing pending dependency: ' + audit.id + '/' + name);
        continue;
      }
      if (
        !outcome ||
        !outcome.reason?.trim() ||
        !['pending', 'not-applicable', 'exercised'].includes(outcome.state)
      ) {
        errors.push('empty definition outcome: ' + audit.id + '/' + name);
        continue;
      }
      if (outcome.state !== 'exercised') continue;
      if (outcome.side !== 'web-only' || !outcome.selectors?.length)
        errors.push('empty or falsely original definition outcome: ' + audit.id + '/' + name);
      for (const entry of outcome.selectors ?? []) {
        const selector = typeof entry === 'string' ? selectors[entry] : entry;
        if (!selector)
          errors.push(`missing definition selector reference: ${audit.id}/${name}/${entry}`);
        else
          for (const error of definitionSelectorErrors(root, selector))
            errors.push(`${audit.id}/${name}: ${error}: ${selector.file} > ${selector.name}`);
      }
    }
  }
  return errors;
}

export function definitionAuditEvidence(
  audits: DefinitionAudit[],
  results: { file: string; assertions: { fullName: string; status: string }[]; error?: string }[],
  selectors: Record<string, DefinitionSelector> = {},
) {
  return audits.flatMap((audit) =>
    outcomeNames.flatMap((name) => {
      const outcome = audit.outcomes[name];
      if (typeof outcome !== 'object' || outcome.state !== 'exercised') return [];
      return outcome.selectors.map((entry) => {
        const selector = typeof entry === 'string' ? selectors[entry] : entry;
        if (!selector) return { id: audit.id, outcome: name, selector: entry, passed: false };
        const suites = results.filter((suite) =>
          suite.file.replaceAll('\\', '/').endsWith(selector.file),
        );
        const selected =
          suites.length === 1
            ? suites[0]!.assertions.filter((assertion) =>
                new RegExp(selector.pattern).test(assertion.fullName),
              )
            : [];
        return {
          id: audit.id,
          outcome: name,
          selector,
          passed:
            suites.length === 1 &&
            !suites[0]?.error &&
            selected.length === selector.count &&
            new Set(selected.map((assertion) => assertion.fullName)).size === selected.length &&
            selected.every((assertion) => assertion.status === 'passed'),
        };
      });
    }),
  );
}

export function definitionAuditSummary(audits: DefinitionAudit[]) {
  const finished = audits.filter((audit) =>
    outcomeNames.every(
      (name) =>
        typeof audit.outcomes[name] === 'object' &&
        ['exercised', 'not-applicable'].includes(audit.outcomes[name].state),
    ),
  );
  return {
    finished: finished.map((audit) => audit.id),
    pending: audits.filter((audit) => !finished.includes(audit)).map((audit) => audit.id),
  };
}

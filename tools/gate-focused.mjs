import { isAbsolute, relative, resolve } from 'node:path';

// Existing quick policy stays conservative; only explicit review scope bypasses it.
const INFRA = [
  /^package(-lock)?\.json$/,
  /^(vite|playwright)\.config\.ts$/,
  /^tsconfig\.json$/,
  /^apps\/web\/(index\.html|src\/main\.tsx)$/,
  /^apps\/server\/src\/(index|start)\.ts$/,
  /^tests\/e2e\/support\//,
];
export function broadE2EReason(tier, changed) {
  if (tier === 'full') return 'full tier';
  if (tier === 'focused') return null;
  const infra = changed.filter((file) => INFRA.some((pattern) => pattern.test(file)));
  return infra.length ? 'infrastructure changed: ' + infra.join(', ') : null;
}

export function focusedPlan(argv, availableSpecs) {
  const enabled = argv.includes('--focused');
  const values = (name) =>
    argv.flatMap((arg, index) =>
      arg === '--' + name && argv[index + 1] && !argv[index + 1].startsWith('--')
        ? [argv[index + 1]]
        : [],
    );
  const requested = values('spec').map((spec) => spec.replaceAll('\\', '/'));
  const reasons = values('reason');
  const greps = values('grep');
  const plan = {
    enabled,
    specs: [...new Set(requested)],
    reason: reasons[0]?.trim(),
    grep: greps[0],
  };
  const count = (name) => argv.filter((arg) => arg === '--' + name).length;
  if (!enabled) {
    if (count('reason') || count('grep')) plan.error = '--reason and --grep require --focused';
    return plan;
  }
  if (argv.includes('--full')) plan.error = '--focused and --full are mutually exclusive';
  else if (argv.includes('--no-llm'))
    plan.error = '--focused does not use a selector; omit --no-llm';
  else if (!requested.length || count('spec') !== requested.length)
    plan.error = '--focused requires at least one explicit --spec';
  else if (plan.specs.some((spec) => !availableSpecs.includes(spec)))
    plan.error = '--focused requires exact existing tests/e2e/*.spec.ts paths';
  else if (reasons.length !== 1 || count('reason') !== 1 || !plan.reason)
    plan.error = '--focused requires one nonempty --reason naming the criteria and risks covered';
  else if (
    count('grep') > 1 ||
    count('grep') !== greps.length ||
    greps.some((grep) => !grep.trim())
  )
    plan.error = '--focused accepts at most one nonempty --grep';
  else if (plan.grep) {
    try {
      new RegExp(plan.grep);
    } catch {
      plan.error = '--grep must be a valid regular expression';
    }
  }
  return plan;
}
export function focusedSelection(plan) {
  return {
    all: false,
    picked: Object.fromEntries(plan.specs.map((spec) => [spec, 'explicit focused review scope'])),
    selector: null,
    reason: plan.reason,
    ...(plan.grep ? { grep: plan.grep } : {}),
  };
}
export function gateScope(tier, ok) {
  return {
    purpose: tier === 'focused' ? 'review' : tier === 'full' ? 'integration' : tier,
    coverage: tier === 'focused' ? 'explicit browser cases' : tier === 'full' ? 'all' : 'related',
    integrationEligible: ok && tier === 'full',
  };
}
export function gateOutputName(sha, focused) {
  return sha.slice(0, 12) + (focused ? '.focused' : '');
}
// Playwright positional file filters are regexes, not literal paths.
export function exactSpecFilter(spec) {
  const escape = (part) => part.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
  return '(^|[\\\\/])' + spec.split('/').map(escape).join('[\\\\/]') + '$';
}
export function validateFocusedBrowser(result, { root, specs }) {
  if (!result.ok) return result;
  try {
    const report = JSON.parse(result.stdout);
    const testRoot = resolve(root, 'tests/e2e');
    if (!report.config?.rootDir || resolve(report.config.rootDir) !== testRoot)
      throw new Error('unexpected browser test root');
    const executed = [];
    const walk = (suite, inheritedFile) => {
      const file = suite.file ?? inheritedFile;
      for (const spec of suite.specs ?? []) {
        const specFile = spec.file ?? file;
        if (typeof specFile !== 'string') throw new Error('missing executed spec path');
        const path = isAbsolute(specFile) ? specFile : resolve(testRoot, specFile);
        const name = relative(root, path).replaceAll('\\', '/');
        for (const test of spec.tests ?? []) executed.push({ name, test });
      }
      for (const child of suite.suites ?? []) walk(child, file);
    };
    for (const suite of report.suites ?? []) walk(suite);
    if (
      report.errors?.length ||
      !executed.length ||
      report.stats?.expected !== executed.length ||
      report.stats?.unexpected !== 0 ||
      report.stats?.flaky !== 0 ||
      report.stats?.skipped !== 0 ||
      specs.some((spec) => !executed.some(({ name }) => name === spec)) ||
      executed.some(
        ({ name, test }) =>
          !specs.includes(name) ||
          test.expectedStatus !== 'passed' ||
          test.status !== 'expected' ||
          test.results?.length !== 1 ||
          test.results[0].status !== 'passed',
      )
    )
      throw new Error('every named spec must execute passing cases, without skips or retries');
    return {
      ...result,
      summary: executed.length + ' passed (focused review; full integration still required)',
      counts: { passed: executed.length },
      executedSpecs: [...new Set(executed.map(({ name }) => name))],
    };
  } catch (error) {
    return { ...result, ok: false, error: 'Invalid focused browser result: ' + error.message };
  }
}

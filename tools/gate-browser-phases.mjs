import path from 'node:path';

const BACKUP_SPEC = 'tests/e2e/project-backup.spec.ts';
const COUNTERS = ['expected', 'unexpected', 'flaky', 'skipped'];
const IDENTITY = ['title', 'line', 'column', 'projectId', 'projectName'];
const own = (value, key) => Object.hasOwn(value, key);

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error(`${label} must be an object`);
}

function array(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
}

function noErrors(value, label) {
  if (value.error != null) throw new Error(`${label} contains an error`);
  if (own(value, 'errors')) {
    array(value.errors, `${label}.errors`);
    if (value.errors.length) throw new Error(`${label} contains ${value.errors.length} error(s)`);
  }
}

function noSkipAnnotations(value, label) {
  if (!own(value, 'annotations')) return;
  array(value.annotations, `${label}.annotations`);
  for (const annotation of value.annotations) {
    object(annotation, `${label} annotation`);
    if (['skip', 'fixme', 'fail'].includes(annotation.type))
      throw new Error(`${label} has a planned ${annotation.type} annotation`);
  }
}

// Use the path dialect of the checkout, not that of the machine running these offline checks.
function reportPaths(report, root) {
  if (typeof root !== 'string' || !root || root.includes('\0'))
    throw new Error('root must be an absolute checkout path');
  const api = /^[a-z]:[\\/]|^\\\\/i.test(root) ? path.win32 : path.posix;
  if (!api.isAbsolute(root)) throw new Error('root must be an absolute checkout path');
  const checkout = api.normalize(root);
  const testDir = api.join(checkout, 'tests', 'e2e');
  const equal = (a, b) => (api === path.win32 ? a.toLowerCase() === b.toLowerCase() : a === b);
  const rootDir = report.config?.rootDir;
  if (typeof rootDir !== 'string' || !api.isAbsolute(rootDir) || rootDir.includes('\0'))
    throw new Error('report.config.rootDir must be the absolute tests/e2e testDir');
  if (!equal(api.resolve(rootDir), testDir))
    throw new Error(`report testDir ${rootDir} does not match ${testDir}`);
  return (file) => {
    if (typeof file !== 'string' || !file || file.includes('\0'))
      throw new Error('spec.file must be a nonempty testDir-relative or absolute path');
    const portable = file.replaceAll('\\', '/');
    if (portable.split('/').includes('..'))
      throw new Error(`spec.file contains traversal: ${file}`);
    // Reject foreign absolute paths and drive-relative paths instead of resolving them as filenames.
    if (api === path.posix && (/^[a-z]:/i.test(portable) || portable.startsWith('//')))
      throw new Error(`unsupported spec.file path: ${file}`);
    if (api === path.win32 && /^[a-z]:[^/]/i.test(portable))
      throw new Error(`unsupported drive-relative spec.file: ${file}`);
    const absolute = api.resolve(testDir, portable);
    const relative = api.relative(testDir, absolute).replaceAll('\\', '/');
    if (!relative || relative.startsWith('../') || api.isAbsolute(relative))
      throw new Error(`spec.file is outside tests/e2e: ${file}`);
    return canonicalSpec(`tests/e2e/${relative}`);
  };
}

function canonicalSpec(spec) {
  if (typeof spec !== 'string' || spec.includes('\0'))
    throw new Error('spec must be a canonical tests/e2e/*.spec.ts path');
  const normalized = spec.replaceAll('\\', '/');
  const parts = normalized.split('/');
  if (
    !normalized.startsWith('tests/e2e/') ||
    !normalized.endsWith('.spec.ts') ||
    parts.some((part) => !part || part === '.' || part === '..' || part.includes(':'))
  )
    throw new Error(`unsupported spec file: ${spec}; expected tests/e2e/**/*.spec.ts`);
  return normalized;
}

function readReport(report, { root = process.cwd() } = {}) {
  object(report, 'browser report');
  object(report.config, 'browser report.config');
  array(report.errors, 'browser report.errors');
  noErrors(report, 'browser report (including setup/teardown)');
  array(report.suites, 'browser report.suites');
  object(report.stats, 'browser report.stats');
  for (const key of COUNTERS) {
    if (!Number.isSafeInteger(report.stats[key]) || report.stats[key] < 0)
      throw new Error(`browser report.stats.${key} must be a nonnegative integer`);
  }
  const canonicalFile = reportPaths(report, root);
  const cases = [];
  const ids = new Set();
  const walk = (suite, parents) => {
    object(suite, 'suite');
    noErrors(suite, 'suite');
    noSkipAnnotations(suite, 'suite');
    if (own(suite, 'title') && typeof suite.title !== 'string')
      throw new Error('suite.title must be a string');
    const suiteTitles = own(suite, 'title') ? [...parents, suite.title] : parents;
    array(suite.specs, 'suite.specs');
    for (const spec of suite.specs) {
      object(spec, 'spec');
      noErrors(spec, 'spec');
      noSkipAnnotations(spec, 'spec');
      const file = canonicalFile(spec.file);
      array(spec.tests, `${file} tests`);
      if (!spec.tests.length) throw new Error(`${file} has an empty spec.tests inventory`);
      for (const test of spec.tests) {
        object(test, `${file} test`);
        // Playwright JSONReporter stores the stable project-specific case ID on spec.
        // Do not synthesize an ID from a title, file, ordinal or project name.
        const id = spec.id;
        if (typeof id !== 'string' || !id.trim()) throw new Error(`${file} has no stable case ID`);
        if (ids.has(id)) throw new Error(`duplicate browser case ID ${id} (${file})`);
        ids.add(id);
        const descriptor = { id, file, suiteTitles };
        for (const key of IDENTITY) {
          const source = key === 'projectId' || key === 'projectName' ? test : spec;
          if (!own(source, key)) continue;
          const value = source[key];
          if (
            key === 'line' || key === 'column'
              ? !Number.isSafeInteger(value) || value < 0
              : typeof value !== 'string'
          )
            throw new Error(`${id} has invalid ${key}`);
          descriptor[key] = value;
        }
        noErrors(test, `case ${id}`);
        noSkipAnnotations(test, `case ${id}`);
        if (test.expectedStatus !== 'passed')
          throw new Error(
            `case ${id} has planned expectedStatus=${test.expectedStatus}; only passed is allowed`,
          );
        array(test.results, `case ${id}.results`);
        cases.push({ descriptor, spec, test });
      }
    }
    if (own(suite, 'suites')) {
      array(suite.suites, 'suite.suites');
      for (const child of suite.suites) walk(child, suiteTitles);
    }
  };
  for (const suite of report.suites) walk(suite, []);
  if (!cases.length) throw new Error('browser report contains no selected cases');
  return cases;
}

function checkStats(report, expected) {
  for (const key of COUNTERS) {
    const count = expected[key] ?? 0;
    if (report.stats[key] !== count)
      throw new Error(
        `stats.${key}=${report.stats[key]} disagrees with selected cases (expected ${count})`,
      );
  }
}

/** Plan from a successful Playwright --list --reporter=json invocation, never an execution. */
export function createBrowserPlan(report, options, parallelWorkers = 4) {
  if (!Number.isInteger(parallelWorkers) || parallelWorkers < 1 || parallelWorkers > 4)
    throw Error('Browser plan requires 1–4 parallel workers');
  const cases = readReport(report, options);
  const counters = { expected: 0, skipped: 0 };
  for (const { descriptor, spec, test } of cases) {
    if (test.results.length || !['skipped', 'expected'].includes(test.status) || spec.ok === false)
      throw new Error(
        `case ${descriptor.id} is not a clean list-only case (results must be empty)`,
      );
    // Playwright 1.63 reports unexecuted list cases as skipped. This is not a real skip.
    counters[test.status]++;
  }
  checkStats(report, counters);
  const expected = cases.map(({ descriptor }) => descriptor);
  const phases = [];
  for (const name of ['parallel', 'exclusive']) {
    const selected = expected.filter(
      ({ file }) => (file === BACKUP_SPEC) === (name === 'exclusive'),
    );
    if (!selected.length) continue;
    phases.push({
      name,
      workers: name === 'parallel' ? parallelWorkers : 1,
      specs: [...new Set(selected.map(({ file }) => file))],
      expected: selected,
    });
  }
  return { expected, phases };
}

/** Playwright treats file arguments as regexes against absolute paths on either OS. */
export function exactSpecArguments(specs) {
  array(specs, 'specs');
  if (!specs.length)
    throw new Error('refusing empty exact spec arguments (would select the whole suite)');
  return specs.map((spec) => {
    const canonical = canonicalSpec(spec);
    const escaped = canonical
      .split('/')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\\\/]');
    // Unlike $, this end assertion cannot also match before a trailing newline in a sibling name.
    return `(?:^|[\\\\/])${escaped}(?![\\s\\S])`;
  });
}

function checkSteps(steps, label) {
  if (steps === undefined) return;
  array(steps, `${label}.steps`);
  for (const step of steps) {
    object(step, `${label} step`);
    noErrors(step, `${label} step`);
    checkSteps(step.steps, label);
  }
}

/** Fail closed: an exit-zero command without a complete, exact passing report is not evidence. */
export function validateBrowserPhase(result, report, phase, options) {
  try {
    object(result, 'command result');
    object(phase, 'browser phase');
    array(phase.expected, 'phase.expected');
    if (!phase.expected.length) throw new Error('phase has no planned cases');
    const planned = new Map();
    for (const descriptor of phase.expected) {
      object(descriptor, 'planned case');
      if (typeof descriptor.id !== 'string' || !descriptor.id || planned.has(descriptor.id))
        throw new Error('phase has missing or duplicate planned case IDs');
      planned.set(descriptor.id, descriptor);
    }
    const cases = readReport(report, options);
    for (const { descriptor, spec, test } of cases) {
      const expected = planned.get(descriptor.id);
      if (!expected)
        throw new Error(`unexpected browser case ID ${descriptor.id} (${descriptor.file})`);
      for (const key of ['file', ...IDENTITY]) {
        if (descriptor[key] !== expected[key])
          throw new Error(
            `case ${descriptor.id} ${key} mismatch: expected ${JSON.stringify(expected[key])}, got ${JSON.stringify(descriptor[key])}`,
          );
      }
      if (JSON.stringify(descriptor.suiteTitles) !== JSON.stringify(expected.suiteTitles))
        throw new Error(`case ${descriptor.id} suite title/location identity changed`);
      if (spec.ok === false || test.status !== 'expected' || test.results.length !== 1)
        throw new Error(
          `case ${descriptor.id} must have exactly one passing result, without skips/retries/flaky outcomes`,
        );
      const execution = test.results[0];
      object(execution, `case ${descriptor.id} result`);
      noErrors(execution, `case ${descriptor.id} result`);
      noSkipAnnotations(execution, `case ${descriptor.id} result`);
      checkSteps(execution.steps, `case ${descriptor.id} result`);
      if (execution.status !== 'passed' || execution.retry !== 0)
        throw new Error(
          `case ${descriptor.id} result must be passed with retry=0 (got ${execution.status}, retry=${execution.retry})`,
        );
      planned.delete(descriptor.id);
    }
    if (planned.size)
      throw new Error(
        `missing ${planned.size} planned browser case(s): ${[...planned.keys()].join(', ')}`,
      );
    checkStats(report, { expected: phase.expected.length });
    if (result.ok !== true || (own(result, 'exit') && result.exit !== 0))
      throw new Error(
        `browser command failed (exit=${result.exit ?? 'unknown'}) despite a passing report`,
      );
    return {
      ...result,
      ok: true,
      counts: { passed: cases.length },
      complete: true,
      summary: `${cases.length} passed (${phase.name}; no retries/skips; exact inventory matched)`,
    };
  } catch (error) {
    return {
      ...result,
      ok: false,
      complete: false,
      counts: { passed: 0 },
      error: [result?.error, `Invalid browser phase ${phase?.name ?? 'unknown'}: ${error.message}`]
        .filter(Boolean)
        .join('; '),
    };
  }
}

/** Inside one machine slot: await each phase, never retry, account for all later skipped phases. */
export async function executeBrowserPhases(plan, run) {
  const results = [];
  let failure;
  for (const phase of plan.phases) {
    if (failure) {
      results.push({ name: phase.name, ok: false, complete: false, skipped: `${failure} failed` });
      continue;
    }
    let result;
    try {
      result = await run(phase);
      object(result, `${phase.name} runner result`);
      if (typeof result.ok !== 'boolean')
        throw new Error(`${phase.name} runner result has no boolean verdict`);
      if (result.ok === true && result.complete !== true)
        throw new Error(`${phase.name} runner returned an incomplete/unvalidated browser result`);
      result = { name: phase.name, ...result };
    } catch (error) {
      result = {
        name: phase.name,
        ok: false,
        complete: false,
        error: String(error?.message ?? error),
      };
    }
    results.push(result);
    if (result.ok !== true) failure = phase.name;
  }
  return results;
}

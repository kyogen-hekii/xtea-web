// Read-only historical gate analysis; no test execution or verdict generation.
// node tests/speed-analysis/analyze.mjs <verdict.json> <run-prefix> > .scratch/speed.json
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { stripVTControlCharacters } from 'node:util';
const [verdictPath, prefix] = process.argv.slice(2);
if (!verdictPath || !prefix) throw new Error('Expected verdict.json and unique run prefix');
const inputs = [];
function text(path) {
  const bytes = readFileSync(path);
  inputs.push({
    path,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  return stripVTControlCharacters(bytes.toString('utf8'));
}
const verdict = JSON.parse(text(verdictPath));
const unit = text(`${prefix}.unit.log`);
const aggregate = text(`${prefix}.log`);
const browserLog = text(`${prefix}.e2e-parallel.log`);
const inventory = JSON.parse(text(`${prefix}.e2e-inventory.log`));
const plan = JSON.parse(text(`${prefix}.e2e-plan.json`));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
function group(xs, key) {
  const groups = new Map();
  for (const x of xs) {
    const k = key(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  return [...groups].map(([name, rows]) => ({ name, rows }));
}
const files = [
  ...unit.matchAll(
    /^\s*✓\s+((?:apps|packages)\/\S+\.test\.tsx?)\s+\((\d+) tests?(?: \| (\d+) skipped)?\)\s+(\d+)ms/gm,
  ),
].map((m) => ({ file: m[1], tests: +m[2], skipped: +(m[3] ?? 0), seconds: +m[4] / 1000 }));
assert(files.length > 0, 'No unit file durations found');
function cases(report) {
  const rows = [];
  function walk(suite) {
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests) {
        for (const r of test.results)
          rows.push({
            id: spec.id,
            file: spec.file,
            title: spec.title,
            worker: r.workerIndex,
            parallel: r.parallelIndex,
            start: Date.parse(r.startTime),
            end: Date.parse(r.startTime) + r.duration,
            seconds: r.duration / 1000,
            status: r.status,
            retry: r.retry,
            stepCount: r.steps?.length ?? 0,
          });
      }
    for (const child of suite.suites ?? []) walk(child);
  }
  for (const s of report.suites) walk(s);
  return rows;
}
function inventoryIds(report) {
  const ids = [];
  function walk(suite) {
    for (const spec of suite.specs ?? []) for (const _ of spec.tests) ids.push(spec.id);
    for (const child of suite.suites ?? []) walk(child);
  }
  for (const s of report.suites) walk(s);
  return ids.sort();
}
function schedule(durations, workers) {
  const lanes = Array(workers).fill(0);
  for (const duration of [...durations].sort((a, b) => b - a)) {
    const i = lanes.indexOf(Math.min(...lanes));
    lanes[i] += duration;
  }
  return lanes;
}
const phases = plan.phases.map((phase) => {
  const report = JSON.parse(text(`${prefix}.e2e-${phase.name}.json`));
  const rows = cases(report);
  assert.deepEqual(rows.map((r) => r.id).sort(), phase.expected.map((r) => r.id).sort());
  assert(rows.every((r) => r.status === 'passed' && r.retry === 0));
  const specs = group(rows, (r) => r.file).map(({ name, rows }) => ({
    file: name,
    cases: rows.length,
    seconds: sum(rows.map((r) => r.seconds)),
    span: (Math.max(...rows.map((r) => r.end)) - Math.min(...rows.map((r) => r.start))) / 1000,
    start: Math.min(...rows.map((r) => r.start)),
    end: Math.max(...rows.map((r) => r.end)),
  }));
  const events = rows
    .flatMap((r) => [
      [r.start, 1],
      [r.end, -1],
    ])
    .sort((a, b) => a[0] - b[0]);
  let active = 0,
    previous = Date.parse(report.stats.startTime);
  const occupancy = {};
  for (const [time, delta] of events) {
    occupancy[active] = (occupancy[active] ?? 0) + (time - previous) / 1000;
    previous = time;
    active += delta;
  }
  occupancy[0] =
    (occupancy[0] ?? 0) +
    (Date.parse(report.stats.startTime) + report.stats.duration - previous) / 1000;
  return {
    name: phase.name,
    workers: report.config.workers,
    actualWorkers: report.config.metadata?.actualWorkers,
    stats: report.stats,
    cases: rows.length,
    specs: specs.length,
    testSeconds: sum(rows.map((r) => r.seconds)),
    occupancy,
    occupancyIsNotCpu: true,
    bounds: {
      earliestStart: Math.min(...rows.map((r) => r.start)),
      latestEnd: Math.max(...rows.map((r) => r.end)),
    },
    workersDetail: group(rows, (r) => r.worker).map(({ name, rows }) => ({
      worker: name,
      cases: rows.length,
      seconds: sum(rows.map((r) => r.seconds)),
      start: Math.min(...rows.map((r) => r.start)),
      end: Math.max(...rows.map((r) => r.end)),
    })),
    lptSeconds: schedule(
      specs.map((s) => s.seconds),
      phase.workers,
    ),
    // A file may contain multiple worker/fixture groups or explicit parallel cases.
    // LPT is a case-time-only counterfactual, NOT the actual Playwright schedule.
    percentiles: Object.fromEntries(
      [0.5, 0.9, 0.95, 0.99].map((q) => [
        q,
        [...rows].sort((a, b) => a.seconds - b.seconds)[Math.ceil(q * rows.length) - 1].seconds,
      ]),
    ),
    slowCases: {
      count: rows.filter((r) => r.seconds >= 20).length,
      seconds: sum(rows.filter((r) => r.seconds >= 20).map((r) => r.seconds)),
    },
    reportedSteps: (() => {
      const steps = [];
      const walk = (suite) => {
        for (const spec of suite.specs ?? [])
          for (const test of spec.tests)
            for (const result of test.results) steps.push(...(result.steps ?? []));
        for (const child of suite.suites ?? []) walk(child);
      };
      report.suites.forEach(walk);
      return group(steps, (s) => s.title)
        .map(({ name, rows }) => ({
          title: name,
          count: rows.length,
          seconds: sum(rows.map((r) => r.duration)) / 1000,
        }))
        .sort((a, b) => b.seconds - a.seconds);
    })(),
    specsByDuration: specs.sort((a, b) => b.seconds - a.seconds),
    casesByDuration: rows.sort((a, b) => b.seconds - a.seconds),
  };
});
assert.deepEqual(
  phases.flatMap((phase) => phase.casesByDuration.map((row) => row.id)).sort(),
  plan.expected.map((row) => row.id).sort(),
);
assert.deepEqual(inventoryIds(inventory), plan.expected.map((r) => r.id).sort());
const unitSummary = unit
  .split('\n')
  .filter((l) => /^\s*(Test Files|Tests\s|Start at|Duration)/.test(l));
const count = unit.match(/Test Files\s+(\d+) passed/);
assert(count && +count[1] === files.length, 'Unit duration parser missed files');
const tests = unit.match(/Tests\s+(\d+) passed[^\n]*\((\d+)\)/);
assert(tests && +tests[2] === sum(files.map((f) => f.tests)), 'Unit test count mismatch');
console.log(
  JSON.stringify(
    {
      inputs,
      verdict: { sha: verdict.sha, runtime: verdict.runtime, ok: verdict.ok, steps: verdict.steps },
      unit: {
        summary: unitSummary,
        files: files.length,
        tests: sum(files.map((f) => f.tests)),
        testSeconds: sum(files.map((f) => f.seconds)),
        directories: group(files, (f) => f.file.split('/').slice(0, 2).join('/')).map(
          ({ name, rows }) => ({
            name,
            files: rows.length,
            tests: sum(rows.map((f) => f.tests)),
            seconds: sum(rows.map((f) => f.seconds)),
          }),
        ),
        families: ['o09', 'report', 'excel', 'legacy', 'memory'].map((name) => {
          const rows = files.filter((f) => f.file.includes(name));
          return {
            name,
            files: rows.length,
            tests: sum(rows.map((f) => f.tests)),
            seconds: sum(rows.map((f) => f.seconds)),
          };
        }),
        lptSeconds: schedule(
          files.map((f) => f.seconds),
          4,
        ),
        filesByDuration: files.sort((a, b) => b.seconds - a.seconds),
      },
      browser: phases,
      aggregateSummary: aggregate
        .split('\n')
        .filter((l) =>
          /^(PASS|FAIL|RUN|WAIT|SLOT|DONE|REUSE|SKIP)|Duration\s|Running \d+ tests? using|passed \(/.test(
            l,
          ),
        ),
      browserLogSummary: browserLog
        .split('\n')
        .filter((l) => /Running \d+ tests? using|passed \(/.test(l)),
    },
    null,
    2,
  ),
);

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  inspectDefinitionAudits,
  definitionAuditSummary,
  definitionAuditEvidence,
  type DefinitionAudit,
  type DefinitionSelector,
} from './o09-definition-audit';

export type Outcome = 'normal' | 'failure' | 'cancel' | 'conflict';
export type Capture = {
  file: string;
  sha256: string;
  payloadSha256: string;
  roots: string[];
  caseIds: string[];
  features: string[];
  featuresByRoot: Record<string, string[]>;
  versions: Record<string, string>;
};
export type Comparison = {
  id: string;
  capture: string;
  pointers: string[];
  features: string[];
  outcomes: Outcome[];
  test: { file: string; name: string; pattern: string; count: number; sha256: string };
  projection: string;
  difference: string | null;
};
export type Matrix = {
  format: string;
  ledgerCount: number;
  definitionAudits: DefinitionAudit[];
  definitionSelectors: Record<string, DefinitionSelector>;
  captures: Capture[];
  comparisons: Comparison[];
  nonComparisons: { capture: string; file: string; name: string; reason: string }[];
  nonCaptureDocuments: { file: string; reason: string }[];
  rows: {
    id: string;
    captures: string[];
    comparisons: string[];
    outcomes: Outcome[];
    gap: string;
    dedicatedDefinitions: { file: string; kind: 'fixture' | 'inline-owner'; audit: string }[];
  }[];
  m1: string[];
};
type Json = Record<string, unknown>;
export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const json = (root: string, file: string) =>
  JSON.parse(readFileSync(resolve(root, file), 'utf8'));
export function pointer(value: unknown, path: string): unknown {
  if (!path.startsWith('/')) throw new Error('Expected absolute JSON pointer: ' + path);
  return path
    .slice(1)
    .split('/')
    .reduce<unknown>((item, part) => {
      const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
      if (!item || typeof item !== 'object' || !Object.hasOwn(item, key))
        throw new Error('Missing capture case: ' + path);
      return (item as Json)[key];
    }, value);
}
export function captureRoots(value: Json): string[] {
  if (value.binary && value.pinned)
    return ['binary', 'pinned'].flatMap((side) =>
      Object.keys(value[side] as Json)
        .filter((key) => !['database', 'scope', 'version'].includes(key))
        .map((key) => '/' + side + '/' + key),
    );
  if ((value.xf300TabReads as Json | undefined)?.cases) return ['/xf300TabReads/cases'];
  if (Array.isArray(value.cases)) return ['/cases'];
  if (Array.isArray((value.native as Json | undefined)?.cases)) return ['/native/cases'];
  if (value.selectedCases)
    return Object.keys(value.selectedCases as Json).map((side) => '/selectedCases/' + side);
  return [];
}

export function cases(capture: Capture, value: unknown) {
  return capture.roots.flatMap((root) => {
    const section = pointer(value, root);
    if (Array.isArray(section))
      return section.length ? section.map((_, index) => root + '/' + index) : [root];
    if (section && typeof section === 'object') {
      const keys = Object.keys(section);
      return keys.length
        ? keys.map((key) => root + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'))
        : [root];
    }
    return [root];
  });
}

// Provenance uses byte-pinned snapshots recovered from historical Git blobs, not today's
// extended probe. Snapshots are tracked unit inputs; ordinary checks never read Git objects.
// A replay recipe is not evidence of the actual historical capture command.
export function provenanceErrors(
  root: string,
  capture: Json,
  historical: (revision: string, path: string) => Buffer = (_revision, path) =>
    readFileSync(resolve(root, path)),
) {
  const errors: string[] = [];
  // Literal, tracked input directories also make metadata-driven readers visible to gate selection.
  const snapshotDirectory = resolve(root, 'tests/fixtures/reference-probe');
  const probeDirectory = resolve(root, 'tools/reference-probe');
  const inventoryDirectory = resolve(root, 'docs/inventory');
  const inside = (path: string, directories: string[]) =>
    directories.some((directory) => resolve(root, path).startsWith(directory + sep));
  const p = capture.o09Provenance as Json | undefined;
  if (!p) return ['missing provenance'];
  const probe = p.probe as
    | { path?: string; snapshot?: string; revision?: string; sha256?: string }
    | undefined;
  if (
    !probe?.revision ||
    !/^[a-f0-9]{40}$/.test(probe.revision) ||
    !probe.path ||
    !/^[a-f0-9]{64}$/.test(probe.sha256 ?? '')
  )
    errors.push('unknown probe source/hash/revision');
  else if (!inside(probe.snapshot ?? probe.path, [snapshotDirectory, probeDirectory]))
    errors.push('probe source is outside declared tracked input directories');
  else {
    try {
      if (sha256(historical(probe.revision, probe.snapshot ?? probe.path)) !== probe.sha256)
        errors.push('stale probe hash');
    } catch {
      errors.push('missing historical probe bytes');
    }
  }
  const artifacts = capture.artifacts as Json | undefined;
  const hashes = capture.hashes as Json | undefined;
  const inputs = (capture.inputs as Json | undefined)?.hashes as Json | undefined;
  const inputHashes = capture.inputSha256 as Json | undefined;
  const expectedHash =
    capture.probeSha256 ??
    (artifacts?.probe as Json | undefined)?.sha256 ??
    hashes?.probe ??
    inputs?.['EditorSyntaxProbe.java'] ??
    inputHashes?.[probe?.path ?? ''];
  if (!expectedHash || expectedHash !== probe?.sha256)
    errors.push('capture/provenance probe hash differs');
  const requiredHashGroups =
    capture.binary && capture.pinned
      ? [capture.jarHashes, capture.sourceHashes]
      : capture.driverJarHashes
        ? [capture.driverJarHashes, capture.sourceHashes]
        : artifacts
          ? [
              { jar: (artifacts.jar as Json | undefined)?.sha256 },
              (artifacts.source as Json | undefined)?.sha256,
            ]
          : hashes
            ? [{ jar: hashes.driverJar }, hashes.sources]
            : inputHashes
              ? [{ jar: capture.nashornJarSha256, release: capture.jdkReleaseSha256 }, inputHashes]
              : [inputs];
  for (const group of requiredHashGroups) {
    if (
      !group ||
      typeof group !== 'object' ||
      !Object.keys(group).length ||
      Object.values(group).some(
        (value) => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value),
      )
    ) {
      errors.push('missing or malformed original artifact/source hashes');
      break;
    }
  }
  const declaredInputs = new Map(Object.entries(inputHashes ?? {}));
  const prior = hashes?.priorU17Evidence as { path?: string; sha256?: string } | undefined;
  if (prior?.path) declaredInputs.set(prior.path, prior.sha256);
  const snapshots = new Map<string, { snapshot: string; sha256: string }>();
  if (p.inputSnapshots && !Array.isArray(p.inputSnapshots))
    errors.push('invalid captured input snapshots');
  else
    for (const input of (p.inputSnapshots ?? []) as {
      path: string;
      snapshot: string;
      sha256: string;
    }[]) {
      if (declaredInputs.get(input.path) !== input.sha256 || snapshots.has(input.path))
        errors.push('captured input snapshot/hash differs: ' + input.path);
      snapshots.set(input.path, input);
    }
  for (const [path, digest] of declaredInputs) {
    const source =
      snapshots.get(path)?.snapshot ?? (path === probe?.path ? (probe?.snapshot ?? path) : path);
    try {
      const resolved = resolve(root, source);
      if (
        !inside(source, [snapshotDirectory, probeDirectory, inventoryDirectory]) ||
        sha256(readFileSync(resolved)) !== digest
      )
        errors.push('stale captured input: ' + path);
    } catch {
      errors.push('missing captured input: ' + path);
    }
  }
  const versions = p.versions as Record<string, string> | undefined;
  if (
    !versions ||
    !Object.keys(versions).length ||
    Object.values(versions).some(
      (version) => typeof version !== 'string' || !version.trim() || /^unknown\b/i.test(version),
    )
  )
    errors.push('missing original version');
  for (const side of ['binary', 'pinned']) {
    const result = capture[side] as Json | undefined;
    if (result && versions?.[side] !== result.version)
      errors.push('original version differs: ' + side);
  }
  for (const name of ['children', 'database', 'display']) {
    const fact = (p.injected as Json | undefined)?.[name];
    if (typeof fact !== 'string' || /^unknown\b/i.test(fact) || !fact.trim())
      errors.push('unknown injected ' + name);
  }
  if (
    typeof p.exactCommand !== 'string' ||
    !p.exactCommand.trim() ||
    /^unknown\b/i.test(p.exactCommand)
  )
    errors.push('unknown exact capture command');
  if (!Array.isArray(p.evidence) || !p.evidence.length) errors.push('missing provenance citations');
  else
    for (const citation of p.evidence as string[]) {
      const [file, line] = citation.split(':');
      if (
        !file ||
        !inside(file, [resolve(root, 'tools'), inventoryDirectory, snapshotDirectory]) ||
        !existsSync(resolve(root, file))
      )
        errors.push('missing provenance citation: ' + citation);
      else if (
        line &&
        (!/^\d+$/.test(line) ||
          Number(line) > readFileSync(resolve(root, file), 'utf8').split('\n').length)
      )
        errors.push('invalid provenance citation line: ' + citation);
    }
  return errors;
}

export function inspectMatrix(
  root: string,
  matrix: Matrix,
  ledger: { items: { id: string }[] },
  m1: string[],
) {
  const errors: string[] = inspectDefinitionAudits(
    root,
    matrix.definitionAudits,
    matrix.definitionSelectors,
  );
  const ids = ledger.items.map((item) => item.id);
  if (
    matrix.ledgerCount !== ids.length ||
    !isDeepStrictEqual(
      matrix.rows.map((row) => row.id),
      ids,
    )
  )
    errors.push('ledger denominator/order differs');
  if (!isDeepStrictEqual(matrix.m1, m1)) errors.push('M1 group denominator differs');
  const captures = new Map(matrix.captures.map((capture) => [capture.file, capture]));
  const comparisons = new Map(matrix.comparisons.map((comparison) => [comparison.id, comparison]));
  if (captures.size !== matrix.captures.length || comparisons.size !== matrix.comparisons.length)
    errors.push('duplicate capture/comparison');
  // Discover original captures by content, including the Editor and numeric engine probes.
  const discovered = readdirSync(resolve(root, 'docs'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.json'))
    .map((name) => 'docs/' + name.replaceAll('\\', '/'))
    .filter((file) => {
      const value = json(root, file);
      return Boolean(
        value.probeSha256 ||
        value.probeHeader ||
        value.inputSha256 ||
        value.artifacts?.probe ||
        Array.isArray(value.native?.cases),
      );
    })
    .filter((file) => !matrix.nonCaptureDocuments.some((entry) => entry.file === file))
    .sort();
  if (!isDeepStrictEqual([...captures.keys()].sort(), discovered))
    errors.push('capture denominator differs');
  for (const capture of matrix.captures) {
    try {
      if (sha256(readFileSync(resolve(root, capture.file))) !== capture.sha256)
        errors.push('stale capture: ' + capture.file);
      const value = json(root, capture.file);
      const { o09Provenance: _provenance, ...payload } = value;
      if (sha256(JSON.stringify(payload)) !== capture.payloadSha256)
        errors.push('original result payload differs: ' + capture.file);
      if (!isDeepStrictEqual(capture.roots, captureRoots(value)) || !capture.roots.length)
        errors.push('capture case denominator differs: ' + capture.file);
      if (!isDeepStrictEqual(capture.caseIds, cases(capture, value)))
        errors.push('capture case IDs differ: ' + capture.file);
    } catch {
      errors.push('missing capture/cases: ' + capture.file);
    }
    for (const id of capture.features) if (!ids.includes(id)) errors.push('unknown feature: ' + id);
    if (!isDeepStrictEqual(Object.keys(capture.featuresByRoot), capture.roots))
      errors.push('missing case feature mapping: ' + capture.file);
    const mapped = [...new Set(Object.values(capture.featuresByRoot).flat())].sort();
    if (!isDeepStrictEqual(mapped, [...capture.features].sort()))
      errors.push('capture features differ: ' + capture.file);
  }
  for (const comparison of matrix.comparisons) {
    const capture = captures.get(comparison.capture);
    if (!capture || !comparison.pointers.length)
      errors.push('comparison without capture: ' + comparison.id);
    try {
      const value = json(root, comparison.capture);
      for (const path of comparison.pointers) {
        pointer(value, path);
        const caseRoot = capture?.roots.find(
          (root) => path === root || path.startsWith(root + '/'),
        );
        if (
          !caseRoot ||
          comparison.features.some((id) => !capture!.featuresByRoot[caseRoot]?.includes(id))
        )
          errors.push('comparison feature/case mapping differs: ' + comparison.id);
      }
      const source = readFileSync(resolve(root, comparison.test.file), 'utf8');
      if (!comparison.test.file.endsWith('.test.ts') || !source.includes(comparison.test.name))
        errors.push('missing unit selector: ' + comparison.id);
      if (!source.includes(comparison.capture.split('/').at(-1)!))
        errors.push('test is not a capture reader: ' + comparison.id);
      if (sha256(source) !== comparison.test.sha256)
        errors.push('stale reader audit: ' + comparison.id);
      new RegExp(comparison.test.pattern);
      if (comparison.test.count < 1 || !comparison.projection.trim())
        errors.push('empty assertion scope: ' + comparison.id);
    } catch {
      errors.push('missing capture/test/selector: ' + comparison.id);
    }
    for (const id of comparison.features)
      if (!ids.includes(id)) errors.push('unknown comparison feature: ' + id);
  }
  for (const entry of matrix.nonCaptureDocuments) {
    if (captures.has(entry.file) || !existsSync(resolve(root, entry.file)) || !entry.reason.trim())
      errors.push('invalid non-capture classification: ' + entry.file);
    else {
      const value = json(root, entry.file);
      if (
        value.binary ||
        value.pinned ||
        value.selectedCases ||
        Array.isArray(value.native?.cases) ||
        Array.isArray(value.cases) ||
        Array.isArray(value.xf300TabReads?.cases)
      )
        errors.push('original cases hidden as metadata: ' + entry.file);
    }
  }
  for (const entry of matrix.nonComparisons) {
    try {
      if (
        !readFileSync(resolve(root, entry.file), 'utf8').includes(entry.name) ||
        !entry.reason.trim()
      )
        errors.push('missing excluded reader: ' + entry.file);
    } catch {
      errors.push('missing excluded reader: ' + entry.file);
    }
  }
  for (const row of matrix.rows) {
    if (!row.captures.length && row.comparisons.length)
      errors.push('no-capture item cannot count as compared: ' + row.id);
    if (
      !isDeepStrictEqual(
        row.captures,
        matrix.captures
          .filter((capture) => capture.features.includes(row.id))
          .map((capture) => capture.file),
      )
    )
      errors.push('feature captures differ: ' + row.id);
    const linked = matrix.comparisons.filter((comparison) => comparison.features.includes(row.id));
    if (
      !isDeepStrictEqual(
        row.comparisons,
        linked.map((comparison) => comparison.id),
      )
    )
      errors.push('feature comparison links differ: ' + row.id);
    const outcomes = [...new Set(linked.flatMap((comparison) => comparison.outcomes))].sort();
    if (!isDeepStrictEqual(row.outcomes, outcomes))
      errors.push('outcomes without comparison: ' + row.id);
    if (!row.gap.trim()) errors.push('missing gap: ' + row.id);
    for (const definition of row.dedicatedDefinitions)
      if (!existsSync(resolve(root, definition.file)) || !definition.audit.trim())
        errors.push('missing definition evidence: ' + row.id);
  }
  return errors;
}

export type Assertion = { fullName: string; status: string };
export type UnitResults = { file: string; assertions: Assertion[]; error?: string }[];
export function aggregate(
  root: string,
  matrix: Matrix,
  results: UnitResults,
  historical?: (revision: string, path: string) => Buffer,
) {
  const checks = new Map(
    matrix.comparisons.map((comparison) => {
      const suites = results.filter((result) =>
        result.file.replaceAll('\\', '/').endsWith(comparison.test.file),
      );
      const result = suites.length === 1 ? suites[0] : undefined;
      const selected =
        result?.assertions.filter((assertion) =>
          new RegExp(comparison.test.pattern).test(assertion.fullName),
        ) ?? [];
      const unread =
        !!result?.error ||
        selected.length !== comparison.test.count ||
        selected.some((assertion) => !['passed', 'failed'].includes(assertion.status));
      const passed = !unread && selected.every((assertion) => assertion.status === 'passed');
      return [
        comparison.id,
        {
          verdict: unread ? 'unread' : passed ? (comparison.difference ? 'diff' : 'match') : 'diff',
          reason: unread
            ? 'Missing, skipped, duplicate or errored expected-value reader'
            : passed
              ? (comparison.difference ?? comparison.projection)
              : 'Expected-value reader failed; grouped assertions do not isolate each captured subcase',
          test: comparison.test,
          selected,
        },
      ];
    }),
  );
  const values = new Map(
    matrix.captures.flatMap((capture) => {
      try {
        return [[capture.file, json(root, capture.file)] as const];
      } catch {
        return [];
      }
    }),
  );
  const readersByPayload = new Map<string, Comparison[]>();
  const payloadKey = (path: string, value: unknown) =>
    (path.split('/')[2] ?? '') + ':' + sha256(JSON.stringify(value));
  for (const comparison of matrix.comparisons)
    for (const path of comparison.pointers) {
      try {
        const key = payloadKey(path, pointer(values.get(comparison.capture), path));
        const readers = readersByPayload.get(key) ?? [];
        if (!readers.includes(comparison)) readers.push(comparison);
        readersByPayload.set(key, readers);
      } catch {
        /* Missing capture is reported below and by the inventory guard. */
      }
    }
  const captures = matrix.captures.map((capture) => {
    try {
      const value = json(root, capture.file);
      const provenance = provenanceErrors(root, value, historical);
      if (sha256(readFileSync(resolve(root, capture.file))) !== capture.sha256)
        provenance.push('stale capture bytes');
      const entries = cases(capture, value).map((id) => {
        // Reuse another committed capture's reader only if the complete case payload is identical.
        // This is an equality bridge between historical captures, not a Web-derived expected value.
        const readers = readersByPayload.get(payloadKey(id, pointer(value, id))) ?? [];
        const verdicts = readers.map((reader) => checks.get(reader.id)!);
        const assertionVerdict = !readers.length
          ? 'unread'
          : verdicts.some((result) => result.verdict === 'diff')
            ? 'diff'
            : verdicts.some((result) => result.verdict === 'unread')
              ? 'unread'
              : 'match';
        const verdict =
          assertionVerdict === 'match' && provenance.length ? 'provenance-error' : assertionVerdict;
        const caseRoot = capture.roots.find((root) => id === root || id.startsWith(root + '/'))!;
        return {
          id,
          verdict,
          assertionVerdict,
          features: capture.featuresByRoot[caseRoot] ?? [],
          readers: readers.map((reader) => reader.id),
          scope: readers.map((reader) => reader.projection),
        };
      });
      return { file: capture.file, provenance, cases: entries, error: null };
    } catch (error) {
      return { file: capture.file, provenance: [], cases: [], error: String(error) };
    }
  });
  const features = matrix.rows.map((row) => {
    const entries = captures.flatMap((capture) =>
      capture.cases.filter((entry) => entry.features.includes(row.id)),
    );
    return {
      id: row.id,
      verdict: !entries.length
        ? 'uncompared'
        : entries.some((entry) => entry.verdict === 'diff')
          ? 'diff'
          : entries.some((entry) => entry.verdict === 'unread')
            ? 'unread'
            : entries.some((entry) => entry.verdict === 'provenance-error')
              ? 'provenance-error'
              : 'match',
      declaredProjections: row.comparisons.length,
      outcomes: row.outcomes,
      gap: row.gap,
    };
  });
  const definitionEvidence = definitionAuditEvidence(
    matrix.definitionAudits,
    results,
    matrix.definitionSelectors,
  );
  const passed =
    definitionEvidence.every((entry) => entry.passed) &&
    captures.length > 0 &&
    captures.every(
      (capture) =>
        !capture.error &&
        !capture.provenance.length &&
        capture.cases.length > 0 &&
        capture.cases.every((entry) => entry.verdict === 'match'),
    );
  return {
    format: 'xtea-o09-comparison-report',
    passed,
    scope: 'committed-capture-assertion-projections-only',
    ledgerAcceptanceComplete: false,
    definitionAudit: definitionAuditSummary(matrix.definitionAudits),
    definitionEvidence,
    meaning:
      'match covers only the explicitly named assertion projection; never whole-feature compatibility',
    captures,
    checks: Object.fromEntries(checks),
    features,
  };
}

export function unitEvidence(value: unknown, files: string[]) {
  const report = value as {
    success?: boolean;
    numTotalTests?: number;
    numPassedTests?: number;
    numFailedTests?: number;
    numPendingTests?: number;
    numTodoTests?: number;
    testResults?: { name: string; message?: string; assertionResults: Assertion[] }[];
  } | null;
  const wellFormed =
    Array.isArray(report?.testResults) &&
    report.testResults.every(
      (suite) =>
        suite &&
        typeof suite.name === 'string' &&
        Array.isArray(suite.assertionResults) &&
        suite.assertionResults.every(
          (assertion) =>
            assertion &&
            typeof assertion.fullName === 'string' &&
            typeof assertion.status === 'string',
        ),
    );
  const results: UnitResults = wellFormed
    ? report!.testResults!.map((suite) => ({
        file: suite.name,
        assertions: suite.assertionResults,
        ...(suite.message ? { error: suite.message } : {}),
      }))
    : [];
  const selected = files.map((file) =>
    results.filter(
      (suite) => typeof suite.file === 'string' && suite.file.replaceAll('\\', '/').endsWith(file),
    ),
  );
  const validSuites =
    results.length === files.length &&
    selected.every((suites) => suites.length === 1) &&
    results.every(
      (suite) =>
        !suite.error &&
        Array.isArray(suite.assertions) &&
        suite.assertions.length > 0 &&
        suite.assertions.every(
          (assertion) => typeof assertion.fullName === 'string' && assertion.status === 'passed',
        ),
    );
  const total = results.reduce(
    (sum, suite) => sum + (Array.isArray(suite.assertions) ? suite.assertions.length : 0),
    0,
  );
  const valid =
    report?.success === true &&
    validSuites &&
    total > 0 &&
    report.numTotalTests === total &&
    report.numPassedTests === total &&
    report.numFailedTests === 0 &&
    !report.numPendingTests &&
    !report.numTodoTests;
  return {
    valid,
    results,
    counts: { files: results.length, total, passed: report?.numPassedTests ?? 0 },
  };
}

export function runComparisons(root: string, matrix: Matrix, output: string) {
  if (!resolve(output).startsWith(resolve(root, '.scratch') + sep))
    throw new Error(
      'Comparison reports must be written below .scratch, never over source/captures.',
    );
  const startedAt = new Date().toISOString();
  const files = [
    ...new Set([
      ...matrix.comparisons.map((comparison) => comparison.test.file),
      ...matrix.nonComparisons.map((entry) => entry.file),
      ...matrix.definitionAudits.flatMap((audit) =>
        Object.values(audit.outcomes).flatMap((outcome) =>
          typeof outcome === 'object' && outcome.state === 'exercised'
            ? outcome.selectors.flatMap((entry) => {
                const selector =
                  typeof entry === 'string' ? matrix.definitionSelectors[entry] : entry;
                return selector ? [selector.file] : [];
              })
            : [],
        ),
      ),
    ]),
  ];
  if (!files.length)
    throw new Error('No committed capture readers selected; refusing an unbounded unit run.');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(
    output,
    JSON.stringify({
      format: 'xtea-o09-comparison-report',
      passed: false,
      status: 'running',
      startedAt,
    }) + '\n',
  );
  const resultPath = output + '.vitest.json';
  // Do not permit a stale JSON report from an earlier invocation to become fresh evidence.
  writeFileSync(resultPath, '{}');
  const run = spawnSync(
    process.execPath,
    [
      resolve(root, 'node_modules/vite-plus/bin/vp'),
      'test',
      'run',
      ...files,
      '--maxWorkers=2',
      '--reporter=json',
      '--outputFile=' + resultPath,
    ],
    { cwd: root, encoding: 'utf8', timeout: 600_000, maxBuffer: 2 ** 24, windowsHide: true },
  );
  let evidence = unitEvidence(null, files);
  try {
    evidence = unitEvidence(json(root, resultPath), files);
  } catch {
    /* Missing/invalid result is a failed comparison, not a retry. */
  }
  const report = aggregate(root, matrix, evidence.results);
  const progress = json(root, 'docs/milestones/progress.json');
  const errors = inspectMatrix(root, matrix, json(root, 'docs/inventory/capabilities.json'), [
    ...new Set<string>(
      progress.groups.flatMap((group: { capabilities: string[] }) => group.capabilities),
    ),
  ]);
  const final = {
    ...report,
    passed: report.passed && evidence.valid && run.status === 0 && !run.error && !errors.length,
    startedAt,
    finishedAt: new Date().toISOString(),
    unitEvidenceValid: evidence.valid,
    unitCounts: evidence.counts,
    inventoryErrors: errors,
    command: [
      process.execPath,
      'node_modules/vite-plus/bin/vp',
      'test',
      'run',
      ...files,
      '--maxWorkers=2',
      '--reporter=json',
      '--outputFile=' + resultPath,
    ],
    unitExit: run.status,
    unitError: run.error?.message ?? null,
  };
  writeFileSync(output, JSON.stringify(final, null, 2) + '\n');
  writeFileSync(output + '.log', (run.stdout ?? '') + (run.stderr ?? ''));
  return final;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const output = resolve(root, process.argv[2] ?? '.scratch/o09/comparison.json');
  const report = runComparisons(root, json(root, 'docs/inventory/o09-comparisons.json'), output);
  for (const capture of report.captures) {
    console.log(capture.file + ': ' + (capture.error ?? capture.provenance.join('; ')));
    for (const entry of capture.cases)
      console.log(`  ${entry.verdict} ${entry.id} [${entry.features.join(',')}]`);
  }
  for (const feature of report.features) console.log(`${feature.id}: ${feature.verdict}`);
  console.log('Report: ' + output);
  process.exitCode = report.passed ? 0 : 1;
}

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { inspectDriverTabsGate } from '../../../tools/verify-driver-tabs';

const historicalPath = resolve('docs/inventory/driver-header-execution-reference.json');
const historical = JSON.parse(readFileSync(historicalPath, 'utf8')) as Record<string, unknown>;
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

function candidate(binaryTabs: unknown, pinnedTabs: unknown) {
  const source = structuredClone(historical) as {
    binary: Record<string, unknown>;
    pinned: Record<string, unknown>;
  } & Record<string, unknown>;
  source.originalFilesUnchanged = true;
  source.binary.xf300TabReads = binaryTabs;
  source.pinned.xf300TabReads = pinnedTabs;
  return source;
}

const startupSelection = {
  group: 'startupSelection',
  initialLoopExecuted: false,
  tabZeroEnabled: false,
  selectedBefore: 0,
  selectedAfter: 1,
  selectedInitialListing: 'T',
  preRows: 0,
  afterSwingEvent: ['select:1:msg'],
  afterExplicitStateChanged: ['select:1:msg', 'select:1:msg'],
};
const cases = () => [
  ...Array.from({ length: 54 }, (_, index) => ({ index, trace: `select:${index}` })),
  structuredClone(startupSelection),
];

test('the tabs gate accepts 55 equal cases while comparing prior sections by structure only', () => {
  const tabs = cases();
  const report = inspectDriverTabsGate(candidate(tabs, structuredClone(tabs)), historical);
  expect(report.errors).toEqual([]);
  expect(report.passed).toBe(true);
  expect(report.tabCases).toEqual({ binary: 55, pinned: 55, binaryEqualsPinned: true });
  expect(report.priorSections.structuresMatchHistorical).toBe(true);
  expect(report.priorSections.valuesComparedWithHistorical).toBe(false);
  expect(report.globalVersionDifferences.current).toEqual([
    'fieldControls.field.oldValue',
    'fieldControls.field.valueList',
    'fieldControls.cleared.clearListError',
    'checkLists',
  ]);
});

test('the gate-only command exits nonzero on unequal tab results and leaves both inputs unchanged', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-tabs-gate-negative-'));
  try {
    const tabs = cases();
    const changed = structuredClone(tabs);
    changed[54] = { ...startupSelection, afterExplicitStateChanged: ['select:1:msg'] };
    const candidatePath = join(directory, 'unequal.json');
    writeFileSync(candidatePath, JSON.stringify(candidate(tabs, changed), null, 2));
    const beforeCandidate = hash(candidatePath);
    const beforeHistorical = hash(historicalPath);
    const tsx = fileURLToPath(new URL('../../../node_modules/tsx/dist/cli.mjs', import.meta.url));
    const tool = fileURLToPath(new URL('../../../tools/verify-driver-tabs.ts', import.meta.url));
    const result = spawnSync(
      process.execPath,
      [tsx, tool, '--gate-only', candidatePath, historicalPath],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain('"binaryEqualsPinned": false');
    expect(result.stderr).toContain('binary.xf300TabReads differs from pinned.xf300TabReads');
    expect(hash(candidatePath)).toBe(beforeCandidate);
    expect(hash(historicalPath)).toBe(beforeHistorical);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the tabs gate rejects matching but falsified startup-selection evidence', () => {
  const changed = cases();
  changed[54] = { ...startupSelection, afterExplicitStateChanged: ['select:1:msg'] };
  const report = inspectDriverTabsGate(candidate(changed, structuredClone(changed)), historical);
  expect(report.passed).toBe(false);
  expect(report.errors).toEqual([
    'binary.xf300TabReads startupSelection evidence is missing or invalid',
    'pinned.xf300TabReads startupSelection evidence is missing or invalid',
  ]);
});

test.each([
  ['missing', undefined],
  ['empty', []],
] as const)('the tabs gate rejects %s pinned results', (_, pinnedTabs) => {
  const input = candidate(cases(), pinnedTabs);
  if (pinnedTabs === undefined) delete input.pinned.xf300TabReads;
  const report = inspectDriverTabsGate(input, historical);
  expect(report.passed).toBe(false);
  expect(report.errors.join('\n')).toMatch(/pinned\.xf300TabReads (?:is missing|is empty)/);
});

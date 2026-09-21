import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

// R17-tabs reference builder. It runs the shared probe comparison into .scratch (the historical
// reference JSON is never rewritten), validates the new tab cases separately from the known
// global version differences, and retains full symbolic javap output as non-gating context.
// Usage: tsx tools/verify-driver-tabs.ts <XTeaLab> <Driver source root> <full.json> <docs.json>
// Gate-only usage (for regression/negative checks):
//   tsx tools/verify-driver-tabs.ts --gate-only <full.json> <historical.json>

const EXPECTED_TAB_CASES = 55;
const NEW_SECTION = 'xf300TabReads';
const EXPECTED_STARTUP_SELECTION = {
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
type JsonObject = Record<string, unknown>;
type ProbeOutput = JsonObject & {
  originalFilesUnchanged?: unknown;
  differences?: unknown;
  binary?: unknown;
  pinned?: unknown;
};

type GateReport = {
  passed: boolean;
  expectedTabCases: number;
  tabCases: { binary: number | null; pinned: number | null; binaryEqualsPinned: boolean };
  priorSections: {
    expected: string[];
    binary: string[];
    pinned: string[];
    structuresMatchHistorical: boolean;
    valuesComparedWithHistorical: false;
  };
  globalVersionDifferences: {
    historical: string[] | null;
    current: string[] | null;
    unchanged: boolean;
    note: string;
  };
  errors: string[];
};

const object = (value: unknown): JsonObject | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
const stringArray = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : null;

/** Structural signature only: primitive values are represented by type, not compared. */
function structure(value: unknown): unknown {
  if (value === null) return 'null';
  if (Array.isArray(value)) return { arrayLength: value.length, items: value.map(structure) };
  if (typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as JsonObject)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, structure(item)]),
    );
  return typeof value;
}

export function inspectDriverTabsGate(probe: ProbeOutput, historical: ProbeOutput): GateReport {
  const errors: string[] = [];
  const binary = object(probe.binary);
  const pinned = object(probe.pinned);
  const historicalBinary = object(historical.binary);
  const historicalPinned = object(historical.pinned);
  if (!binary) errors.push('binary probe result is missing or is not an object');
  if (!pinned) errors.push('pinned probe result is missing or is not an object');
  if (!historicalBinary || !historicalPinned)
    errors.push('historical binary/pinned result sections are missing');

  const binaryTabs = binary?.[NEW_SECTION];
  const pinnedTabs = pinned?.[NEW_SECTION];
  const binaryCount = Array.isArray(binaryTabs) ? binaryTabs.length : null;
  const pinnedCount = Array.isArray(pinnedTabs) ? pinnedTabs.length : null;
  if (!Array.isArray(binaryTabs)) errors.push('binary.xf300TabReads is missing or is not an array');
  if (!Array.isArray(pinnedTabs)) errors.push('pinned.xf300TabReads is missing or is not an array');
  if (binaryCount === 0) errors.push('binary.xf300TabReads is empty');
  if (pinnedCount === 0) errors.push('pinned.xf300TabReads is empty');
  if (binaryCount !== null && binaryCount !== EXPECTED_TAB_CASES)
    errors.push(`binary.xf300TabReads has ${binaryCount} cases; expected ${EXPECTED_TAB_CASES}`);
  if (pinnedCount !== null && pinnedCount !== EXPECTED_TAB_CASES)
    errors.push(`pinned.xf300TabReads has ${pinnedCount} cases; expected ${EXPECTED_TAB_CASES}`);
  const tabsEqual =
    Array.isArray(binaryTabs) &&
    Array.isArray(pinnedTabs) &&
    binaryTabs.length > 0 &&
    isDeepStrictEqual(binaryTabs, pinnedTabs);
  if (Array.isArray(binaryTabs) && Array.isArray(pinnedTabs) && !tabsEqual)
    errors.push('binary.xf300TabReads differs from pinned.xf300TabReads');
  for (const [side, tabs] of [
    ['binary', binaryTabs],
    ['pinned', pinnedTabs],
  ] as const) {
    const startup = Array.isArray(tabs)
      ? tabs.filter((entry) => object(entry)?.group === 'startupSelection')
      : [];
    if (startup.length !== 1 || !isDeepStrictEqual(startup[0], EXPECTED_STARTUP_SELECTION))
      errors.push(`${side}.xf300TabReads startupSelection evidence is missing or invalid`);
  }

  const expectedSections = historicalBinary ? Object.keys(historicalBinary).sort() : [];
  const historicalPinnedSections = historicalPinned ? Object.keys(historicalPinned).sort() : [];
  if (!isDeepStrictEqual(expectedSections, historicalPinnedSections))
    errors.push('historical binary/pinned top-level result section names differ');
  const currentSections = binary
    ? Object.keys(binary)
        .filter((name) => name !== NEW_SECTION)
        .sort()
    : [];
  const currentPinnedSections = pinned
    ? Object.keys(pinned)
        .filter((name) => name !== NEW_SECTION)
        .sort()
    : [];
  if (!isDeepStrictEqual(currentSections, expectedSections))
    errors.push('binary prior result section names changed from the historical reference');
  if (!isDeepStrictEqual(currentPinnedSections, historicalPinnedSections))
    errors.push('pinned prior result section names changed from the historical reference');

  let structuresMatch = Boolean(
    binary &&
    pinned &&
    historicalBinary &&
    historicalPinned &&
    isDeepStrictEqual(currentSections, expectedSections) &&
    isDeepStrictEqual(currentPinnedSections, historicalPinnedSections),
  );
  if (structuresMatch)
    for (const name of expectedSections) {
      if (!isDeepStrictEqual(structure(binary![name]), structure(historicalBinary![name]))) {
        errors.push(`binary.${name} structure changed from the historical reference`);
        structuresMatch = false;
      }
      if (!isDeepStrictEqual(structure(pinned![name]), structure(historicalPinned![name]))) {
        errors.push(`pinned.${name} structure changed from the historical reference`);
        structuresMatch = false;
      }
    }

  const currentDifferences = stringArray(probe.differences);
  const historicalDifferences = stringArray(historical.differences);
  if (!currentDifferences) errors.push('probe differences is missing or is not a string array');
  if (!historicalDifferences)
    errors.push('historical differences is missing or is not a string array');
  const differencesUnchanged =
    currentDifferences !== null &&
    historicalDifferences !== null &&
    isDeepStrictEqual([...currentDifferences].sort(), [...historicalDifferences].sort());
  if (currentDifferences && historicalDifferences && !differencesUnchanged)
    errors.push('global binary/pinned difference paths changed from the historical reference');
  if (probe.originalFilesUnchanged !== true)
    errors.push('shared verifier did not report originalFilesUnchanged=true');

  return {
    passed: errors.length === 0,
    expectedTabCases: EXPECTED_TAB_CASES,
    tabCases: {
      binary: binaryCount,
      pinned: pinnedCount,
      binaryEqualsPinned: tabsEqual,
    },
    priorSections: {
      expected: expectedSections,
      binary: currentSections,
      pinned: currentPinnedSections,
      structuresMatchHistorical: structuresMatch,
      valuesComparedWithHistorical: false,
    },
    globalVersionDifferences: {
      historical: historicalDifferences,
      current: currentDifferences,
      unchanged: differencesUnchanged,
      note: 'These known fieldControls/checkLists differences are global probe results, not xf300TabReads mismatches.',
    },
    errors,
  };
}

function readJson(file: string): ProbeOutput {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const result = object(parsed);
  if (!result) throw new Error(`JSON root is not an object: ${file}`);
  return result;
}

function assertGate(report: GateReport, full: string) {
  if (!report.passed)
    throw new Error(
      `XF300 tabs reference gate failed; full probe output remains at ${full}:\n- ${report.errors.join('\n- ')}`,
    );
}

function javaTool(lab: string, tool: string, args: string[], cwd?: string) {
  const result = spawnSync(
    join(lab, 'runtime', 'bin', tool + (process.platform === 'win32' ? '.exe' : '')),
    args,
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 16 * 1024 * 1024,
      ...(cwd ? { cwd } : {}),
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${tool} exited ${String(result.status)}:\n${result.stderr}${result.stdout}`);
  return { stdout: result.stdout, stderr: result.stderr };
}

function methodBodies(disassembly: string) {
  const methods: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of disassembly.split(/\r?\n/)) {
    if (/^  \S.*\(.*\);$/.test(line.trimEnd())) {
      current = line.trim();
      methods[current] = [];
    } else if (current) methods[current]!.push(line.replace(/\s+$/, ''));
  }
  return methods;
}

function symbolicInstructions(lines: string[]) {
  return lines
    .filter((line) => /^\s*\d+:/.test(line))
    .map((line) =>
      line
        .replace(/^\s*\d+:\s*/, '')
        // Constant-pool slot numbers are compiler layout, while the javap comment keeps the
        // resolved class/member/string symbol. Raw output is retained alongside the full JSON.
        .replace(/#\d+/g, '#')
        .replace(/\s+/g, ' ')
        .trim(),
    );
}

function firstDifference(left: string[], right: string[]) {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index++)
    if (left[index] !== right[index])
      return { index, binary: left[index] ?? null, pinned: right[index] ?? null };
  return null;
}

function lineOfAfter(text: string, marker: string, needle: string) {
  const markerIndex = text.indexOf(marker);
  if (markerIndex < 0) return null;
  const index = text.indexOf(needle, markerIndex);
  return index < 0 ? null : text.slice(0, index).split(/\r?\n/).length;
}

function outputSibling(full: string, label: string) {
  const stem = basename(full).replace(/\.json$/i, '');
  return join(dirname(full), `${stem}.${label}`);
}

function relativeArtifact(file: string) {
  const local = relative(process.cwd(), file);
  return (local.startsWith('..') ? file : local).replace(/\\/g, '/');
}

function buildReference(labArg: string, sourceArg: string, fullArg: string, docsArg: string) {
  const lab = resolve(labArg);
  const source = resolve(sourceArg);
  const full = resolve(fullArg);
  const docs = resolve(docsArg);
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const jar = join(lab, 'driver', 'xteadrv.jar');
  const sourceDirectory = join(source, 'src', 'xeadDriver');
  const historical = join(dirname(docs), 'driver-header-execution-reference.json');
  if (!existsSync(historical)) throw new Error(`Historical reference is missing: ${historical}`);

  // 1. Shared probe comparison (binary 1.3.36 vs pinned 1.3.34, all sections). The full output
  // is written before any task-specific gate, so failures remain inspectable.
  const verify = fileURLToPath(new URL('./verify-driver-reference.ts', import.meta.url));
  const tsx = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [tsx, verify, lab, source, full], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 600000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(
      `verify-driver-reference exited ${String(run.status)}:\n${run.stderr}${run.stdout}`,
    );
  const probe = readJson(full);
  const historicalProbe = readJson(historical);
  const gate = inspectDriverTabsGate(probe, historicalProbe);
  const gateOutput = outputSibling(full, 'gate.json');
  writeFileSync(gateOutput, JSON.stringify(gate, null, 2) + '\n');
  assertGate(gate, full);
  const binary = object(probe.binary)!;
  const binaryTabs = binary[NEW_SECTION] as unknown[];

  // 2. Preserve full symbolic disassembly. It is context, not an equivalence gate: the binary
  // was not built from the pinned source in this run, and compiler provenance is not known.
  const work = mkdtempSync(join(tmpdir(), 'xtea-tabs-bytecode-'));
  try {
    const classes = join(work, 'classes');
    mkdirSync(classes);
    const names = readdirSync(sourceDirectory)
      .filter((name) => name.endsWith('.java'))
      .sort();
    const normalized = join(work, 'source');
    mkdirSync(normalized);
    for (const name of names) {
      const bytes = readFileSync(join(sourceDirectory, name));
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        text = new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
      }
      writeFileSync(join(normalized, name), text);
    }
    javaTool(
      lab,
      'javac',
      [
        '-J-Dfile.encoding=UTF-8',
        '-encoding',
        'UTF-8',
        '-nowarn',
        '-cp',
        join(lab, 'driver', '*'),
        '-d',
        classes,
        ...names.map((name) => join(normalized, name)),
      ],
      work,
    );
    const javapArgs = ['-p', '-c', '-s', '-l', '-cp'];
    const binaryDisassembly = javaTool(lab, 'javap', [
      ...javapArgs,
      jar,
      'xeadDriver.XF300',
    ]).stdout;
    const pinnedDisassembly = javaTool(lab, 'javap', [
      ...javapArgs,
      classes,
      'xeadDriver.XF300',
    ]).stdout;
    const binaryJavap = outputSibling(full, 'binary-XF300.javap.txt');
    const pinnedJavap = outputSibling(full, 'pinned-XF300.javap.txt');
    writeFileSync(binaryJavap, binaryDisassembly);
    writeFileSync(pinnedJavap, pinnedDisassembly);

    const binaryMethods = methodBodies(binaryDisassembly);
    const pinnedMethods = methodBodies(pinnedDisassembly);
    const watched = new Set([
      'execute',
      'fetchHeaderRecord',
      'jTabbedPane_stateChanged',
      'doButtonAction',
      'processRow',
      'selectDetailRecordsAndSetupTableRows',
      'clearTableRows',
      'setupFunctionKeysAndButtonsForTabIndex',
      'closeFunction',
      'returnTo',
    ]);
    const simpleName = (signature: string) => {
      const before = signature.slice(0, signature.indexOf('(')).replace(/>$/, '');
      return /([A-Za-z_$][\w$]*)$/.exec(before)?.[1] ?? before;
    };
    const methods: Record<
      string,
      {
        binaryInstructionLines: number;
        pinnedInstructionLines: number | null;
        symbolicInstructionSequenceEqual: boolean;
        firstDifference: ReturnType<typeof firstDifference>;
      }
    > = {};
    for (const [signature, lines] of Object.entries(binaryMethods)) {
      if (!watched.has(simpleName(signature))) continue;
      const binarySymbols = symbolicInstructions(lines);
      const pinnedLines = pinnedMethods[signature];
      const pinnedSymbols = pinnedLines ? symbolicInstructions(pinnedLines) : null;
      methods[signature] = {
        binaryInstructionLines: binarySymbols.length,
        pinnedInstructionLines: pinnedSymbols?.length ?? null,
        symbolicInstructionSequenceEqual:
          pinnedSymbols !== null && isDeepStrictEqual(binarySymbols, pinnedSymbols),
        firstDifference: pinnedSymbols ? firstDifference(binarySymbols, pinnedSymbols) : null,
      };
    }
    if (Object.keys(methods).length === 0)
      throw new Error('javap produced no watched XF300 methods; disassembly context is unusable.');
    const missingPinned = Object.entries(methods)
      .filter(([, entry]) => entry.pinnedInstructionLines === null)
      .map(([signature]) => signature);
    if (missingPinned.length)
      throw new Error(
        `Pinned javap output is missing watched methods: ${missingPinned.join(', ')}`,
      );
    const differing = Object.entries(methods)
      .filter(([, entry]) => !entry.symbolicInstructionSequenceEqual)
      .map(([signature]) => signature);

    const xf300Source = join(sourceDirectory, 'XF300.java');
    const sourceText = new TextDecoder('shift_jis').decode(readFileSync(xf300Source));
    const initialMarker = '// Select Detail Tab Records and Setup JTables //';
    const output = {
      format: 'xtea-driver-header-tabs-reference',
      version: 2,
      generated: new Date().toISOString(),
      environment: {
        platform: process.platform,
        architecture: process.arch,
        java: readFileSync(join(lab, 'runtime', 'release'), 'utf8'),
      },
      artifacts: {
        jar: { path: 'xteadrv.jar', sha256: hash(jar) },
        source: {
          path: source.replace(/\\/g, '/'),
          sha256: Object.fromEntries(
            readdirSync(sourceDirectory)
              .filter((name) => name.endsWith('.java'))
              .sort()
              .map((name) => [name, hash(join(sourceDirectory, name))]),
          ),
        },
        probe: {
          path: 'tools/reference-probe/DriverProbe.java',
          sha256: hash(
            fileURLToPath(new URL('./reference-probe/DriverProbe.java', import.meta.url)),
          ),
        },
        fullProbeOutput: relativeArtifact(full),
        gateOutput: relativeArtifact(gateOutput),
        symbolicDisassembly: {
          binary: { path: relativeArtifact(binaryJavap), sha256: hash(binaryJavap) },
          pinned: { path: relativeArtifact(pinnedJavap), sha256: hash(pinnedJavap) },
        },
      },
      xf300TabReads: {
        count: binaryTabs.length,
        binaryEqualsPinned: gate.tabCases.binaryEqualsPinned,
        cases: binaryTabs,
        observationBoundary: {
          realMethodsEntered:
            'fetchHeaderRecord, doButtonAction, processRow, jTabbedPane_stateChanged and setupFunctionKeysAndButtonsForTabIndex',
          injectedMethods:
            'selectDetailRecordsAndSetupTableRows and clearTableRows only append entry traces; their SQL, row-model mutation and GUI bodies do not run',
          exceptionCases:
            'TabProbe.cancelWithException records entry and throws IllegalStateException. The raw cases therefore stop at that intercepted entry; rollback, RETURN_CODE=99 and close are not runtime observations from xf300TabReads.',
        },
      },
      priorProbeSections: gate.priorSections,
      globalVersionDifferences: gate.globalVersionDifferences,
      xf300Disassembly: {
        compared: true,
        gate: false,
        normalization:
          'Summary comparison removes instruction byte offsets and constant-pool slot numbers only; javap symbolic comments are retained. Full unnormalized javap output and hashes are preserved above.',
        differingMethods: differing,
        methods,
        conclusion:
          'A matching summary is not proof of semantic equivalence, and a mismatch is not attributed to a compiler version because the distributed jar compiler provenance was not demonstrated.',
      },
      pinnedSourceInitialLoop: {
        executedByProbe: false,
        source: 'XF300.java from fixed 1.3.34 source',
        loopLine: lineOfAfter(
          sourceText,
          initialMarker,
          'for (int i = 0; i < detailTabSortingList.getSize(); i++) {',
        ),
        tabZeroListCallLine: lineOfAfter(
          sourceText,
          initialMarker,
          'selectDetailRecordsAndSetupTableRows(i, true);',
        ),
        deferredClearCallLine: lineOfAfter(sourceText, initialMarker, 'clearTableRows(i);'),
        stateChangedCallLine: lineOfAfter(
          sourceText,
          initialMarker,
          'jTabbedPane_stateChanged(null);',
        ),
        conclusion:
          'The initial loop description is source-derived only. The bounded startupSelection case starts after that loop and measures the real Swing adapter plus an explicit original stateChanged call; it does not execute or establish equivalent distributed 1.3.36 execute control flow.',
      },
    };
    writeFileSync(docs, JSON.stringify(output, null, 2) + '\n');
    console.log(run.stdout.trim());
    if (run.stderr.trim()) console.error(run.stderr.trim());
    console.log(
      JSON.stringify({
        docs,
        full,
        gate: gateOutput,
        tabReads: binaryTabs.length,
        tabReadsBinaryEqualsPinned: gate.tabCases.binaryEqualsPinned,
        priorSectionsStructurallyUnchanged: gate.priorSections.structuresMatchHistorical,
        historicalValuesCompared: false,
        globalKnownDifferences: gate.globalVersionDifferences.current?.length ?? null,
        symbolicDisassemblyMethods: Object.keys(methods).length,
        symbolicDisassemblyDiffering: differing.length,
      }),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--gate-only') {
    if (args.length !== 3)
      throw new Error(
        'Usage: tsx tools/verify-driver-tabs.ts --gate-only <full.json> <historical.json>',
      );
    const full = resolve(args[1]!);
    const historical = resolve(args[2]!);
    const report = inspectDriverTabsGate(readJson(full), readJson(historical));
    console.log(JSON.stringify(report, null, 2));
    assertGate(report, full);
    return;
  }
  if (args.length !== 4)
    throw new Error(
      'Usage: tsx tools/verify-driver-tabs.ts <XTeaLab> <Driver source root> <full.json> <docs.json>',
    );
  buildReference(args[0]!, args[1]!, args[2]!, args[3]!);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) main();

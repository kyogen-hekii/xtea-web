import { posix, win32 } from 'node:path';
import { referenceProbeOptions } from './reference-probe-options';

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
const argv = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((part) => typeof part === 'string' && part.trim().length > 0 && !part.includes('\0'));
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

// Recorded v1 presentation contract. A bare agent handles messages only;
// choices and choices-only instrument different JOptionPane overloads.
function recordedAgentSuffix(profile: string): string | null {
  switch (profile) {
    case '--removal-endings':
    case '--record-insert-lifecycle':
    case '--record-delete':
    case '--operational-outcomes':
    case '--header-owner-events':
      return '=choices';
    case '--editor-outcomes':
      return '=choices-only';
    case '--batch-update-endings':
    case '--check-summary-endings':
    case '--jdbc-write-endings':
    case '--twenty-tab-rows':
    case '--detail-reference-endings':
    case '--write-summary-endings':
    case '--single-selection-actions':
    case '--jdbc-read-endings':
    case '--reference-phase-endings':
    case '--later-owner-endings':
    case '--mixed-write-endings':
    case '--automatic-owner-endings':
    case '--header-key-endings':
    case '--numeric-programs':
    case '--owner-outcomes':
    case '--batch-dispatch':
    case '--external-outcomes':
    case '--timer-outcomes':
      return '';
    default:
      return null;
  }
}

/** Offline validation of recorded invocations, never a reconstruction or replay of an old command. */
export function captureCommandErrors(capture: Json): string[] {
  const p = object(capture.o09Provenance);
  if (p.commandFormat !== 'argv-json') return ['unknown exact capture command'];
  let command: unknown;
  try {
    if (typeof p.exactCommand === 'string') command = JSON.parse(p.exactCommand);
  } catch {
    // Report malformed JSON the same way as other invalid argv structures.
  }
  const env = object(capture.environment);
  const windows = env.platform === 'win32';
  const paths = windows ? win32 : posix;
  const normalized = (file: string) =>
    windows ? paths.normalize(file).toLowerCase() : paths.normalize(file);
  const samePath = (left: string, right: string) => normalized(left) === normalized(right);
  const report = capture.format === 'xtea-driver-output-boundary-reference';
  const script = report ? 'capture-report-boundary.ts' : 'verify-driver-reference.ts';
  if (
    (!report && capture.format !== 'xtea-driver-reference-probe') ||
    !argv(command) ||
    command.length !== (report ? 8 : 9) ||
    !paths.isAbsolute(command[0]!) ||
    !/^node(?:\.exe)?$/i.test(paths.basename(command[0]!)) ||
    command[1] !== '--import' ||
    command[2] !== 'tsx' ||
    !paths.isAbsolute(command[3]!) ||
    paths.basename(command[3]!) !== script ||
    paths.basename(paths.dirname(command[3]!)) !== 'tools' ||
    command.slice(4, 7).some((part) => part.startsWith('-')) ||
    !command[6]!.endsWith('.json')
  )
    return ['invalid argv-json capture command'];
  const repository = paths.dirname(paths.dirname(command[3]!));
  const javaOption = command.find((arg) => arg.startsWith('--java-home='));
  const javaHome = report ? command[7]! : javaOption?.slice('--java-home='.length);
  const profile = report
    ? '--output-boundaries'
    : command.slice(7).find((arg) => arg !== javaOption);
  try {
    if (
      !profile ||
      !javaHome ||
      !paths.isAbsolute(javaHome) ||
      profile !== env.profile ||
      (!report && referenceProbeOptions([profile], command[4]!).profile !== profile)
    )
      return ['capture command profile/JDK differs from recorded execution'];
  } catch {
    return ['capture command profile/JDK differs from recorded execution'];
  }
  // Driver records tools relative to the selected JDK, while the output-boundary
  // producer records their full executable paths. Neither is resolved on this host.
  const sequence = Array.isArray(env.subprocesses) ? env.subprocesses.map(object) : [];
  const tools = sequence.map((entry) => entry.tool).join(',');
  if (tools !== 'javac,java,javac,java' && (report || tools !== 'javac,jar,javac,java,javac,java'))
    return ['missing recorded compile/run sequence'];
  if (
    sequence.some(
      (entry) =>
        !argv(entry.args) ||
        (report && typeof entry.executable !== 'string') ||
        (entry.executable !== undefined &&
          (typeof entry.executable !== 'string' ||
            !samePath(
              entry.executable,
              paths.join(javaHome, 'bin', String(entry.tool) + (windows ? '.exe' : '')),
            ))),
    )
  )
    return ['invalid recorded subprocess argv/JDK'];
  const recorded = sequence as { tool: string; args: string[] }[];
  const offset = tools.startsWith('javac,jar,') ? 2 : 0;
  const agentSuffix = recordedAgentSuffix(profile);
  if ((offset !== 0) !== (agentSuffix !== null))
    return ['recorded agent compile/run sequence differs from profile'];
  const compiler = recorded[offset]!.args;
  const classes = compiler[6];
  const work = classes && paths.dirname(classes);
  if (!work || !paths.isAbsolute(classes) || paths.basename(classes) !== 'binary-classes')
    return ['invalid recorded harness compilation output'];
  const dependency = paths.resolve(repository, command[4]!, 'driver', '*');
  const sourceClasses = paths.join(work, 'source-classes');
  const compile = (args: string[], output: string) =>
    args.slice(0, 4).join(' ') === '-J-Dfile.encoding=UTF-8 -encoding UTF-8 -cp' &&
    samePath(args[4] ?? '', dependency) &&
    args[5] === '-d' &&
    samePath(args[6] ?? '', output) &&
    args.length > 7 &&
    args.slice(7).every((file) => paths.isAbsolute(file) && file.endsWith('.java'));
  const sources = recorded[offset + 2]!.args;
  if (!compile(compiler, classes) || !compile(sources, sourceClasses))
    return ['invalid recorded javac inputs'];
  const compiledSources = sources.slice(7).map((file) => paths.basename(file));
  if (
    JSON.stringify([...compiledSources].sort()) !==
      JSON.stringify(Object.keys(object(capture.sourceHashes)).sort()) ||
    sources
      .slice(7)
      .some((file) => !samePath(file, paths.join(work, 'source', paths.basename(file))))
  )
    return ['recorded pinned compile inputs differ from original source hashes'];
  const entry = report ? 'xeadDriver.ReportBoundaryProbe' : 'xeadDriver.DriverProbe';
  for (const [index, name] of (report ? ['binary', 'pinned'] : ['binary', 'source']).entries()) {
    const args = recorded[offset + index * 2 + 1]!.args;
    const cp = args.indexOf('-cp');
    const expected = [...(index ? [sourceClasses] : []), classes, dependency];
    const actual = args[cp + 1]?.split(paths.delimiter) ?? [];
    if (
      cp < 1 ||
      actual.length !== expected.length ||
      actual.some((file, i) => !samePath(file, expected[i]!)) ||
      args[cp + 2] !== entry ||
      !samePath(args[cp + 3] ?? '', paths.join(work, `${name}.json`)) ||
      args[cp + 4] !== profile ||
      args.filter((arg) => arg.startsWith('--')).length !== 1
    )
      return ['capture command profile/classpath differs from recorded Java invocation: ' + name];
    const options = args.slice(0, cp);
    if (agentSuffix !== null) {
      const agent = options.shift() ?? '';
      const match = /^-javaagent:([^=]+)(=.*)?$/.exec(agent);
      if (
        !match ||
        !samePath(match[1]!, paths.join(work, 'message-agent.jar')) ||
        (match[2] ?? '') !== agentSuffix
      )
        return ['recorded javaagent path or mode differs from profile: ' + name];
    }
    // Exact launcher options prevent duplicate -D overrides or a second agent.
    // Only the Derby log path is normalized, not any JVM property value.
    const derbyLog = '-Dderby.stream.error.file=';
    if (
      options.length !== (report ? 2 : 3) ||
      options[0] !== '-Djava.awt.headless=true' ||
      options[1] !== '-Dfile.encoding=UTF-8' ||
      (!report &&
        (!options[2]?.startsWith(derbyLog) ||
          !samePath(options[2].slice(derbyLog.length), paths.join(work, `${name}-derby.log`))))
    )
      return ['recorded JVM options differ from profile: ' + name];
  }
  const probe = object(p.probe).path;
  const hashes = object(p.inputAssetHashes);
  const snapshots = Array.isArray(p.inputSnapshots) ? p.inputSnapshots.map(object) : [];
  const harnessFiles = compiler.slice(7);
  const errors: string[] = [];
  if (offset) {
    const args = recorded[0]!.args;
    const jar = recorded[1]!.args;
    const agentClasses = paths.join(work, 'message-agent-classes');
    const agentJar = paths.join(work, 'message-agent.jar');
    if (
      args.length !== 6 ||
      args.slice(0, 4).join(' ') !== '-XDignore.symbol.file -encoding UTF-8 -d' ||
      !samePath(args[4]!, agentClasses) ||
      !samePath(args[5]!, paths.join(repository, 'tools/reference-probe/O09MessageAgent.java')) ||
      jar.length !== 6 ||
      jar[0] !== 'cfm' ||
      !samePath(jar[1]!, agentJar) ||
      jar[3] !== '-C' ||
      !samePath(jar[4]!, agentClasses) ||
      jar[5] !== '.'
    )
      errors.push('invalid recorded agent compile/run sequence');
    harnessFiles.push(args[5] ?? '');
  }
  if (report) {
    // This producer copies the frozen DriverProbe alias to the temporary filename.
    const reused = object(p.reusedProbe);
    const supplied = Array.isArray(p.inputs) ? p.inputs.map(object) : [];
    if (
      harnessFiles.length !== 2 ||
      typeof probe !== 'string' ||
      !harnessFiles.some((file) => samePath(file, paths.join(repository, probe))) ||
      !harnessFiles.some((file) => samePath(file, paths.join(work, 'DriverProbe.java'))) ||
      typeof reused.path !== 'string' ||
      !digest(reused.sha256) ||
      !supplied.some((input) => input.path === reused.path && input.sha256 === reused.sha256)
    )
      errors.push('missing recorded output-boundary compile inputs');
    return errors;
  }
  const compileInputs = harnessFiles.map((file) =>
    paths.relative(repository, file).replaceAll('\\', '/'),
  );
  if (
    new Set(compileInputs).size !== compileInputs.length ||
    typeof probe !== 'string' ||
    !compileInputs.includes(probe)
  )
    errors.push('recorded compile inputs do not uniquely include the primary probe');
  const expectedCompanions = compileInputs.filter((path) => path !== probe);
  for (const path of expectedCompanions) {
    if (
      !/^tools\/reference-probe\/[^/]+\.java$/.test(path) ||
      !digest(hashes[path]) ||
      !snapshots.some((input) => input.path === path && input.sha256 === hashes[path])
    )
      errors.push('missing hashed compile input and snapshot: ' + path);
  }
  // The capture can also hash auxiliary research inputs not passed to javac.
  return errors;
}

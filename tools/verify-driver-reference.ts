import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { referenceProbeOptions } from './reference-probe-options';

// Research only: no dependency on Java in the Web application or its ordinary tests.
const [labArg, sourceArg, outputArg, ...options] = process.argv.slice(2);
if (!labArg || !sourceArg || !outputArg)
  throw new Error(
    'Usage: tsx tools/verify-driver-reference.ts <XTeaLab> <Driver source root> <output.json> [--outcomes|--core|--owners|--outputs|--groups|--fonts|--batch|--record|--output-fields|--workbook-owners|--read-events|--system-variants|--record-call|--api-core|--session-scalars|--sql-connections|--interactive|--prompt-calls|--owner-outcomes|--batch-dispatch|--record-delete|--editor-outcomes|--external-outcomes|--timer-outcomes|--operational-outcomes|--batch-date-export|--header-owner-events|--physical-columns|--selection-null|--selection-null-menu|--numeric-contracts|--numeric-programs|--header-key-endings|--automatic-owner-endings|--multi-selection|--mixed-write-endings|--record-insert-lifecycle|--later-owner-endings|--reference-phase-endings|--jdbc-read-endings|--single-selection-actions|--write-summary-endings|--detail-reference-endings|--twenty-tab-rows|--jdbc-write-endings|--check-summary-endings|--removal-endings|--batch-update-endings] [--java-home=<absolute JDK>]',
  );
const lab = resolve(labArg),
  source = resolve(sourceArg),
  output = resolve(outputArg);
const { javaHome, profile } = referenceProbeOptions(options, lab);
const work = mkdtempSync(join(tmpdir(), 'xtea-reference-'));
const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const jars = readdirSync(join(lab, 'driver'))
  .filter((name) => name.endsWith('.jar'))
  .sort();
const jarHashes = Object.fromEntries(jars.map((name) => [name, hash(join(lab, 'driver', name))]));
const sourceDirectory = join(source, 'src', 'xeadDriver');
const sourceNames = readdirSync(sourceDirectory)
  .filter((name) => name.endsWith('.java'))
  .sort();
const sourceHashes = Object.fromEntries(
  sourceNames.map((name) => [name, hash(join(sourceDirectory, name))]),
);
function run(tool: string, args: string[]) {
  const result = spawnSync(
    join(javaHome, 'bin', tool + (process.platform === 'win32' ? '.exe' : '')),
    args,
    {
      cwd: work,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(tool + ': ' + result.stderr + result.stdout);
  writeFileSync(join(work, tool + '-' + logs.length + '.log'), result.stdout + result.stderr);
  logs.push({ tool, args, warnings: result.stderr.trim(), stdout: result.stdout });
}
const logs: { tool: string; args: string[]; warnings: string; stdout: string }[] = [];
const javaRelease = readFileSync(join(javaHome, 'release'), 'utf8');
const runtimeName =
  javaRelease.includes('IMPLEMENTOR="Eclipse Adoptium"') &&
  javaRelease.includes('FULL_VERSION="1.8.0_512-b09"')
    ? 'Temurin 8u512-b09'
    : javaRelease;
const runtimeHashes = Object.fromEntries(
  [
    'release',
    ...['java', 'javac', 'jar'].map(
      (tool) => 'bin/' + tool + (process.platform === 'win32' ? '.exe' : ''),
    ),
  ].map((name) => [name, hash(join(javaHome, name))]),
);
const harness = fileURLToPath(new URL('./reference-probe/DriverProbe.java', import.meta.url));
const probeHash = hash(harness);
const repository = resolve(dirname(harness), '..', '..');
const dataAssets =
  profile === '--numeric-programs'
    ? [
        'tests/fixtures/o09-numeric-programs-input.json',
        'tests/fixtures/o09-numeric-contracts-input.json',
        'tools/reference-probe/NumberProvenanceProbe.java',
        'tools/reference-probe/NumberShadowOracle.java',
        ...['cases', 'extended', 'later', 'variant'].map(
          (name) => 'tools/reference-probe/number-shadow-' + name + '.es5',
        ),
      ]
    : profile === '--numeric-contracts'
      ? ['tests/fixtures/o09-numeric-contracts-input.json']
      : profile === '--operational-outcomes'
        ? ['tests/fixtures/o09-editor-input.json']
        : profile === '--timer-outcomes'
          ? ['tests/fixtures/o09-timer-input.json']
          : profile === '--external-outcomes'
            ? [
                'tests/fixtures/o09-external-input.json',
                'tests/fixtures/host-program.mjs',
                'tests/fixtures/host-http.mjs',
              ]
            : profile === '--editor-outcomes'
              ? ['tests/fixtures/o09-editor-input.json']
              : profile === '--fonts' || profile === '--output-fields'
                ? [
                    'tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf',
                    'tests/fixtures/fonts/OFL.txt',
                  ]
                : profile === '--api-core'
                  ? ['tests/fixtures/o09-api-core-input.xml']
                  : profile === '--session-scalars'
                    ? ['tests/fixtures/o09-session-scalars-input.xml']
                    : [];
const inputAssets = [
  ...dataAssets,
  'tools/reference-probe/SQLConnectionsProbe.java',
  'tools/reference-probe/InteractiveProbe.java',
  'tools/reference-probe/OwnerOutcomesProbe.java',
  'tools/reference-probe/RecordDeleteProbe.java',
  'tools/reference-probe/EditorOutcomesProbe.java',
  'tools/reference-probe/ExternalOutcomesProbe.java',
  'tools/reference-probe/TimerOutcomesProbe.java',
  'tools/reference-probe/OperationalOutcomesProbe.java',
  'tools/reference-probe/BatchDateExportProbe.java',
  'tools/reference-probe/HeaderOwnerEventsProbe.java',
  'tools/reference-probe/PhysicalColumnsProbe.java',
  'tools/reference-probe/SelectionNullProbe.java',
  'tools/reference-probe/NumericContractsProbe.java',
  'tools/reference-probe/NumericProgramsProbe.java',
  'tools/reference-probe/HeaderKeyEndingsProbe.java',
  'tools/reference-probe/AutomaticOwnerEndingsProbe.java',
  'tools/reference-probe/ReferencePhaseEndingsProbe.java',
  'tools/reference-probe/JdbcReadEndingsProbe.java',
  'tools/reference-probe/SingleSelectionActionsProbe.java',
  'tools/reference-probe/TwentyTabRowsProbe.java',
  'tools/reference-probe/MultiSelectionProbe.java',
  'tools/reference-probe/MixedWriteEndingsProbe.java',
  'tools/reference-probe/RemovalEndingsProbe.java',
  'tools/reference-probe/BatchUpdateEndingsProbe.java',
  'tools/reference-probe/RecordInsertLifecycleProbe.java',
  ...([
    '--batch-update-endings',
    '--removal-endings',
    '--check-summary-endings',
    '--jdbc-write-endings',
    '--twenty-tab-rows',
    '--detail-reference-endings',
    '--write-summary-endings',
    '--single-selection-actions',
    '--jdbc-read-endings',
    '--reference-phase-endings',
    '--later-owner-endings',
    '--record-insert-lifecycle',
    '--mixed-write-endings',
    '--automatic-owner-endings',
    '--header-key-endings',
    '--numeric-programs',
    '--header-owner-events',
    '--owner-outcomes',
    '--batch-dispatch',
    '--record-delete',
    '--editor-outcomes',
    '--external-outcomes',
    '--timer-outcomes',
    '--operational-outcomes',
  ].includes(profile ?? '')
    ? ['tools/reference-probe/O09MessageAgent.java']
    : []),
];
const inputAssetHashes = Object.fromEntries(
  inputAssets.map((file) => [file, hash(join(repository, file))]),
);
const revisionResult = spawnSync('git', ['rev-parse', 'HEAD'], {
  cwd: repository,
  encoding: 'utf8',
});
const revision = revisionResult.status === 0 ? revisionResult.stdout.trim() : null;
const historicalProbe = revision
  ? spawnSync('git', ['show', revision + ':tools/reference-probe/DriverProbe.java'], {
      cwd: repository,
      maxBuffer: 4 * 1024 * 1024,
    })
  : null;
const probeRevision =
  historicalProbe?.status === 0 &&
  createHash('sha256').update(historicalProbe.stdout).digest('hex') === probeHash
    ? revision
    : null;
const binaryClasses = join(work, 'binary-classes'),
  sourceClasses = join(work, 'source-classes');
mkdirSync(binaryClasses);
mkdirSync(sourceClasses);
const dependencyPath = join(lab, 'driver', '*');
let messageAgent: string | undefined;
if (
  [
    '--batch-update-endings',
    '--removal-endings',
    '--check-summary-endings',
    '--jdbc-write-endings',
    '--twenty-tab-rows',
    '--detail-reference-endings',
    '--write-summary-endings',
    '--single-selection-actions',
    '--jdbc-read-endings',
    '--reference-phase-endings',
    '--later-owner-endings',
    '--record-insert-lifecycle',
    '--mixed-write-endings',
    '--automatic-owner-endings',
    '--header-key-endings',
    '--numeric-programs',
    '--header-owner-events',
    '--owner-outcomes',
    '--batch-dispatch',
    '--record-delete',
    '--editor-outcomes',
    '--external-outcomes',
    '--timer-outcomes',
    '--operational-outcomes',
  ].includes(profile ?? '')
) {
  const classes = join(work, 'message-agent-classes');
  mkdirSync(classes);
  run('javac', [
    '-XDignore.symbol.file',
    '-encoding',
    'UTF-8',
    '-d',
    classes,
    join(repository, 'tools/reference-probe/O09MessageAgent.java'),
  ]);
  const manifest = join(work, 'message-agent.mf');
  writeFileSync(manifest, 'Manifest-Version: 1.0\nPremain-Class: O09MessageAgent\n\n');
  messageAgent = join(work, 'message-agent.jar');
  run('jar', ['cfm', messageAgent, manifest, '-C', classes, '.']);
}
run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  binaryClasses,
  harness,
  join(repository, 'tools/reference-probe/SQLConnectionsProbe.java'),
  join(repository, 'tools/reference-probe/InteractiveProbe.java'),
  join(repository, 'tools/reference-probe/OwnerOutcomesProbe.java'),
  join(repository, 'tools/reference-probe/RecordDeleteProbe.java'),
  join(repository, 'tools/reference-probe/EditorOutcomesProbe.java'),
  join(repository, 'tools/reference-probe/ExternalOutcomesProbe.java'),
  join(repository, 'tools/reference-probe/TimerOutcomesProbe.java'),
  join(repository, 'tools/reference-probe/OperationalOutcomesProbe.java'),
  join(repository, 'tools/reference-probe/BatchDateExportProbe.java'),
  join(repository, 'tools/reference-probe/HeaderOwnerEventsProbe.java'),
  join(repository, 'tools/reference-probe/PhysicalColumnsProbe.java'),
  join(repository, 'tools/reference-probe/SelectionNullProbe.java'),
  join(repository, 'tools/reference-probe/NumericContractsProbe.java'),
  join(repository, 'tools/reference-probe/NumericProgramsProbe.java'),
  join(repository, 'tools/reference-probe/HeaderKeyEndingsProbe.java'),
  join(repository, 'tools/reference-probe/MultiSelectionProbe.java'),
  join(repository, 'tools/reference-probe/MixedWriteEndingsProbe.java'),
  join(repository, 'tools/reference-probe/RemovalEndingsProbe.java'),
  join(repository, 'tools/reference-probe/BatchUpdateEndingsProbe.java'),
  join(repository, 'tools/reference-probe/RecordInsertLifecycleProbe.java'),
  join(repository, 'tools/reference-probe/AutomaticOwnerEndingsProbe.java'),
  join(repository, 'tools/reference-probe/ReferencePhaseEndingsProbe.java'),
  join(repository, 'tools/reference-probe/JdbcReadEndingsProbe.java'),
  join(repository, 'tools/reference-probe/SingleSelectionActionsProbe.java'),
  join(repository, 'tools/reference-probe/TwentyTabRowsProbe.java'),
]);
function probe(classes: string[], name: string) {
  const result = join(work, name + '.json');
  run('java', [
    ...(messageAgent
      ? [
          '-javaagent:' +
            messageAgent +
            ([
              '--removal-endings',
              '--record-insert-lifecycle',
              '--record-delete',
              '--operational-outcomes',
              '--header-owner-events',
            ].includes(profile ?? '')
              ? '=choices'
              : profile === '--editor-outcomes'
                ? '=choices-only'
                : ''),
        ]
      : []),
    '-Djava.awt.headless=true',
    '-Dfile.encoding=UTF-8',
    '-Dderby.stream.error.file=' + join(work, name + '-derby.log'),
    '-cp',
    [...classes, dependencyPath].join(delimiter),
    'xeadDriver.DriverProbe',
    result,
    ...(profile ? [profile] : []),
    ...(profile === '--numeric-programs'
      ? dataAssets.slice(0, 2).map((file) => join(repository, file))
      : []),
    ...([
      '--numeric-contracts',
      '--fonts',
      '--output-fields',
      '--api-core',
      '--session-scalars',
      '--editor-outcomes',
      '--external-outcomes',
      '--timer-outcomes',
      '--operational-outcomes',
    ].includes(profile ?? '')
      ? [join(repository, inputAssets[0]!)]
      : []),
  ]);
  return JSON.parse(readFileSync(result, 'utf8')) as Record<string, unknown>;
}
const binary = probe([binaryClasses], 'binary');
// The pinned repository mixes UTF-8 and CP932 Java files. Decode each strictly and compile
// temporary UTF-8 copies. Keep the original bytes and their individual hashes unchanged.
const normalized = join(work, 'source');
mkdirSync(normalized);
const encodings: Record<string, string> = {};
for (const name of sourceNames) {
  const bytes = readFileSync(join(sourceDirectory, name));
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    encodings[name] = 'UTF-8';
  } catch {
    text = new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
    encodings[name] = 'CP932';
  }
  writeFileSync(join(normalized, name), text);
}
run('javac', [
  '-J-Dfile.encoding=UTF-8',
  '-encoding',
  'UTF-8',
  '-cp',
  dependencyPath,
  '-d',
  sourceClasses,
  ...sourceNames.map((name) => join(normalized, name)),
]);
const pinned = probe([sourceClasses, binaryClasses], 'source');
const same = isDeepStrictEqual({ ...binary, version: null }, { ...pinned, version: null });
const differences: string[] = [];
function compare(left: unknown, right: unknown, path: string) {
  if (isDeepStrictEqual(left, right)) return;
  if (
    left &&
    right &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)]))
      compare(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
        path ? path + '.' + key : key,
      );
  } else differences.push(path);
}
compare({ ...binary, version: null }, { ...pinned, version: null }, '');
for (const name of jars)
  if (hash(join(lab, 'driver', name)) !== jarHashes[name])
    throw new Error('Original JAR changed: ' + name);
for (const name of sourceNames)
  if (hash(join(sourceDirectory, name)) !== sourceHashes[name])
    throw new Error('Original source changed: ' + name);
if (hash(harness) !== probeHash) throw new Error('Probe source changed during capture.');
for (const file of inputAssets)
  if (hash(join(repository, file)) !== inputAssetHashes[file])
    throw Error('Input asset changed during capture: ' + file);
for (const [name, digest] of Object.entries(runtimeHashes))
  if (hash(join(javaHome, name)) !== digest) throw new Error('Reference runtime changed: ' + name);
writeFileSync(
  output,
  JSON.stringify(
    {
      format: 'xtea-driver-reference-probe',
      version: 1,
      environment: {
        platform: process.platform,
        architecture: process.arch,
        java: javaRelease,
        runtime: runtimeName,
        runtimeHashes,
        subprocesses: logs,
        profile: profile ?? 'default',
      },
      probeSha256: probeHash,
      o09Provenance: {
        versions: { binary: binary.version, pinned: pinned.version },
        inputAssetHashes,
        researchNotificationAgent: messageAgent
          ? {
              sha256: hash(messageAgent),
              base64: readFileSync(messageAgent).toString('base64'),
              target:
                profile === '--editor-outcomes'
                  ? 'JOptionPane.showOptionDialog(Component,Object,String,int,int,Icon,Object[],Object):int scripted input only; showMessageDialog unchanged'
                  : profile === '--record-insert-lifecycle'
                    ? 'javax.swing.JOptionPane.showMessageDialog(Component,Object,String,int,Icon):void AND showOptionDialog(Component,Object,String,int,int,Icon,Object[],Object):int declared ContinueAdd option0/1 input'
                    : ['--removal-endings', '--record-delete', '--header-owner-events'].includes(
                          profile ?? '',
                        )
                      ? 'javax.swing.JOptionPane.showMessageDialog(Component,Object,String,int,Icon):void AND showOptionDialog(Component,Object,String,int,int,Icon,Object[],Object):int scripted option0'
                      : 'javax.swing.JOptionPane.showMessageDialog(Component,Object,String,int,Icon):void',
              driverClassesTransformed: false,
            }
          : null,
        probe: {
          path: 'tools/reference-probe/DriverProbe.java',
          revision: probeRevision,
          sha256: probeHash,
        },
        injected: {
          children:
            profile === '--batch-update-endings'
              ? 'Actual XF110 NEXT invokes original SubList.request, selected-row reads, batch/detail BU/AU/AC UPDATE, successor dispatch and main close. Actual XF000 caller; selected main rows and presentation actor supplied, no copied reducer or full menu entry.'
              : profile === '--removal-endings'
                ? 'Actual XF310 removeRow, detail BD and header BD-AS, choice0, follow-up CHECK and original XF000 caller. Only constructor, active row editor input, presentation and child construction supplied; no actual Save or attended confirmation.'
                : profile === '--check-summary-endings'
                  ? 'Actual XF310 header and detail after-summary CHECK (no Save) and real XF000 caller; live phase outcomes, independent in-connection and durable reads before explicit cleanup. Constructor/presentation, declared row edits and Session child construction only.'
                  : profile === '--jdbc-write-endings'
                    ? 'Actual XF310 generated header/update and detail update/insert against dedicated database check constraints, original handling and actual XF000 caller. Same retained header/row setup as mixed writes, no injected exception or replacement handler.'
                    : profile === '--twenty-tab-rows'
                      ? 'Actual XF300 generated detail SQL for twenty distinct tables, original tab listener/check/RETURN_ROWS/close, real row models and rendered-column values. Only constructor setup and selected widget row/tab input; no child actions.'
                      : profile === '--detail-reference-endings'
                        ? 'Actual XF300/XF310 detail primary/reference and completed-read AR phases with hit/miss, error/cancel/live99, actual entry AS/close and original XF000 caller. Constructor, reference-use, presentation and Session dispatch only.'
                        : profile === '--write-summary-endings'
                          ? 'Actual XF310 header and existing/new detail validation/BU-AS/BC-AS on Save, generated update/insert and real XF000 caller; exact normal/script-error/cancel/live99 and pending/prefix inputs. Constructor/presentation/edited settings/new-row map and Session child construction only.'
                          : profile === '--single-selection-actions'
                            ? 'Original actual XF100 listing, processRow, ADD/CALL/LINKED and close/cancel/returnTo; actual XF000 child and root with source rows, committed child arguments, pending/prefix and rollback. Constructor/presentation/row selection and Session child construction only; no copied business code.'
                            : profile === '--jdbc-read-endings'
                              ? 'Actual XF100/XF110/XF200/XF300/XF310 generated primary/reference and header detail SELECT, Derby missing relation SQLSTATE42X05 produced by reversible physical rename in disposable database, actual TableOperator local SQL exception handling, owner empty/missing-result paths/close and actual XF000 caller. Retained metadata and intact-row healthy controls; constructor/presentation/reference-use and Session child dispatch only.'
                              : profile === '--reference-phase-endings'
                                ? 'Original real primary/reference reads and AR(BR(alias))/AR(AR(alias))/AR(AR()) across five owners and original XF300/XF310 entry AR(AS()); known and missing reference controls, actual catch/close, real XF000 caller reads and rollback. Constructor/presentation/reference-use flag and Session dispatch only; no copied business logic, full execute/menu, GUI or write-time AS.'
                                : profile === '--later-owner-endings'
                                  ? 'Five original owner real primary-read AR(BR()) normal/script-error/cancel/live99 entries, generated read/reference/automatic catches/close, actual XF000 caller inside-data observer/pending-prefix/rollback. Same real fields/columns/tables/bindings and named healthy same-owner close. Constructor/presentation/Session child dispatch only; no copied event/SQL/validation/error/transaction reducer, direct handler substitution, whole execute/menu/GUI or later AS/reference/JDBC claim.'
                                  : profile === '--record-insert-lifecycle'
                                    ? 'Actual original XF200 real fields/primary table, DISPLAY fetch -> original COPY transition or original ADD initialization, edited values -> original BC/generated INSERT/AC/commit, ContinueAdd choice exit-or-repeat or real XF000 successor body/return99/error/commit-error, retained owner close -> actual XF000 caller/prefix/rollback. Constructor/presentation/declared input and child dispatch only, no copied insert/copy/validation/continuation/transaction reducer.'
                                    : profile === '--mixed-write-endings'
                                      ? 'Actual original XF310 header/detail/reference fields/read entry, current edit or declared BC new-row input, original checkErrorsToUpdate/generated UPDATE/INSERT/BU/AU/BC/AC/commit/catch/close and actual XF000 caller with pending/prefix. Shared phase scripts normal/error/cancel/live99; constructor/presentation/new-row data and Session child dispatch only, no business/validation/SQL/error reducer.'
                                      : profile === '--multi-selection'
                                        ? 'Actual JDBC/real original columns/full XF100 listing -> original checkbox processRow toggles/button enabled state -> original RETURN_ROWS/returnTo/repeat/EXIT/shared close commit -> actual XF000 caller/continuation/rollback. Typed Decimal/Long/DATE/NULL and empty-label inputs. Disabled empty-selection button is observed without invoking an unadmitted action. Only constructor/presentation/Session child construction and declared row-click actor, no copied aggregate/map/SQL/transaction reducer.'
                                        : profile === '--automatic-owner-endings'
                                          ? 'Five original owner actual read entries with real fields/columns/tables/bindings/generated SQL, BR normal/error/cancel/returned99, original automatic catches/rollback/close and actual XF000 caller with pending/prefix/tail/continuation. Only constructors/presentation/Session child construction supplied; healthy close explicitly invoked on same owner, no copied error/SQL/event/data reducer or direct error-handler substitution.'
                                          : profile === '--header-key-endings'
                                            ? 'Actual original XF300 full typed header/key fields, original KeyInputDialog.initComponents/request/attached OK-or-Cancel handlers, original fetchHeaderRecord admission/generated SQL/BR-AR/notfound/cancel/automatic exception rollback99, actual close and actual XF000 caller/pending-prefix/continuation/rollback. Constructor/presentation/Session child dispatch and typed input actor only; no copied key, SQL, event or error reducers.'
                                            : profile === '--numeric-programs'
                                              ? '176 unchanged numeric expression/storage/Map/function observations grouped by type family/path from original research source; research recorder/Map-constructor/CallBoundary/executeScript stand-ins replaced only by named actual public Map clone/clear, original XF000 child and original Driver.executeScript boundaries. Actual root/child/prefix/OBS commit/tail rollback, no copied operator/coercion reducer; nonfinite/negative-zero/numeric-key groups isolated.'
                                              : profile === '--numeric-contracts'
                                                ? 'Actual typed JDBC (including exact DECIMAL31,1)/real original column getters provide values to actual XF000 execute; identical captured scripts exercise live Map/clone/clear/putAll, expressions, actual XF000 child call/return and full pending/prefix rollback. Only constructor/UI and Session child construction seam; Web uses documented Long wire for host Long inputs; exact DECIMAL31,1 uses the actual public TableOperator in the identical root script, exposing native BigDecimal versus Web text rather than inventing an object-equivalent shim.'
                                                : profile === '--selection-null-menu'
                                                  ? 'Actual original XF000 caller with declared RETURN_TO=MENU -> real XF100 listing/columns/live00/10/99 -> NULL action/original close -> actual continuing caller/explicit rollback. Constructor/presentation/Session child construction only; MENU is a returned public value, not a claimed session menu activation.'
                                                  : profile === '--selection-null'
                                                    ? 'Actual original XF000 caller -> retained original XF100 full listing/real columns/shared BR initial00/10/99 -> actual NULL action/full map/original shared close commit -> caller continuation/rollback, explicit prefix/pending controls. Constructor/admission-map/Session child action seams only, no copied reducers.'
                                                    : profile === '--physical-columns'
                                                      ? 'Actual typed JDBC admission/getObject -> original TableOperator Relation/getValueOf -> original XF100 full list/read/column constructors or captured setter/initialize -> original processRow COLUMNS map/close. No child or copied column reducer/ColumnOperator override.'
                                                      : profile === '--header-owner-events'
                                                        ? 'Original XF300 header/detail generated SQL, scripts/reference/Hold/AS, tab-change lazy/cached body, actual HEADER child20 same-owner fetch/list/clear; actual XF310 header/detail BR/AR/BU/BC/BD/AS and generated mixed CRUD/header delete. Real XF000 child body, Session construction dispatch and returned-field new-row input seams only; no business method overrides or copied reducers.'
                                                        : profile === '--batch-date-export'
                                                          ? 'Actual XF110 selected-detail generated SQL/real columns and row objects, real BatchField DATE and original setBatchFieldValues/BC rule reading physical JDBC DATE, full original workbook/header/detail writers. Constructor/presentation/main selected IDs supplied, no copied date/SQL/cell reducer.'
                                                          : profile === '--operational-outcomes'
                                                            ? 'Actual installed Editor BackupFolder save/load-prefix from real saved-DOM and edited Web XML; actual original Session.commit/rollback over disk Derby in owned child JVM, abrupt halt and fresh reopen/write. No native whole-project manifest/restore/token or copied reducer.'
                                                            : profile === '--timer-outcomes'
                                                              ? 'Actual original XF000 execute/console setup, original attached Start/Stop/Exit listener bodies, original TimerTaskScript/runNow and exception/close handlers. Research immediate due transport drives original bodies on one owned java.util.Timer worker; original future target/rearm recorded, no native Web generation/replay equality.'
                                                              : profile === '--external-outcomes'
                                                                ? 'Actual original DialogLogin/password/JDBC, Session file/chooser/program/HTTP and original XF000 failure/cancel caller; real offline Node children only. Constructor/chooser input/Desktop peer presentation seams, no OS/network outside loopback, no copied reducers.'
                                                                : profile === '--editor-outcomes'
                                                                  ? 'No Driver child. Actual installed Editor1.3.36 save/checker/native-load parser+format+system-node prefix on both Driver classpaths. Not execution of pinned Editor or native UI edits/history/scan/full activation.'
                                                                  : profile === '--record-delete'
                                                                    ? 'Actual original XF200 fetch/BD/ref/Delete/AD SQL and original exception handler. Presentation yes-index only; no original main/caller admission, real confirmation/decline, OSclose or tab reentry claim.'
                                                                    : profile === '--batch-dispatch'
                                                                      ? 'Actual original XF110_SubList read/write/successor/error paths and XF000 child handlers, no copied error reducer. Injected IOException before second successor body; pending or earlier explicit caller checkpoint. Not an actual JVM external transport, GUI/main execute or full caller lifecycle.'
                                                                      : profile ===
                                                                          '--owner-outcomes'
                                                                        ? 'Actual original XF000 execute and unmodified exception handlers; child construction/dispatch seam invokes actual XF000 child. Screen handler entries use real Nashorn/Derby failures but do not certify upstream read/write catch/admission. No copied rollback/close reducer.'
                                                                        : profile ===
                                                                            '--prompt-calls'
                                                                          ? 'Actual original XF200 prompt component action and parent field getters, with injected child reply and parent fields. No original complete child dispatch/admission/events. Native research returnTo records intent only, not actual window lifecycle. No copied prompt reducer.'
                                                                          : profile ===
                                                                              '--interactive'
                                                                            ? 'No child dispatch or business data. Actual Option/Input public methods, request bodies and original Enter/OK/Close handlers; real Swing models/components. No copied dialog reducer. Session cached nonvisible Input reuse/clear executes; Option factory real constructor HeadlessException remains a boundary.'
                                                                            : profile ===
                                                                                '--sql-connections'
                                                                              ? 'No child dispatch. Actual Driver Session connection setup and TableOperator routing plus original distribution Editor DialogSQL execute button; real Derby cancel-request/locks/defaults. No copied SQL or connection reducer. Editor remains distribution1.3.36 on both Driver classpaths.'
                                                                              : profile ===
                                                                                  '--session-scalars'
                                                                                ? 'No child dispatch. Original Session getters through actual Nashorn session binding; actual XFUtility formatter. Input metadata, storage DDL, seeds and corruptions are immutable; no copied getter logic.'
                                                                                : profile ===
                                                                                    '--api-core'
                                                                                  ? 'Actual original core selector operations/rules from committed input XML, plus field controls, dynamic script/variant API and clear. Native cancel uses real empty-message cancel method at the caller boundary instead of presenting the Web waiting form. No GUI admission or whole-child-flow equivalence.'
                                                                                  : profile ===
                                                                                      '--record-call'
                                                                                    ? 'Actual XF200 numbered CALL method and conditional same-owner fetch; actual XF000 child changes row and commits/returns through injected Session dispatch. Menu/GUI admission is not executed.'
                                                                                    : profile ===
                                                                                        '--system-variants'
                                                                                      ? 'No child dispatch. Actual XF000 caller/Session independent variants and retained native Evaluator stale-save. Ordinary pending business rows stage the core selector post-operation state; earlier events/API counts are not this S14 projection.'
                                                                                      : profile ===
                                                                                          '--read-events'
                                                                                        ? 'No child execution. Actual XF100/XF110 main listing and selected XF110 sublist fetch/reference methods. Entry activation, used reference and empty filters initialized explicitly; no copied event loop, SQL or selection answer.'
                                                                                        : profile ===
                                                                                            '--workbook-owners'
                                                                                          ? 'No child execution. Actual XF110 sublist selected-row fetch/columns/workbook or XF200 generated key SELECT/fields/workbook. Selected main-list IDs and initial record key are explicit injections.'
                                                                                          : profile ===
                                                                                              '--output-fields'
                                                                                            ? 'No child execution. Actual field constructor/JDBC hydration/formatter and original PDF generation. Resource modal/Session-font-initialization limits are explicit, not native GUI comparisons.'
                                                                                            : profile ===
                                                                                                '--record'
                                                                                              ? 'No child execution; actual full-field XF200 generated primary/reference SQL and read/check/update loop, not modal/full execute.'
                                                                                              : profile ===
                                                                                                  '--batch'
                                                                                                ? 'Actual XF000 child execute/close through injected Session dispatch from original batch successor loop. Main Session menu/GUI dispatch is not claimed.'
                                                                                                : profile ===
                                                                                                    '--fonts'
                                                                                                  ? 'No child execution. Actual XF290 PDF generation with explicit test font/style inputs; no field fetch/events/transaction-close claim.'
                                                                                                  : profile ===
                                                                                                      '--groups'
                                                                                                    ? 'No child execution. Actual fresh Derby hydration, XF110 detail column, RowNumber sorting and group-key break methods only; batch table is an unexecuted nonnull marker.'
                                                                                                    : profile ===
                                                                                                        '--outputs'
                                                                                                      ? 'No child execution. Actual XF290 private PDF generator/keyword and XF100 full workbook writer called directly. Per-case renderer/column injection boundaries are explicit; artifact bytes are not normalized.'
                                                                                                      : profile ===
                                                                                                          '--owners'
                                                                                                        ? 'No child execution. Owner methods and XF200 phase/action methods called directly; numbering uses separate actual Session/JDBC owners, with an explicitly controlled after-SELECT scheduling barrier for one case.'
                                                                                                        : profile ===
                                                                                                            '--core'
                                                                                                          ? 'No child execution in --core. XF000 methods execute authored scripts directly; evaluator caller is an XFScriptable proxy. PromptSession and the other default-profile adapters are not executed.'
                                                                                                          : 'PromptSession.executeFunction supplies fixed child maps and selected DB effects; method-specific scope is retained in each result.',
          database:
            'Fresh temporary Derby; authored tables and rows; no original application DB opened. Two real JDBC connections provide caller transactions and independent writes; explicit caller rollback is separately recorded.',
          display:
            profile === '--batch-update-endings'
              ? 'Headless true; named presentation actor submits original UPDATE at the point of the SubList display and acknowledges original notifications. No attended dialog/focus/OS close.'
              : profile === '--removal-endings'
                ? 'Headless true; JDK notifications acknowledged and named removal confirmation option0 supplied. Original removal/check/caller methods are unchanged.'
                : profile === '--check-summary-endings'
                  ? 'Headless true, JDK notification acknowledgment and explicit same-owner close if CHECK retains the owner; not a real GUI or Session menu activation.'
                  : profile === '--jdbc-write-endings'
                    ? 'Headless true, Java notification-only acknowledgment. Actual generated write count/rollback/close, not attended warning presentation.'
                    : profile === '--twenty-tab-rows'
                      ? 'Headless true; original attached Swing change listener, actual table selection and original processRow/RETURN_ROWS. No attended mouse, keyboard, focus or session admission.'
                      : profile === '--detail-reference-endings'
                        ? 'Headless true with JDK notification acknowledgment; actual original detail read/reference paths, not full graphical admission or tab/window interaction.'
                        : profile === '--write-summary-endings'
                          ? 'Headless true with JDK notification acknowledgment. Actual original write-time after-summary validation and generated mutations, not read-entry AS, GUI confirmation, full execute or menu admission.'
                          : profile === '--single-selection-actions'
                            ? 'Headless true. Selected original JTable row and original row/button/link methods. JDK notification-only acknowledgment; no attended pointer/key/focus or actual Session menu activation.'
                            : profile === '--jdbc-read-endings'
                              ? 'Headless true, JDK notification-only acknowledgment. JDBC errors are raised by real generated read queries, not injected error handlers. No actual menu/window admission or connection recovery claimed.'
                              : profile === '--reference-phase-endings'
                                ? 'Headless true, JDK notification-only acknowledgment. Actual reference/post-reference and entry AS read bodies with a declared one-detail-row input; no attended dialog/window or full execute/menu admission.'
                                : profile === '--later-owner-endings'
                                  ? 'Headless true. JDK notification acknowledgment only; actual original primary-read AR(BR())/normal-error-cancel-live99/automatic close/caller bodies. Constructor/presentation fields and healthy same-owner close explicit, no full execute/menu/window/focus/modal admission or copied business methods.'
                                  : profile === '--record-insert-lifecycle'
                                    ? 'Headless true. Named JDK option actor chooses ContinueAdd1 then0 or immediate0; notification-only acknowledgment for successor errors. Actual original COPY/init/field/setter/INSERT/BC-AC/choice handling/child/close bodies. Not attended GUI choice/focus/keyboard/window/full menu admission.'
                                    : profile === '--mixed-write-endings'
                                      ? 'Headless true, notification-only JDK adapter for automatic write catches. Real original field/column/table/row and validation/write/catch bodies. Declared edited/new-row data actor, not AddRowList factory/GUI/mouse/focus/confirmation or full menu/execute admission.'
                                      : profile === '--multi-selection'
                                        ? 'Headless true. Real columns/header checkbox renderer/table/row constructors and original row/button action bodies; research actor selects table index and invokes original processRow. No mouse/keyboard/focus/window admission or GUI checkbox click claim. Original disabled RETURN_ROWS not invoked; Web API offer/step/replay validation is a stronger separate boundary.'
                                        : profile === '--automatic-owner-endings'
                                          ? 'Headless true, notification-only JDK acknowledgment for original automatic catches, no choices/GUI/window/focus or full execute/menu admission. Original owner business/SQL/event/error/close bodies unchanged; only constructor/presentation state and same-owner child dispatch seam.'
                                          : profile === '--header-key-endings'
                                            ? 'Headless true. Key dialog constructor/window/root/content/layout placement presentation supplied; actual field constructors, initComponents, requestKeyValues and attached OK/Cancel handlers run. setVisible actor assigns declared2026/A through real setters and invokes real button listeners. Notification-only JDK acknowledgment for actual notfound/error catches, not attended GUI/focus/keyboard/OS-close or full menu/execute admission.'
                                            : profile === '--numeric-programs'
                                              ? 'Headless true. Notification-only acknowledgment permits original XF000.executeScript debug-binding notice before its actual eval; not GUI dismissal, choices or business handler replacement. Same actual original XF000 and dynamic script bodies; constructor/Session child construction only. No historical numeric key dialog finalization or prototype VM claimed shipped.'
                                              : profile === '--numeric-contracts'
                                                ? 'Headless true, no GUI used or simulated. Actual original XF000 bodies and typed/column inputs. Constructor/field presentation only; not actual Session/menu/window admission or numeric key dialog endings.'
                                                : profile === '--selection-null-menu' ||
                                                    profile === '--selection-null'
                                                  ? 'Headless true. ClosingList presentation-only cursor/visibility/messages; real columns/header renderer/row objects and original action/close. Direct NULL action, no desktop button/keyboard/focus/full execute/menu admission or GUI choice claim.'
                                                  : profile === '--physical-columns'
                                                    ? 'Headless true. Constructor/component/activation fields supplied; ClosingList replaces cursor/visibility/message presentation only. Real columns/header renderer/row models, generated SQL, scripts/read/selected map/close. No original menu/full execute admission, GUI/OS choice or business/exception handler override.'
                                                    : profile === '--header-owner-events'
                                                      ? 'Headless true. Constructor/presentation/reference-use flags supplied; original fields/columns/tables/row models/renderers/cell editor. Preferred-size/cursor/visibility/messages presentation only. Named JDK option0/message acknowledgment, actual approval stacks recorded; not GUI approval/focus/chooser or full menu/execute/AddRowList factory admission. Original handlers/validation/SQL/close unchanged.'
                                                      : profile === '--batch-date-export'
                                                        ? 'Headless true. Original field constructors/date widgets/header renderer/editor and workbook writer run; NativeBatchList replaces cursor/visibility only, no business handlers or presentation acknowledgment. No desktop/full main-list filter or GUI OUTPUT admission/close claim.'
                                                        : profile === '--operational-outcomes'
                                                          ? 'Headless true, constructor/window only, actual explicit option0/1 and notification acknowledgment via JDK presentation agent. Native load stops at actual layout-window constructor. Actual installed Editor1.3.36 on both Driver classpaths, not pinned Editor. No GUI dismissal or full activation.'
                                                          : profile === '--timer-outcomes'
                                                            ? 'Headless true. Constructor/root-pane/components/cursor/visibility supplied, native modal visibility actor invokes actual listeners. Notification-only JDK acknowledgment. Immediate due transport only: not real original wall-clock waiting, OS window/focus or copied schedule/stop/error reducer.'
                                                            : profile === '--external-outcomes'
                                                              ? 'Headless true. Constructor/login widgets initialized, real JFileChooser models with scripted approve/cancel and real Desktop methods with injected non-OS peer. Notification-only JDK acknowledgment. Native identity tokens/revocation and D5 grants are not manufactured; original files/network limited to owned temporary directory and offline loopback.'
                                                              : profile === '--editor-outcomes'
                                                                ? 'Headless true. Actual Editor methods, Unsafe constructor/component initialization. Opt-in generic JDK option responder only, actual choices/options/stack retained. Message dialogs unchanged: actual HeadlessException marks parser-to-layout boundary, never full native load/activation or post-message continuation.'
                                                                : profile === '--record-delete'
                                                                  ? 'Headless true. Opt-in generic JDK message acknowledgment plus scripted JOptionPane showOptionDialog option0, actual offered options/calling stack recorded; full source/JAR/hash/argv retained. No Driver/business code transformed or copied. This is simulated yes input, not original GUI confirmation/dismissal/focus/cancel.'
                                                                  : [
                                                                        '--owner-outcomes',
                                                                        '--batch-dispatch',
                                                                      ].includes(profile ?? '')
                                                                    ? 'Headless true. Research javaagent acknowledges only the terminal void JOptionPane message-notification overload; full source/JAR bytes/hash/argv retained. No Driver class, confirmation/option dialog or business handler transformed. Native original exception handlers run unchanged; notification stack/count recorded. This is not real GUI dismissal/focus evidence.'
                                                                    : profile === '--prompt-calls'
                                                                      ? 'Headless true. Unsafe initializes constructor/window/field dependencies. Original prompt component and attached button action execute; Session child answer and returnTo intent are explicit research seams, not actual native windows or closure. Physical DB NULL is not the explicit reply-map NULL input.'
                                                                      : profile === '--interactive'
                                                                        ? 'Headless true. Unsafe bypasses only dialog constructors, title/location/pack/window visibility and screen/font presentation initialization. Visibility interceptor observes actual offered models then programmatically edits real components and invokes attached original handlers. Not authorized desktop/focus/OS close/chooser/calendar execution; constructor/visible reentry remains separately unverified.'
                                                                        : profile ===
                                                                            '--sql-connections'
                                                                          ? 'Headless true. Original Session setupConnectionToDatabase(false) opens real temporary main/readonly Derby connections; original Editor SQL handler runs with injected constructor/frame connection list/cursor only. External Statement.cancel is attempted during confirmed active engine work; unsupported cancel and actual continued completion remain explicit, not an original GUI cancel button. Commit SQLException reaches original inline modal HeadlessException, with no invented recovery continuation. Web preview/revision/attachment retirement are separate mechanisms.'
                                                                          : profile ===
                                                                              '--session-scalars'
                                                                            ? 'Headless true. Constructor/login bypassed; real Session metadata/settings/connections/empty offDateList initialized. Explicit text storage for NUMERIC/DATE lookup values admits corrupt-reader cases, not native DDL/write-admission parity. Distribution public Session.formatDate is called when reflected; absent pinned member remains non-comparison; valid formats also use actual XFUtility. Inline modal boundaries never prove post-dialog return.'
                                                                            : profile ===
                                                                                '--api-core'
                                                                              ? 'Headless true. Real Operator/Evaluator/field/session and dynamic methods execute; input XML defines generic tables/scripts/seeds/cases. Same var session=instance.getSession binding bridge. CoreFunction constructor/login/log/exception presentation injected; dynamic empty cancellation only removes message presentation, does not invent unwinding.'
                                                                              : profile ===
                                                                                  '--record-call'
                                                                                ? 'Headless true. XF200 real field constructors, generated primary/reference SQL, selector/bindings and conditional CALL reread execute; same owner/engine/bindings/field identity retained. Initial EDIT fetch+entry-BU initialized explicitly, never an extra BU injected after CALL. Constructor/login/menu dispatch/title/cursor/messages are explicit boundaries.'
                                                                                : profile ===
                                                                                    '--system-variants'
                                                                                  ? 'Headless true. Original Session getters/setter, auto-commit JDBC and actual XF000 execute/close/commit/rollback/cancel/failure plus retained Evaluator counter execute. Constructors/login/log/error-dialog presentation injected in XF000 only; Session inline modal paths retain actual HeadlessException boundaries, not fabricated post-dialog defaults.'
                                                                                  : profile ===
                                                                                      '--read-events'
                                                                                    ? 'Headless true. Real primary/reference SQL, column constructors/JDBC hydration, native script selection/evaluation/Hold and row objects execute. Constructors/login/activation/listing call, cursor/messages and header/editor presentation initialized/injected. No GUI filter predicate, close, AS or mutations.'
                                                                                    : profile ===
                                                                                        '--workbook-owners'
                                                                                      ? 'Headless true. Native field/column constructors, hydration, external formats and workbook methods execute. Swing/login/initial mode/key/selected-list ID set, temp allocation and header/editor presentation injected. No main-list filter parser, GUI OUTPUT launch or full execute/close equivalence.'
                                                                                      : profile ===
                                                                                          '--output-fields'
                                                                                        ? 'Headless true; original XF290 fields/formatting and PDF output run, without display overrides. Explicit BODY/JP loaded font-map inputs, temp/image folder and constructors/login bypassed. Inline image failure modal remains HeadlessException/partial output; registered missing-font load is an explicit initialization-boundary observation, not fabricated fallback completion.'
                                                                                        : profile ===
                                                                                            '--record'
                                                                                          ? 'Headless true; XF200 constructors/login/initial parameter selection and UI title/visibility/message routing injected. Real fields, SQL generators, references, key checks, scripts and update/close execute. No primary/reference SQL or key-validation answer override.'
                                                                                          : profile ===
                                                                                              '--batch'
                                                                                            ? 'Headless true; original batch selected-row fetch, validation, CHECK/write loop, table SQL, AU/AC scripts and real XF000 children execute. Constructors/login/main-list selection/visibility/presentation injected. Outer modal exception routing removes only UI; inline HeadlessException is retained explicitly, not treated as original exception wording.'
                                                                                            : profile ===
                                                                                                '--fonts'
                                                                                              ? 'Headless true. Constructors/login bypassed; actual XF290 phrase/font/style/PDF methods execute. BODY resolves to Helvetica/Cp1252; JP to explicitly passed existing test-only Noto subset/Identity-H. Input font and OFL are byte-hashed before/after. No font install or desktop.'
                                                                                              : profile ===
                                                                                                  '--groups'
                                                                                                ? 'Headless true; constructors/login/column metadata bypassed; actual native hydration/sort/key-boundary methods execute. Unexpected hydration errors throw instead of entering a window.'
                                                                                                : profile ===
                                                                                                    '--outputs'
                                                                                                  ? 'Headless true. Unsafe bypasses Swing constructors/login; PDF external display strings, Helvetica resolution and isolated retained temp-file allocation injected. Real XF290_Phrase, PDF keyword/graphics/image/barcode generation run. XF100 real Derby hydration/column formatters/cell objects and workbook writer run; header labels/bounds and column metadata fields injected. No browseFile or external program permitted.'
                                                                                                  : profile ===
                                                                                                      '--owners'
                                                                                                    ? 'Headless true. Native owner close/checkpoint/cancel(empty) methods execute, with visibility/message routing/function-log publication replaced. XF200 phase methods use actual script selectors/evaluation; SQL/key validation and absent field components are explicit injections; XF300 detail listing/AR-AS methods use empty column/filter components and an injected presentation clear. Error-close is an explicit rollback then terminal call, not native modal exception presentation. Numbering missing-ID attempts a modal message, caught by the original method in headless mode.'
                                                                                                    : profile ===
                                                                                                        '--core'
                                                                                                      ? 'Headless true. Swing constructors/login/native windows bypassed. CoreFunction visibility and exception-modal handlers injected; handler rollback/error-close sequence retained, not a direct observation of native modal exception handlers. CoreSession replaces function-close log publication; exact publication text is retained in subprocess stdout, and only XFUtility two-space line-end clock suffixes are normalized to <clock> in comparison projections.'
                                                                                                      : 'Swing constructors/login/native windows bypassed; real components with recording or no-op display adapters. Per-case scope describes further injection.',
        },
        exactCommand: JSON.stringify([
          process.execPath,
          ...process.execArgv,
          ...process.argv.slice(1),
        ]),
        commandFormat: 'argv-json',
        evidence: [
          'tools/reference-probe/DriverProbe.java:23',
          'tools/verify-driver-reference.ts:9',
        ],
      },
      jarHashes,
      sourceHashes,
      encodings,
      originalFilesUnchanged: true,
      comparedBehaviorEqual: same,
      differences,
      binary,
      pinned,
      limitations: [
        'Swing constructor and login bypassed',
        'No original application DB opened',
        profile === '--record'
          ? 'Bounded full-field XF200 read/re-read/reference/check/update paths only; no missing-primary/modal/delete/full execute-admission or other owner completion claim.'
          : profile === '--batch'
            ? 'Bounded original XF110_SubList batch branch on synthetic XML/DBs, not full screen admission/reentry/cancel. Original methods and same business scripts produce sums, writes and successor outcomes; no copied reducer/loop oracle. Headless modal refusal remains visible.'
            : profile === '--fonts'
              ? 'Bounded three-glyph Japanese and five Latin style PDF generator captures only; no general font distribution/metrics/all glyphs/XF390/layout/fetch/execute lifecycle claim. Raw files are not normalized.'
              : profile === '--groups'
                ? 'XF110 key hydration/sorting/boundaries only. Batch writes, aggregation, successor failure, events and transaction outcomes remain open; raw values/types retained without numeric JSON rounding.'
                : profile === '--outputs'
                  ? 'Renderer/export-method captures only; no original application, GUI, field-binding fetch/validation/events/transaction close or full OUTPUT admission. Raw PDF/XLSX hashes/paths can differ from creation metadata; inspect bytes independently before semantic comparisons. No image failures or Japanese PDF font are claimed.'
                  : profile === '--owners'
                    ? 'Screen close/checkpoint methods, dedicated XF200 phase/action methods, XF300 detail/reference/AR-AS listing and controlled numbering concurrency/reset only; no full GUI execute, other owner event loops, grouping or output comparison. Injected SQL/key validation/no fields prevent claims about XF200 value/validation equivalence.'
                    : profile === '--core'
                      ? 'Dedicated Evaluator/reference, XF000 script/close and numbering methods only; no complete screen GUI, report/output, other screen-owner lifecycle or original application is compared. Exception dialogs are replaced explicitly in CoreFunction.'
                      : 'Authored evaluator, numbering and selected XF200 field components; full screen lifecycle, refer, output and concurrency are not compared',
      ],
    },
    null,
    2,
  ) + '\n',
);
console.log(
  JSON.stringify({
    output,
    work,
    binaryVersion: binary.version,
    sourceVersion: pinned.version,
    comparedBehaviorEqual: same,
  }),
);

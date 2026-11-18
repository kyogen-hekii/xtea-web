import { resolve, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { referenceProbeOptions } from '../../../tools/reference-probe-options';

test('reference default preserves the tabs caller and never resolves Java through PATH', () => {
  const lab = resolve('fixture-lab');
  expect(referenceProbeOptions([], lab)).toEqual({
    javaHome: join(lab, 'runtime'),
    profile: undefined,
    explicitJava: false,
  });
  expect(referenceProbeOptions(['--outcomes'], lab).profile).toBe('--outcomes');
  expect(referenceProbeOptions(['--owners'], lab).profile).toBe('--owners');
  expect(referenceProbeOptions(['--outputs'], lab).profile).toBe('--outputs');
  expect(referenceProbeOptions(['--groups'], lab).profile).toBe('--groups');
  expect(referenceProbeOptions(['--fonts'], lab).profile).toBe('--fonts');
  expect(referenceProbeOptions(['--batch'], lab).profile).toBe('--batch');
  expect(referenceProbeOptions(['--record'], lab).profile).toBe('--record');
  expect(referenceProbeOptions(['--output-fields'], lab).profile).toBe('--output-fields');
  expect(referenceProbeOptions(['--workbook-owners'], lab).profile).toBe('--workbook-owners');
  expect(referenceProbeOptions(['--read-events'], lab).profile).toBe('--read-events');
  expect(referenceProbeOptions(['--system-variants'], lab).profile).toBe('--system-variants');
  expect(referenceProbeOptions(['--record-call'], lab).profile).toBe('--record-call');
  expect(referenceProbeOptions(['--api-core'], lab).profile).toBe('--api-core');
  expect(referenceProbeOptions(['--session-scalars'], lab).profile).toBe('--session-scalars');
  expect(referenceProbeOptions(['--sql-connections'], lab).profile).toBe('--sql-connections');
  expect(referenceProbeOptions(['--interactive'], lab).profile).toBe('--interactive');
  expect(referenceProbeOptions(['--prompt-calls'], lab).profile).toBe('--prompt-calls');
  expect(referenceProbeOptions(['--owner-outcomes'], lab).profile).toBe('--owner-outcomes');
  expect(referenceProbeOptions(['--batch-dispatch'], lab).profile).toBe('--batch-dispatch');
  expect(referenceProbeOptions(['--record-delete'], lab).profile).toBe('--record-delete');
  expect(referenceProbeOptions(['--editor-outcomes'], lab).profile).toBe('--editor-outcomes');
  expect(referenceProbeOptions(['--external-outcomes'], lab).profile).toBe('--external-outcomes');
  expect(referenceProbeOptions(['--timer-outcomes'], lab).profile).toBe('--timer-outcomes');
  expect(referenceProbeOptions(['--batch-date-export'], lab).profile).toBe('--batch-date-export');
  expect(referenceProbeOptions(['--physical-columns'], lab).profile).toBe('--physical-columns');
  expect(referenceProbeOptions(['--selection-null'], lab).profile).toBe('--selection-null');
  expect(referenceProbeOptions(['--numeric-contracts'], lab).profile).toBe('--numeric-contracts');
  expect(referenceProbeOptions(['--numeric-programs'], lab).profile).toBe('--numeric-programs');
  expect(referenceProbeOptions(['--header-key-endings'], lab).profile).toBe('--header-key-endings');
  expect(referenceProbeOptions(['--automatic-owner-endings'], lab).profile).toBe(
    '--automatic-owner-endings',
  );
  expect(referenceProbeOptions(['--multi-selection'], lab).profile).toBe('--multi-selection');
  expect(referenceProbeOptions(['--record-insert-lifecycle'], lab).profile).toBe(
    '--record-insert-lifecycle',
  );
  expect(referenceProbeOptions(['--selection-null-menu'], lab).profile).toBe(
    '--selection-null-menu',
  );
  expect(referenceProbeOptions(['--batch-update-endings'], lab).profile).toBe(
    '--batch-update-endings',
  );
  expect(referenceProbeOptions(['--removal-endings'], lab).profile).toBe('--removal-endings');
  expect(referenceProbeOptions(['--check-summary-endings'], lab).profile).toBe(
    '--check-summary-endings',
  );
  expect(referenceProbeOptions(['--jdbc-write-endings'], lab).profile).toBe('--jdbc-write-endings');
  expect(referenceProbeOptions(['--twenty-tab-rows'], lab).profile).toBe('--twenty-tab-rows');
  expect(referenceProbeOptions(['--detail-reference-endings'], lab).profile).toBe(
    '--detail-reference-endings',
  );
  expect(referenceProbeOptions(['--write-summary-endings'], lab).profile).toBe(
    '--write-summary-endings',
  );
  expect(referenceProbeOptions(['--single-selection-actions'], lab).profile).toBe(
    '--single-selection-actions',
  );
  expect(referenceProbeOptions(['--jdbc-read-endings'], lab).profile).toBe('--jdbc-read-endings');
  expect(referenceProbeOptions(['--reference-phase-endings'], lab).profile).toBe(
    '--reference-phase-endings',
  );
  expect(referenceProbeOptions(['--later-owner-endings'], lab).profile).toBe(
    '--later-owner-endings',
  );
  expect(referenceProbeOptions(['--mixed-write-endings'], lab).profile).toBe(
    '--mixed-write-endings',
  );
  expect(referenceProbeOptions(['--header-owner-events'], lab).profile).toBe(
    '--header-owner-events',
  );
  expect(referenceProbeOptions(['--operational-outcomes'], lab).profile).toBe(
    '--operational-outcomes',
  );
});

test('reference core accepts an explicit absolute JDK with spaces without mutating environment', () => {
  const before = { path: process.env.PATH, java: process.env.JAVA_HOME };
  const javaHome = resolve('dedicated tools', 'jdk8');
  expect(referenceProbeOptions(['--core', '--java-home=' + javaHome], resolve('lab'))).toEqual({
    javaHome,
    profile: '--core',
    explicitJava: true,
  });
  expect({ path: process.env.PATH, java: process.env.JAVA_HOME }).toEqual(before);
});

test('reference diagnostic clock filter preserves SQL numeric parentheses and normalizes only line-end timestamps', () => {
  const source = readFileSync('tools/reference-probe/DriverProbe.java', 'utf8');
  const literal = /operations\.replaceAll\(("(?:[^"\\]|\\.)*"),"\(<clock>\)"\)/.exec(source)?.[1];
  expect(literal).toBeDefined();
  // This admitted Java Pattern uses the same literal/character-class grammar in JS.
  // Normal tests validate the research transformation without requiring a JVM.
  const pattern = new RegExp(JSON.parse(literal!).replace(/^\(\?m\)/, ''), 'gm');
  const observed =
    '> INSERT INTO T (ID) VALUES (1)  (13:34:56.123)\n> INSERT INTO T (ID) VALUES (2)  (13:34:56.234)\n> value (02:03:04.005) inside text  (13:34:56.345)\n> not a suffix (02:03:04.005)\n> Local-commit succeeded.  (13:34:56.456)\n'.replace(
      pattern,
      '(<clock>)',
    );
  expect(observed).toBe(
    '> INSERT INTO T (ID) VALUES (1)  (<clock>)\n> INSERT INTO T (ID) VALUES (2)  (<clock>)\n> value (02:03:04.005) inside text  (<clock>)\n> not a suffix (02:03:04.005)\n> Local-commit succeeded.  (<clock>)\n',
  );
});

test.each([
  ['--core', '--outcomes'],
  ['--core', '--core'],
  ['--owners', '--owners'],
  ['--owners', '--core'],
  ['--outputs', '--outputs'],
  ['--outputs', '--owners'],
  ['--groups', '--outputs'],
  ['--fonts', '--groups'],
  ['--batch', '--core'],
  ['--record', '--owners'],
  ['--output-fields', '--outputs'],
  ['--workbook-owners', '--fonts'],
  ['--read-events', '--workbook-owners'],
  ['--system-variants', '--read-events'],
  ['--record-call', '--system-variants'],
  ['--api-core', '--record-call'],
  ['--session-scalars', '--api-core'],
  ['--sql-connections', '--session-scalars'],
  ['--interactive', '--sql-connections'],
  ['--prompt-calls', '--interactive'],
  ['--owner-outcomes', '--prompt-calls'],
  ['--batch-dispatch', '--owner-outcomes'],
  ['--record-delete', '--batch-dispatch'],
  ['--editor-outcomes', '--record-delete'],
  ['--external-outcomes', '--editor-outcomes'],
  ['--timer-outcomes', '--external-outcomes'],
  ['--operational-outcomes', '--timer-outcomes'],
  ['--batch-date-export', '--operational-outcomes'],
  ['--header-owner-events', '--batch-date-export'],
  ['--physical-columns', '--header-owner-events'],
  ['--selection-null', '--physical-columns'],
  ['--numeric-contracts', '--selection-null'],
  ['--numeric-programs', '--numeric-contracts'],
  ['--header-key-endings', '--numeric-programs'],
  ['--automatic-owner-endings', '--header-key-endings'],
  ['--multi-selection', '--automatic-owner-endings'],
  ['--mixed-write-endings', '--multi-selection'],
  ['--record-insert-lifecycle', '--mixed-write-endings'],
  ['--later-owner-endings', '--record-insert-lifecycle'],
  ['--reference-phase-endings', '--later-owner-endings'],
  ['--jdbc-read-endings', '--reference-phase-endings'],
  ['--single-selection-actions', '--jdbc-read-endings'],
  ['--write-summary-endings', '--single-selection-actions'],
  ['--detail-reference-endings', '--write-summary-endings'],
  ['--twenty-tab-rows', '--detail-reference-endings'],
  ['--jdbc-write-endings', '--twenty-tab-rows'],
  ['--check-summary-endings', '--jdbc-write-endings'],
  ['--removal-endings', '--check-summary-endings'],
  ['--batch-update-endings', '--removal-endings'],
  ['--selection-null-menu', '--selection-null'],
  ['--java-home=relative'],
  ['--java-home='],
  ['--java-home=' + resolve('jdk8'), '--java-home=' + resolve('other')],
  ['--unknown'],
])('reference options reject ambiguous or unsafe invocation %j', (...options) => {
  expect(() => referenceProbeOptions(options, resolve('lab'))).toThrow();
});

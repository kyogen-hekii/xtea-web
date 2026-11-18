import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import native from '../../../docs/inventory/driver-numeric-programs-1118-reference.json';
import { pointer, sha256 } from '../../../tools/o09-comparison';
function source(path: string) {
  const asset = native.o09Provenance.inputSnapshots.find((a) => a.path === path)!;
  expect(asset, path).toBeDefined();
  const bytes = readFileSync(asset.snapshot);
  expect(sha256(bytes)).toBe(asset.sha256);
  return bytes.toString('utf8');
}
const config = JSON.parse(source('tests/fixtures/o09-numeric-programs-input.json')) as {
  groups: {
    id: string;
    program: string;
    family: string;
    keys: string[];
    legacy: string;
    links: { pointer: string; key: string; javaClass: string; javaText: string }[];
    segments: string[];
  }[];
};
test('W12 grouped input preserves all176 exact expression identities and source programs independently', () => {
  const expected = [
      ...Array.from(
        { length: 97 },
        (_, i) => `docs/inventory/number-provenance-reference.json:/native/cases/${13 + i}`,
      ),
      ...Array.from(
        { length: 79 },
        (_, i) => `docs/inventory/number-shadow-oracle.json:/native/cases/${i}`,
      ),
    ],
    actual = config.groups.flatMap((g) => g.links.map((link) => g.legacy + ':' + link.pointer));
  expect(actual).toHaveLength(176);
  expect(new Set(actual).size).toBe(176);
  expect([...actual].sort()).toEqual([...expected].sort());
  const java = source('tools/reference-probe/NumberProvenanceProbe.java'),
    section = java.slice(
      java.indexOf('  private static String script()'),
      java.indexOf('  private Map<String,Object> databaseValues'),
    );
  const expectedProgram = [...section.matchAll(/^\s*"((?:[^"\\]|\\.)*)"[,)]?/gm)]
    .map((m) => JSON.parse('"' + m[1] + '"'))
    .filter((s) => !s.startsWith('var HashMap=Java.type') && !s.startsWith('function cap('))
    .join('\n');
  const shadow = ['cases', 'variant', 'extended', 'later'].map((name) =>
    source('tools/reference-probe/number-shadow-' + name + '.es5').replaceAll(
      "new (Java.type('java.util.HashMap'))()",
      'new HashMap()',
    ),
  );
  for (const group of config.groups) {
    expect(group.segments).toEqual(group.program === 'provenance' ? [expectedProgram] : shadow);
    const old = JSON.parse(readFileSync(group.legacy, 'utf8'));
    expect(group.keys).toEqual(group.links.map((link) => link.key));
    for (const link of group.links) {
      const original = pointer(old, link.pointer) as {
        family: string;
        id: string;
        javaClass: string;
        javaText: string;
      };
      expect(link.key).toBe(
        (group.program === 'provenance' ? original.family : 'shadow') + '/' + original.id,
      );
      expect(link.javaClass).toBe(original.javaClass);
      expect(link.javaText).toBe(original.javaText);
    }
    const captured = native.binary.numericPrograms.filter((c) => c.case === group.id);
    expect(captured).toHaveLength(1);
    const c = captured[0]!,
      observations = JSON.parse(c.observation);
    expect(c.observations.map((row) => row.ID)).toEqual([...group.keys].sort());
    for (const phase of ['before', 'child', 'after'])
      expect(observations[phase].map((v: { key: string }) => v.key)).toEqual(group.keys);
    expect(c.rootScript).toContain(group.segments[0]);
    // DriverProbe quotes controls as unicode escapes, not JSON.stringify's short escapes.
    // Compare decoded arguments, preserving every script byte and actual segment order.
    const dynamicArguments = [
      ...c.rootScript.matchAll(/instance\.executeScript\(("(?:[^"\\]|\\.)*")\)/g),
    ].map((match) => JSON.parse(match[1]!));
    expect(dynamicArguments).toEqual(group.segments.slice(1));
    expect(c.rootScript).not.toContain('Java.type');
    expect(c.calls).toBe(group.program === 'provenance' ? 13 : 1);
  }
});

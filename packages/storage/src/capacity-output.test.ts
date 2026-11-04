import { expect, test } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserveCapacityOutput } from '../../../tools/capacity-output';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-capacity-output-'));
  const anchor = join(root, '.scratch', 'o07-capacity');
  mkdirSync(anchor, { recursive: true });
  return { root, anchor };
}
test('capacity output refuses an existing project DB or scratch JSON without changing a byte', () => {
  const { root, anchor } = fixture();
  const project = join(root, 'projects', 'owned');
  mkdirSync(project, { recursive: true });
  const db = join(project, 'data.sqlite3'),
    json = join(anchor, 'prior.json');
  const bytes = Buffer.from([0, 255, 42, 128]);
  for (const path of [db, json]) {
    writeFileSync(path, bytes);
    expect(() => reserveCapacityOutput(path, anchor)).toThrow();
    expect(readFileSync(path)).toEqual(bytes);
  }
  expect(() => reserveCapacityOutput(join(anchor, '..', 'escaped.json'), anchor)).toThrow();
  expect(() => reserveCapacityOutput(join(anchor, 'data.sqlite3'), anchor)).toThrow();
  for (const unsafe of [
    'data.sqlite3:stream.json',
    'CON.json',
    '../alias.json',
    '.. /escaped.json',
  ])
    expect(() => reserveCapacityOutput(join(anchor, unsafe), anchor)).toThrow();
});
test('capacity output refuses both linked output and linked parent without touching the destination', () => {
  const { root, anchor } = fixture();
  const victim = join(root, 'project');
  mkdirSync(victim);
  const file = join(victim, 'original.json');
  writeFileSync(file, 'preserve project');
  // Directory junctions need no Windows symlink privilege.
  symlinkSync(victim, join(anchor, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => reserveCapacityOutput(join(anchor, 'alias', 'original.json'), anchor)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('preserve project');
  // An existing output name is refused before open regardless of file/link kind.
  const linked = join(anchor, 'link.json');
  symlinkSync(victim, linked, process.platform === 'win32' ? 'junction' : 'dir');
  expect(() => reserveCapacityOutput(linked, anchor)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe('preserve project');
});
test('capacity output writes once through its exclusive reservation and refuses a replaced path', () => {
  const { anchor } = fixture();
  const path = join(anchor, 'new', 'result.json');
  const reservation = reserveCapacityOutput(path, anchor);
  expect(() => reserveCapacityOutput(path, anchor)).toThrow();
  reservation.write('{"ok":true}\n');
  expect(readFileSync(path, 'utf8')).toBe('{"ok":true}\n');
  expect(() => reservation.write('replace')).toThrow();
  const replaced = join(anchor, 'replaced.json');
  const held = reserveCapacityOutput(replaced, anchor);
  renameSync(replaced, replaced + '.old');
  writeFileSync(replaced, 'external content');
  expect(() => held.write('unsafe')).toThrow();
  expect(readFileSync(replaced, 'utf8')).toBe('external content');
});
